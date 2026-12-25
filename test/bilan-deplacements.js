#!/usr/bin/env node
'use strict';
/**
 * Bilan chiffré des déplacements de table (plan du 8 novembre, lot C, C6).
 *
 *   node test/bilan-deplacements.js --sortie <dossier>
 *   node test/bilan-deplacements.js <export.json> --soiree <k> --cas-fichier <cas.json> --sortie <dossier>
 *   node test/bilan-deplacements.js [<export.json> --soiree <k> --cas-fichier <cas.json>] --ecrire <dossier>
 *
 *   --sortie <dossier>     bilan entier : dossier hors du dépôt, un par soirée ; il reçoit
 *                          cas1-gestes.json…, cas1-reference.json…, cas<n>-tableaux.txt (les six
 *                          tableaux du cas), recapitulatif.txt et reprise/ (cas déjà faits)
 *   --ecrire <dossier>     seulement les exports des cas, sans rejeu, puis l'arrêt (hors du dépôt)
 *   --cas-fichier <json>   cas d'une autre soirée, au format de CAS_15_OCTOBRE (un cas
 *                          impossible sur cette soirée : "sans objet") ; obligatoire avec un export
 *   --soiree <k>           soirée k d'un export qui en mêle plusieurs (test/rejeu-soiree.js)
 *   --sans-solveur         rejeux sans Timefold (essais seulement : le bilan à présenter se
 *                          fait avec Timefold)
 *
 * Pour chaque cas et chaque réglage de la page du bar (« Chacun son tour »,
 * « Tables à tour de rôle », « Compromis »), trois rejeux libres, avec
 * Timefold (20 000 mouvements par décision), --gestes et les clés : la
 * référence (chacun assis dès son arrivée là où le geste le mène), sans
 * déplacement (la version 1c15d72, qui ne rejoue pas person.moved) et avec
 * gestes (la version de travail). Deux tableaux : (R) référence contre avec
 * gestes, (S) sans déplacement contre avec gestes.
 *
 * Codes de sortie : 0, bilan entier sans cas refusé ; 4, au moins un cas
 * refusé (après le récapitulatif) ; 3, un cas invalide (Timefold sans plan ou
 * arrêté au plafond), arrêt aussitôt ; 2, une option fausse ; 1, une autre erreur.
 * Programmatique : require('./bilan-deplacements') (run, buildExports, CAS_15_OCTOBRE).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const rejeu = require('./rejeu-soiree');
const { insideRepo } = require('../tools/dans-le-depot');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'soiree-2026-10-15-anonyme.json');
const BEFORE = '1c15d72';
const MOVES = 20000;
const SETTINGS = Object.freeze([
  { id: 'chacun', label: 'Chacun son tour', options: {} },
  { id: 'tables', label: 'Tables à tour de rôle', options: { tableRotation: true } },
  { id: 'compromis', label: 'Compromis', options: { tableRotation: true, weightedTables: true } },
]);
const SIDES = Object.freeze([['reference', 'référence'], ['sans', 'sans déplacement'], ['gestes', 'avec gestes']]);
// Départs des tables de la fixture (C6) : chacune de leurs personnes part à
// la même heure, où qu'elle soit assise, quel que soit le code qui rejoue.
const DEPARTS = Object.freeze(['T4', 'T1']);

// Les sept cas de la fixture du 15 octobre (heures de la soirée, à Paris).
const CAS_15_OCTOBRE = Object.freeze([
  { cas: 1, nom: 'fusion', personnes: ['S05', 'S06', 'S07', 'S08'], depart: 'T4', cible: 'T1', heure: '22:00:00',
    reference: { inscrits: 'T1' } },
  { cas: 2, nom: 'scission', personnes: ['S11', 'S12'], depart: 'T3', cible: 'T8', heure: '22:00:00', ouverture: '22:00:00',
    reference: { inscrits: 'T8', ouverture: '21:01:30' } },
  { cas: 3, nom: 'table vers « En solo »', personnes: ['S01', 'S02'], depart: 'T1', cible: 'T6', heure: '22:00:00',
    reference: { inscrits: 'T6' } },
  { cas: 4, nom: 'solos vers une table', personnes: ['S01', 'S02'], depart: 'T6', cible: 'T1', heure: '22:00:00', inscrits: 'T6',
    reference: {} },
  { cas: 5, nom: 'aller-retour', personnes: ['S16'], depart: 'T2', cible: 'T3', heure: '22:05:00', retour: '22:05:10',
    reference: {} },
  { cas: 6, nom: 'fusion avec bonus', personnes: ['S05', 'S06', 'S07', 'S08'], depart: 'T4', cible: 'T1', heure: '22:00:00',
    bonusTable: { table: 'T4', niveau: 1, heure: '21:00:00' },
    reference: { inscrits: 'T1', bonusPersonnel: [{ heure: '21:00:00', niveau: 1 }, { heure: '22:00:00', niveau: 0 }] } },
  { cas: 7, nom: 'scission juste après l\'arrivée', personnes: ['S11', 'S12'], depart: 'T3', cible: 'T8', heure: '21:06:54',
    ouverture: '21:06:54', reference: { inscrits: 'T8', ouverture: '21:01:30' } },
]);

class UsageError extends Error {}
const USAGE = (() => {
  const lines = fs.readFileSync(__filename, 'utf8').split(/\r?\n/);
  const from = lines.findIndex(l => l.includes('node test/bilan-deplacements.js --sortie'));
  const to = lines.findIndex(l => l.startsWith(' * Pour chaque cas'));
  return lines.slice(from, to).map(l => l.replace(/^ \* ?/, '')).join('\n').trimEnd();
})();

// ------------------------------------------------------------------ heures
// Heure locale « HH:MM:SS » de la soirée → instant (ms), au fuseau de l'export.
// Une heure avant l'ouverture est celle du lendemain.
function offsetAt(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(ms / 1000) * 1000;
}
function localDate(ms, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
function instantOf(raw, hhmmss, timeZone) {
  if (!/^\d\d:\d\d:\d\d$/.test(String(hhmmss))) throw new UsageError(`heure invalide : « ${hhmmss} » (HH:MM:SS attendu)`);
  // Jour de la soirée : celui de la première inscription (un export peut
  // commencer par des lignes de démarrage des jours d'avant).
  const joins = raw.events.filter(e => e.ev === 'person.joined' && Number.isFinite(e.t)).map(e => e.t);
  const anchor = joins.length ? Math.min(...joins) : Math.min(...raw.events.map(e => e.t).filter(Number.isFinite));
  const at = day => {
    const guess = Date.parse(`${day}T${hhmmss}Z`);
    const first = guess - offsetAt(guess, timeZone);
    return guess - offsetAt(first, timeZone);
  };
  const day = localDate(anchor, timeZone);
  const t = at(day);
  if (t >= anchor - 6 * 3600 * 1000) return t;
  return at(new Date(Date.parse(`${day}T12:00:00Z`) + 24 * 3600 * 1000).toISOString().slice(0, 10));
}

// ------------------------------------------------------------------ exports
// Deux exports par cas, avec les mêmes personnes et les mêmes titres (C6) :
// « avec gestes », où chacun s'inscrit à sa table de départ puis les lignes
// person.moved arrivent à l'heure dite, et « référence », où chacun
// s'inscrit directement à la table où le geste le mène. Chaque ligne ajoutée
// reçoit un seq neuf, après le dernier de l'export.
function buildExports(raw, cas) {
  const timeZone = raw.evening?.timezone || raw.timezone || 'Europe/Paris';
  const make = side => {
    const out = JSON.parse(JSON.stringify(raw));
    let seq = Math.max(...out.events.map(e => Number(e.seq) || 0));
    const add = (t, ev, fields) => out.events.push({ v: 1, seq: ++seq, t, ev, ...fields });
    const at = hhmmss => instantOf(raw, hhmmss, timeZone);
    // Départs de T4 et de T1 : un person.left de chacune de leurs personnes.
    for (const left of out.events.filter(e => e.ev === 'table.left' && DEPARTS.includes(e.tableId))) {
      out.events.splice(out.events.indexOf(left), 1);
      for (const personId of left.personIds || []) add(left.t, 'person.left', { personId, by: 'staff', songsDropped: 0 });
    }
    const joins = key => out.events.filter(e => e.ev === 'person.joined' && e.personId === key);
    const seat = (keys, table) => { for (const key of keys) for (const join of joins(key)) join.tableId = table; };
    const finalTable = new Map();
    if (side === 'gestes') {
      if (cas.inscrits) seat(cas.personnes, cas.inscrits);
      if (cas.bonusTable) add(at(cas.bonusTable.heure), 'table.bonus', { tableId: cas.bonusTable.table, level: cas.bonusTable.niveau });
      if (cas.ouverture) add(at(cas.ouverture), 'table.opened', { tableId: cas.cible, individual: false });
      for (const key of cas.personnes) add(at(cas.heure), 'person.moved', { personId: key, tableIds: [cas.depart, cas.cible], by: 'staff' });
      if (cas.retour) for (const key of cas.personnes) add(at(cas.retour), 'person.moved', { personId: key, tableIds: [cas.cible, cas.depart], by: 'staff' });
      for (const key of cas.personnes) finalTable.set(key, cas.retour ? cas.depart : cas.cible);
    } else {
      const ref = cas.reference || {};
      if (ref.ouverture) add(at(ref.ouverture), 'table.opened', { tableId: ref.inscrits, individual: false });
      if (ref.inscrits) { seat(cas.personnes, ref.inscrits); for (const key of cas.personnes) finalTable.set(key, ref.inscrits); }
      for (const step of ref.bonusPersonnel || []) for (const key of cas.personnes) add(at(step.heure), 'person.bonus', { personId: key, level: step.niveau });
    }
    out.events.sort((a, b) => a.t - b.t || a.seq - b.seq);
    // La liste `people` donne la table finale, comme l'export du bar.
    for (const person of out.people || []) if (finalTable.has(person.key)) person.table = finalTable.get(person.key);
    const newTable = side === 'gestes' ? cas.ouverture && cas.cible : cas.reference?.ouverture && cas.reference.inscrits;
    if (newTable && !(out.tables || []).some(t => t.key === newTable)) out.tables = [...(out.tables || []), { key: newTable, individual: false, name: newTable }];
    return out;
  };
  return { gestes: make('gestes'), reference: make('reference') };
}

// ------------------------------------------------------------------ reprise
const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const fileSha = file => { try { return sha(fs.readFileSync(file)); } catch (_) { return null; } };
// Fichiers sous le dépôt chargés par le rejeu de la version de travail
// (require.cache, hors node_modules), puis le jar, la règle de Timefold
// (solverConfig.xml, sa limite de mouvements) et Main.java (movesLimited).
function loadedFiles() {
  const files = Object.keys(require.cache).filter(f => f.startsWith(ROOT + path.sep) && !f.includes(`${path.sep}node_modules${path.sep}`));
  return [...files, path.join(ROOT, 'solver', 'target', 'karafun-solver.jar'),
    path.join(ROOT, 'solver', 'src', 'main', 'resources', 'solverConfig.xml'),
    path.join(ROOT, 'solver', 'src', 'main', 'java', 'fr', 'karafun', 'plus', 'solver', 'Main.java')]
    .map(f => path.relative(ROOT, f)).sort();
}
function fingerprint(exportsText, options, files) {
  return sha(JSON.stringify({ exportsText, options, before: BEFORE, files: files.map(f => [f, fileSha(path.resolve(ROOT, f))]) }));
}

// ------------------------------------------------------------------ classement
const losersOf = cmp => rejeu.peopleChanges(cmp).filter(c => c.worse).map(c => c.key);
// Groupes du tableau : « Équilibre des passages » et « Anomalies de la rotation ».
function downIn(cmp, groups) {
  let group = null;
  const down = [];
  for (const ind of rejeu.INDICATORS) {
    if (ind.group) group = ind.group;
    if (!groups.includes(group)) continue;
    if (rejeu.verdict(ind, ind.get(cmp.before), ind.get(cmp.after)) === 'MOINS BIEN') down.push(ind.label);
  }
  return down;
}
// Seuils du plan (C6) : refusé, soumis au gérant ou dans les seuils.
function classify(reference, sans, gestes) {
  const jain = r => r.balance.replay?.jain ?? null;
  const R = { mode: 'référence', before: reference, after: gestes }, S = { mode: 'avant-après', before: sans, after: gestes };
  const lostR = losersOf(R), lostS = losersOf(S);
  const both = lostR.filter(key => lostS.includes(key));
  const jR = jain(reference), jS = jain(sans), jG = jain(gestes);
  const below = (ref, value) => ref != null && value != null && value < ref - 0.02;
  if ((below(jR, jG) && below(jS, jG)) || both.length) {
    return { verdict: 'refusé', jains: [jR, jS, jG], losers: [...new Set([...lostR, ...lostS])], why: both.length ? `${both.join(', ')} y perd dans les deux tableaux` : 'indice de Jain en baisse de plus de 0,02' };
  }
  const groups = ['Équilibre des passages', 'Anomalies de la rotation'];
  const down = [...downIn(R, groups), ...downIn(S, groups)];
  const jainDown = (jR != null && jG < jR) || (jS != null && jG < jS);
  if (down.length || jainDown || lostR.length || lostS.length) {
    return { verdict: 'soumis au gérant', jains: [jR, jS, jG], losers: [...new Set([...lostR, ...lostS])],
      why: [...new Set(down)].concat(jainDown ? ['indice de Jain'] : []).join(', ') || 'personnes qui y perdent' };
  }
  return { verdict: 'dans les seuils', jains: [jR, jS, jG], losers: [], why: '' };
}

// Rejeu valide (C6) : Timefold a rendu un plan pour chaque décision, sans
// s'arrêter au plafond de temps.
function invalidity(res, solver) {
  if (!solver) return null;
  if (!res.solver) return res.warnings?.find(w => /Timefold/.test(w)) || 'Timefold sans plan';
  if (res.timefold?.failed) return `Timefold sans plan pour ${res.timefold.failed} décision${res.timefold.failed > 1 ? 's' : ''}`;
  if (res.timefold?.ceiling) return `Timefold arrêté au plafond de temps ${res.timefold.ceiling} fois`;
  return null;
}

// ------------------------------------------------------------------ bilan
const fr2 = v => v == null ? '—' : v.toFixed(3).replace('.', ',');
function recapLine(n, setting, row) {
  return `cas ${n} · ${setting.label} : ${row.verdict}${row.why ? ` (${row.why})` : ''} ; Jain référence ${fr2(row.jains[0])}, ` +
    `sans déplacement ${fr2(row.jains[1])}, avec gestes ${fr2(row.jains[2])} ; y perdent : ${row.losers.length ? row.losers.join(', ') : 'personne'}`;
}

async function bilan({ raw, cases, out, solver = true, print = console.log, replay = defaultReplay, now = Date.now, filesOf = loadedFiles } = {}) {
  fs.mkdirSync(path.join(out, 'reprise'), { recursive: true });
  const live = cases.filter(c => c !== 'sans objet' && c?.cas != null);
  const total = live.length * SETTINGS.length * SIDES.length;
  let step = 0;
  const recap = [];
  let refused = 0;
  for (const cas of cases) {
    if (cas === 'sans objet' || cas?.sansObjet) { recap.push(`cas ${cas?.cas ?? '?'} : sans objet`); continue; }
    // Cas 5 (C6) : aucune décision du rejeu avec gestes de l'aller à son
    // retour, bornes comprises, dans aucun réglage. Sinon les deux heures
    // passent ensemble à la minute suivante. Ces rejeux servent ensuite.
    const preset = new Map();
    if (cas.retour) {
      const shift = hhmmss => new Date(Date.parse(`1970-01-01T${hhmmss}Z`) + 60000).toISOString().slice(11, 19);
      for (let attempt = 0; attempt < 30; attempt++) {
        preset.clear();
        let clash = null;
        for (const setting of SETTINGS) {
          const started = now();
          const res = await replay(rejeu.loadEvening(buildExports(raw, cas).gestes), { side: 'gestes', options: { ...setting.options }, solver, gestures: true });
          print(`[contrôle] cas ${cas.cas} · ${setting.label} · avec gestes : ${Math.round((now() - started) / 1000)} s`);
          preset.set(setting.id, res);
          const zone = res.timezone || raw.evening?.timezone || 'Europe/Paris';
          const from = instantOf(raw, cas.heure, zone), to = instantOf(raw, cas.retour, zone);
          if ((res.decisions || []).some(d => d.at >= from && d.at <= to)) { clash = setting.label; break; }
        }
        if (!clash) break;
        print(`cas ${cas.cas} : une décision tombe entre ${cas.heure} et ${cas.retour} (${clash}) ; les deux heures passent à la minute suivante`);
        Object.assign(cas, { heure: shift(cas.heure), retour: shift(cas.retour) });
      }
    }
    const exportsOf = buildExports(raw, cas);
    const tables = [];
    for (const setting of SETTINGS) {
      const options = { ...setting.options };
      const text = JSON.stringify(exportsOf);
      const saved = path.join(out, 'reprise', `cas${cas.cas}-${setting.id}.json`);
      let row = null;
      try {
        const old = JSON.parse(fs.readFileSync(saved, 'utf8'));
        if (old.fingerprint === fingerprint(text, { ...options, solver }, old.files)) row = old;
      } catch (_) { /* rien à reprendre */ }
      if (!row) {
        const results = {};
        for (const [side, label] of SIDES) {
          const started = now();
          const ev = rejeu.loadEvening(side === 'reference' ? exportsOf.reference : exportsOf.gestes);
          results[side] = side === 'gestes' && preset.has(setting.id) ? preset.get(setting.id) : await replay(ev, { side, options, solver, gestures: true });
          step++;
          print(`[${step}/${total}] cas ${cas.cas} · ${setting.label} · ${label} : ${Math.round((now() - started) / 1000)} s`);
          const bad = invalidity(results[side], solver);
          if (bad) {
            recap.push(`cas ${cas.cas} · ${setting.label} · ${label} : INVALIDE (${bad})`);
            fs.writeFileSync(path.join(out, 'recapitulatif.txt'), recap.join('\n') + '\n');
            const error = new UsageError(`cas ${cas.cas} invalide (${setting.label}, ${label}) : ${bad}. Le bilan est refait sur une machine libre, Timefold réparé.`);
            error.exitCode = 3;
            throw error;
          }
        }
        const R = { mode: 'référence', before: results.reference, after: results.gestes, timezone: results.gestes.timezone,
          names: results.gestes.names, statsDiffer: false, sameCode: true };
        const S = { mode: 'avant-après', before: results.sans, after: results.gestes, timezone: results.gestes.timezone,
          names: results.gestes.names, statsDiffer: false, sameCode: false };
        const verdictRow = classify(results.reference, results.sans, results.gestes);
        const files = filesOf();
        row = { fingerprint: fingerprint(text, { ...options, solver }, files), files, ...verdictRow,
          tables: [`(R) ${setting.label}\n${rejeu.compareReport(R)}`, `(S) ${setting.label}\n${rejeu.compareReport(S)}`] };
        fs.writeFileSync(saved, JSON.stringify(row, null, 1));
      } else {
        step += SIDES.length;
        print(`[${step}/${total}] cas ${cas.cas} · ${setting.label} : repris (même empreinte)`);
      }
      if (row.verdict === 'refusé') refused++;
      recap.push(recapLine(cas.cas, setting, row));
      tables.push(...row.tables);
    }
    fs.writeFileSync(path.join(out, `cas${cas.cas}-gestes.json`), JSON.stringify(exportsOf.gestes, null, 1));
    fs.writeFileSync(path.join(out, `cas${cas.cas}-reference.json`), JSON.stringify(exportsOf.reference, null, 1));
    fs.writeFileSync(path.join(out, `cas${cas.cas}-tableaux.txt`), tables.join('\n\n') + '\n');
  }
  fs.writeFileSync(path.join(out, 'recapitulatif.txt'), recap.join('\n') + '\n');
  print(recap.join('\n'));
  return refused ? 4 : 0;
}

