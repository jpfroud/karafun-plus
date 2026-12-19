'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');
// Modes par tours : ce fichier juge leurs règles (test/rotation-classique.js).
require('./rotation-classique').classicRotation();

// Capture du 28/09 : Johnny est seul au troisième titre, puis réapparaît
// déjà au cinquième en duo avec Osark. Yannick et Kenny attendent encore leur
// première apparition physique ; leurs duos ont des partenaires passés au #1.
function screenshotFixture(options) {
  const s = new Scheduler(options);
  const people = {};
  for (const [tableId, count, names] of [
    ['JP', 2, ['Marine', 'JP']],
    ['Leila', 4, ['Leila', 'Dam', 'Yannick', 'Kenny']],
    ['Sebastiano', 1, ['Sebastiano']],
    ['Comptoir', 40, ['Osark', 'Johnny']],
  ]) for (const name of names) {
    people[name] = s.join({ tableId, name, headcount: count });
  }
  let songId = 1;
  const song = () => ({ songId: songId++, title: `Titre ${songId}`, artist: 'Simulation' });
  const duo = (ownerName, guestName) => {
    const owner = people[ownerName], guest = people[guestName];
    const item = s.inviteDuet(owner, guest.id, song());
    if (item.duet.state === 'pending') s.answerDuet(guest, true, item.entryId);
  };
  duo('Marine', 'JP');
  duo('Leila', 'Dam');
  s.chooseSong(people.Johnny, song());
  s.chooseSong(people.Sebastiano, song());
  duo('Osark', 'Johnny');
  duo('Yannick', 'Marine');
  duo('Kenny', 'JP');
  duo('Dam', 'Yannick');
  duo('JP', 'Marine');
  s.Q = ['Marine', 'Leila', 'Johnny', 'Sebastiano', 'Osark',
    'Yannick', 'Kenny', 'Dam', 'JP'].map(name => people[name].id);
  return { s, people };
}

for (const options of [
  { tableRotation: false },
  { tableRotation: true, weightedTables: false },
  { tableRotation: true, weightedTables: true },
]) {
  const mode = options.tableRotation ? options.weightedTables ? 'tables pondérées' : 'tables' : 'personnes';
  test(`capture #5 : les duos sans titre chanté passent d'abord, Johnny attend après son solo (${mode})`, () => {
    const { s, people } = screenshotFixture(options);
    const factualPast = ['Marine', 'Leila', 'Johnny', 'Sebastiano'];
    for (const ownerName of factualPast) {
      // Les quatre premiers titres sont déjà joués dans la capture. Leur
      // historique est un fait, quelle que soit la stratégie future.
      s.reservedNext = { personId: people[ownerName].id, reservedAt: Date.now() };
      const selected = s.select();
      assert.equal(selected.ids[0], people[ownerName].id);
      s.commit(selected);
      s.songEnded(selected.ids);
    }
    // Depuis le 30 novembre 2026, un duo où l'on est invité ne compte pas
    // comme son passage : JP et Dam n'ont encore chanté aucun de leurs
    // titres, Kenny & JP et Dam & Yannick sont des premiers passages et
    // partent d'abord (Dam, monté au #2, laisse passer JP, monté au #1).
    // Yannick, invité de Dam juste avant, laisse ensuite passer Osark &
    // Johnny (espacement).
    const view = s.readyView();
    const first = view[0];
    assert.deepEqual(view.map(item => item.ids.map(id => s.people.get(id).name).join(' & ')),
      ['Kenny & JP', 'Dam & Yannick', 'Osark & Johnny', 'Yannick & Marine', 'JP & Marine'], mode);
    assert.equal(s.select().song.entryId, first.entryId, 'l’envoi suit la prévision');
    const osark = s.readyView().findIndex(item => item.ids[0] === people.Osark.id);
    assert.ok(osark > 0, 'Osark garde son titre et passe après un duo moins rapproché');
  });
}

// Le partage « Compromis » compte les personnes qui ont encore un titre, pas
// l'effectif déclaré de la table : une personne partie ne pèse plus.
test('compromis : une personne partie ne compte plus dans la part de sa table', () => {
  const order = departed => {
    let songId = 1;
    const s = new Scheduler({ tableRotation: true, weightedTables: true });
    s.setHeadcount('A', 4 + departed); s.setHeadcount('B', 2); s.setHeadcount('C', 1);
    const gone = Array.from({ length: departed }, (_, i) => s.join({ tableId: 'A', name: `X${i}` }));
    const people = [...['A0', 'A1', 'A2', 'A3'].map(name => s.join({ tableId: 'A', name })),
      ...['B0', 'B1'].map(name => s.join({ tableId: 'B', name })), s.join({ tableId: 'C', name: 'C0' })];
    gone.forEach(p => s.leave(p));
    const names = [];
    for (let k = 0; k < 40; k++) {
      for (const p of people) while (s.songsOf(p).length < 2) s.chooseSong(p, { songId: songId++, title: `T${songId}` }, 'append');
      const sel = s.select();
      s.commit(sel); s.songEnded(sel.ids);
      names.push(people.find(p => p.id === sel.ids[0]).name);
    }
    return names;
  };
  assert.deepEqual(order(5), order(0), 'table de 9 dont 5 partis = table de 4');
});
