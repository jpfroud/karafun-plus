'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');
// Modes par tours : ce fichier juge leurs règles (test/rotation-classique.js).
require('./rotation-classique').classicRotation();

const song = n => ({ songId: n, title: `Titre ${n}`, artist: 'Simulation' });
const play = s => {
  const selected = s.select();
  assert.ok(selected, 'une chanson prête doit être sélectionnée');
  s.commit(selected);
  s.songEnded(selected.ids);
  return selected;
};
const person = (s, tableId, name, headcount = 1) =>
  s.join({ tableId, name, headcount });

// Journal réel du 28/09 à 17:45:32–17:46:42, avant les interventions du bar.
// Les neuf personnes avaient déjà participé aux essais précédents : il faut
// donc mesurer les premiers passages du NOUVEAU tour, pas seulement sung === 0.
function nineTitlesFromJournal(options) {
  const s = new Scheduler(options);
  const jp = person(s, 'Table JP', 'JP', 2);
  const marine = person(s, 'Table JP', 'Marine');
  const leila = person(s, 'Table Leila', 'Leila', 4);
  const dam = person(s, 'Table Leila', 'Dam');
  const kenny = person(s, 'Table Leila', 'Kenny');
  const yannick = person(s, 'Table Leila', 'Yannick');
  const sebastiano = person(s, 'Table Sebastiano', 'Sebastiano');
  const osark = person(s, 'Comptoir', 'Osark', 40);
  const johnny = person(s, 'Comptoir', 'Johnny');
  const track = (songId, title) => ({ songId, title, artist: 'Recette réelle' });
  s.inviteDuet(jp, marine.id, track(1001, 'Man Down (Album Version)'));
  s.inviteDuet(marine, jp.id, track(1002, 'Bohemian Rhapsody'));
  s.inviteDuet(leila, dam.id, track(1003, 'Tennessee Whiskey'));
  s.inviteDuet(dam, yannick.id, track(1004, 'Mr. Brightside'));
  const kennyDuo = s.inviteDuet(kenny, jp.id, track(1005, 'Creep'));
  s.answerDuet(jp, true, kennyDuo.entryId);
  s.chooseSong(yannick, track(1006, 'Creep'));
  s.chooseSong(sebastiano, track(1007, 'Session 32'));
  s.chooseSong(osark, track(1008, "Sweet Child O' Mine"));
  s.chooseSong(johnny, track(1009, 'Vice'));

  // Ordre reconstitué en inversant les trois commits postérieurs à la capture.
  s.Q = [osark, johnny, marine, yannick, sebastiano, jp, dam, kenny, leila].map(p => p.id);
  s.lastGroup = ['Table Leila'];
  s.roundPeople = new Set(s.Q); // les neuf propriétaires ont terminé le tour précédent
  s.roundGroups = new Set(['Table Leila']);
  s.duetCooldowns = new Map([[dam.id, 2]]); // dernier duo : Leila & Dam
  const history = [
    [jp, 1, 4], [marine, 2, 2], [leila, 2, 0], [dam, 2, 2],
    [kenny, 2, 0], [yannick, 2, 2], [sebastiano, 3, 0],
    [osark, 1, 0], [johnny, 1, 0],
  ];
  for (const [p, sung, invited] of history) {
    p.sung = sung;
    p.duetGuestCount = invited;
  }
  return s;
}

// Tour équitable. Depuis le 30 novembre 2026, un duo où l'on est invité ne
// compte pas comme son passage : pour son propre titre, une personne n'est
// « déjà passée » qu'après un de ses titres ; invitée d'un duo, dès qu'elle
// est montée sur scène. Un titre qui ne pouvait pas partir n'est pas un
// passage sauté : invitée encore au répit (l'un des deux derniers passages),
// ou chanteur au plafond de deux montées sur scène dans le tour.
function assertPhysicalTourIsFair(s, passages, context) {
  const own = new Set(), seen = new Set(), apps = new Map(), guests = [];
  const cap = s._roundCap();
  const counted = (turn, pid) => pid === turn.ids[0] ? own.has(pid) : seen.has(pid);
  const resting = turn => guests.slice(-2).some(ids => ids.includes(turn.ids[0]));
  const capped = turn => cap > 0 && turn.ids.some(pid => (apps.get(pid) || 0) >= cap);
  for (let i = 0; i < passages.length; i++) {
    const current = passages[i];
    const later = passages.slice(i + 1).filter(turn => !resting(turn) && !capped(turn));
    const untouchedLater = later.some(turn => turn.ids.every(pid => !counted(turn, pid)));
    if (untouchedLater && !current.ids.every(pid => !counted(current, pid))) {
      assert.fail(
        `${context} : ${current.name} repasse physiquement avant un duo ou solo entièrement inédit ; ` +
        passages.map(turn => turn.name).join(' → '));
    }
    const unseenLater = later.some(turn => turn.ids.some(pid => !counted(turn, pid)));
    if (unseenLater && !current.ids.some(pid => !counted(current, pid))) {
      assert.fail(
        `${context} : ${current.name} repasse sans introduire personne avant un premier passage ; ` +
        passages.map(turn => turn.name).join(' → '));
    }
    own.add(current.ids[0]);
    current.ids.forEach(pid => { seen.add(pid); apps.set(pid, (apps.get(pid) || 0) + 1); });
    guests.push(current.ids.slice(1));
  }
  assert.equal(seen.size, s.people.size, `${context} : chaque chanteur doit apparaître dans ces neuf titres`);
}

for (const options of [
  { tableRotation: false },
  { tableRotation: true, weightedTables: false },
  { tableRotation: true, weightedTables: true },
]) {
  const mode = options.tableRotation ? (options.weightedTables ? 'pondéré' : 'tables') : 'personnes';
  test(`journal réel neuf titres : prévision de tour physique équitable (${mode})`, () => {
    const s = nineTitlesFromJournal(options);
    assert.deepEqual(s.Q.map(pid => s.people.get(pid).name),
      ['Osark', 'Johnny', 'Marine', 'Yannick', 'Sebastiano', 'JP', 'Dam', 'Kenny', 'Leila']);
    assert.equal(s.readyView().length, 9, 'les neuf titres du journal sont prêts');
    assert.equal(s.manualOrderActive, false, 'aucune priorité du bar au moment de la capture');
    assertPhysicalTourIsFair(s, s.readyView(), `prévision ${mode}`);
  });

  test(`journal réel neuf titres : envois successifs conservent l’équité (${mode})`, () => {
    const s = nineTitlesFromJournal(options);
    const actual = [];
    for (let i = 0; i < 9; i++) {
      const view = s.readyView();
      const selected = s.select();
      assert.ok(selected, `titre ${i + 1} toujours envoyable`);
      assert.equal(selected.song.entryId, view[0]?.entryId,
        `titre ${i + 1} : KaraFun doit suivre la file annoncée`);
      actual.push({ ids: selected.ids, name: selected.names.join(' & ') });
      s.commit(selected);
      s.songEnded(selected.ids);
    }
    assertPhysicalTourIsFair(s, actual, `envois ${mode}`);
    assert.equal(s.readyView().length, 0, 'aucun titre n’est joué deux fois');
  });

  test(`historiques et permutations : aucun retour avant les premiers passages (${mode})`, () => {
    for (let seed = 0; seed < 12; seed++) {
      const s = nineTitlesFromJournal(options);
      const shift = seed % s.Q.length;
      s.Q = [...s.Q.slice(shift), ...s.Q.slice(0, shift)];
      if (seed % 2) s.Q.reverse();
      s.roundPeople = new Set(s.Q);
      for (const p of s.people.values()) {
        p.sung += seed % 4;
        p.duetGuestCount += (seed + 1) % 3;
      }
      const forecast = s.readyView();
      assert.equal(forecast.length, 9, `graine ${seed} : les neuf titres restent prêts`);
      assertPhysicalTourIsFair(s, forecast, `${mode}, graine ${seed}`);
    }
  });
}

const permutationsOfFour = (() => {
  const all = [];
  const visit = (prefix, rest) => {
    if (!rest.length) { all.push(prefix); return; }
    for (let i = 0; i < rest.length; i++) {
      visit([...prefix, rest[i]], rest.filter((_, j) => j !== i));
    }
  };
  visit([], [0, 1, 2, 3]);
  return all;
})();

for (const options of [
  { tableRotation: false },
  { tableRotation: true, weightedTables: false },
  { tableRotation: true, weightedTables: true },
]) {
  const mode = options.tableRotation ? (options.weightedTables ? 'pondéré' : 'tables') : 'personnes';
  test(`4 chanteurs : 256 choix solo/duo × 24 ordres, prévision et envoi (${mode})`, () => {
    let scenarios = 0;
    for (let combination = 0; combination < 4 ** 4; combination++) {
      for (const order of permutationsOfFour) {
        const s = new Scheduler(options);
        const people = [
          person(s, '1', 'A', 2), person(s, '1', 'B'),
          person(s, '2', 'C', 2), person(s, '2', 'D'),
        ];
        for (let i = 0; i < people.length; i++) {
          const owner = people[i];
          const choice = Math.floor(combination / 4 ** i) % 4;
          const partner = choice ? people.filter(p => p !== owner)[choice - 1] : null;
          if (partner) {
            const duet = s.inviteDuet(owner, partner.id, song(2000 + i));
            if (duet.duet.state === 'pending') s.answerDuet(partner, true, duet.entryId);
          } else s.chooseSong(owner, song(2000 + i));
          owner.sung = 1 + (combination + i) % 3;
          owner.duetGuestCount = (combination + i * 2) % 3;
        }
        s.Q = order.map(i => people[i].id);
        s.roundPeople = new Set(s.Q); // tour historique terminé
        s.roundGroups = new Set(['1', '2']);
        s.lastGroup = ['2'];
        const context = `${mode}, combinaison ${combination}, ordre ${order.join('')}`;
        const forecast = s.readyView();
        assert.equal(forecast.length, 4, `${context} : quatre titres prévus`);
        assertPhysicalTourIsFair(s, forecast, `${context}, prévision`);
        const actual = [];
        for (let turn = 0; turn < 4; turn++) {
          const selected = s.select();
          assert.ok(selected, `${context} : le titre ${turn + 1} est envoyable`);
          assert.equal(selected.song.entryId, forecast[turn].entryId,
            `${context} : l’envoi suit l’ordre annoncé`);
          actual.push({ ids: selected.ids, name: selected.names.join(' & ') });
          s.commit(selected);
          s.songEnded(selected.ids);
        }
        assertPhysicalTourIsFair(s, actual, `${context}, envois`);
        assert.equal(s.readyView().length, 0, `${context} : aucun titre dupliqué`);
        scenarios++;
      }
    }
    assert.equal(scenarios, 4 ** 4 * 24, 'toutes les combinaisons ont été exercées');
  });
}

