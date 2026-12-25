'use strict';
// Déplacer, regrouper, scinder des tables (plan du 8 novembre, lot C, C1 et
// C6) : moveToTable est atomique, ses refus ont un code stable et ne changent
// rien, l'historique des groupes suit les règles de _regroupState, chaque
// reçu est réécrit une seule fois, et deux gardes rangent chaque champ de
// l'ordonnanceur et chaque clé de reçu.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
// Essais écrits pour les modes par tours (test/rotation-classique.js) : `classicTest`.
const classicTest = require('./rotation-classique').classicTests(test);
const { Scheduler } = require('../scheduler');
const { REGROUPED_FIELDS, REGROUPED_RECEIPT_KEYS } = require('../lib/scheduler/passages');

const ROOT = path.join(__dirname, '..');
let songId = 1;
const song = (title = `Titre ${songId}`) => ({ songId: songId++, title, artist: 'Artiste' });

// Horloge figée : deux soirées comparées voient les mêmes heures.
function withClock(fn) {
  const real = Date.now;
  let clock = 1_700_000_000_000;
  Date.now = () => clock;
  try { return fn(ms => { clock += ms; }); } finally { Date.now = real; }
}

function night(opts = {}) {
  const s = new Scheduler(opts);
  const events = [];
  s.onEvent = (type, fields) => events.push([type, fields]);
  return { s, events };
}

// Passage complet : choisi, envoyé à KaraFun, puis la personne reprend un titre.
function sing(s, tick = () => {}, { again = true } = {}) {
  const sel = s.select();
  assert.ok(sel, 'un passage prêt');
  s.commit(sel);
  tick(240_000);
  const owner = s.people.get(sel.ids[0]);
  if (again && owner && !owner.withdrawnAt) s.chooseSong(owner, song());
  return sel;
}

const names = (s, sel) => sel.ids.map(pid => s.people.get(pid)?.name).join(' & ');

const history = s => ({
  lastGroup: s.lastGroup, roundGroups: [...s.roundGroups], firstCycle: [...s.firstCycle],
  recentGroups: s.recentGroups, tableServeCounts: [...s.tableServeCounts],
  groupDepartures: [...s.groupDepartures], departureSerial: s.departureSerial,
});

const snapshot = s => JSON.stringify({ people: [...s.people.values()], tables: [...s.tables.values()], Q: s.Q,
  ...history(s), log: s.log, version: s.version, stageHistory: s.stageHistory });

test('C1 : état personnel gardé, effectif de la cible relevé au nombre de fiches, journal et messages', () => {
  const { s, events } = night();
  const lea = s.join({ tableId: '4', name: 'Léa', headcount: 2 });
  const max = s.join({ tableId: '4', name: 'Max' });
  const zoe = s.join({ tableId: '5', name: 'Zoé', headcount: 1 });
  s.setPersonBonus(lea.id, 2);
  s.chooseSong(lea, song('Toxic'));
  s.chooseSong(lea, song('Halo'), 'append');
  s.chooseSong(zoe, song());
  sing(s);
  const kept = p => JSON.stringify({ songs: s.songsOf(p).map(x => x.entryId), sung: p.sung, bonus: p.bonus,
    roundUse: s.roundUse.get(p.id), roundApps: s.roundApps.get(p.id), round: s.roundPeople.has(p.id), q: s.Q.indexOf(p.id) });
  const before = [kept(lea), kept(max)];
  const done = s.moveToTable([lea.id, max.id], '5', { from: '4' });
  assert.deepEqual([kept(lea), kept(max)], before);
  assert.deepEqual([lea.tableId, max.tableId, lea.group, max.group], ['5', '5', '5', '5']);
  assert.equal(s.tables.get('5').headcount, 3, 'relevé au nombre de fiches de la cible');
  assert.equal(s.tables.get('4').headcount, 2, 'source inchangée');
  assert.ok(s.tables.has('4'), 'la source vidée reste ouverte');
  assert.deepEqual(lea.movedFrom, { tableId: '4', instance: s.tables.get('4').instance, at: lea.movedFrom.at });
  assert.deepEqual(done, { moved: [{ id: lea.id, name: 'Léa' }, { id: max.id, name: 'Max' }], followers: [], renamed: [],
    target: { id: '5', name: 'Table 5', individual: false, created: false }, source: { id: '4', name: 'Table 4', emptied: true } });
  assert.deepEqual(events.filter(([type]) => type === 'person.moved').map(([, f]) => f),
    [{ personId: lea.id, tableIds: ['4', '5'], by: 'staff' }, { personId: max.id, tableIds: ['4', '5'], by: 'staff' }]);
  for (const p of [lea, max]) {
    assert.deepEqual(p.inbox.filter(n => n.kind === 'tableMoved').map(n => n.params), [{ table: 'Table 5', individual: false }]);
  }
  assert.match(s.log.at(-1).msg, /^Le bar a déplacé Léa et Max de Table 4 à Table 5$/);
});