// Rejeu d'un côté : la version de travail pour la référence et avec gestes,
// 1c15d72 pour sans déplacement (elle ne rejoue pas person.moved).
async function defaultReplay(ev, { side, options, solver, gestures }) {
  const common = { options, gestures, ...(solver ? { solver: true, moves: MOVES } : {}) };
  return rejeu.runFree(ev, side === 'sans' ? { ...common, code: BEFORE } : common);
}

// ------------------------------------------------------------------ ligne de commande
function parseArgs(argv) {
  const o = { file: null, soiree: null, casFile: null, out: null, write: null, solver: true };
  const value = (k, name) => {
    if (argv[k] == null || argv[k].startsWith('--')) throw new UsageError(`${name} attend une valeur`);
    return argv[k];
  };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--sortie') o.out = value(++k, '--sortie');
    else if (a === '--ecrire') o.write = value(++k, '--ecrire');
    else if (a === '--cas-fichier') o.casFile = value(++k, '--cas-fichier');
    else if (a === '--soiree') o.soiree = value(++k, '--soiree');
    else if (a === '--sans-solveur') o.solver = false;
    else if (a === '-h' || a === '--help' || a === '--aide') o.help = true;
    else if (!a.startsWith('--') && !o.file) o.file = a;
    else throw new UsageError(`Option inconnue : ${a}`);
  }
  if (o.help) return o;
  if (!o.out && !o.write) throw new UsageError('--sortie <dossier> ou --ecrire <dossier> attendu');
  if (o.out && o.write) throw new UsageError('--sortie et --ecrire ne vont pas ensemble');
  if (o.file && !o.casFile) throw new UsageError('un export demande ses cas : --cas-fichier <cas.json>');
  // Dans le dépôt, liens symboliques résolus (tools/dans-le-depot.js) ; le
  // chemin vérifié est celui où l'outil écrit (normalisé une fois : « lien/.. »).
  if (o.out) o.out = path.resolve(o.out);
  if (o.write) o.write = path.resolve(o.write);
  const inside = dir => insideRepo(ROOT, dir);
  if (o.out && inside(o.out)) throw new UsageError('--sortie hors du dépôt : les exports et les tableaux ne s\'y versionnent pas');
  // Les exports d'un vrai export portent des prénoms et des noms de table.
  if (o.write && inside(o.write)) throw new UsageError('--ecrire hors du dépôt : les exports ne s\'y versionnent pas');
  return o;
}