test('le glisser-déposer du bar atteint la deuxième place et tient après un nouveau choix', () => {
  for (const options of [
    { tableRotation: false }, { tableRotation: true },
    { tableRotation: true, weightedTables: true },
  ]) {
    const s = new Scheduler(options);
    for (let i = 1; i <= 4; i++) {
      const p = person(s, String(i), `Personne ${i}`);
      s.chooseSong(p, song(i));
    }
    const before = s.readyView().map(turn => turn.ids[0]);
    const moved = before.at(-1);
    s.staffMove(moved, 1);
    assert.equal(s.readyView()[1].ids[0], moved, 'la deuxième place demandée doit être visible');
    assert.equal(play(s).ids[0], before[0]);
    // Un nouveau titre ne rend plus le déplacement périmé (retours du 23
    // octobre) : la ligne placée part en tête après le passage d'avant.
    const newcomer = person(s, '5', 'Nouvelle personne');
    s.chooseSong(newcomer, song(5));
    assert.equal(s.manualOrderActive, true, 'un nouveau titre garde le déplacement du bar');
    assert.deepEqual(s.manualOrder, [moved]);
    assert.equal(s.select().ids[0], moved, 'le titre déplacé doit vraiment partir en deuxième');
    play(s);
    assert.equal(s.manualOrderActive, false, 'parti vers KaraFun, le titre n’est plus dans l’ordre fixé');
    assert.deepEqual(s.manualOrder, []);
  }
});

for (const options of [
  { tableRotation: false },
  { tableRotation: true, weightedTables: false },
  { tableRotation: true, weightedTables: true },
]) {
  const mode = options.tableRotation ? (options.weightedTables ? 'pondérée' : 'stricte') : 'par personnes';
  test(`une invitée en duo garde son premier passage, après l’espacement (${mode})`, () => {
    const s = new Scheduler(options);
    const jp = person(s, '1', 'JP', 2);
    const marine = person(s, '1', 'Marine');
    const kenny = person(s, '2', 'Kenny');
    const seb = person(s, '3', 'Seb');
    const leila = person(s, '4', 'Leila');
    const dam = person(s, '5', 'Dam');
    s.chooseSong(marine, song(1));
    s.chooseSong(kenny, song(2));
    s.chooseSong(seb, song(3));
    s.chooseSong(leila, song(5));
    s.chooseSong(dam, song(6));
    const duo = s.inviteDuet(jp, marine.id, song(4));
    s.reorderSongs(jp, duo.entryId, 0);
    s.Q = [jp.id, marine.id, kenny.id, seb.id, leila.id, dam.id];
    s.manualOrder = [jp.id];
    assert.deepEqual(play(s).ids, [jp.id, marine.id]);
    assert.equal(marine.sung, 0, 'l’invitée conserve son tour solo');
    assert.equal(marine.duetGuestCount, 1, 'elle est déjà montée sur scène');
    // Depuis le 30 novembre 2026, un duo où l'on est invitée ne compte pas
    // comme son passage : en « Chacun son tour », Marine, qui a demandé son
    // titre la première, passe dès l'espacement (trois chansons après son
    // duo) ; dans les modes par table, sa table vient de chanter avec JP et
    // passe après les autres, comme avant.
    const expected = options.tableRotation ? 4 : 3;
    const forecast = s.readyView();
    const firstMarine = forecast.findIndex(x => x.ids[0] === marine.id);
    assert.equal(firstMarine, expected, `Marine : ${forecast.map(x => x.name)}`);
    const turns = Array.from({ length: 5 }, () => play(s).ids[0]);
    assert.equal(turns.indexOf(marine.id), expected, 'l’envoi suit la file annoncée');
    assert.deepEqual(new Set(turns.filter(id => id !== marine.id)), new Set([kenny.id, seb.id, leila.id, dam.id]));
  });

  test(`une soliste déjà passée ne revient pas en duo avant les autres (${mode})`, () => {
    const s = new Scheduler(options);
    const marine = person(s, '1', 'Marine', 2);
    const jp = person(s, '1', 'JP');
    const kenny = person(s, '2', 'Kenny');
    const seb = person(s, '3', 'Seb');
    const leila = person(s, '4', 'Leila');
    s.chooseSong(marine, song(30));
    const duo = s.inviteDuet(jp, marine.id, song(31));
    s.chooseSong(kenny, song(32));
    s.chooseSong(seb, song(33));
    s.chooseSong(leila, song(34));
    s.Q = [marine.id, jp.id, kenny.id, seb.id, leila.id];
    s.manualOrder = [marine.id];
    assert.equal(play(s).ids[0], marine.id);
    assert.equal(marine.sung, 1);
    assert.equal(s.songsOf(jp)[0].entryId, duo.entryId);
    const forecast = s.readyView();
    const duoIndex = forecast.findIndex(x => x.ids[0] === jp.id);
    assert.ok(duoIndex >= 3, `duo annoncé trop tôt : ${forecast.map(x => x.name)}`);
    const firstTurns = [play(s), play(s), play(s)].map(x => x.ids[0]);
    assert.deepEqual(new Set(firstTurns), new Set([kenny.id, seb.id, leila.id]));
    assert.deepEqual(s.select().ids, [jp.id, marine.id]);
  });

  test(`soit la capture réelle : Yannick chante avant le retour de Marine (${mode})`, () => {
    const s = new Scheduler(options);
    const marine = person(s, '1', 'Marine', 2);
    const jp = person(s, '1', 'JP');
    const dam = person(s, '2', 'Dam', 4);
    const kenny = person(s, '2', 'Kenny');
    const leila = person(s, '2', 'Leila');
    const yannick = person(s, '2', 'Yannick');
    const seb = person(s, '3', 'Seb');
    s.chooseSong(marine, song(40));
    s.inviteDuet(dam, kenny.id, song(41));
    s.chooseSong(seb, song(42));
    s.inviteDuet(jp, marine.id, song(43));
    s.inviteDuet(leila, dam.id, song(44));
    const cross = s.inviteDuet(kenny, jp.id, song(45));
    s.answerDuet(jp, true, cross.entryId);
    s.chooseSong(yannick, song(46));
    s.Q = [marine.id, dam.id, seb.id, jp.id, leila.id, kenny.id, yannick.id];
    s.manualOrder = [marine.id];
    const first = play(s);
    assert.equal(first.ids[0], marine.id);
    const forecast = s.readyView();
    assert.ok(forecast.findIndex(x => x.ids[0] === yannick.id) <
      forecast.findIndex(x => x.ids[0] === jp.id), 'la prévision respecte les premiers passages');
    const realized = [first];
    for (let i = 0; i < 6; i++) realized.push(play(s));
    const firstYannick = realized.findIndex(x => x.ids.includes(yannick.id));
    const secondMarine = realized.findIndex((x, i) => i > 0 && x.ids.includes(marine.id));
    assert.ok(firstYannick >= 0 && firstYannick < secondMarine,
      `Marine est revenue avant Yannick : ${realized.map(x => x.ids.map(id => s.people.get(id).name).join('&'))}`);
  });
}

test('l’annonce du prochain passage verrouille la personne malgré arrivées et changement de mode', () => {
  const s = new Scheduler();
  const a = person(s, '1', 'Alice');
  const b = person(s, '2', 'Bruno');
  s.chooseSong(a, song(10));
  s.chooseSong(b, song(11));
  assert.equal(s.reserveNext().ids[0], a.id);
  assert.equal(s.reservedNext.personId, a.id);
  const c = person(s, '3', 'Carla');
  s.chooseSong(c, song(12));
  s.opts.tableRotation = true;
  s.opts.weightedTables = true;
  assert.equal(s.select().ids[0], a.id);
  assert.equal(s.readyView()[0].ids[0], a.id);
  play(s);
  assert.equal(s.reservedNext, null, 'la réservation est consommée à l’envoi');
});

test('une priorité manuelle peut remplacer le prochain passage réservé', () => {
  const s = new Scheduler();
  const a = person(s, '1', 'Alice');
  const b = person(s, '2', 'Bruno');
  s.chooseSong(a, song(20));
  s.chooseSong(b, song(21));
  s.reserveNext();
  s.staffMove(b.id, 0);
  assert.equal(s.reservedNext?.personId, b.id,
    'la décision du bar remplace la réservation et reste ponctuelle');
  assert.equal(s.select().ids[0], b.id);
});

test('prioriser le solo de l’invité d’un duo vise son propre titre', () => {
  const s = new Scheduler();
  const alice = person(s, '1', 'Alice', 2);
  const bob = person(s, '1', 'Bob');
  const clara = person(s, '2', 'Clara');
  s.inviteDuet(alice, bob.id, song(65));
  s.chooseSong(bob, song(66));
  s.chooseSong(clara, song(67));
  s.staffMove(alice.id, 0);
  const before = s.presenceView().filter(v => !v.future);
  assert.deepEqual(before[0].ids, [alice.id, bob.id], 'Bob est invité dans le duo priorisé');
  assert.ok(before.findIndex(v => v.ids[0] === bob.id) > 0,
    'le solo de Bob est une autre ligne, plus loin dans la file');

  s.staffMove(bob.id, 0);
  assert.equal(s.presenceView().find(v => !v.future).ids[0], bob.id,
    'la priorité déplace réellement le solo de Bob devant le duo');
  assert.equal(s.select().song.songId, 66, 'le titre sélectionné est le solo de Bob');
});