test('C1 : refus, code et texte exacts, rien ne change, aucune table créée ni person.moved', () => {
  const { s, events } = night();
  const lea = s.join({ tableId: '4', name: 'Léa', headcount: 4 });
  const tom = s.join({ tableId: '4', name: 'Tom' });
  s.leave(tom, 'staff');
  const zoe = s.join({ tableId: '5', name: 'Zoé', headcount: 2 });
  s.join({ tableId: 'Comptoir', name: 'Léa' }); // soliste du même prénom
  const sam = s.join({ tableId: 'Comptoir', name: 'Sam' });
  const unnamed = s.join({ tableId: 'Comptoir', name: 'Solo 3', nameRequired: true });
  s.table('comptoir-2');
  const cases = [
    [[[], '5', { from: '4' }], 'BAD_REQUEST', 'Requête invalide (personIds) : recharge la page du bar, puis refais le geste.'],
    [[[lea.id, lea.id], '5', { from: '4' }], 'BAD_REQUEST', 'Requête invalide (personIds) : recharge la page du bar, puis refais le geste.'],
    [[[42], '5', { from: '4' }], 'BAD_REQUEST', 'Requête invalide (personIds) : recharge la page du bar, puis refais le geste.'],
    [[[lea.id], '4', { from: '4' }], 'BAD_REQUEST', 'Requête invalide (to) : recharge la page du bar, puis refais le geste.'],
    [[[sam.id], 'comptoir-2', { from: 'Comptoir' }], 'BAD_REQUEST', 'Requête invalide (to) : recharge la page du bar, puis refais le geste.'],
    [[[lea.id], '5', { from: '4', newTable: true }], 'BAD_REQUEST', 'Requête invalide (to) : recharge la page du bar, puis refais le geste.'],
    [[['0123456789ab'], '5', { from: '4' }], 'MOVE_STALE', 'Une personne cochée n\'est plus inscrite : rien n\'a été déplacé.'],
    [[[lea.id, tom.id], '5', { from: '4' }], 'MOVE_STALE', 'Tom est partie : rien n\'a été déplacé.'],
    [[[lea.id, zoe.id], '6', { from: '4' }], 'MOVE_STALE', 'Zoé est maintenant à Table 5 : rien n\'a été déplacé.'],
    [[[sam.id], '5', { from: '4' }], 'MOVE_STALE', 'Sam est maintenant en solo : rien n\'a été déplacé.'],
    [[[unnamed.id], '5', { from: 'Comptoir' }], 'MOVE_NO_NAME', 'Solo 3 n\'a pas encore de prénom : rien n\'a été déplacé.'],
    [[[lea.id], '9', { from: '4' }], 'MOVE_TARGET_GONE', 'Table 9 n\'existe plus : rien n\'a été déplacé. Choisis une autre table.'],
    [[[lea.id], 'Comptoir', { from: '4' }], 'NAME_TAKEN', 'Léa est déjà inscrite en solo : l\'une des deux change de prénom avant le regroupement.'],
  ];
  const check = ([args, code, message]) => {
    const before = snapshot(s), tables = s.tables.size, count = events.length;
    assert.deepEqual(s.moveRefusal(...args), { code, message }, message);
    assert.throws(() => s.moveToTable(...args), error => error.code === code && error.message === message &&
      error.status === (code === 'BAD_REQUEST' ? 400 : 409));
    assert.equal(snapshot(s), before, `${code} : rien ne change`);
    assert.equal(s.tables.size, tables);
    assert.deepEqual(events.slice(count), [], `${code} : rien au journal`);
  };
  cases.forEach(check);
  assert.ok(!s.tables.has('9'), 'cible inconnue jamais créée');
  // 60 tables, « En solo » compris : « Nouvelle table » refusée.
  for (let n = 10; s.tables.size < Scheduler.TABLE_LIMIT; n++) s.table(String(n));
  check([[[lea.id], null, { from: '4', newTable: true }], 'TABLE_LIMIT',
    'La limite de 60 tables est atteinte : marque partie une table qui n\'est plus là (« Détails » → « Table partie »), puis réessaie.']);
  // Le même déplacement vers une table qui existe passe encore.
  s.moveToTable([lea.id], '5', { from: '4' });
  assert.equal(lea.tableId, '5');
});

test('C1 : nextTableId saute un numéro dont le nom « Table N » est pris par une table renommée', () => {
  const { s } = night();
  for (const id of ['1', 'Terrasse']) s.table(id);
  s.renameTable('Terrasse', 'Table 2');
  assert.equal(s.nextTableId(), '3', '« Nouvelle table » ne double pas le nom « Table 2 »');
});

test('C1 : nextTableId rend le plus petit numéro libre, jamais celui d’une table qui existe', () => {
  const { s } = night();
  for (const id of ['1', '2', '4', 'Comptoir', 'Zinc']) s.table(id);
  assert.equal(s.nextTableId(), '3');
  s.table('3');
  assert.equal(s.nextTableId(), '5');
  s.tableLeft('2');
  assert.equal(s.nextTableId(), '2', 'le numéro d’une table partie redevient libre');
  const lea = s.join({ tableId: '4', name: 'Léa', headcount: 2 });
  const done = s.moveToTable([lea.id], null, { from: '4', newTable: true });
  assert.equal(done.target.id, '2');
  assert.deepEqual([done.target.created, s.tables.get('2').headcount], [true, 1]);
});

test('C1 : exception dans _regroupState au dernier reçu : état, reçus, tables et journal inchangés', () => withClock(tick => {
  const { s, events } = night();
  const lea = s.join({ tableId: '4', name: 'Léa', headcount: 2 });
  const max = s.join({ tableId: '4', name: 'Max' });
  const zoe = s.join({ tableId: '5', name: 'Zoé', headcount: 1 });
  for (const p of [lea, max, zoe]) { s.chooseSong(p, song()); tick(1000); }
  const first = sing(s, tick), second = sing(s, tick);
  const before = snapshot(s), receipts = JSON.stringify([first, second]), count = events.length;
  const original = s._regroupState;
  s._regroupState = function (state, steps) {
    if (state === second.turnCredit.after) throw new Error('panne simulée');
    return original.call(this, state, steps);
  };
  assert.throws(() => s.moveToTable([max.id], null, { from: '4', newTable: true, receipts: [first, second] }), /panne simulée/);
  assert.equal(snapshot(s), before);
  assert.equal(JSON.stringify([first, second]), receipts);
  assert.deepEqual(events.slice(count), []);
  assert.ok(!s.tables.has('1'), 'aucune table créée');
}));

