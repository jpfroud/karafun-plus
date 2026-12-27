'use strict';
// Rapport d'état (lib/report.js) : ce qui ouvre une soirée, ce qui survit à un
// redémarrage, ce qui n'y entre jamais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createReport, eveningsOf, ERROR_CODES } = require('../lib/report');

const at = text => Date.parse(text), MIN = 60000;
const NIGHT = at('2026-12-26T20:00:00Z');
const joined = (t, personId, more = {}) => ({ ev: 'person.joined', t, personId, name: 'Zibeline', ...more });
const journalOf = (events, meta = {}) => ({ id: 'journal-1', meta: { timezone: 'UTC', startedAt: NIGHT - 60 * MIN, ...meta }, events });
const FACTS = { startedAt: NIGHT, version: 'v4.0.0', mode: 'server', karafun: 'connected', persistence: 'ok', playing: true, live: { tables: 2, present: 3, waiting: 1 },
  closingAt: null, options: [{ key: 'gap', value: 2, factory: 3, barDefault: 'Zibeline', secret: 'Zibeline' }], tonight: { auto: true, code: 'Zibeline' },
  tells: { askOptions: true, singerRotation: undefined, rights: { manageQueue: true, username: 'Zibeline' } },
  firstSteps: { done: true, step: 'ready', place: 'here', app: 'karafun', confirmed: ['pause'], base: 'Zibeline' }, alerts: ['guests', 'Zibeline'], secret: 'Zibeline' };

function open(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-suivi-')), file = path.join(dir, 'suivi.json'), log = [], clock = { at: NIGHT };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const make = () => createReport({ file, disk: fs, now: () => clock.at, log: line => log.push(line), ...options });
  return { file, log, clock, make, report: make() };
}

test('soirée : ouverte par une personne ou une chanson, jamais par des tables ni par la table d’essai', () => {
  assert.deepEqual(eveningsOf(journalOf([{ ev: 'table.opened', t: NIGHT, tableId: '1' }])), []);
  const trial = [joined(NIGHT, 'essai', { trial: true }), { ev: 'song.requested', t: NIGHT + 1, personId: 'essai' }, { ev: 'stage.started', t: NIGHT + 2, ids: ['essai'] }];
  assert.deepEqual(eveningsOf(journalOf(trial)), []);
  const [evening] = eveningsOf(journalOf([...trial, joined(NIGHT + MIN, 'a'), joined(NIGHT + 2 * MIN, 'b'), { ev: 'stage.started', t: NIGHT + 5 * MIN, ids: ['a', 'b'] }]));
  assert.deepEqual([evening.startedAt, evening.endedAt, evening.people, evening.sung], [NIGHT + MIN, NIGHT + 5 * MIN, 2, 1], 'un duo compte un passage');
  assert.match(evening.id, /^[0-9a-f]{16}$/);
});

test('« fini pour ce soir » : douze heures après le dernier titre, soirée rangée ou non', t => {
  const { report, clock } = open(t), hours = 12 * 60 * MIN, evening = journalOf([joined(NIGHT, 'a')]), empty = { id: null, events: [] };
  assert.equal(report.endedWithin(empty, hours), false);
  clock.at = NIGHT + hours - MIN;
  assert.equal(report.endedWithin(evening, hours), true);
  report.ended(evening);
  assert.equal(report.endedWithin(empty, hours), true, 'rangée');
  clock.at = NIGHT + hours;
  assert.deepEqual([report.endedWithin(evening, hours), report.endedWithin(empty, hours)], [false, false]);
});

test('soirée finie au matin : null ; une activité ensuite en ouvre une autre', t => {
  const { report, clock } = open(t), first = [joined(NIGHT, 'a')];
  clock.at = NIGHT + 60 * MIN;
  const { id } = report.evening(journalOf(first));
  clock.at = at('2026-12-27T07:59:00Z');
  assert.equal(report.evening(journalOf(first))?.id, id);
  clock.at = at('2026-12-27T14:00:00Z');
  assert.equal(report.evening(journalOf(first)), null);
  clock.at = at('2026-12-27T20:30:00Z');
  const next = report.evening(journalOf([...first, joined(at('2026-12-27T20:00:00Z'), 'b')]));
  assert.deepEqual([next.id === id, next.people, next.startedAt], [false, 1, at('2026-12-27T20:00:00Z')]);
});