test('la priorité du bar surpasse le délai après un duo et change la file annoncée', () => {
  const s = new Scheduler();
  const alice = person(s, '1', 'Alice', 2);
  const bruno = person(s, '1', 'Bruno');
  const carla = person(s, '2', 'Carla');
  const david = person(s, '3', 'David');
  s.inviteDuet(alice, bruno.id, song(70));
  s.chooseSong(bruno, song(71));
  s.chooseSong(carla, song(72));
  s.chooseSong(david, song(73));
  s.manualOrder = [alice.id];
  assert.deepEqual(play(s).ids, [alice.id, bruno.id]);
  assert.equal(s.select().ids[0], carla.id, 'sans intervention, Bruno attend après son duo');
  assert.equal(s.readyView()[0].ids[0], carla.id);

  s.staffMove(bruno.id, 0);
  assert.equal(s.readyView()[0].ids[0], bruno.id, 'le bar voit immédiatement le nouvel ordre');
  assert.equal(s.select().ids[0], bruno.id, 'le titre prioritaire part au prochain créneau disponible');
  assert.equal(s.select().song.songId, 71, 'c’est bien son titre solo qui est choisi');
});

test('deux solistes du Comptoir confirment leur duo et ne cèdent pas leurs places entre eux', () => {
  const s = new Scheduler();
  const alice = person(s, 'Comptoir', 'Alice', 2);
  const bruno = person(s, 'Comptoir', 'Bruno');
  assert.notEqual(alice.group, bruno.group, 'leurs tours restent indépendants');
  const duo = s.inviteDuet(alice, bruno.id, song(74));
  assert.equal(duo.duet.state, 'pending', 'le second soliste doit consentir');
  assert.equal(s.duetInvites(bruno)[0]?.entryId, duo.entryId);
  // Sans réponse, le titre ne l'attend pas : à son tour, il partirait en solo.
  assert.deepEqual(s.select().ids, [alice.id], 'le duo ne part pas avant sa réponse');
  assert.throws(() => s.giveSpot(alice, bruno.id), /groupe/,
    'le Comptoir ne permet pas de céder son rang à un autre soliste');
  s.answerDuet(bruno, true, duo.entryId);
  assert.deepEqual(s.select().ids, [alice.id, bruno.id]);

  const table = new Scheduler();
  const carla = person(table, '1', 'Carla', 2);
  const david = person(table, '1', 'David');
  assert.equal(table.inviteDuet(carla, david.id, song(75)).duet.state, 'accepted',
    'une vraie table garde le duo sans confirmation');
});

test('déplacement et priorité utilisent les indices visibles pendant un envoi KaraFun', () => {
  const create = () => {
    const s = new Scheduler();
    const a = person(s, '1', 'Alice');
    const b = person(s, '2', 'Bruno');
    const c = person(s, '3', 'Carla');
    s.chooseSong(a, song(76));
    s.chooseSong(b, song(77));
    s.chooseSong(c, song(78));
    s.Q = [a.id, b.id, c.id];
    const pending = s.select();
    assert.equal(pending.ids[0], a.id);
    const exclude = pending.consumedIds;
    assert.deepEqual(s.readyView(exclude, pending).map(v => v.ids[0]), [b.id, c.id]);
    return { s, a, b, c, pending, exclude };
  };

  const moved = create();
  moved.s.staffMove(moved.b.id, 1, moved.exclude, moved.pending);
  assert.deepEqual(moved.s.readyView(moved.exclude, moved.pending).map(v => v.ids[0]),
    [moved.c.id, moved.b.id], 'B vers la deuxième ligne visible déplace réellement B après C');
  assert.throws(() => moved.s.staffMove(moved.a.id, 0, moved.exclude, moved.pending),
    /plus dans la file/, 'le titre en cours d’envoi ne peut pas être déplacé');
  moved.s.commit(moved.pending);
  assert.equal(moved.s.select().ids[0], moved.c.id, 'l’ordre survit à la confirmation KaraFun');

  const priority = create();
  priority.s.staffMove(priority.c.id, 0, priority.exclude, priority.pending);
  assert.equal(priority.s.readyView(priority.exclude, priority.pending)[0].ids[0], priority.c.id,
    'Priorité reste visible au premier créneau libre');
  priority.s.commit(priority.pending);
  assert.equal(priority.s.select().ids[0], priority.c.id);
});

for (const options of [
  { tableRotation: false },
  { tableRotation: true, weightedTables: false },
  { tableRotation: true, weightedTables: true },
]) {
  const mode = options.tableRotation ? (options.weightedTables ? 'pondérée' : 'stricte') : 'par personnes';
  test(`duos multiples : un ordre manuel ancien ne ramène pas JP et Marine avant les premiers passages (${mode})`, () => {
    const s = new Scheduler(options);
    const marine = person(s, '1', 'Marine', 2);
    const jp = person(s, '1', 'JP');
    const yannick = person(s, '2', 'Yannick', 3);
    const dam = person(s, '2', 'Dam');
    const kenny = person(s, '2', 'Kenny');
    const seb = person(s, '3', 'Sebastiano');
    const leila = person(s, '4', 'Leila');
    s.inviteDuet(marine, jp.id, song(80)); // sur scène : Marine & JP
    s.chooseSong(yannick, song(81)); // déjà chargée dans KaraFun ensuite
    s.chooseSong(seb, song(82));
    s.inviteDuet(jp, marine.id, song(83));
    s.inviteDuet(dam, yannick.id, song(84));
    const kennyDuo = s.inviteDuet(kenny, jp.id, song(85));
    s.answerDuet(jp, true, kennyDuo.entryId);
    const leilaDuo = s.inviteDuet(leila, dam.id, song(86));
    s.answerDuet(dam, true, leilaDuo.entryId);
    s.Q = [marine.id, yannick.id, seb.id, jp.id, dam.id, kenny.id, leila.id];
    s.manualOrder = [marine.id];
    assert.deepEqual(play(s).ids, [marine.id, jp.id]);
    assert.equal(jp.sung, 0, 'JP conserve son tour après avoir été invité');
    assert.equal(jp.duetGuestCount, 1, 'sa présence physique est comptée');
    s.manualOrder = [yannick.id];
    assert.equal(play(s).ids[0], yannick.id);
    // Une manipulation antérieure de la file a mémorisé toutes ses lignes.
    // Elle ne doit pas faire office de priorité perpétuelle pour chaque duo.
    s.manualOrder = [seb.id, jp.id, dam.id, kenny.id, leila.id];
    const predicted = s.readyView().map(turn => turn.ids);
    const firstSeb = predicted.findIndex(ids => ids.includes(seb.id));
    const firstLeila = predicted.findIndex(ids => ids.includes(leila.id));
    const returnPair = predicted.findIndex(ids => ids[0] === jp.id && ids[1] === marine.id);
    assert.ok(firstSeb >= 0 && firstLeila >= 0 && returnPair > firstSeb && returnPair > firstLeila,
      `JP & Marine reviennent avant des premiers passages : ${s.readyView().map(turn => turn.name)}`);
    assert.equal(play(s).ids[0], seb.id);
    assert.notEqual(s.select().ids[0], jp.id,
      'JP & Marine ne repassent pas immédiatement devant Leila');
  });
}

test('un duo qui présente une nouvelle chanteuse passe avant un retour solo malgré le répit de son partenaire', () => {
  const s = new Scheduler();
  const jp = person(s, '1', 'JP', 2);
  const marine = person(s, '1', 'Marine');
  const leila = person(s, '2', 'Leila');
  s.inviteDuet(jp, marine.id, song(90));
  s.chooseSong(jp, song(91), 'append');
  const nextDuo = s.inviteDuet(leila, marine.id, song(92));
  s.answerDuet(marine, true, nextDuo.entryId);
  s.Q = [jp.id, leila.id];
  s.manualOrder = [jp.id];
  play(s);
  assert.equal(marine.sung, 0);
  assert.equal(marine.duetGuestCount, 1);
  assert.ok(s.duetCooldowns.get(marine.id) > 0);
  assert.deepEqual(s.select().ids, [leila.id, marine.id],
    'le premier passage de Leila prime sur le repos de Marine et le retour de JP');
});

test('entre deux duos avec nouveaux chanteurs, le partenaire le moins passé chante d’abord', () => {
  const s = new Scheduler();
  const marine = person(s, '1', 'Marine', 2);
  const jp = person(s, '1', 'JP');
  const dam = person(s, '2', 'Dam', 2);
  const leila = person(s, '2', 'Leila');
  // Trois titres de Marine contre un de Dam (un duo où l'on est invité ne
  // compte pas, depuis le 30 novembre 2026).
  marine.sung = 3;
  dam.sung = 1;
  s.inviteDuet(marine, jp.id, song(74));
  s.inviteDuet(dam, leila.id, song(75));
  s.manualOrder = [marine.id, dam.id];
  assert.equal(s.readyView()[0].ids[0], dam.id,
    'le duo de Marine ne ramène pas un partenaire déjà vu trois fois avant Dam vu une fois');
  s.staffMove(marine.id, 0);
  assert.equal(s.select().ids[0], marine.id,
    'une priorité demandée explicitement par le bar peut toujours déroger à ce départage');
});

test('le bar peut exceptionnellement avancer un retour déjà passé, sans priorité perpétuelle ensuite', () => {
  const s = new Scheduler();
  const jp = person(s, '1', 'JP');
  const marine = person(s, '2', 'Marine');
  const leila = person(s, '3', 'Leila');
  s.chooseSong(jp, song(93), 'append');
  s.chooseSong(jp, song(94), 'append');
  s.chooseSong(marine, song(95));
  s.chooseSong(leila, song(96));
  s.Q = [jp.id, marine.id, leila.id];
  play(s);
  assert.equal(s.select().ids[0], marine.id);
  s.staffMove(jp.id, 0); // demande explicite « je dois partir » acceptée par le bar
  assert.equal(s.select().ids[0], jp.id);
  assert.equal(s.readyView()[0].ids[0], jp.id);
  play(s);
  assert.equal(s.reservedNext, null, 'la dérogation n’est valable que pour le titre avancé');
  assert.equal(s.select().ids[0], marine.id);
});