test('_regroupState : forget, rename, copy et close, structure par structure, sans doublon et dans l’ordre', () => {
  const { s } = night();
  const state = { lastGroup: ['A', 'C'], roundGroups: ['C', 'A', 'B'], firstCycle: ['A', 'C'],
    recentGroups: [['A'], ['B', 'A'], ['C'], ['N']], tableServeCounts: [['A', 2], ['B', 1], ['C', 1], ['N', 5]],
    groupDepartures: [['N', 1]], departureSerial: 3 };
  const frozen = JSON.stringify(state);
  assert.deepEqual(s._regroupState(state, [{ op: 'forget', group: 'N' }]), { ...state,
    recentGroups: [['A'], ['B', 'A'], ['C']], tableServeCounts: [['A', 2], ['B', 1], ['C', 1]], groupDepartures: [] });
  assert.deepEqual(s._regroupState(state, [{ op: 'rename', from: 'A', to: 'B' }]), {
    lastGroup: ['B', 'C'], roundGroups: ['C', 'B'], firstCycle: ['B', 'C'],
    recentGroups: [['B'], ['B'], ['C'], ['N']], tableServeCounts: [['B', 3], ['C', 1], ['N', 5]],
    groupDepartures: [['N', 1], ['A', 4]], departureSerial: 4 });
  assert.deepEqual(s._regroupState(state, [{ op: 'forget', group: 'N' }, { op: 'copy', from: 'A', to: 'N' }]), {
    lastGroup: ['A', 'N', 'C'], roundGroups: ['C', 'A', 'N', 'B'], firstCycle: ['A', 'N', 'C'],
    recentGroups: [['A', 'N'], ['B', 'A', 'N'], ['C']], tableServeCounts: [['A', 2], ['N', 2], ['B', 1], ['C', 1]],
    groupDepartures: [], departureSerial: 3 });
  assert.deepEqual(s._regroupState(state, [{ op: 'close', group: 'A' }]), { ...state,
    roundGroups: ['C', 'B'], firstCycle: ['C'], groupDepartures: [['N', 1], ['A', 4]], departureSerial: 4 });
  assert.equal(JSON.stringify(state), frozen, 'pure');
  // Un état de reçu (_turnCreditState) n'a ni groupDepartures ni departureSerial : rien n'est ajouté.
  const receipt = { lastGroup: ['N'], roundGroups: ['N'], recentGroups: [['N']], departures: 2 };
  assert.deepEqual(s._regroupState(receipt, [{ op: 'forget', group: 'N' }, { op: 'close', group: 'A' }]),
    { lastGroup: null, roundGroups: [], recentGroups: [], departures: 2 });
});

classicTest('C1 : « Chacun son tour » après une scission (source déjà passée, qui vient de chanter, pas encore passée)', () => {
  const run = (warmup, split, reference = false) => withClock(tick => {
    const { s } = night();
    const lea = s.join({ tableId: '1', name: 'Léa', headcount: 2 }); tick(1000);
    const max = reference ? s.join({ tableId: '7', name: 'Max', headcount: 1 }) : s.join({ tableId: '1', name: 'Max' }); tick(1000);
    const zoe = s.join({ tableId: '2', name: 'Zoé', headcount: 1 }); tick(1000);
    const tom = s.join({ tableId: '3', name: 'Tom', headcount: 1 }); tick(1000);
    for (const p of [lea, max, zoe, tom]) { s.chooseSong(p, song()); tick(1000); }
    const picks = [];
    for (let k = 0; k < warmup; k++) picks.push(names(s, sing(s, tick)));
    if (split) {
      s.moveToTable([max.id], null, { from: '1', newTable: true });
      assert.equal(max.tableId, '4');
    }
    picks.push('|');
    for (let k = 0; k < 3; k++) picks.push(names(s, sing(s, tick)));
    return { picks, s, max };
  });
  // Source déjà passée dans le cycle : la nouvelle table ne passe pas avant
  // les tables qui attendent encore leur premier passage.
  const passed = run(1, true);
  assert.deepEqual(passed.picks, ['Léa', '|', 'Zoé', 'Tom', 'Max']);
  assert.deepEqual(passed.picks, run(1, false).picks);
  // Source qui vient de chanter : la nouvelle table ne passe pas juste après.
  const sang = run(5, true);
  assert.deepEqual(sang.picks.slice(5), ['|', 'Zoé', 'Tom', 'Max']);
  assert.deepEqual(sang.picks, run(5, false).picks);
  // Source pas encore passée : chacune a son premier passage, comme des
  // tables séparées dès le début, et le même historique.
  const fresh = run(0, true), apart = run(0, false, true);
  assert.deepEqual(fresh.picks, apart.picks);
  const rename = h => JSON.parse(JSON.stringify(h).replaceAll('"7"', '"4"'));
  assert.deepEqual(history(fresh.s), rename(history(apart.s)));
});

