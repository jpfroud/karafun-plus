'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
// Essais écrits pour les modes par tours (test/rotation-classique.js) : `classicTest`.
const classicTest = require('./rotation-classique').classicTests(test);
const { Scheduler } = require('../scheduler');
const song = n => ({ songId: n, title: `Titre ${n}`, artist: 'Artiste' });

test('une liste joue un titre par tour sans perdre les suivants', () => {
  const s = new Scheduler();
  const a = s.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'Bob', headcount: 1 });
  s.chooseSong(a, song(1), 'append');
  s.chooseSong(a, song(2), 'append');
  s.chooseSong(a, song(3), 'append');
  s.chooseSong(b, song(4));
  assert.deepEqual(s.songsOf(a).map(x => x.songId), [1, 2, 3]);
  const first = s.select();
  assert.equal(first.song.songId, 1);
  s.commit(first);
  s.songEnded(first.ids);
  assert.deepEqual(s.songsOf(a).map(x => x.songId), [2, 3]);
  const second = s.select();
  assert.equal(second.song.songId, 4, 'Bob doit passer entre les tours d’Alice');
  s.commit(second);
  s.songEnded(second.ids);
  const third = s.select();
  assert.equal(third.song.songId, 2);
  s.commit(third);
  s.songEnded(third.ids);
  assert.deepEqual(s.songsOf(a).map(x => x.songId), [3]);
});

test('le Comptoir garde des groupes individuels, sans nombre de places', () => {
  const s = new Scheduler();
  const a = s.join({ tableId: 'Comptoir', name: 'Alice', headcount: 2 });
  const b = s.join({ tableId: 'Comptoir', name: 'Bob' });
  assert.notEqual(a.group, b.group);
  const more = Array.from({ length: 60 }, (_, i) => s.join({ tableId: 'Comptoir', name: `Solo ${i}` }));
  assert.equal(new Set([a, b, ...more].map(p => p.group)).size, 62, 'au-delà de l’effectif et de 40 personnes');
  const t = s.join({ tableId: '1', name: 'Anne', headcount: 1 });
  assert.ok(t);
  assert.throws(() => s.join({ tableId: '1', name: 'Faux nom' }), e => e.code === 'TABLE_FULL',
    'une table ordinaire garde son effectif');
});

test('les solistes du Comptoir et une table ordinaire obtiennent chacun un premier passage', () => {
  const s = new Scheduler({ tableRotation: true });
  const solos = [
    s.join({ tableId: 'Comptoir', name: 'Alice', headcount: 2 }),
    s.join({ tableId: 'Comptoir', name: 'Bob' }),
  ];
  const friends = [
    s.join({ tableId: '1', name: 'Carla', headcount: 2 }),
    s.join({ tableId: '1', name: 'David' }),
  ];
  const everyone = [...solos, ...friends];
  everyone.forEach((p, i) => {
    s.chooseSong(p, song(20 + i), 'append');
    s.chooseSong(p, song(30 + i), 'append');
  });
  const first = [];
  for (let i = 0; i < everyone.length; i++) {
    const selected = s.select();
    first.push(selected.ids[0]);
    s.commit(selected);
    s.songEnded(selected.ids);
  }
  assert.deepEqual(new Set(first), new Set(everyone.map(p => p.id)),
    'aucun soliste ni ami ne rechante avant le premier passage des autres');
  assert.ok(everyone.every(p => p.sung === 1));
});

function send(s) {
  const selection = s.select();
  assert.ok(selection, 'une chanson prête doit être sélectionnée');
  s.commit(selection);
  s.songEnded(selection.ids);
  return selection.names[0];
}

// Constat du gérant du 25 octobre : en « Chacun son tour », les premiers
// passages suivent l'ordre d'ajout. Marine, qui a choisi avant les tables 2
// et 3, chante juste après JP, de sa table (avant ce constat, les deux tables
// passaient d'abord) ; aux retours, à patience égale, la plus ancienne
// attente passe d'abord, avant la règle des tables : JP, qui redemande avant
// les tables 2 et 3, repasse avant elles, même juste après Marine.
classicTest('JP, Marine, table 2, table 3 : premiers passages dans l’ordre d’ajout, puis à patience égale la plus ancienne attente avant la règle des tables', () => {
  const s = new Scheduler();
  const jp = s.join({ tableId: '1', name: 'JP', headcount: 2 });
  s.chooseSong(jp, song(101));
  const played = [send(s)]; // JP est déjà parti dans KaraFun avant les autres choix.
  const marine = s.join({ tableId: '1', name: 'Marine' });
  const t2 = s.join({ tableId: '2', name: 'Table 2', headcount: 1 });
  const t3 = s.join({ tableId: '3', name: 'Table 3', headcount: 1 });
  s.chooseSong(marine, song(102));
  s.chooseSong(t2, song(103));
  s.chooseSong(t3, song(104));

  assert.deepEqual(s.readyView().map(x => x.name), ['Marine', 'Table 2', 'Table 3']);
  for (let i = 0; i < 3; i++) played.push(send(s));
  assert.deepEqual(played, ['JP', 'Marine', 'Table 2', 'Table 3']);

  // Marine est envoyée dès son nouveau choix, avant que les trois autres
  // personnes ne choisissent à nouveau. JP redemande avant les tables 2 et 3 :
  // à patience égale, la plus ancienne attente d'abord, même juste après
  // Marine, de sa table (la règle des tables ne départage qu'ensuite, retours
  // des 23 et 24 octobre) ; la table 3, qui vient de chanter, attend trois
  // chansons.
  s.chooseSong(marine, song(105));
  const second = [send(s)];
  s.chooseSong(jp, song(106));
  s.chooseSong(t2, song(107));
  s.chooseSong(t3, song(108));
  assert.deepEqual(s.readyView().map(x => x.name), ['JP', 'Table 2', 'Table 3']);
  for (let i = 0; i < 3; i++) second.push(send(s));
  assert.deepEqual(second, ['Marine', 'JP', 'Table 2', 'Table 3']);
});