test('présence : B garde le prochain passage devant C confirmé, sans être envoyé trop tôt', () => {
  const s = new Scheduler({ requirePresence: true });
  const a = person(s, '1', 'Alice');
  const b = person(s, '2', 'Bruno');
  const c = person(s, '3', 'Carla');
  const d = person(s, '4', 'David');
  const e = person(s, '5', 'Emma');
  const f = person(s, '6', 'Farid');
  s.chooseSong(a, song(100));
  s.chooseSong(b, song(101));
  s.chooseSong(c, song(102));
  s.inviteDuet(d, e.id, song(103)); // en attente : le titre de David garde sa place, en solo
  s.Q = [a.id, b.id, c.id, d.id, e.id, f.id]; // Farid sans chanson
  s.confirm(a);
  s.confirm(c);
  const onStage = s.select();
  assert.equal(onStage.ids[0], a.id);
  s.commit(onStage);
  assert.equal(s.readyView()[0].ids[0], c.id, 'la vue strictement envoyable omet Bruno');
  assert.deepEqual(s.presenceView().map(v => v.ids), [[b.id], [c.id], [d.id]],
    'la prévision de présence montre le titre de David (invitation en attente, Emma non comprise), pas le ticket sans titre');
  assert.equal(s.reservePresenceNext().ids[0], b.id);
  assert.equal(s.select(), null, 'Carla ne part pas tant que Bruno n’a pas répondu');
  assert.equal(s.reservedNext?.personId, b.id);
  s.confirm(b);
  assert.equal(s.select().ids[0], b.id);
  s.commit(s.select());
  assert.equal(s.reservedNext, null, 'la garantie est consommée seulement à son propre envoi');
  assert.equal(s.select().ids[0], c.id);
});

test('présence : la réservation est libérée si le titre est retiré ; une invitation en attente garde sa place', () => {
  const s = new Scheduler({ requirePresence: true });
  const b = person(s, '1', 'Bruno');
  const c = person(s, '2', 'Carla');
  const d = person(s, '3', 'David');
  s.chooseSong(b, song(104));
  s.chooseSong(c, song(105));
  s.confirm(c);
  assert.equal(s.reservePresenceNext().ids[0], b.id);
  s.staffRemove(b.id);
  assert.equal(s.reservedNext, null);
  assert.equal(s.reservePresenceNext().ids[0], c.id);
  const duet = s.inviteDuet(d, b.id, song(106));
  assert.equal(duet.duet.state, 'pending');
  assert.deepEqual(s.presenceView().map(v => v.ids), [[c.id], [d.id]], 'David seul, après Carla annoncée');
  assert.equal(s.reservePresenceNext().ids[0], c.id);
  // Annoncé alors que son invitation attend : la réservation tient, pour lui seul.
  s.commit(s.select());
  assert.equal(s.reservePresenceNext().ids.join(), d.id);
  assert.equal(s.select(), null, 'David doit confirmer lui-même');
  s.confirm(b);
  assert.equal(s.select(), null, 'la réponse de Bruno ne vaut pas pour David');
  s.confirm(d);
  assert.deepEqual(s.select().ids, [d.id]);
  assert.equal(s.reservedNext?.personId, d.id);
});

test('déplacer au bar le passage réservé vers le bas remplace aussi la garantie', () => {
  const s = new Scheduler();
  const a = person(s, '1', 'Alice');
  const b = person(s, '2', 'Bruno');
  s.chooseSong(a, song(23));
  s.chooseSong(b, song(24));
  s.reserveNext();
  s.staffMove(a.id, 1);
  assert.equal(s.reservedNext, null);
  assert.equal(s.select().ids[0], b.id);
});

test('un remplacement garde le chanteur réservé ; son départ libère la place', () => {
  const s = new Scheduler();
  const alice = person(s, '1', 'Alice');
  const bruno = person(s, '2', 'Bruno');
  s.chooseSong(alice, song(50), 'append');
  s.chooseSong(alice, song(51), 'append');
  s.chooseSong(bruno, song(52));
  s.reserveNext();
  s.staffRemove(alice.id);
  assert.equal(s.reservedNext.personId, alice.id, 'son second titre prend la place garantie');
  assert.equal(s.select().song.songId, 51);
  s.leave(alice);
  assert.equal(s.reservedNext, null);
  assert.equal(s.select().ids[0], bruno.id);
});

test('un prochain passage sans présence garde sa réservation et bloque les suivants', () => {
  const s = new Scheduler();
  const alice = person(s, '1', 'Alice');
  const bruno = person(s, '2', 'Bruno');
  s.chooseSong(alice, song(60));
  s.chooseSong(bruno, song(61));
  s.reserveNext();
  assert.equal(s.reservedNext.personId, alice.id);
  s.opts.requirePresence = true;
  s.confirm(bruno);
  assert.equal(s.select(), null, 'Bruno ne double pas Alice pendant la confirmation');
  assert.equal(s.reservedNext.personId, alice.id);
  s.confirm(alice);
  assert.equal(s.select().ids[0], alice.id);
});

test('36 soirées variées : premier passage physique, invités, arrivées, départs et prévisions', () => {
  const layout = [
    [8, 5], [4, 4], [2, 1], [4, 2], [3, 3], [2, 1],
  ];
  for (const mode of [
    { tableRotation: false },
    { tableRotation: true, weightedTables: false },
    { tableRotation: true, weightedTables: true },
  ]) for (let seed = 1; seed <= 12; seed++) {
    const s = new Scheduler(mode);
    let rng = seed >>> 0;
    const random = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng / 2 ** 32; };
    let songId = seed * 10000;
    const groups = layout.map(([seats], i) => {
      const tableId = String(i + 1);
      s.setHeadcount(tableId, seats);
      return [];
    });
    const arrive = i => {
      const [ , singers] = layout[i];
      for (let k = 0; k < singers; k++) groups[i].push(person(s, String(i + 1), `T${i + 1}-${k}`));
      for (const p of groups[i]) {
        const tableMates = groups[i].filter(q => q !== p);
        if (tableMates.length && random() < .38) {
          s.inviteDuet(p, tableMates[Math.floor(random() * tableMates.length)].id, song(songId++));
        } else s.chooseSong(p, song(songId++), 'append');
        s.chooseSong(p, song(songId++), 'append');
      }
    };
    arrive(0); arrive(1); arrive(2);
    const played = new Set();
    let turns = 0;
    const runTurn = () => {
      const selected = s.select();
      if (!selected) return false;
      const forecast = s.readyView();
      assert.equal(forecast[0]?.entryId, selected.song.entryId,
        `graine ${seed} : la prévision doit annoncer le vrai prochain titre`);
      // Premier passage : aucun de ses titres encore chanté (un duo où l'on
      // est invité ne compte pas, depuis le 30 novembre 2026). L'invitée
      // encore au répit (deux passages) ne part pas juste après son duo, et
      // l'espacement (trois chansons) vaut pour qui vient d'y monter.
      const appearance = pid => s.people.get(pid).sung || 0;
      const spaced = q => !q.lastAppearanceTurn || q.lastAppearanceTurn <= s.appearanceSerial - s._spacing();
      const freshReady = s.Q.filter(pid => {
        const p = s.people.get(pid);
        if (!p || p.withdrawnAt || !p.song || p.song.duet?.state === 'pending') return false;
        if (!p.sung && p.lastAppearanceTurn > s.appearanceSerial - 2) return false;
        const guest = p.song.duet?.state === 'accepted' ? s.people.get(p.song.duet.partnerId) : null;
        return !appearance(pid) && spaced(p) && (!guest || (!guest.withdrawnAt && !appearance(guest.id) && spaced(guest)));
      });
      // Anti-série (« Intercaler une table qui arrive en nombre ») : quand
      // tous les premiers passages prêts sont de la table qui vient de
      // chanter, un habitué peut s'intercaler (le cycle des tables fait
      // passer les autres tables avant : il ne reste parfois que celle-là).
      // C'est la seule exception (GUIDE-BAR.md) : un habitué d'une autre
      // table, dont le passage est pris sur le tour suivant (`borrowedIds`) ;
      // jamais un retour de la même table, ni un retour ordinaire.
      const lastTable = new Set([].concat(s.lastGroup || []));
      const streak = freshReady.every(pid => {
        const p = s.people.get(pid);
        const guest = p.song.duet?.state === 'accepted' ? s.people.get(p.song.duet.partnerId) : null;
        return [p.group, guest?.group].some(group => group && lastTable.has(group));
      });
      const first = selected.ids.every(pid => appearance(pid) === 0);
      if (freshReady.length && !streak) assert.ok(first, `graine ${seed} : retour sur scène avant un premier passage`);
      if (freshReady.length && streak) {
        assert.ok(first || (selected.borrowedIds?.length > 0 &&
          (selected.groups || [selected.group]).every(group => !lastTable.has(group))),
        `graine ${seed} : seul un habitué d’une autre table, intercalé, passe avant les premiers passages de la table qui vient de chanter`);
      }
      assert.ok(!played.has(selected.song.entryId), `graine ${seed} : titre répété`);
      played.add(selected.song.entryId);
      const guest = selected.ids[1] && s.people.get(selected.ids[1]);
      const guestTurn = guest?.sung;
      s.commit(selected); s.songEnded(selected.ids);
      if (guest) assert.equal(guest.sung, guestTurn, 'l’invité garde son tour');
      turns++;
      assert.ok(turns < 80, `graine ${seed} : file bloquée`);
      return true;
    };
    for (let i = 0; i < 3; i++) assert.ok(runTurn());
    arrive(3); arrive(4); arrive(5);
    for (let i = 0; i < 5; i++) assert.ok(runTurn());
    groups[0].slice(2).forEach(p => s.leave(p));
    s.setHeadcount('1', 2);
    while (runTurn()) { /* jusqu'au dernier passage */ }
    assert.ok([...s.people.values()].every(p => !p.song && !s.songsOf(p).length),
      `graine ${seed} : chansons non jouées`);
    assert.equal(new Set(s.Q).size, s.Q.length, `graine ${seed} : ticket dupliqué`);
  }
});