async function main(argv = process.argv.slice(2), print = console.log, printError = console.error, replay = defaultReplay) {
  let o;
  try { o = parseArgs(argv); } catch (err) { printError(`${err.message}\n\n${USAGE}`); return 2; }
  if (o.help) { print(USAGE); return 0; }
  try {
    const exported = rejeu.readExport(o.file || FIXTURE);
    const raw = o.file ? rejeu.soireeOf(exported, o.soiree == null ? null : Number(o.soiree)) : exported;
    const cases = o.casFile ? JSON.parse(fs.readFileSync(o.casFile, 'utf8')) : CAS_15_OCTOBRE.map(c => JSON.parse(JSON.stringify(c)));
    if (!Array.isArray(cases)) throw new UsageError('--cas-fichier : une liste de cas attendue (format de CAS_15_OCTOBRE)');
    if (o.write) {
      fs.mkdirSync(o.write, { recursive: true });
      for (const cas of cases) {
        if (cas === 'sans objet' || cas?.sansObjet) continue;
        const exportsOf = buildExports(raw, cas);
        fs.writeFileSync(path.join(o.write, `cas${cas.cas}-gestes.json`), JSON.stringify(exportsOf.gestes, null, 1));
        fs.writeFileSync(path.join(o.write, `cas${cas.cas}-reference.json`), JSON.stringify(exportsOf.reference, null, 1));
      }
      return 0;
    }
    return await bilan({ raw, cases, out: o.out, solver: o.solver, print, replay });
  } catch (err) {
    printError(err instanceof UsageError || err instanceof rejeu.UsageError ? err.message : err?.stack || String(err));
    return err?.exitCode || 1;
  }
}

module.exports = { CAS_15_OCTOBRE, SETTINGS, buildExports, classify, invalidity, instantOf, bilan, parseArgs, main, USAGE };
if (require.main === module) main().then(code => { process.exitCode = code; }, err => { console.error(err); process.exitCode = 1; });