test('C1 : déplacement avant le premier passage, puis les mêmes passages : historique de la soirée assise ensemble', () => {
  const run = merge => withClock(tick => {
    const { s } = night();
    const lea = s.join({ tableId: merge ? '1' : '2', name: 'Léa', headcount: merge ? 2 : 3 }); tick(1000);
    const max = s.join({ tableId: '2', name: 'Max', headcount: 2 }); tick(1000);
    const sam = s.join({ tableId: merge ? 'Comptoir' : '2', name: 'Sam' }); tick(1000);
    const zoe = s.join({ tableId: '3', name: 'Zoé', headcount: 1 }); tick(1000);
    for (const p of [lea, max, sam, zoe]) { s.chooseSong(p, song()); tick(1000); }
    if (merge) {
      s.moveToTable([lea.id], '2', { from: '1' });
      s.moveToTable([sam.id], '2', { from: 'Comptoir' });
    }
    const picks = [];
    for (let k = 0; k < 6; k++) picks.push(names(s, sing(s, tick)));
    return { picks, h: history(s) };
  });
  const moved = run(true), together = run(false);
  assert.deepEqual(moved.picks, together.picks);
  const strip = ({ groupDepartures, departureSerial, ...rest }) => rest;
  assert.deepEqual(strip(moved.h), strip(together.h), 'sauf le départ noté des sources vidées');
  assert.ok(moved.h.groupDepartures.some(([group]) => group === '1'));
});

test('C1 : vers « En solo », une copie par place puis close ; vers une table « En solo » vidée', () => withClock(tick => {
  const { s } = night();
  const lea = s.join({ tableId: '4', name: 'Léa', headcount: 3 });
  const max = s.join({ tableId: '4', name: 'Max' });
  const tom = s.join({ tableId: '4', name: 'Tom' });
  s.join({ tableId: 'Comptoir', name: 'Sam' });
  for (const p of [lea, max]) { s.chooseSong(p, song()); tick(1000); }
  sing(s, tick);
  s.leave(tom, 'staff');
  const before = history(s);
  assert.deepEqual(before.lastGroup, ['4']);
  s.moveToTable([lea.id, max.id], 'Comptoir', { from: '4' });
  assert.deepEqual([lea.group, max.group, tom.group], [`Comptoir#${lea.id}`, `Comptoir#${max.id}`, `Comptoir#${tom.id}`]);
  assert.equal(tom.tableId, 'Comptoir', 'la personne partie suit');
  assert.ok(tom.withdrawnAt, 'sans changer de statut');
  assert.deepEqual(s.lastGroup, ['4', `Comptoir#${lea.id}`, `Comptoir#${max.id}`, `Comptoir#${tom.id}`]);
  assert.ok(!s.roundGroups.has('4') && !s.firstCycle.has('4'), 'source close');
  // Chaque place est là où la source était : dans le tour, pas dans le cycle
  // des premiers passages (fermé faute d'autre table qui attende).
  assert.deepEqual(before.roundGroups, ['4']);
  assert.deepEqual(before.firstCycle, []);
  assert.deepEqual([...s.roundGroups], [lea, max, tom].map(p => `Comptoir#${p.id}`));
  assert.deepEqual([...s.firstCycle], []);
  assert.deepEqual([...s.tableServeCounts], [['4', 1], ...[lea, max, tom].map(p => [`Comptoir#${p.id}`, 1])]);
  assert.ok(s.groupDepartures.has('4'));
  assert.equal(s.tables.get('Comptoir').headcount, null);
}));

test('C1 : « Nouvelle table » au numéro d’une table partie : traces oubliées, titre suivi sans groupe, instance neuve', () => withClock(tick => {
  const { s } = night();
  const lea = s.join({ tableId: '1', name: 'Léa', headcount: 2 });
  const tom = s.join({ tableId: '1', name: 'Tom' });
  const zoe = s.join({ tableId: '2', name: 'Zoé', headcount: 3 });
  const max = s.join({ tableId: '2', name: 'Max' });
  for (const p of [lea, zoe]) { s.chooseSong(p, song()); tick(1000); }
  const sent = sing(s, tick, { again: false });
  assert.deepEqual(sent.groups, ['1']);
  const oldInstance = s.tables.get('1').instance;
  s.moveToTable([tom.id], '2', { from: '1' }); // scission : Tom garde le souvenir de l'ancienne Table 1
  assert.equal(tom.movedFrom.instance, oldInstance);
  s.tableLeft('1');
  assert.ok(s.groupDepartures.has('1'));
  s.moveToTable([max.id], null, { from: '2', newTable: true, receipts: [sent] });
  const table = s.tables.get('1');
  assert.notEqual(table.instance, oldInstance, 'instance neuve');
  assert.equal(tom.movedFrom.instance, oldInstance);
  assert.ok(!s.groupDepartures.has('1'), 'départ noté oublié');
  assert.deepEqual([sent.group, sent.groups], [null, []], 'le titre de l’ancienne table ne compte plus pour aucun groupe');
  assert.ok(!JSON.stringify(sent.turnCredit).includes('"1"'));
  assert.ok(!JSON.stringify(history(s).recentGroups).includes('"1"'));
  assert.ok(!s.roundGroups.has('1') && !s.firstCycle.has('1') && !s.tableServeCounts.has('1'));
}));