// Demande du gérant du 30 novembre 2026 : « s'il y a 10 personnes qui
// viennent, les gens voient leur chanson reculer de 10 tours » ; le 1er
// décembre : six ou sept arrivées passaient devant tout le monde avant
// l'alternance. Réglage du bar « Nouveaux de suite au plus » (`firstRunMax`) :
// au plus ce nombre de premiers passages de suite quand une personne qui a
// déjà chanté attend son tour ; elle passe ensuite, la plus ancienne attente
// d'abord. 0, par défaut : les nouveaux passent tous d'abord, comme avant. La
// file annoncée et les envois le montrent pareil.
test('arrivées en nombre : réglage « Nouveaux de suite au plus » devant une personne qui attend son tour', () => {
  // Seules les arrivées comptent dans une suite (relecture du 2 décembre
  // 2026) : les premiers passages de la soirée de H1 à H4 n'en sont pas. À 1,
  // un nouveau puis un habitué, la plus ancienne attente d'abord.
  const expected = { 0: 'NNNNNNHHHH', 1: 'NHNHNHNHNN', 2: 'NNHNNHNNHH' };
  for (const options of [{}, { tableRotation: true }, { tableRotation: true, weightedTables: true }]) {
    for (const [firstRunMax, kinds] of Object.entries(expected)) {
      const s = new Scheduler({ ...options, firstRunMax: Number(firstRunMax) });
      // Fin de chaque chanson notée, comme au bar (endStage) : l'attente
      // d'un habitué commence à la fin de son titre.
      const play = sched => { const sel = sched.select(); sched.commit(sel); sched.songEnded(sel.ids); sched.endStage(sel); return sel; };
      let n = 1;
      const regulars = ['H1', 'H2', 'H3', 'H4'].map((name, i) => person(s, `R${i}`, name));
      regulars.forEach(p => s.chooseSong(p, song(n++)));
      for (let k = 0; k < regulars.length; k++) play(s);
      regulars.forEach(p => s.chooseSong(p, song(n++)));
      const newcomers = Array.from({ length: 6 }, (_, i) => person(s, `N${i}`, `N${i + 1}`));
      newcomers.forEach(p => s.chooseSong(p, song(n++)));
      const context = `${JSON.stringify(options)}, au plus ${firstRunMax}`;
      const forecast = s.readyView().map(turn => s.people.get(turn.ids[0]).name);
      const sent = [];
      for (let k = 0; k < 10; k++) sent.push(s.people.get(play(s).ids[0]).name);
      assert.deepEqual(sent, forecast, `${context} : l’envoi suit la file annoncée`);
      assert.equal(sent.map(name => name.startsWith('N') ? 'N' : 'H').join(''), kinds, `${context} : ${sent.join(' ')}`);
      assert.deepEqual(sent.filter(name => name.startsWith('H')), ['H1', 'H2', 'H3', 'H4'], context);
    }
  }
});

// Récit du gérant du 30 novembre 2026 : invité en duo en début de soirée, son
// premier titre a attendu près d'une heure, repoussé par chaque arrivée. Un
// duo où l'on est invité ne compte pas comme son passage : son titre reste un
// premier passage, sans partir juste après le duo (deux chansons au moins).
test('invitée d’un duo en début de soirée : son premier titre n’est plus repoussé par chaque arrivée', () => {
  const s = new Scheduler();
  let n = 1;
  const jp = person(s, 'A', 'JP'), lea = person(s, 'B', 'Léa');
  const others = ['X1', 'X2', 'X3'].map((name, i) => person(s, `X${i}`, name));
  const duo = s.inviteDuet(jp, lea.id, song(n++));
  s.answerDuet(lea, true, duo.entryId);
  s.chooseSong(lea, song(n++));
  others.forEach(p => s.chooseSong(p, song(n++)));
  const order = [];
  let arrivals = 0;
  for (let k = 0; k < 12 && !order.some(ids => ids.length === 1 && ids[0] === lea.id); k++) {
    const sel = play(s);
    order.push(sel.ids);
    // Une nouvelle personne arrive pendant chaque chanson.
    const newcomer = person(s, `N${arrivals}`, `Nouveau ${++arrivals}`);
    s.chooseSong(newcomer, song(n++));
  }
  const duoAt = order.findIndex(ids => ids.includes(jp.id) && ids.includes(lea.id));
  const ownAt = order.findIndex(ids => ids.length === 1 && ids[0] === lea.id);
  assert.ok(duoAt >= 0 && ownAt > duoAt, `${order.map(ids => ids.map(id => s.people.get(id).name).join('&')).join(' ')}`);
  assert.ok(ownAt - duoAt >= 3, 'pas juste après le duo : deux chansons au moins entre les deux');
  assert.ok(ownAt - duoAt <= 4, `son titre passe peu après, malgré une arrivée par chanson : ${ownAt - duoAt} passages`);
  assert.equal(lea.duetGuestCount, 1);
});


// Récit du gérant du 1er décembre 2026 : une personne qui vient d'arriver est
// invitée en duo par une autre, nouvelle elle aussi, puis ajoute son propre
// titre. Sans le duo, son titre était 2e ; avec, il partait 26e, comme si le
// duo était son premier titre. Un duo où l'on n'est qu'invitée ne compte pas :
// son titre reste un premier passage, pas juste après le duo : les habitués
// ont tous chanté dans le tour, un seul s'intercale et son passage compte
// pour le tour suivant (dette).
// Case du bar décochée (`guestIsTurn`) : comme avant, il attend la fin du tour.
test('nouvelle invitée en duo par un autre nouveau : son propre titre reste un premier passage', () => {
  for (const options of [{}, { tableRotation: true }, { tableRotation: true, weightedTables: true }, { guestIsTurn: true }]) {
    const s = new Scheduler(options);
    let n = 1;
    const regulars = Array.from({ length: 12 }, (_, i) => person(s, `T${i % 4}`, `H${i + 1}`, 3));
    regulars.forEach(p => s.chooseSong(p, song(n++)));
    regulars.forEach(() => play(s));
    regulars.forEach(p => s.chooseSong(p, song(n++)));
    const inviter = person(s, 'TP', 'Invitant');
    const guest = person(s, 'TN', 'Invitée');
    const duo = s.inviteDuet(inviter, guest.id, song(n++));
    s.answerDuet(guest, true, duo.entryId);
    s.chooseSong(guest, song(n++));
    const label = turn => turn.ids.map(id => s.people.get(id).name).join(' & ');
    const forecast = s.readyView().map(label);
    const context = `${JSON.stringify(options)} : ${forecast.join(', ')}`;
    assert.equal(forecast[0], 'Invitant & Invitée', context);
    const own = forecast.indexOf('Invitée');
    if (options.guestIsTurn) {
      assert.equal(own, forecast.length - 1, `case décochée : son titre attend la fin du tour (${context})`);
      continue;
    }
    // Une chanson de répit, pas en fin de tour : l'habitué qui s'intercale
    // paie sa dette (relectures du 2 décembre 2026).
    assert.equal(own, 2, `son titre part après un habitué intercalé, pas en fin de tour : ${own + 1}e (${context})`);
    const sent = Array.from({ length: own + 1 }, () => label(play(s)));
    assert.deepEqual(sent, forecast.slice(0, own + 1), `${JSON.stringify(options)} : l’envoi suit la file annoncée`);
    assert.equal(guest.duetGuestCount, 1);
    assert.equal(guest.sung, 1);
  }
});

// ---------------------------------------------------------------- relecture du 2 décembre 2026
// Répit après un duo : si tous ceux qui peuvent passer ont déjà chanté dans
// le tour, une seule chanson, celle d'un habitué qui paie sa dette (son
// passage compte pour le tour suivant). Sans dette, des habitués rechantaient
// dans le tour ; sans répit, l'invitée suivait son duo (« Intercaler une table
// qui arrive en nombre » décochée) ; à deux dettes par duo, les habitués
// perdaient un passage au fil des arrivées.
test('répit de l’invitée d’un duo : personne ne rechante dans le tour en attendant son titre', () => {
  for (const options of [{}, { tableRotation: true }, { interleaveArrivals: false }]) {
    const s = new Scheduler(options);
    let n = 1;
    const regulars = ['R1', 'R2', 'R3', 'R4'].map((name, i) => person(s, `R${i}`, name));
    regulars.forEach(p => s.chooseSong(p, song(n++)));
    regulars.forEach(() => play(s));
    regulars.forEach(p => s.chooseSong(p, song(n++)));
    const owner = person(s, 'TO', 'O'), guest = person(s, 'TG', 'G');
    const duo = s.inviteDuet(owner, guest.id, song(n++));
    s.answerDuet(guest, true, duo.entryId);
    s.chooseSong(guest, song(n++));
    const sels = Array.from({ length: 6 }, () => play(s));
    const sung = sels.map(sel => sel.ids.map(id => s.people.get(id).name).join('&'));
    const context = `${JSON.stringify(options)} : ${sung.join(' ')}`;
    // Après le duo : le titre de G et un passage pour chaque habitué, sans
    // personne deux fois ; l'habitué du répit paie sa dette, pas les autres.
    assert.equal(sung[0], 'O&G', context);
    assert.deepEqual([...sung.slice(1)].sort(), ['G', 'R1', 'R2', 'R3', 'R4'], context);
    assert.equal(sung.indexOf('G'), 2, `son titre part une chanson après le duo, pas en fin de tour : ${context}`);
    assert.equal(sels[1].borrowedIds?.length, 1, `passage du répit pris sur le tour suivant : ${context}`);
    assert.ok(sels.slice(3).every(sel => !sel.borrowedIds), `les autres habitués ne paient rien : ${context}`);
  }
});

