'use strict';
// Scène vide faute de « Je suis là » : combien de secondes, et qui y perd.
//   node test/scene-vide.js [--avant <révision>] [--soirees 20] [--salle lents] [--delais 10,15,20,25]
// Joue les mêmes soirées inventées avec le vrai server.js (contexte isolé,
// faux pont KaraFun, horloge simulée), celui de la révision `--avant` puis
// celui de la copie de travail. « témoin » : le code d'avant des deux côtés, la
// même salle avec d'autres passages sans réponse ; c'est la part du hasard, qui
// donne ou enlève un dernier passage avant la fin des trois heures. Trois salles :
//   partis     une personne sur cinq ne répond jamais ;
//   sortis     un passage sur cinq, la personne est dehors 3 à 8 minutes ;
//   lents      un passage sur cinq, elle ne répond que 5 à 25 s après la fin
//              de la chanson, même si une autre a déjà commencé.
// Aucune vraie personne, aucun réseau.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
const option = (name, fallback) => { const k = args.indexOf(name); return k < 0 ? fallback : args[k + 1]; };

// Code d'une révision, extrait sous node_modules/ pour garder ses dépendances.
function codeOf(rev) {
  const run = (cmd, list, extra = {}) => {
    const out = spawnSync(cmd, list, { cwd: root, maxBuffer: 1 << 28, ...extra });
    if (out.status !== 0) throw new Error(`${cmd} ${list.join(' ')} : ${out.stderr}`);
    return out.stdout;
  };
  const sha = String(run('git', ['rev-parse', '--verify', `${rev}^{commit}`])).trim();
  const dir = path.join(root, 'node_modules', '.cache', 'scene-vide', sha);
  if (!fs.existsSync(path.join(dir, 'server.js'))) {
    fs.mkdirSync(dir, { recursive: true });
    run('tar', ['-xf', '-'], { cwd: dir, input: run('git', ['archive', '--format=tar', sha, '--', '*.js', '*.json', 'lib', 'public']) });
  }
  return dir;
}

