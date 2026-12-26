'use strict';
// Premiers passages d'une soirée : l'ordre d'ajout, une reprise et une place cédée.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');
const { TableAccess } = require('../table-access');
const { snapshotNight, restoreNight } = require('../night-state');

const song = n => ({ songId: n, title: `Titre ${n}`, artist: 'Essai' });
// Ordre d'ajout du constat : une personne en solo, puis les tables A (4),
// B (3) et C (3) mêlées, et une autre personne en solo à la fin.
const ARRIVALS = [['Comptoir', 'S1'], ['A', 'A1'], ['B', 'B1'], ['A', 'A2'], ['C', 'C1'], ['A', 'A3'],
  ['B', 'B2'], ['A', 'A4'], ['C', 'C2'], ['B', 'B3'], ['C', 'C3'], ['Comptoir', 'S2']];
const HEADCOUNT = { A: 4, B: 3, C: 3 };
const NAMES = ARRIVALS.map(([, name]) => name);
const settings = () => ({ auto: true, autoPlay: false, baseUrl: 'https://chant.example.test',
  pushDelaySec: 45, playDelaySec: 8 });

function evening(options = {}) {
  const s = new Scheduler(options);
  const people = ARRIVALS.map(([tableId, name]) => s.join({ tableId, name, headcount: HEADCOUNT[tableId] }));
  return { s, people };
}
const order = s => s.readyView().map(item => item.name);
const sing = s => { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); return sel.names.join(' & '); };
const playAll = s => {
  const sung = [];
  for (let guard = 0; guard < 50 && s.select(); guard++) sung.push(sing(s));
  return sung;
};
// Horloge réglée par le test : chaque ajout a lieu une seconde après le
// précédent ; `back(sec)` la fait reculer (synchronisation de l'heure du PC).
function withClock(run) {
  const realNow = Date.now;
  let clock = Date.UTC(2026, 9, 25, 20, 0, 0);
  Date.now = () => clock;
  try { return run(() => { clock += 1000; }, sec => { clock -= sec * 1000; }); } finally { Date.now = realNow; }
}

test('premiers passages : un duo entre deux tables fait passer les deux tables dans le cycle', () => {
  withClock(tick => {
    const s = new Scheduler();
    s.setHeadcount('A', 2); s.setHeadcount('B', 2); s.setHeadcount('C', 1);
    const [a1, a2] = ['A1', 'A2'].map(name => s.join({ tableId: 'A', name }));
    const [b1, b2] = ['B1', 'B2'].map(name => s.join({ tableId: 'B', name }));
    const c1 = s.join({ tableId: 'C', name: 'C1' });
    tick(); const duo = s.inviteDuet(a1, b1.id, song(1));
    s.answerDuet(b1, true, duo.entryId);
    for (const [k, p] of [b2, c1, a2].entries()) { tick(); s.chooseSong(p, song(k + 2)); }
    // B1 monte sur scène avec A1 : la table B est passée dans ce cycle, C1
    // passe avant B2, ajouté plus tôt ; le cycle suivant reprend l'ordre d'ajout.
    assert.deepEqual(order(s), ['A1 & B1', 'C1', 'B2', 'A2']);
    assert.deepEqual(playAll(s), ['A1 & B1', 'C1', 'B2', 'A2']);
  });
});

test('reprise après redémarrage : un ajout part après les heures sauvegardées, même si l’horloge a reculé', () => {
  withClock(tick => {
    const { s, people } = evening();
    const access = new TableAccess();
    for (const id of s.tables.keys()) access.issue(id);
    people.slice(0, 3).forEach((p, k) => { tick(); s.chooseSong(p, song(k + 1)); });
    const saved = JSON.parse(JSON.stringify(snapshotNight({ scheduler: s, access, settings: settings() })));
    const realNow = Date.now;
    const back = new Scheduler();
    restoreNight(saved, { scheduler: back, access: new TableAccess(), settings: settings() });
    Date.now = () => Date.UTC(2026, 9, 25, 19, 0, 0); // une heure plus tôt
    try {
      const next = [...back.people.values()].find(p => p.name === NAMES[3]);
      back.chooseSong(next, song(4));
    } finally { Date.now = realNow; }
    assert.deepEqual(order(back), NAMES.slice(0, 4));
  });
});

test('céder sa place : deux premiers passages d’une même table suivent l’ordre affiché', () => {
  const s = new Scheduler();
  s.setHeadcount('A', 2);
  const [a1, a2] = ['A1', 'A2'].map(name => s.join({ tableId: 'A', name }));
  const b1 = s.join({ tableId: 'B', name: 'B1', headcount: 1 });
  for (const [k, p] of [a1, a2, b1].entries()) s.chooseSong(p, song(k + 1));
  assert.deepEqual(order(s), ['A1', 'B1', 'A2']);
  assert.throws(() => s.giveSpot(a2, a1.id), /A1 est déjà devant toi/);
  s.giveSpot(a1, a2.id);
  assert.deepEqual(order(s), ['A2', 'B1', 'A1'], 'A2 prend la place de A1');
  assert.throws(() => s.giveSpot(a1, a2.id), /A2 est déjà devant toi/);
});