// Relecture de convergence du 2 décembre 2026 : pendant le répit de
// l'invitée, (1) elle ne remonte pas en invitée d'un autre duo, son premier
// titre passe d'abord ; (2) l'auteur du duo ne rechante pas dans la foulée
// quand il est la seule autre personne qui attend ; (3) une priorité du bar
// ne crée pas de dette ; (4) un duo qui présente un nouveau non plus.
// `*` : passage pris sur le tour suivant (dette).
test('répit de l’invitée d’un duo : ni duo d’un autre, ni auteur qui enchaîne, ni dette sur un geste du bar ou un nouveau', () => {
  const scene = setup => {
    const s = new Scheduler();
    let n = 1;
    const tune = () => song(n++);
    const name = id => s.people.get(id).name;
    const played = [];
    const step = () => {
      const sel = s.select();
      if (!sel) return null;
      s.commit(sel);
      played.push(sel.ids.map(name).join('+') + (sel.borrowedIds?.length ? '*' : ''));
      return sel;
    };
    setup({ s, tune, step });
    return played;
  };
  const guestAgain = scene(({ s, tune, step }) => {
    const [X, Y, P] = ['X', 'Y', 'P'].map(name => person(s, `T${name}`, name));
    const O = person(s, 'A', 'O', 2), G = person(s, 'A', 'G');
    [X, Y, P].forEach(p => s.chooseSong(p, tune()));
    s.inviteDuet(O, G.id, tune());
    for (let k = 0; k < 3; k++) s.songEnded(step().ids);
    const duo = step(); // O+G
    s.chooseSong(G, tune());
    const d = s.inviteDuet(P, G.id, tune());
    s.answerDuet(G, true, d.entryId);
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    s.songEnded(duo.ids);
    for (let k = 0; k < 6; k++) {
      const sel = step();
      if (!sel) break;
      s.songEnded(sel.ids);
      for (const p of [X, Y, O, P]) if (!s.songsOf(p).length) s.chooseSong(p, tune());
    }
  });
  assert.deepEqual(guestAgain, ['X', 'Y', 'P', 'O+G', 'X*', 'G', 'Y', 'O', 'P+G', 'X'], 'son titre avant le duo de P');
  const ownerAlone = scene(({ s, tune, step }) => {
    s.setHeadcount('A', 2); s.setHeadcount('B', 1);
    const [X, O, G] = [['B', 'X'], ['A', 'O'], ['A', 'G']].map(([tableId, name]) => s.join({ tableId, name }));
    s.chooseSong(X, tune());
    s.inviteDuet(O, G.id, tune()); // premier titre d'O : duo avec G, de sa table
    s.chooseSong(O, tune(), 'append'); // second titre d'O, après le duo
    s.songEnded(step().ids);
    const duo = step();
    s.chooseSong(G, tune()); // pendant le duo
    s.songEnded(duo.ids);
    for (let k = 0; k < 2; k++) s.songEnded(step().ids);
  });
  assert.deepEqual(ownerAlone, ['X', 'O+G', 'G', 'O'], 'l’auteur du duo n’enchaîne pas');
  const barPriority = scene(({ s, tune, step }) => {
    const X = person(s, 'B', 'X'), Y = person(s, 'C', 'Y'), O = person(s, 'A', 'O', 2), G = person(s, 'A', 'G');
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    s.inviteDuet(O, G.id, tune());
    for (let k = 0; k < 2; k++) s.songEnded(step().ids);
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    const duo = step();
    s.chooseSong(G, tune()); s.chooseSong(O, tune());
    s.staffMove(Y.id, 0); // « Priorité » pendant le répit
    s.songEnded(duo.ids);
    for (let k = 0; k < 4; k++) { const sel = step(); if (!sel) break; s.songEnded(sel.ids); }
  });
  assert.deepEqual(barPriority, ['X', 'Y', 'O+G', 'Y', 'G', 'X', 'O'], 'la priorité du bar ne crée pas de dette');
  const newcomerDuo = scene(({ s, tune, step }) => {
    const X = person(s, 'B', 'X'), Y = person(s, 'C', 'Y'), W = person(s, 'D', 'W');
    const O = person(s, 'A', 'O', 2), G = person(s, 'A', 'G');
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    s.inviteDuet(O, G.id, tune());
    for (let k = 0; k < 2; k++) s.songEnded(step().ids);
    const duo = step();
    s.chooseSong(G, tune());
    const d = s.inviteDuet(X, W.id, tune()); // W n'est jamais montée sur scène
    s.answerDuet(W, true, d.entryId);
    s.chooseSong(Y, tune());
    s.songEnded(duo.ids);
    for (let k = 0; k < 3; k++) { const sel = step(); if (!sel) break; s.songEnded(sel.ids); }
  });
  assert.deepEqual(newcomerDuo, ['X', 'Y', 'O+G', 'X+W', 'G', 'Y'], 'le duo qui présente W ne crée pas de dette');
});

// Relecture de convergence du 2 décembre 2026, essais des relecteurs : la
// clause du duo pendant le répit, la branche des deux chansons et l'ordre
// fixé par le bar (glisser-déposer) pendant le répit.
const restScene = (options, setup) => {
  const s = new Scheduler(options);
  let n = 1;
  const tune = () => song(n++);
  const name = id => s.people.get(id).name;
  const played = [];
  const step = () => {
    const sel = s.select();
    if (!sel) return null;
    s.commit(sel);
    played.push(sel.ids.map(name).join('+') + (sel.borrowedIds?.length ? '*' : ''));
    return sel;
  };
  setup({ s, tune, step });
  return played;
};
const restPlay = (step, s, k) => { for (let i = 0; i < k; i++) { const sel = step(); if (!sel) break; s.songEnded(sel.ids); } };

test('répit de l’invitée : pas de duo d’un habitué dans un tour neuf ; le duo d’un nouveau, si', () => {
  const reinvited = restScene({}, ({ s, tune, step }) => {
    const [X, Y, P] = ['X', 'Y', 'P'].map(name => person(s, `T${name}`, name));
    const O = person(s, 'A', 'O', 2), G = person(s, 'A', 'G');
    [X, Y, P, O].forEach(p => s.chooseSong(p, tune()));
    restPlay(step, s, 4);
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    s.inviteDuet(O, G.id, tune());
    restPlay(step, s, 2); // X* O+G
    const y = step(); // Y ouvre un tour neuf
    s.chooseSong(G, tune());
    const d = s.inviteDuet(P, G.id, tune()); s.answerDuet(G, true, d.entryId);
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    s.songEnded(y.ids);
    restPlay(step, s, 4);
  });
  assert.deepEqual(reinvited, ['X', 'Y', 'P', 'O', 'X*', 'O+G', 'Y', 'G', 'X*', 'P+G', 'Y']);
  const newcomer = restScene({ interleaveArrivals: false }, ({ s, tune, step }) => {
    const X = person(s, 'B', 'X'), Y = person(s, 'C', 'Y'), O = person(s, 'A', 'O', 2), G = person(s, 'A', 'G');
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    s.inviteDuet(O, G.id, tune());
    restPlay(step, s, 2);
    const duo = step();
    s.chooseSong(G, tune());
    const N = person(s, 'D', 'N');
    const d = s.inviteDuet(N, G.id, tune()); s.answerDuet(G, true, d.entryId);
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    s.songEnded(duo.ids);
    restPlay(step, s, 4);
  });
  assert.deepEqual(newcomer, ['X', 'Y', 'O+G', 'N+G', 'X', 'Y', 'G']);
});

test('répit de l’invitée : deux chansons quand un passage dont personne n’a encore chanté dans le tour peut partir', () => {
  for (const spacingSongs of [0, 1]) {
    const played = restScene({ spacingSongs }, ({ s, tune, step }) => {
      const X = person(s, 'TX', 'X'), Y = person(s, 'TY', 'Y'), R = person(s, 'TR', 'R');
      const O = person(s, 'A', 'O', 2), G = person(s, 'A', 'G');
      [X, Y, R].forEach(p => s.chooseSong(p, tune()));
      restPlay(step, s, 3);
      s.chooseSong(X, tune()); s.chooseSong(Y, tune());
      restPlay(step, s, 1);
      s.inviteDuet(O, G.id, tune());
      const duo = step();
      s.chooseSong(G, tune()); s.chooseSong(R, tune());
      s.songEnded(duo.ids);
      restPlay(step, s, 3);
    });
    assert.deepEqual(played, ['X', 'Y', 'R', 'X', 'O+G', 'Y', 'R', 'G'], `spacingSongs ${spacingSongs}`);
  }
});

test('répit de l’invitée : un glisser-déposer du bar ne crée pas de dette', () => {
  const played = restScene({}, ({ s, tune, step }) => {
    const X = person(s, 'B', 'X'), Y = person(s, 'C', 'Y'), O = person(s, 'A', 'O', 2), G = person(s, 'A', 'G');
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    s.inviteDuet(O, G.id, tune());
    restPlay(step, s, 2);
    s.chooseSong(X, tune()); s.chooseSong(Y, tune());
    const duo = step();
    s.chooseSong(G, tune()); s.chooseSong(O, tune());
    s.staffMove(Y.id, 1); // glissé, pas « Priorité »
    s.songEnded(duo.ids);
    restPlay(step, s, 4);
  });
  assert.deepEqual(played, ['X', 'Y', 'O+G', 'X', 'Y', 'G', 'O']);
});