test('C1 : personnes parties, prénom en double « Léa 2 », numberedName et bonus de table', () => {
  const { s, events } = night();
  const lea = s.join({ tableId: '4', name: 'Léa', headcount: 3 });
  const max = s.join({ tableId: '4', name: 'Max' });
  const tom = s.join({ tableId: '4', name: 'Tom' });
  s.leave(tom, 'staff');
  const oldLea = s.join({ tableId: '5', name: 'léa', headcount: 2 });
  s.leave(oldLea, 'self');
  s.join({ tableId: '5', name: 'Zoé' });
  // Scission : la personne partie reste à la source.
  s.moveToTable([max.id], '5', { from: '4' });
  assert.deepEqual([tom.tableId, max.tableId], ['4', '5']);
  const count = events.length;
  s.moveToTable([lea.id], '5', { from: '4' });
  assert.deepEqual([lea.name, oldLea.name], ['Léa', 'léa 2'], 'la personne partie prend un numéro libre');
  assert.equal(tom.tableId, '5', 'fusion : la personne partie suit');
  assert.deepEqual(events.slice(count).filter(([type]) => /^person\./.test(type)).map(([type, f]) => [type, f.personId]),
    [['person.renamed', oldLea.id], ['person.moved', lea.id], ['person.moved', tom.id]]);
  assert.ok(!tom.inbox?.some(n => n.kind === 'tableMoved'), 'pas de message à une personne partie');
  assert.equal(s.tables.get('5').headcount, 5, 'cinq fiches, parties comprises');
  // numberedName : NAME_MAX au plus, un émoji gardé entier ou retiré entier.
  const family = '👨‍👩‍👧';
  const long = `Jean-Baptiste Le${family}`;
  assert.equal(long.length, Scheduler.NAME_MAX);
  assert.equal(Scheduler.numberedName(long, new Set()), 'Jean-Baptiste Le 2');
  assert.equal(Scheduler.numberedName(`Léa ${family}`, new Set()), `Léa ${family} 2`);
  assert.equal(Scheduler.numberedName('Léa', new Set(['léa 2'])), 'Léa 3');
  // Bonus : celui de la table cible, le bonus personnel suit.
  const b = night().s;
  const p = b.join({ tableId: '4', name: 'Ana', headcount: 1 });
  b.join({ tableId: '5', name: 'Bob', headcount: 1 });
  b.setTableBonus('4', 1); b.setTableBonus('5', -1); b.setPersonBonus(p.id, 2);
  assert.equal(b.personWeight(p.id), 1.5 * 1.25);
  b.moveToTable([p.id], '5', { from: '4' });
  assert.equal(b.personWeight(p.id), 1.5 * 0.8);
});

test('C1 : reçus réécrits : fusion puis titre rendu, scission puis titre rendu, titre d’une table tierce', () => {
  // Fusion, puis un titre de la table fusionnée, envoyé avant elle, retiré
  // de KaraFun sans être chanté : la comparaison reste vraie, et l'historique
  // égale celui de la soirée où les deux tables sont assises ensemble.
  const merged = (together) => withClock(tick => {
    const { s } = night();
    const lea = s.join({ tableId: together ? '5' : '4', name: 'Léa', headcount: 2 }); tick(1000);
    const zoe = s.join({ tableId: '5', name: 'Zoé', headcount: 2 }); tick(1000);
    const tom = s.join({ tableId: '6', name: 'Tom', headcount: 1 }); tick(1000);
    for (const p of [lea, zoe, tom]) { s.chooseSong(p, song()); tick(1000); }
    const first = sing(s, tick), second = sing(s, tick);
    if (!together) s.moveToTable([lea.id], '5', { from: '4', receipts: [first, second] });
    const current = s._turnCreditState(second);
    const same = ['lastGroup', 'roundGroups', 'firstCycle', 'recentGroups', 'tableServeCounts']
      .every(key => JSON.stringify(current[key]) === JSON.stringify(second.turnCredit.after[key]));
    assert.ok(s.rollbackUnplayed(second));
    return { s, same, h: history(s) };
  });
  const moved = merged(false), together = merged(true);
  assert.ok(moved.same, 'comparaison vraie après la fusion');
  for (const key of ['lastGroup', 'firstCycle', 'recentGroups']) assert.deepEqual(moved.h[key], together.h[key], key);

  // Scission, puis un titre de la source rendu : le tour revient à la
  // source, et la nouvelle table avec elle.
  withClock(tick => {
    const { s } = night();
    const lea = s.join({ tableId: '4', name: 'Léa', headcount: 2 }); tick(1000);
    const max = s.join({ tableId: '4', name: 'Max' }); tick(1000);
    const zoe = s.join({ tableId: '6', name: 'Zoé', headcount: 1 }); tick(1000);
    for (const p of [lea, max, zoe]) { s.chooseSong(p, song()); tick(1000); }
    const sent = sing(s, tick);
    assert.deepEqual(names(s, sent), 'Léa');
    s.moveToTable([max.id], null, { from: '4', newTable: true, receipts: [sent] });
    assert.deepEqual([sent.group, sent.groups], ['4', ['4', '1']]);
    assert.ok(s.firstCycle.has('1') && s.roundGroups.has('1'));
    assert.ok(s.rollbackUnplayed(sent));
    assert.ok(!s.firstCycle.has('4') && !s.firstCycle.has('1'), 'cycle rendu à la source et à la nouvelle table');
    assert.ok(!s.roundGroups.has('4') && !s.roundGroups.has('1'));
    assert.equal(s.lastGroup, null);
  });

  // Titre d'une table tierce : ses groupes ne changent pas, ses états suivent.
  withClock(tick => {
    const { s } = night();
    const lea = s.join({ tableId: '4', name: 'Léa', headcount: 1 }); tick(1000);
    const zoe = s.join({ tableId: '6', name: 'Zoé', headcount: 1 }); tick(1000);
    s.join({ tableId: '5', name: 'Bob', headcount: 1 }); tick(1000);
    for (const p of [lea, zoe]) { s.chooseSong(p, song()); tick(1000); }
    const own = sing(s, tick), other = sing(s, tick);
    assert.deepEqual([names(s, own), names(s, other)], ['Léa', 'Zoé']);
    s.moveToTable([lea.id], '5', { from: '4', receipts: [own, other] });
    assert.deepEqual([other.group, other.groups], ['6', ['6']]);
    assert.deepEqual(other.turnCredit.after.lastGroup, ['6']);
    assert.deepEqual(other.turnCredit.before.lastGroup, ['5']);
    assert.ok(s.rollbackUnplayed(other));
    assert.deepEqual(s.lastGroup, ['5']);
  });
});