// `end` : secondes gardées à la première personne à la fin d'une chanson.
function server(dir, end = null) {
  let source = fs.readFileSync(path.join(dir, 'server.js'), 'utf8');
  if (end !== null) source = source.replace(/PRESENCE_END_MS = \d+/, `PRESENCE_END_MS = ${end * 1000}`);
  const entry = source.lastIndexOf('main().catch(');
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, readdirSync() { return []; }, unlinkSync() {} };
  const quietOs = { ...os, networkInterfaces: () => ({}) }; // lecture lente, inutile ici
  const fakeProcess = Object.create(process);
  fakeProcess.argv = [process.argv[0], path.join(dir, 'server.js'), '--demo'];
  const fromServer = createRequire(path.join(dir, 'server.js'));
  const clock = { now: Date.UTC(2026, 11, 26, 20, 0, 0) };
  const FakeDate = class extends Date { constructor(...a) { super(...(a.length ? a : [clock.now])); } static now() { return clock.now; } };
  const context = { require: name => name === 'fs' ? quietFs : name === 'os' ? quietOs : fromServer(name), __dirname: dir, process: fakeProcess,
    console: { ...console, log() {} }, Buffer, URL, Date: FakeDate, setImmediate, setTimeout: () => ({ unref() {} }), clearTimeout() {} };
  // Les modules du planificateur lisent l'horloge du processus.
  const realNow = Date.now;
  Date.now = () => clock.now;
  vm.runInNewContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, sync, settings, staffState, publicState, confirmPresence, deferTurn, setBridge(value) { bridge = value; } };`, context, { filename: path.join(dir, 'server.js') });
  context.fixture.sched.opts.defaultSlotSec = 240; // la démo compte 46 s par chanson
  return { ...context.fixture, clock, close() { Date.now = realNow; } };
}

// Hasard répétable : la même personne, à la même demande, répond pareil des deux côtés.
function draw(...key) {
  let h = 2166136261;
  for (const c of key.join('|')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const HOURS = 3, LOAD_SEC = 3, PLAY_SEC = 5;
function evening(dir, room, seed, { chance = '', end = null } = {}) {
  const f = server(dir, end), { sched, clock } = f;
  try {
    Object.assign(f.settings, { auto: true, autoPlay: false, presenceGraceSec: 30, presenceMaxSkips: 3 });
    sched.opts.requirePresence = true;
    const start = clock.now, at = () => (clock.now - start) / 1000;
    let id = 0, playing = null, since = start;
    const bridge = { ready: true, connected: true, queue: [], status: { state: 'idle' }, permissions: {}, loadAt: null,
      add(songId, singer) { this.loading = { queueId: `k${++id}`, songId, singer, title: `Titre ${songId}` }; this.loadAt = clock.now; },
      play() {}, next() {}, remove(queueId) { this.queue = this.queue.filter(item => item.queueId !== queueId); }, snapshot() { return null; } };
    f.setBridge(bridge);
    // Salle : 7 à 26 personnes, tables de une à cinq, arrivées sur 75 minutes.
    const total = 7 + Math.floor(draw(seed, 'n') * 20), guests = [];
    for (let table = 1; guests.length < total; table++) {
      const size = 1 + Math.floor(draw(seed, 'table', table) * 5), join = table <= 2 ? 0 : draw(seed, 'arrive', table) * 4500;
      for (let k = 0; k < size && guests.length < total; k++) {
        const n = guests.length;
        guests.push({ n, name: `P${n}`, table: String(table), join: join + k * 20, songs: 0, turns: 0, waits: [], starts: [], back: 0,
          gone: room === 'partis' && draw(seed, 'parti', n) < 0.2 });
      }
    }
    let removed = 0;
    const note = sched._event;
    sched._event = function (name, data) {
      if (name === 'presence.skipped' && data.removed && !guests.find(g => g.p?.id === data.personId)?.gone) removed++;
      return note?.call(this, name, data);
    };
    // Doublées parce que muettes : combien de chansons avant la leur, une fois
    // qu'elles ont répondu avant la fin de celle qui les a doublées.
    const passed = [], back = [];
    const pass = sched.letPresentPass;
    if (pass) sched.letPresentPass = function (absentId, presentId) {
      if (presentId) passed.push({ absentId, played, answered: false });
      return pass.call(this, absentId, presentId);
    };
    const byName = new Map(guests.map(g => [g.name, g]));
    const add = g => { const songId = 1000 * (g.n + 1) + g.songs++; sched.chooseSong(g.p, { songId, title: `T${songId}` }, 'append'); };
    const open = new Map();
    let empty = 0, longest = 0, run = 0, played = 0, last = null;
    // Pas d'une seconde dès que la scène est libre ou qu'une réponse est due,
    // cinq secondes au milieu d'une chanson où rien ne se passe.
    for (let step = 1; at() < HOURS * 3600;) {
      step = playing && playing.end - clock.now > 60000 && ![...open.values()].some(due => due - clock.now <= 5000) ? 5 : 1;
      clock.now += step * 1000;
      for (const g of guests) if (!g.p && at() >= g.join) {
        g.p = sched.join({ tableId: g.table, name: g.name, headcount: 5 }); g.ready = clock.now; add(g); add(g);
      }
      if (bridge.loading && clock.now - bridge.loadAt >= LOAD_SEC * 1000) { bridge.queue.push(bridge.loading); bridge.loading = null; bridge.queuedAt = clock.now; }
      if (playing && clock.now >= playing.end) {
        bridge.queue = bridge.queue.filter(item => item.queueId !== playing.queueId); bridge.status = { state: 'idle' };
        const g = playing.g; g.ready = clock.now; if (sched.songsOf(g.p).length < 2) add(g);
        playing = null; since = clock.now;
      }
      if (!playing && bridge.queue.length && clock.now - Math.max(bridge.queuedAt, since) >= PLAY_SEC * 1000) {
        const item = bridge.queue[0], g = guests[Math.floor(item.songId / 1000) - 1];
        playing = { queueId: item.queueId, g, end: clock.now + (170 + draw(seed, item.songId) * 100) * 1000 };
        bridge.status = { state: 'playing', current: { ...item } };
        for (const row of [...passed]) {
          if (row.absentId !== g.p.id) continue;
          if (row.answered) back.push(played - row.played);
          passed.splice(passed.indexOf(row), 1);
        }
        g.waits.push((clock.now - g.ready) / 60000); g.turns++; played++; g.starts.push(at() / 60);
        if (last === g) g.twice = (g.twice || 0) + 1;
        last = g;
      }
      f.sync();
      // Les téléphones : chaque demande affichée reçoit sa réponse, ou rien.
      const asked = new Set(f.staffState().presencePending);
      for (const name of open.keys()) if (!asked.has(name)) open.delete(name);
      for (const name of asked) {
        const g = byName.get(name);
        if (!open.has(name)) {
          const key = [seed + chance, g.n, g.turns], r = draw(...key, 'r'), d = draw(...key, 'd');
          if (g.passage !== g.turns) { g.passage = g.turns; g.back = room === 'sortis' && r < 0.2 ? clock.now + (180 + d * 300) * 1000 : 0; }
          g.late = room === 'lents' && r < 0.2 ? 5 + d * 20 : 0;
          open.set(name, g.gone || g.late ? Infinity : Math.max(g.back, clock.now + (3 + d * 6) * 1000));
        }
        // Lente : elle réagit à la fin de la chanson, et répond même si une autre a commencé.
        if (g.late && !g.gone && open.get(name) === Infinity && !playing) open.set(name, Math.max(clock.now, since) + g.late * 1000);
        if (clock.now >= open.get(name)) { try { f.confirmPresence(g.p); for (const row of passed) if (row.absentId === g.p.id && (played === row.played || (played === row.played + 1 && playing))) row.answered = true; } catch { /* demande close entre-temps */ } open.delete(name); }
      }
      if (playing) { longest = Math.max(longest, run); run = 0; }
      else if (guests.some(g => g.p && sched.songsOf(g.p).length) || bridge.queue.length || bridge.loading) { empty += step; run += step; }
    }
    longest = Math.max(longest, run);
    const people = guests.filter(g => g.p).map(g => ({ name: g.name, gone: g.gone, turns: g.turns, hours: HOURS - g.join / 3600,
      wait: Math.max(...g.waits, (clock.now - g.ready) / 60000), twice: g.twice || 0, waits: g.waits, starts: g.starts, left: sched.songsOf(g.p).length }));
    return { empty, longest, played, removed, back, people };
  } finally { f.close(); }
}

const mean = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
const jain = list => list.reduce((a, b) => a + b, 0) ** 2 / (list.length * list.reduce((a, b) => a + b * b, 0) || 1);
function summary(nights) {
  const here = nights.map(n => n.people.filter(p => !p.gone));
  return { empty: mean(nights.map(n => n.empty)), perSong: mean(nights.map(n => n.empty / n.played)), longest: Math.max(...nights.map(n => n.longest)),
    played: mean(nights.map(n => n.played)), wait: mean(here.flat().flatMap(p => p.waits)), worst: mean(here.map(list => Math.max(...list.map(p => p.wait)))),
    jain: mean(here.map(list => jain(list.map(p => p.turns / p.hours)))), passed: nights.reduce((a, n) => a + n.back.length, 0), back: Math.max(0, ...nights.flatMap(n => n.back)), removed: nights.reduce((a, n) => a + n.removed, 0), twice: nights.reduce((a, n) => a + n.people.reduce((x, p) => x + p.twice, 0), 0) };
}

module.exports = { codeOf, server, evening, summary };
if (require.main === module) {
  const count = Number(option('--soirees', 20)), rev = option('--avant', null), only = option('--salle', null);
  const ends = option('--delais', '').split(',').filter(Boolean).map(Number);
  const sides = [...(rev ? [['avant', codeOf(rev)]] : []), ...(ends.length ? ends.map(end => [`${end} s`, root, end]) : [['après', root]])];
  for (const room of only ? [only] : ['partis', 'sortis', 'lents']) {
    const nights = sides.map(([, dir, end]) => Array.from({ length: count }, (_, seed) => evening(dir, room, seed, { end })));
    const rows = nights.map(summary);
    console.log(`\n${room} (${count} soirées de ${HOURS} h) : ${sides.map(([label]) => label).join(', ')}`);
    for (const [key, label, digits] of [['empty', 'scène vide par soirée (s)', 0], ['perSong', 'scène vide par titre (s)', 1], ['longest', 'plus long vide (s)', 0],
      ['played', 'titres chantés par soirée', 1], ['wait', 'attente moyenne (min)', 1], ['worst', 'plus longue attente (min, moyenne des soirées)', 2],
      ['jain', 'équilibre des passages (Jain)', 4], ['passed', 'réponses trop tardives, doublées', 0], ['back', 'chansons passées devant elles, au plus', 0], ['removed', 'titres retirés à des personnes présentes', 0], ['twice', 'deux titres de suite', 0]]) {
      console.log(`  ${label.padEnd(48)}${rows.map(row => row[key].toFixed(digits).padStart(9)).join('')}`);
    }
    const against = (label, other) => {
      const pairs = nights[0].flatMap((night, k) => night.people.map((p, i) => [p, other[k].people[i]])).filter(([p]) => !p.gone);
      const tally = test => pairs.filter(([a, b]) => test(a, b)).length;
      console.log(`  ${label}, ${pairs.length} personnes présentes : un passage de plus ${tally((a, b) => b.turns > a.turns)}, un de moins ${tally((a, b) => b.turns < a.turns)} ; ` +
        `attente moyenne plus courte de 5 min ${tally((a, b) => mean(b.waits) < mean(a.waits) - 5)}, plus longue ${tally((a, b) => mean(b.waits) > mean(a.waits) + 5)}`);
    };
    if (rev) {
      nights.slice(1).forEach((list, k) => against(sides[k + 1][0], list));
      against('témoin', Array.from({ length: count }, (_, seed) => evening(sides[0][1], room, seed, { chance: ' bis' })));
    }
  }
}