// Contre-relecture du 2 décembre 2026 : une invitée déjà montée sur scène en
// invitée d'un duo n'est pas « présentée » de nouveau par un autre duo où
// elle n'est qu'invitée. Ce duo passait devant Q, qui n'avait pas chanté
// dans le tour, et son auteur R1 y rechantait sans dette.
test('duo avec une invitée déjà montée sur scène : pas devant ceux qui n’ont pas chanté dans le tour', () => {
  const s = new Scheduler();
  let n = 1;
  const tune = () => song(n++);
  const name = id => s.people.get(id).name;
  const seq = [];
  const step = () => {
    const sel = s.select();
    if (!sel) return null;
    s.commit(sel); s.songEnded(sel.ids);
    seq.push(sel.ids.map(name).join('+') + (sel.borrowedIds?.length ? '*' : '') + (sel.newPersonRound ? '|' : ''));
    return sel;
  };
  const R1 = s.join({ tableId: 'A', name: 'R1', headcount: 1 });
  const R2 = s.join({ tableId: 'B', name: 'R2', headcount: 2 });
  const D = s.join({ tableId: 'B', name: 'D', headcount: 2 });
  const S = ['S1', 'S2', 'S3'].map((nm, i) => s.join({ tableId: `E${i}`, name: nm, headcount: 1 }));
  const Q = s.join({ tableId: 'C', name: 'Q', headcount: 1 });
  [R1, R2, ...S, Q].forEach(p => s.chooseSong(p, tune()));
  for (let k = 0; k < 6; k++) step(); // tour 1
  s.chooseSong(R1, tune()); step(); // tour 2 : R1
  s.inviteDuet(R2, D.id, tune()); step(); // R2+D, D seulement invitée
  S.forEach(p => s.chooseSong(p, tune()));
  for (let k = 0; k < 3; k++) step();
  s.chooseSong(Q, tune()); // Q attend son passage du tour 2
  const d2 = s.inviteDuet(R1, D.id, tune()); // R1, déjà passé dans le tour 2, invite D
  s.answerDuet(D, true, d2.entryId);
  assert.deepEqual(s.readyView().map(t => t.ids.map(name).join('+')), ['Q', 'R1+D'], 'file annoncée');
  step(); step();
  assert.deepEqual(seq.slice(-2), ['Q', 'R1+D|'], 'Q d’abord, puis le duo de R1 ouvre le tour suivant');
});

// Une invitée déjà montée sur scène reste nouvelle pour son premier titre à
// elle, même en duo avec un habitué : ce duo passe avant un retour (règle 1).
test('premier titre en duo d’une invitée déjà montée sur scène : il passe avant un retour', () => {
  const played = restScene({}, ({ s, tune, step }) => {
    const R1 = person(s, 'A', 'R1'), R2 = person(s, 'B', 'R2', 2), N = person(s, 'B', 'N', 2);
    const S = ['S1', 'S2', 'S3'].map((nm, i) => person(s, `E${i}`, nm)), Q = person(s, 'C', 'Q');
    [R1, R2, ...S, Q].forEach(p => s.chooseSong(p, tune()));
    restPlay(step, s, 6); // tour 1
    s.chooseSong(R1, tune()); restPlay(step, s, 1); // tour 2 : R1
    s.inviteDuet(R2, N.id, tune()); restPlay(step, s, 1); // R2+N : N seulement invitée
    S.forEach(p => s.chooseSong(p, tune())); restPlay(step, s, 3);
    s.chooseSong(Q, tune()); // Q attend son passage du tour 2
    const d = s.inviteDuet(N, R1.id, tune()); s.answerDuet(R1, true, d.entryId); // premier titre de N
    restPlay(step, s, 2);
  });
  assert.deepEqual(played.slice(-2), ['N+R1', 'Q']);
});

// Contre-relecture du 2 décembre 2026 : pendant le répit d'une invitée, le
// duo d'un habitué déjà passé dans le tour, avec une invitée qui n'a chanté
// aucun de ses titres mais est déjà montée sur scène dans ce tour, ne fait
// monter personne de neuf dans le tour : il est pris sur le tour suivant.
test('répit de l’invitée : le duo d’un habitué avec une invitée déjà montée dans le tour est pris sur le tour suivant', () => {
  const played = restScene({}, ({ s, tune, step }) => {
    const R1 = person(s, 'A', 'R1'), R2 = person(s, 'B', 'R2', 2), D = person(s, 'B', 'D', 2);
    const O = person(s, 'C', 'O', 2), G = person(s, 'C', 'G', 2);
    const S = ['S1', 'S2', 'S3'].map((nm, i) => person(s, `E${i}`, nm));
    [R1, R2, O, ...S].forEach(p => s.chooseSong(p, tune()));
    restPlay(step, s, 6); // tour 1
    s.chooseSong(R1, tune()); restPlay(step, s, 1); // tour 2 : R1
    s.inviteDuet(R2, D.id, tune()); restPlay(step, s, 1); // R2+D : D montée en invitée dans le tour
    S.forEach(p => s.chooseSong(p, tune())); restPlay(step, s, 3);
    s.inviteDuet(O, G.id, tune());
    const duo = step(); // O+G
    s.chooseSong(G, tune());
    const d = s.inviteDuet(R1, D.id, tune()); s.answerDuet(D, true, d.entryId);
    s.songEnded(duo.ids);
    restPlay(step, s, 2);
  });
  assert.deepEqual(played.slice(-3), ['O+G', 'R1+D*', 'G']);
});

// Contre-relecture du 2 décembre 2026 : le premier titre d'une nouvelle ne
// paie jamais la dette du répit, même quand ses passages en invitée comptent
// déjà pour son tour (aucun plafond de passages par tour).
test('répit de l’invitée : le premier titre d’une nouvelle déjà invitée deux fois dans le tour ne crée pas de dette', () => {
  const played = restScene({ roundAppearanceCap: 0 }, ({ s, tune, step }) => {
    const [A, B, C, D, E] = ['A', 'B', 'C', 'D', 'E'].map(name => person(s, `T${name}`, name));
    const N = person(s, 'TN', 'N'), G = person(s, 'TG', 'G');
    const invite = (owner, guest) => { const d = s.inviteDuet(owner, guest.id, tune()); s.answerDuet(guest, true, d.entryId); };
    [A, B, C, D, E].forEach(p => s.chooseSong(p, tune(), 'append'));
    restPlay(step, s, 5); // tour 1
    [C, D, E].forEach(p => s.chooseSong(p, tune(), 'append'));
    restPlay(step, s, 1); // tour 2 : C
    invite(A, N); invite(B, N);
    restPlay(step, s, 4); // A+N, D, E, B+N : N invitée deux fois dans le tour
    s.chooseSong(N, tune(), 'append');
    invite(D, G);
    [A, B, C, E].forEach(p => s.chooseSong(p, tune(), 'append'));
    restPlay(step, s, 1); // D+G : répit de G
    s.chooseSong(G, tune(), 'append');
    restPlay(step, s, 2);
  });
  assert.deepEqual(played, ['A', 'B', 'C', 'D', 'E', 'C', 'A+N', 'D', 'E', 'B+N', 'D+G', 'N', 'G']);
});

// Suites de premiers passages (case du duo invité, « Nouveaux de suite au
// plus ») : n'y comptent que les arrivées, des personnes qui ont demandé leur
// titre après le début de l'attente, à l'heure de la demande de leur premier
// titre (pas une demande faite depuis).
test('invitée d’un duo : son premier titre attend les tables qui ont demandé avant elle', () => {
  const s = new Scheduler();
  let n = 1;
  const a = person(s, 'A', 'A'), b = person(s, 'B', 'B');
  const duo = s.inviteDuet(a, b.id, song(n++));
  s.answerDuet(b, true, duo.entryId);
  const others = ['D', 'F', 'H', 'J', 'L'].map(name => person(s, `T${name}`, name));
  others.slice(0, 3).forEach(p => s.chooseSong(p, song(n++)));
  s.chooseSong(b, song(n++)); // B demande son titre après D, F et H, avant J et L
  others.slice(3).forEach(p => s.chooseSong(p, song(n++)));
  const order = Array.from({ length: 7 }, () => play(s).ids.map(id => s.people.get(id).name).join('&'));
  // Le duo a servi la table de B dans le cycle : J et L, pas encore servies,
  // passent d'abord ; D, F et H ne sont pas des arrivées après sa demande.
  assert.deepEqual(order, ['A&B', 'D', 'F', 'H', 'J', 'L', 'B']);
});

test('nouveaux de suite au plus : un titre redemandé ne change pas la suite d’arrivées', () => {
  const order = again => {
    const s = new Scheduler({ firstRunMax: 1 });
    let n = 1;
    const regulars = ['H1', 'H2', 'H3', 'H4'].map((name, i) => person(s, `R${i}`, name));
    regulars.forEach(p => s.chooseSong(p, song(n++)));
    regulars.forEach(() => play(s));
    regulars.filter(p => again.includes(p.name)).forEach(p => s.chooseSong(p, song(n++)));
    s.chooseSong(person(s, 'N', 'N1'), song(n++));
    return s.readyView().map(turn => s.people.get(turn.ids[0]).name).filter(name => name === 'H1' || name === 'N1');
  };
  assert.deepEqual(order(['H1', 'H2', 'H3', 'H4']), order(['H1', 'H2', 'H3']));
});

test('nouveaux de suite au plus, case du duo décochée : un duo de deux nouveaux compte pour un premier passage', () => {
  const s = new Scheduler({ firstRunMax: 1, guestIsTurn: true });
  let n = 1;
  const regulars = ['R1', 'R2', 'R3', 'R4'].map((name, i) => person(s, `R${i}`, name));
  regulars.forEach(p => s.chooseSong(p, song(n++)));
  regulars.forEach(() => play(s));
  regulars.forEach(p => s.chooseSong(p, song(n++)));
  const n1 = person(s, 'N1', 'N1'), n2 = person(s, 'N2', 'N2'), n3 = person(s, 'N3', 'N3');
  const duo = s.inviteDuet(n1, n2.id, song(n++));
  s.answerDuet(n2, true, duo.entryId);
  s.chooseSong(n3, song(n++));
  const order = Array.from({ length: 2 }, () => play(s).ids.map(id => s.people.get(id).name).join('&'));
  assert.deepEqual(order, ['N1&N2', 'R1']);
});