test('C1 : duo entre deux tables fusionnées compté deux fois dans tableServeCounts ; fiche staffDuo réécrite une seule fois', () => withClock(tick => {
  const { s } = night();
  const lea = s.join({ tableId: '4', name: 'Léa', headcount: 1 }); tick(1000);
  const zoe = s.join({ tableId: '5', name: 'Zoé', headcount: 1 }); tick(1000);
  const sel0 = (() => {
    const invite = s.inviteDuet(lea, zoe.id, song('Toxic'));
    s.answerDuet(zoe, true, invite.entryId);
    return sing(s, tick, { again: false });
  })();
  assert.deepEqual(sel0.groups, ['4', '5']);
  s.moveToTable([lea.id], '5', { from: '4', receipts: [sel0] });
  assert.deepEqual([...s.tableServeCounts], [['5', 2]]);
  assert.deepEqual(sel0.groups, ['5']);
  assert.deepEqual(s.lastGroup, ['5']);

  // staffDuo : le duo noté au bar est rangé sur le titre suivi et dans
  // stageHistory (le même objet). Vers une nouvelle table qui vide la
  // source (forget puis rename), appliquer deux fois effacerait l'historique.
  const { s: t } = night();
  const ana = t.join({ tableId: '4', name: 'Ana', headcount: 2 }); tick(1000);
  const bob = t.join({ tableId: '4', name: 'Bob' }); tick(1000);
  t.chooseSong(ana, song()); tick(1000);
  const sent = sing(t, tick, { again: false });
  t.staffCountPartner(ana.id, bob.id, sent, []);
  t.recordStage(sent);
  assert.equal(t.stageHistory.at(-1).staffDuo, sent.staffDuo, 'le même objet à deux endroits');
  t.moveToTable([ana.id, bob.id], null, { from: '4', newTable: true, receipts: [sent] });
  assert.deepEqual(sent.staffDuo.creditBefore.after.lastGroup, ['1']);
  assert.deepEqual(sent.turnCredit.after.lastGroup, ['1']);
  assert.deepEqual(t.lastGroup, ['1']);
}));

test('C1 : duos : invitation en attente et duo accepté gardés ; scission refusée tant qu’un duo de la source est dans KaraFun', () => withClock(tick => {
  const { s } = night();
  const lea = s.join({ tableId: '4', name: 'Léa', headcount: 3 }); tick(1000);
  const max = s.join({ tableId: '4', name: 'Max' }); tick(1000);
  const tom = s.join({ tableId: '4', name: 'Tom' }); tick(1000);
  const zoe = s.join({ tableId: '5', name: 'Zoé', headcount: 2 }); tick(1000);
  s.inviteDuet(lea, max.id, song('Toxic')); // même table : duo direct
  const duo = sing(s, tick, { again: false });
  assert.equal(duo.kind, 'duo');
  const pending = s.inviteDuet(zoe, lea.id, song('Halo'));
  s.table('Comptoir');
  const text = 'Le duo « Toxic » de Léa et Max est dans KaraFun : refais ce déplacement après lui.';
  for (const [ids, target] of [[[lea.id], '5'], [[tom.id], null], [[lea.id, max.id, tom.id], 'Comptoir']]) {
    assert.deepEqual(s.moveRefusal(ids, target, { from: '4', newTable: target === null, receipts: [duo] }),
      { code: 'MOVE_DUO_SENT', message: text }, String(target));
  }
  // Fusion permise, l'invitation en attente reste en attente.
  s.moveToTable([lea.id, max.id, tom.id], '5', { from: '4', receipts: [duo] });
  assert.equal(zoe.song.duet.state, 'pending');
  assert.equal(zoe.song.entryId, pending.entryId);
  // Duo accepté gardé quand les deux se retrouvent dans deux groupes.
  const again = s.inviteDuet(zoe, max.id, song('Hello')); // même groupe depuis la fusion : duo direct
  assert.equal(again.duet.state, 'accepted');
  s.moveToTable([max.id], null, { from: '5', newTable: true });
  assert.equal(s.songsOf(zoe).find(x => x.entryId === again.entryId).duet.state, 'accepted');
}));

// Garde des structures (règle « Gardes des listes ») : chaque champ d'un
// ordonnanceur neuf suit les groupes (REGROUPED_FIELDS) ou n'en porte aucun.
const UNGROUPED_FIELDS = [
  'opts', 'people', 'byToken', 'tables', 'Q', 'roundPeople', 'manualOrder', 'manualOrderActive', 'manualChanges',
  'manualEpoch', 'roundUse', 'roundApps', 'roundOwed', 'unstartedTurn', 'stageEnds', 'duetCooldowns', 'reservedNext',
  'stageHistory', 'playedSongs', 'log', 'slotSamples', 'songGapSamples', '_views', '_version', 'appearanceSerial',
  'solverBridge', 'solverPlan', 'solverRequestedFingerprint', 'solverPendingFingerprint', 'solverPendingRequestId',
  'solverPendingSince', 'solverPendingBudgetMs', 'solverPromise', 'solverLastError', 'solverLastRun', 'solverForced',
  'solverRefine', 'solverRefineTimer', 'solverRefineAt', 'solverRefineStats', 'onEvent', 'duoOnlyRule', 'openCallRule',
  'sendingRule', '_duetSends',
];
// `people` et `tables` : le déplacement change lui-même la table et le
// groupe de chaque personne, jamais par _regroupState ; `stageHistory` : ses
// fiches staffDuo sont des reçus (REGROUPED_RECEIPT_KEYS).

