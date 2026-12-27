'use strict';
// Rapport d'état du bar (GET /api/staff/report, mode serveur), lu par l'hébergeur
// ou envoyé par le suivi à distance (lib/remote-watch.js) : des nombres, des
// états et des réglages. Jamais un prénom, un nom de table, un titre, un code,
// une clé, une adresse ni le texte d'une erreur.
// Ce qu'un redémarrage ferait oublier (dernière activité, dernières soirées,
// dernières pannes, pépins) est gardé dans data/suivi.json, au plus une écriture par
// minute, avec le lien du suivi à distance (`remote`), qui n'entre jamais dans le rapport.
// Le reste vient de l'état en mémoire : rien n'est relu sur le disque.
const crypto = require('node:crypto');
const { eveningBreaks, eveningOver } = require('../evening-bounds');
const { writeSmallFile } = require('./durable-write');
const { readBugs, noteBug, shownBugs } = require('./bugs');

const FORMAT = 1;
const COUNT_MAX = 9999, PAST_MAX = 10, KEPT_TIMES = 50;
const SAVE_EVERY_MS = 60 * 1000;
const ERRORS_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const ERROR_CODES = Object.freeze(['karafun-lost', 'sync-failed', 'save-failed', 'evening-end-failed', 'spotify-failed', 'restarted']);
const ALERTS = Object.freeze(['rotation', 'admin', 'guests', 'askOptions', 'permission', 'persistence', 'recovered', 'sync', 'evening']);
const PAGE_WANTS = Object.freeze(['first', 'retry']);
const ID = /^[A-Za-z0-9_-]{1,64}$/, VERSION = /^v\d{1,9}\.\d{1,9}\.\d{1,9}$/;
const MAX_TIME = 8.64e15;

const isTime = value => Number.isFinite(value) && value > 0 && value <= MAX_TIME;
const iso = value => isTime(value) ? new Date(value).toISOString() : null;
const count = value => Number.isFinite(value) ? Math.min(COUNT_MAX, Math.max(0, Math.trunc(value))) : null;
const yesNo = value => typeof value === 'boolean' ? value : null;
// Valeur d'une option : jamais un texte.
const plain = value => typeof value === 'boolean' || Number.isFinite(value) ? value : null;

// Une personne, une chanson demandée ou lancée ouvre une soirée. Préparer des
// tables n'en est pas une, et l'application en crée elle-même au démarrage.
const OPENING = new Set(['person.joined', 'song.requested', 'stage.started']);
// La table d'essai du guide (`trial`, écrit par le serveur) ne compte pas.
function realLines(events) {
  const trial = new Set();
  for (const e of events) if (e?.ev === 'person.joined' && e.trial === true) trial.add(e.personId);
  const isTrial = e => e.trial === true || trial.has(e.personId) || (Array.isArray(e.ids) && e.ids.length > 0 && e.ids.every(id => trial.has(id)));
  return events.filter(e => e && (OPENING.has(e.ev) || e.ev === 'stage.restarted') && e.carried !== true && isTime(e.t) && !isTrial(e));
}

// Les soirées d'un journal, dans l'ordre : le matin coupe, comme pour la fin
// automatique. L'identifiant vient du journal et de la première activité : le
// même avant et après un découpage, un redémarrage ou une sauvegarde relue.
function eveningsOf({ id, meta = {}, events = [] }) {
  const { cuts, pieces } = eveningBreaks({ events: realLines(events), timeZone: meta.timezone, startedAt: meta.startedAt, split: meta.split });
  return pieces.map((lines, i) => {
    const opening = lines.filter(e => OPENING.has(e.ev));
    if (!opening.length) return null;
    const startedAt = opening.reduce((first, e) => Math.min(first, e.t), Infinity);
    const people = new Set();
    for (const e of opening) for (const person of [e.personId, ...(Array.isArray(e.ids) ? e.ids : [])]) if (typeof person === 'string') people.add(person);
    return { id: crypto.createHash('sha256').update(`${id}|${startedAt}`).digest('hex').slice(0, 16), startedAt,
      endedAt: lines.reduce((last, e) => Math.max(last, e.t), startedAt), people: people.size,
      sung: opening.filter(e => e.ev === 'stage.started').length,
      over: now => !!eveningOver({ events: lines, startedAt: i ? cuts[i - 1] : meta.startedAt, split: i ? true : meta.split, now, timeZone: meta.timezone }) };
  }).filter(Boolean);
}