test('gardé après un redémarrage, au plus une écriture par minute, dix soirées, sept jours de pannes', t => {
  const { report, make, clock, file } = open(t);
  report.active({ song: true });
  report.watch({ 'karafun-lost': true });
  report.watch({ 'karafun-lost': true });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).errors['karafun-lost'].length, 1, 'une panne qui dure compte une fois');
  report.active();
  report.watch({ 'karafun-lost': false });
  const written = fs.statSync(file).mtimeMs;
  report.watch({ 'karafun-lost': true });
  assert.equal(fs.statSync(file).mtimeMs, written, 'pas deux écritures dans la minute');
  for (let i = 0; i < 12; i++) report.ended({ ...journalOf([joined(NIGHT + i * MIN, `p${i}`)]), id: `j${i}` });
  report.ended({ ...journalOf([joined(NIGHT + 11 * MIN, 'p11')]), id: 'j11' });
  report.failed('inconnue');
  const again = make().build({ ...FACTS, journal: null });
  assert.equal(again.past.length, 10);
  assert.equal(new Set(again.past.map(row => row.id)).size, 10, 'la même soirée ne compte qu’une fois');
  assert.ok(again.past.every((row, i, all) => !i || all[i - 1].startedAt > row.startedAt), 'la plus récente d’abord');
  assert.deepEqual(again.errors, [{ code: 'karafun-lost', at: new Date(NIGHT).toISOString(), count: 2 }]);
  assert.deepEqual([again.evening, again.activity.lastSongAt], [null, new Date(NIGHT).toISOString()]);
  clock.at += 8 * 24 * 60 * MIN;
  assert.deepEqual(make().build({ ...FACTS, journal: null }).errors, []);
});

test('fichier abîmé ou disque plein : dit une fois, sans gêner', t => {
  const { file, log, make } = open(t);
  fs.writeFileSync(file, '{');
  assert.equal(make().build({ ...FACTS, journal: null }).activity.lastAt, null);
  assert.match(log[0], /^Suivi illisible/);
  const full = open(t, { disk: { ...fs, openSync() { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); }, writeFileSync() { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); } } });
  full.report.active();
  full.report.flush(); full.report.flush();
  assert.deepEqual(full.log.filter(line => line.startsWith('Suivi non enregistré')).length, 1);
  const demo = open(t, { persistent: false });
  demo.report.active(); demo.report.flush();
  assert.equal(fs.existsSync(demo.file), false, 'démonstration : rien sur le disque');
});

test('rapport : un fait de trop n’entre pas, une valeur n’est jamais un texte, l’inconnu vaut null', t => {
  const { report } = open(t), seen = report.build({ ...FACTS, journal: journalOf([joined(NIGHT, 'a')]) });
  assert.ok(!JSON.stringify(seen).includes('Zibeline'));
  assert.deepEqual(seen.options, [{ key: 'gap', value: 2, factory: 3, barDefault: null }]);
  assert.deepEqual([seen.karafunTells.singerRotation, seen.karafunTells.rights.viewQueue, seen.karafunTells.rights.manageQueue], [null, null, true]);
  assert.deepEqual([seen.tonight, seen.alerts], [{ auto: true, autoPlay: false, duoOnly: false }, ['guests']]);
  assert.deepEqual([seen.evening.tables, seen.evening.present, seen.evening.waiting, seen.evening.sung], [2, 3, 1, 0]);
  assert.equal(report.build({ ...FACTS, tells: null, playing: null, journal: null }).karafunTells, null);
  assert.equal(ERROR_CODES.length, 6);
});