test('JP, table 2, table 3, Marine : ajoutés avant elle, les titres des autres tables passent d’abord', () => {
  const s = new Scheduler();
  const jp = s.join({ tableId: '1', name: 'JP', headcount: 2 });
  s.chooseSong(jp, song(111));
  const played = [send(s)];
  const marine = s.join({ tableId: '1', name: 'Marine' });
  const t2 = s.join({ tableId: '2', name: 'Table 2', headcount: 1 });
  const t3 = s.join({ tableId: '3', name: 'Table 3', headcount: 1 });
  s.chooseSong(t2, song(112));
  s.chooseSong(t3, song(113));
  s.chooseSong(marine, song(114));
  assert.deepEqual(s.readyView().map(x => x.name), ['Table 2', 'Table 3', 'Marine']);
  for (let i = 0; i < 3; i++) played.push(send(s));
  assert.deepEqual(played, ['JP', 'Table 2', 'Table 3', 'Marine']);
});

classicTest('la prévision et la file provisoire suivent la sélection réelle', () => {
  const s = new Scheduler();
  const jp = s.join({ tableId: '1', name: 'JP', headcount: 2 });
  const marine = s.join({ tableId: '1', name: 'Marine' });
  const t2 = s.join({ tableId: '2', name: 'Table 2', headcount: 1 });
  const t3 = s.join({ tableId: '3', name: 'Table 3', headcount: 1 });
  [jp, t2, marine, t3].forEach((p, i) => s.chooseSong(p, song(200 + i)));
  s.Q = [jp.id, t2.id, marine.id, t3.id];
  const names = slots => slots.map(x => s.people.get(x.ids[0]).name);
  // Premiers passages (« Chacun son tour ») : les tables tournent, Marine,
  // deuxième de la table 1, au cycle suivant.
  assert.deepEqual(names(s.predict()), ['JP', 'Table 2', 'Table 3', 'Marine']);
  assert.deepEqual(s.readyView().map(x => x.name), ['JP', 'Table 2', 'Table 3', 'Marine']);
  const pending = s.select();
  assert.equal(pending.names[0], 'JP');
  assert.deepEqual(s.readyView(pending.ids, pending).map(x => x.name), ['Table 2', 'Table 3', 'Marine']);
});

test('quarante chansons continues gardent dix passages par personne', () => {
  const s = new Scheduler();
  const people = [
    s.join({ tableId: '1', name: 'JP', headcount: 2 }),
    s.join({ tableId: '1', name: 'Marine' }),
    s.join({ tableId: '2', name: 'Table 2', headcount: 1 }),
    s.join({ tableId: '3', name: 'Table 3', headcount: 1 }),
  ];
  people.forEach((p, i) => s.chooseSong(p, song(300 + i)));
  for (let i = 0; i < 40; i++) {
    const selection = s.select();
    const p = s.people.get(selection.ids[0]);
    s.commit(selection);
    s.songEnded(selection.ids);
    s.chooseSong(p, song(400 + i));
  }
  assert.deepEqual(people.map(p => p.sung), [10, 10, 10, 10]);
});

// Signalé par le gérant le 30 novembre 2026 : « lorsqu'un client remplaçait
// un titre de sa chanson par un autre titre, ça effaçait toute sa file de
// chanson perso ». « Remplacer ma prochaine chanson » ne touche qu'au premier
// titre ; les suivants (et leurs duos) restent, sans doublon possible.
test('« Remplacer ma prochaine chanson » ne remplace que le premier titre de la liste', () => {
  const s = new Scheduler();
  const a = s.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'Bob', headcount: 1 });
  for (const n of [1, 2, 3]) s.chooseSong(a, song(n), 'append');
  s.inviteDuet(a, b.id, song(4));
  s.answerDuet(b, true, s.songsOf(a)[3].entryId);
  const kept = s.songsOf(a).slice(1).map(x => x.entryId);
  s.chooseSong(a, song(5), 'replace');
  assert.deepEqual(s.songsOf(a).map(x => x.songId), [5, 2, 3, 4], 'seul le premier titre change');
  assert.deepEqual(s.songsOf(a).slice(1).map(x => x.entryId), kept, 'les titres suivants restent les mêmes');
  assert.equal(s.songsOf(a)[3].duet?.state, 'accepted', 'le duo d’un titre suivant reste prévu');
  assert.throws(() => s.chooseSong(a, song(3), 'replace'), e => e.code === 'ALREADY_LISTED',
    'un titre déjà plus loin dans la liste n’est pas doublé');
  assert.deepEqual(s.songsOf(a).map(x => x.songId), [5, 2, 3, 4]);
});