function readSaved(saved) {
  if (saved?.version !== 1) throw new Error('version inconnue');
  const list = value => Array.isArray(value) ? value : [];
  return { lastSongAt: isTime(saved.lastSongAt) ? saved.lastSongAt : null, lastAt: isTime(saved.lastAt) ? saved.lastAt : null,
    past: list(saved.past).filter(row => ID.test(row?.id) && isTime(row.startedAt) && isTime(row.endedAt)).slice(0, PAST_MAX)
      .map(row => ({ id: row.id, startedAt: row.startedAt, endedAt: row.endedAt, people: count(row.people), sung: count(row.sung) })),
    errors: Object.fromEntries(ERROR_CODES.map(code => [code, list(saved.errors?.[code]).filter(isTime).slice(-KEPT_TIMES)])), bugs: readBugs(saved.bugs),
    remote: saved.remote && typeof saved.remote === 'object' ? saved.remote : null };
}

function createReport({ file, disk, persistent = true, now = Date.now, log = () => {} }) {
  let state = null, dirty = false, savedAt = 0, told = false;
  const failing = new Set();

  function current() {
    if (state) return state;
    if (persistent) {
      try { return state = readSaved(JSON.parse(disk.readFileSync(file, 'utf8'))); }
      catch (problem) { if (problem.code !== 'ENOENT') log(`Suivi illisible (data/suivi.json, ${problem.code || 'contenu abîmé'}) : il repart de zéro.`); }
    }
    return state = { lastSongAt: null, lastAt: null, past: [], errors: Object.fromEntries(ERROR_CODES.map(code => [code, []])), bugs: [], remote: null };
  }
  function flush() {
    if (!persistent || !dirty) return true;
    savedAt = now();
    try { writeSmallFile(file, JSON.stringify({ version: 1, ...current() }), { disk, mode: 0o600 }); dirty = false; told = false; }
    // Un rapport non gardé ne gêne pas la soirée ; dit une fois, réessayé ensuite.
    catch (problem) { if (!told) log(`Suivi non enregistré (${problem.code || 'écriture impossible'}).`); told = true; }
    return !dirty;
  }
  function failed(code) {
    if (!ERROR_CODES.includes(code)) return;
    const times = current().errors[code];
    times.push(now());
    if (times.length > KEPT_TIMES) times.shift();
    dirty = true;
  }
  // La soirée en cours, ou null une fois le matin passé.
  function evening(journal) {
    const last = journal && eveningsOf(journal).at(-1);
    return last && !last.over(now()) ? last : null;
  }

  return {
    // Vrai geste du bar ou d'un client ; `song` : un titre vient de commencer.
    active({ song = false } = {}) {
      const saved = current();
      saved.lastAt = now();
      if (song) saved.lastSongAt = saved.lastAt;
      dirty = true;
    },
    failed,
    // Erreur du programme (lib/bugs.js) ; écrite avec le reste, une fois par minute au plus.
    bug(found) { if (noteBug(current().bugs, found, now())) dirty = true; },
    // Dernier vrai geste ou titre, en millisecondes ; null si rien n'a jamais eu lieu.
    lastAt: () => current().lastAt,
    // Part du suivi à distance ; `set` dit si elle est écrite (`now: false` : avec la prochaine écriture).
    remote: {
      get: () => current().remote,
      set(value, { now: write = true } = {}) { current().remote = value; dirty = true; return write ? flush() : true; },
    },
    // Une soirée a-t-elle fini depuis moins de `ms` ? Son dernier inscrit ou son
    // dernier titre, qu'elle soit déjà rangée ou encore au journal.
    endedWithin(journal, ms) {
      const last = Math.max(eveningsOf(journal).at(-1)?.endedAt ?? 0, current().past[0]?.endedAt ?? 0);
      return last > 0 && now() - last < ms;
    },
    // Début d'une soirée déjà rangée, d'après son identifiant ; null si elle n'y est pas.
    startOf(id) { return current().past.find(row => row.id === id)?.startedAt ?? null; },
    // Soirées finies d'un journal que l'on clôt ou que l'on découpe (`open` : la
    // dernière continue).
    ended(journal, { open = false } = {}) {
      const saved = current(), all = eveningsOf(journal);
      const rows = (open ? all.slice(0, -1) : all).map(({ id, startedAt, endedAt, people, sung }) => ({ id, startedAt, endedAt, people: count(people), sung: count(sung) }));
      if (!rows.length) return;
      const ids = new Set(rows.map(row => row.id));
      saved.past = [...rows, ...saved.past.filter(row => !ids.has(row.id))].sort((a, b) => b.startedAt - a.startedAt).slice(0, PAST_MAX);
      dirty = true;
      flush();
    },
    // Pannes en cours : chacune compte une fois, à son début.
    watch(states) {
      for (const [code, down] of Object.entries(states)) {
        if (down && !failing.has(code)) { failing.add(code); failed(code); }
        else if (!down) failing.delete(code);
      }
      if (now() - savedAt >= SAVE_EVERY_MS) flush();
    },
    flush, evening,
    // `facts` : l'état du moment, donné par le serveur. Chaque champ est
    // recopié un par un : un fait de trop n'entre pas dans le rapport.
    build(facts) {
      const saved = current(), at = now(), open = evening(facts.journal);
      const { live, tells, firstSteps } = facts;
      return { format: FORMAT, sentAt: iso(at), startedAt: iso(facts.startedAt), version: String(facts.version).slice(0, 32),
        mode: facts.mode, karafun: facts.karafun, persistence: facts.persistence,
        activity: { playing: yesNo(facts.playing), lastSongAt: iso(saved.lastSongAt), lastAt: iso(saved.lastAt) },
        evening: open && { id: open.id, startedAt: iso(open.startedAt), closingAt: iso(facts.closingAt), tables: count(live.tables),
          present: count(live.present), waiting: count(live.waiting), sung: count(open.sung) },
        // Prochain karaoké choisi par le bar, avec le décalage de son heure ; absent sans lui.
        ...(facts.nextEvening ? { nextEvening: facts.nextEvening } : {}),
        past: saved.past.map(row => ({ ...row, startedAt: iso(row.startedAt), endedAt: iso(row.endedAt) })),
        // Chez un hébergeur, qui tient la version, l'application n'en propose aucune.
        update: { possible: !!facts.update?.possible, phase: facts.update?.phase || 'idle', offers: (facts.update?.offers || []).filter(version => VERSION.test(version)).slice(0, 20) },
        order: facts.order ? { id: facts.order.id, state: facts.order.state, reason: facts.order.reason, at: iso(facts.order.at) } : null,
        options: facts.options.map(({ key, value, factory, barDefault }) => ({ key, value: plain(value), factory: plain(factory), barDefault: plain(barDefault) })),
        tonight: { auto: !!facts.tonight.auto, autoPlay: !!facts.tonight.autoPlay, duoOnly: !!facts.tonight.duoOnly },
        karafunTells: tells && { askOptions: yesNo(tells.askOptions), singerRotation: yesNo(tells.singerRotation),
          rights: Object.fromEntries(['viewQueue', 'addToQueue', 'manageQueue', 'managePlayback', 'manageVolumes'].map(key => [key, yesNo(tells.rights?.[key])])) },
        firstSteps: { done: firstSteps.done, step: firstSteps.step, place: firstSteps.place, app: firstSteps.app, confirmed: firstSteps.confirmed },
        alerts: ALERTS.filter(key => facts.alerts.includes(key)),
        errors: ERROR_CODES.map(code => ({ code, times: saved.errors[code].filter(time => at - time < ERRORS_FOR_MS) }))
          .filter(({ times }) => times.length).map(({ code, times }) => ({ code, at: iso(times.at(-1)), count: times.length })),
        bugs: shownBugs(saved.bugs, at),
        // Hébergeur : cette version connaît le mode assistance (lib/assist.js) et sait
        // limiter les chansons (lib/song-allowance.js ; null : aucune limite lue).
        ...(facts.assist ? { assist: 1,
          songAllowance: facts.songAllowance ? { ref: facts.songAllowance.ref, used: count(facts.songAllowance.used) } : null,
          // Lectures de la page de KaraFun ; la clé dit que cette version suit celles que l'hébergeur permet.
          karafunPages: { hour: iso(facts.karafunPages?.hour ?? Math.floor(at / 3600000) * 3600000), used: count(facts.karafunPages?.used ?? 0),
            wants: PAGE_WANTS.includes(facts.karafunPages?.wants) ? facts.karafunPages.wants : null, refusedUntil: iso(facts.karafunPages?.refusedUntil),
            // Lectures faites par une page du bar ; la clé dit que cette version sait le demander.
            browser: { read: count(facts.karafunPages?.browser?.read ?? 0), failed: count(facts.karafunPages?.browser?.failed ?? 0) } } } : {}) };
    },
  };
}

module.exports = { createReport, eveningsOf, ERROR_CODES, ALERTS };