test('Garde : chaque champ de l’ordonnanceur est rangé, avec ou sans groupe', () => {
  for (const field of Object.keys(new Scheduler())) {
    assert.ok(REGROUPED_FIELDS.includes(field) || UNGROUPED_FIELDS.includes(field),
      `Champ de l'ordonnanceur non rangé : ${field}. Ajoute-le à REGROUPED_FIELDS (lib/scheduler/passages.js) s'il suit les groupes, sinon à UNGROUPED_FIELDS (test/table-move.test.js), selon C1, « Historique des groupes ».`);
  }
  for (const field of REGROUPED_FIELDS) assert.ok(!UNGROUPED_FIELDS.includes(field), field);
});

const UNGROUPED_RECEIPT_KEYS = {
  sel: ['ids', 'consumedIds', 'song', 'kind', 'label', 'names', 'at', 'turn', 'departures', 'pickedAt',
    'newPersonRound', 'roundResets', 'newGroupRound', 'owed', 'borrowedIds', 'borrowable', 'presenceConfirmed',
    'presenceRetryOf', 'staffSent', 'deferralUndo', 'deferralReleasedTo', 'staleBack', 'waitedFor', 'dueHeld',
    'placedUndo', 'ownBack'],
  turnCredit: ['rolledBack', 'roundCharged', 'emptied'],
  state: ['appearanceSerial', 'roundPeople', 'roundUse', 'roundApps', 'roundOwed', 'departures', 'duetCooldowns', 'qIndex', 'people'],
  row: ['id', 'sung', 'duetGuestCount', 'lastAppearanceTurn', 'lastSungAt', 'waitingSince', 'confirmedAt', 'over', 'held',
    'readySerial', 'readySince', 'firstAskedAt', 'placeTurn'],
  staffDuo: ['ownerId', 'partnerId', 'at', 'entryId', 'serialBefore', 'before', 'after', 'serialAfter', 'placed', 'kindBefore'],
};

function receiptKeyMessage(object, key, where = '') {
  return `Clé de reçu non rangée : ${object}.${key}. Ajoute-la à REGROUPED_RECEIPT_KEYS (lib/scheduler/passages.js), ou à REGROUPED_FIELDS pour state, si elle porte des groupes, et fais-la réécrire par _movePlan ; sinon à UNGROUPED_RECEIPT_KEYS (test/table-move.test.js), selon C1, « Reçus ».${where ? ` Affectée à ${where}.` : ''}`;
}

const regrouped = object => object === 'state' ? REGROUPED_FIELDS : (REGROUPED_RECEIPT_KEYS[object] || []);
const ranged = (object, key) => regrouped(object).includes(key) || (UNGROUPED_RECEIPT_KEYS[object] || []).includes(key);

test('Garde : chaque clé de reçu est rangée (scénario fixe et affectations du code), puis fusion « Zinc-A » → « Zinc-B »', () => withClock(tick => {
  const { s } = night();
  const a1 = s.join({ tableId: 'Zinc-A', name: 'Ana', headcount: 2 }); tick(1000);
  const a2 = s.join({ tableId: 'Zinc-A', name: 'Abel' }); tick(1000);
  const b1 = s.join({ tableId: 'Zinc-B', name: 'Bea', headcount: 1 }); tick(1000);
  const c1 = s.join({ tableId: 'Zinc-C', name: 'Cyr', headcount: 1 }); tick(1000);
  for (const p of [a1, c1]) { s.chooseSong(p, song()); tick(1000); }
  const invite = s.inviteDuet(b1, a2.id, song('Duo')); tick(1000);
  s.answerDuet(a2, true, invite.entryId);
  const sels = [];
  sels.push(sing(s, tick));                       // un solo
  for (let k = 0; k < 4; k++) sels.push(sing(s, tick)); // duo accepté, fin du cycle, nouveau tour
  s.staffMove(c1.id, 0);                          // priorité du bar à la première place
  sels.push(sing(s, tick));
  const last = sels.at(-1);
  s.staffCountPartner(last.ids[0], a1.id === last.ids[0] ? b1.id : a1.id, last, []);
  const seen = { sel: new Set(), turnCredit: new Set(), state: new Set(), row: new Set(), staffDuo: new Set() };
  for (const sel of sels) {
    Object.keys(sel).forEach(key => seen.sel.add(key));
    if (sel.turnCredit) {
      Object.keys(sel.turnCredit).forEach(key => seen.turnCredit.add(key));
      for (const state of [sel.turnCredit.before, sel.turnCredit.after]) {
        Object.keys(state).forEach(key => seen.state.add(key));
        for (const row of state.people || []) Object.keys(row).forEach(key => seen.row.add(key));
      }
    }
    if (sel.staffDuo) Object.keys(sel.staffDuo).forEach(key => seen.staffDuo.add(key));
  }
  assert.ok(seen.staffDuo.size > 0 && sels.some(sel => sel.kind === 'duo'), 'scénario complet');
  for (const [object, keys] of Object.entries(seen)) {
    for (const key of keys) assert.ok(ranged(object, key), receiptKeyMessage(object, key));
  }
  // Clés affectées à une sélection dans le code (`sel.<clé> =`).
  const files = ['scheduler.js', 'server.js', 'night-state.js', ...fs.readdirSync(path.join(ROOT, 'lib', 'scheduler'))
    .filter(name => name.endsWith('.js')).map(name => path.join('lib', 'scheduler', name))];
  for (const file of files) {
    fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
      for (const match of line.matchAll(/\bsel\.([A-Za-z_]\w*)\s*=(?!=)/g)) {
        assert.ok(ranged('sel', match[1]), receiptKeyMessage('sel', match[1], `${file}:${i + 1}`));
      }
    });
  }
  // Fusion de Zinc-A dans Zinc-B, avec ses titres suivis en reçus : plus
  // aucune chaîne « Zinc-A » dans leur JSON, staffDuo compris.
  const present = s.tableSingers('Zinc-A').filter(p => !p.withdrawnAt).map(p => p.id);
  assert.ok(sels.some(sel => JSON.stringify({ ...sel, label: undefined }).includes('"Zinc-A"')));
  s.moveToTable(present, 'Zinc-B', { from: 'Zinc-A', receipts: sels });
  for (const sel of sels) {
    assert.ok(!JSON.stringify({ ...sel, label: undefined, names: undefined }).includes('"Zinc-A"'), JSON.stringify(sel.ids));
  }
}));