// Même case décochée : un duo de deux nouveaux compte à l'heure de sa
// demande, faite par son auteur. La demande que fait ensuite l'invitée pour
// son propre titre, avant ou après le duo, n'en fait pas une arrivée
// (relecture du 2 décembre 2026 : l'ordre changeait selon qu'elle
// redemandait ou non, et la file annoncée ne suivait pas l'envoi). Demandé
// après la fin de R1, le duo en est une : R1 passe juste après lui.
test('nouveaux de suite au plus, case du duo décochée : un duo compte à l’heure de la demande de son auteur', () => {
  const run = (guestAsks, duoLate = false) => {
    const s = new Scheduler({ firstRunMax: 1, guestIsTurn: true });
    let n = 1, onStage = null;
    const label = turn => turn.ids.map(id => s.people.get(id).name).join('&');
    // Envoi du passage suivant pendant la chanson en cours, dont la fin est
    // notée à son début (endStage), comme au bar.
    const step = () => {
      const sel = s.select();
      s.commit(sel);
      if (onStage) { s.songEnded(onStage.ids); s.endStage(onStage); }
      s.recordStage(sel);
      onStage = sel;
      return label(sel);
    };
    const rs = ['R1', 'R2', 'R3', 'R4'].map((name, i) => person(s, `R${i}`, name));
    rs.forEach(p => s.chooseSong(p, song(n++)));
    const sung = [step()]; // R1 sur scène
    s.chooseSong(rs[0], song(n++)); // R1 redemande pendant sa chanson
    const n1 = person(s, 'N1', 'N1'), n2 = person(s, 'N2', 'N2');
    const invite = () => s.answerDuet(n2, true, s.inviteDuet(n1, n2.id, song(n++)).entryId);
    if (!duoLate) invite(); // demandé pendant la chanson de R1
    sung.push(step()); // R2 ; fin de R1 : son attente commence
    if (duoLate) invite();
    s.chooseSong(person(s, 'N3', 'N3'), song(n++));
    if (guestAsks === 'avant le duo') s.chooseSong(n2, song(n++));
    sung.push(step(), step()); // R3, R4
    const forecast = s.readyView().map(label);
    sung.push(step()); // le duo
    if (guestAsks === 'après le duo') s.chooseSong(n2, song(n++));
    const next = s.readyView().map(label);
    const sent = next.map(() => step());
    return { sung, forecast, next: next.filter(name => name !== 'N2'), sent };
  };
  const quiet = run(null);
  assert.deepEqual(quiet.sung, ['R1', 'R2', 'R3', 'R4', 'N1&N2']);
  assert.deepEqual(quiet.next, ['N3', 'R1'], 'le duo, demandé avant la fin de R1, n’est pas une arrivée');
  for (const guestAsks of ['avant le duo', 'après le duo']) {
    const r = run(guestAsks);
    assert.deepEqual(r.sung, quiet.sung, guestAsks);
    assert.deepEqual(r.next, quiet.next, `${guestAsks} : ${r.next.join(' ')}`);
    assert.deepEqual([r.sung.at(-1), ...r.sent].slice(0, r.forecast.length), r.forecast,
      `${guestAsks} : l’envoi suit la file annoncée avant le duo`);
  }
  const late = run('avant le duo', true);
  assert.deepEqual(late.sung, quiet.sung);
  assert.deepEqual(late.next, ['R1', 'N3'], 'demandé après la fin de R1, le duo est une arrivée');
  assert.deepEqual([late.sung.at(-1), ...late.sent].slice(0, late.forecast.length), late.forecast,
    'duo demandé après la fin de R1 : l’envoi suit la file annoncée avant le duo');
});

// « Céder sa place » et un geste du bar gardé au moment d'une invitation :
// même règle que la file, un duo où l'on n'est qu'invité ne compte pas.
test('céder sa place : une invitée de duo qui n’a chanté aucun de ses titres cède son premier passage', () => {
  const s = new Scheduler();
  let n = 1;
  const host = person(s, 'A', 'Hôte');
  const lea = person(s, 'B', 'Léa', 2), max = person(s, 'B', 'Max');
  const fillers = ['X1', 'X2', 'X3'].map((name, i) => person(s, `C${i}`, name));
  const duo = s.inviteDuet(host, lea.id, song(n++));
  s.answerDuet(lea, true, duo.entryId);
  play(s); // le duo : Léa monte sur scène en invitée
  fillers.forEach(p => s.chooseSong(p, song(n++)));
  for (let k = 0; k < 3; k++) play(s); // fin du répit et de l'espacement
  s.chooseSong(lea, song(n++));
  s.chooseSong(max, song(n++));
  const order = () => s.readyView().map(turn => s.people.get(turn.ids[0]).name);
  assert.deepEqual(order(), ['Léa', 'Max']);
  s.giveSpot(lea, max.id);
  assert.deepEqual(order(), ['Max', 'Léa'], 'la place cédée change l’ordre annoncé');
});

test('céder sa place : ni à soi-même, ni à quelqu’un marqué « Parti »', () => {
  const s = new Scheduler();
  let n = 1;
  const lea = person(s, 'B', 'Léa', 2), max = person(s, 'B', 'Max');
  s.chooseSong(lea, song(n++));
  s.chooseSong(max, song(n++));
  const order = () => s.readyView().map(turn => s.people.get(turn.ids[0]).name);
  assert.throws(() => s.giveSpot(lea, lea.id), /propre place/);
  s.leave(max, 'staff');
  assert.throws(() => s.giveSpot(lea, max.id), /marquée partie/);
  assert.deepEqual(order(), ['Léa']);
  assert.equal(max.givenWait, undefined, 'aucune attente gardée pour son retour');
});

// Seconde relecture du 2 décembre 2026 : le premier titre d'une invitée de
// duo dont la table est déjà passée dans le cycle passe devant les tables
// nouvelles une fois doublé par deux arrivées (`guested`). Ce droit est le
// sien : sa place ne se cède pas. Cédée, elle reculait derrière les tables
// nouvelles sans que la personne qui la recevait y arrive ; transmis, ce droit
// se recopiait à toute sa table, à chaque nouvelle cession.
test('céder sa place : une invitée de duo dont la table est passée dans le cycle garde la place que son duo lui donne', () => {
  const s = new Scheduler();
  let n = 1;
  const play = () => { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); s.endStage(sel); return sel; };
  const label = turn => turn.ids.map(id => s.people.get(id).name).join('&');
  const host = person(s, 'A', 'Hôte');
  const lea = person(s, 'B', 'Léa', 2), max = person(s, 'B', 'Max');
  const duo = s.inviteDuet(host, lea.id, song(n++));
  s.answerDuet(lea, true, duo.entryId);
  s.chooseSong(person(s, 'X', 'X1'), song(n++));
  play(); // le duo : tables A et B servies dans le cycle, X1 attend encore
  s.chooseSong(lea, song(n++));
  ['C1', 'D1'].forEach(name => s.chooseSong(person(s, name[0], name), song(n++)));
  s.chooseSong(max, song(n++)); // Max demande après C1 et D1
  ['E1', 'F1'].forEach(name => s.chooseSong(person(s, name[0], name), song(n++)));
  for (let k = 0; k < 3; k++) play(); // X1, C1, D1 : Léa doublée par deux arrivées
  const view = () => s.readyView().map(label);
  assert.deepEqual(view(), ['Léa', 'E1', 'F1', 'Max'], 'doublée par C1 et D1, Léa passe devant les tables nouvelles');
  assert.throws(() => s.giveSpot(lea, max.id), /vient de ton duo/);
  assert.deepEqual(view(), ['Léa', 'E1', 'F1', 'Max'], 'refusée, la cession ne change rien');
  assert.deepEqual(view().map(() => label(play())), ['Léa', 'E1', 'F1', 'Max'], 'l’envoi suit la file annoncée');
});

test('geste du bar gardé : une invitée qui n’a été qu’invitée ne fait pas perdre sa ligne à un nouveau', () => {
  const s = new Scheduler(), P = {};
  let n = 1;
  const t = () => song(n++);
  const join = name => { P[name] = s.join({ tableId: name, name, headcount: 1 }); return P[name]; };
  ['R1', 'R2', 'R3', 'G'].forEach(join);
  const d = s.inviteDuet(P.R1, P.G.id, t());
  s.answerDuet(P.G, true, d.entryId);
  s.chooseSong(P.R2, t()); s.chooseSong(P.R3, t());
  play(s); play(s); play(s);
  ['R1', 'R2', 'R3'].forEach(name => s.chooseSong(P[name], t()));
  play(s); play(s);
  ['O', 'E', 'F', 'H'].forEach(name => s.chooseSong(join(name), t()));
  const before = s.manualOverrideState({ deferrals: true });
  s.staffMove(P.H.id, 1, [], null);
  s.recordManualChange({ kind: 'move', personId: P.H.id, name: 'H', from: 4, to: 2, before, native: 'a'.repeat(64) });
  const o = s.inviteDuet(P.O, P.G.id, t());
  s.reorderSongs(P.O, o.entryId, 0);
  s.answerDuet(P.G, true, o.entryId);
  assert.ok(s.manualOrder.includes(P.O.id), 'la ligne de O, gardée devant le geste, reste en place');
});

// Timefold : un changement de ces réglages demande un nouveau calcul.
test('empreinte du solveur : « Nouveaux de suite au plus » et la case du duo invité en font partie', () => {
  const s = new Scheduler();
  const fp = s.solverContextFingerprint();
  s.opts.firstRunMax = 2;
  assert.notEqual(s.solverContextFingerprint(), fp);
  s.opts.firstRunMax = 0;
  s.opts.guestIsTurn = true;
  assert.notEqual(s.solverContextFingerprint(), fp);
});

// Valeurs abîmées (sauvegarde, rejeu) : celles d'origine, comme les lit la file.
test('réglages abîmés : nouveaux de suite et case du duo invité reprennent leur valeur d’origine', () => {
  const s = new Scheduler({ firstRunMax: '3', guestIsTurn: 'oui' });
  assert.equal(s.opts.firstRunMax, 0);
  assert.equal(s.opts.guestIsTurn, false);
  const ok = new Scheduler({ firstRunMax: 2, guestIsTurn: true });
  assert.deepEqual([ok.opts.firstRunMax, ok.opts.guestIsTurn], [2, true]);
});