// Garde des reçus tenus par le serveur : chaque objet qui reçoit une clé `sel`
// dans server.js a une forme connue, dont liveReceipts() lit la source.
const RECEIPT_HOLDERS = [/\bpending = \{ sel\b/, /\btracked\.push\(\{ [^}]*\bsel: /, /\bconst sent = \{ [^}]*\bsel: /,
  /\bisOnStage\(\{ [^}]*\bsel: /, /\bjournalTurnSent\(\{ sel: /];

test('Garde : reçus gardés par server.js seulement dans pending et tracked', () => {
  const lines = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').replace(/\r\n/g, '\n').split('\n');
  let found = 0;
  lines.forEach((line, i) => {
    if (!/[{,]\s*sel\s*:|\{\s*sel\s*[,}]/.test(line) || /^\s*\/\//.test(line)) return;
    found++;
    assert.ok(RECEIPT_HOLDERS.some(form => form.test(line)),
      `Reçu gardé hors de pending et de tracked à server.js:${i + 1} : ajoute sa source à liveReceipts() (server.js), que people/move passe à moveToTable (C1, « Reçus »), puis range la forme de cette ligne dans RECEIPT_HOLDERS (test/table-move.test.js).`);
  });
  assert.ok(found >= 6, `${found} lignes relevées`);
});

// Demande du gérant du 30 novembre 2026 : réparer une erreur d'accueil en
// solo. Deux solistes qui sont en fait de la même table se regroupent dans
// une nouvelle table ; une personne mise en solo par erreur rejoint sa table.
test('Solistes : deux solistes regroupés dans une nouvelle table, un soliste ajouté à une table qui existe', () => withClock(tick => {
  const { s, events } = night();
  const lea = s.join({ tableId: 'Comptoir', name: 'Léa' }); tick(1000);
  const max = s.join({ tableId: 'Comptoir', name: 'Max' }); tick(1000);
  const tom = s.join({ tableId: 'Comptoir', name: 'Tom' }); tick(1000);
  const zoe = s.join({ tableId: '2', name: 'Zoé', headcount: 2 }); tick(1000);
  for (const p of [lea, max, tom, zoe]) { s.chooseSong(p, song()); tick(1000); }
  const first = sing(s, tick);
  assert.equal(names(s, first), 'Léa');
  const grouped = s.moveToTable([lea.id, max.id], null, { from: 'Comptoir', newTable: true, receipts: [first] });
  assert.deepEqual([grouped.target.id, grouped.target.created, lea.tableId, max.tableId, lea.group, max.group], ['1', true, '1', '1', '1', '1']);
  assert.equal(s.tables.get('1').headcount, 2, 'effectif : les deux solistes');
  assert.deepEqual(first.groups, ['1'], 'le passage de Léa compte pour sa nouvelle table');
  assert.deepEqual(s.lastGroup, ['1']);
  // Les places « En solo » vidées ne restent que dans leur départ noté (rename).
  const { groupDepartures, ...rotation } = history(s);
  assert.ok(!JSON.stringify(rotation).includes(`Comptoir#${lea.id}`) && !JSON.stringify(rotation).includes(`Comptoir#${max.id}`));
  assert.deepEqual(groupDepartures.map(([group]) => group), [`Comptoir#${lea.id}`, `Comptoir#${max.id}`]);
  assert.deepEqual(events.filter(([type]) => type === 'person.moved').map(([, f]) => f.tableIds), [['Comptoir', '1'], ['Comptoir', '1']]);
  assert.deepEqual(lea.inbox.filter(n => n.kind === 'tableMoved').map(n => n.params), [{ table: 'Table 1', individual: false }]);
  // Une personne mise en solo par erreur rejoint sa table.
  s.moveToTable([tom.id], '2', { from: 'Comptoir' });
  assert.deepEqual([tom.tableId, tom.group, s.tables.get('2').headcount], ['2', '2', 2]);
  assert.ok(s.tables.has('Comptoir'), '« En solo » reste ouvert');
  // Le même prénom qu'une personne présente de la table : refusé, rien ne change.
  const lou = s.join({ tableId: 'Comptoir', name: 'Zoé 2' });
  s.rename(lou, 'zoé');
  assert.throws(() => s.moveToTable([lou.id], '2', { from: 'Comptoir' }), error => error.code === 'NAME_TAKEN' &&
    error.message === 'zoé est déjà inscrite à Table 2 : l\'une des deux change de prénom avant le regroupement.');
}));
