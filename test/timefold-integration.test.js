'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');
const { TimefoldBridge } = require('../solver/bridge');
// Modes par tours : ce fichier juge leurs règles (test/rotation-classique.js).
require('./rotation-classique').classicRotation();

const JAR = path.join(__dirname, '..', 'solver', 'target', 'karafun-solver.jar');

// En « Chacun son tour », deux premiers passages partent dans l'ordre d'ajout,
// avant tout plan (constat du 25 octobre) : les essais de plan qui suivent
// tournent en « Tables à tour de rôle », où deux tables à part égale sont
// départagées par le plan.
test('un plan Timefold admissible décide réellement avant le repli historique', () => {
  const s = new Scheduler({ tableRotation: true });
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(a, { songId: 1001, title: 'Titre A', artist: 'Test' });
  s.chooseSong(b, { songId: 1002, title: 'Titre B', artist: 'Test' });
  const baseline = s.presenceView();
  assert.equal(baseline.length, 2);
  const other = baseline[1];
  s.solverPlan = { version: s.version, ranks: new Map([
    [other.entryId, 0], [baseline[0].entryId, 1],
  ]) };
  assert.equal(s.readyView()[0].entryId, other.entryId,
    'le solveur change le premier passage si ses contraintes préfèrent l’autre titre');
  assert.equal(s.select().song.entryId, other.entryId);
  s.reservedNext = { personId: baseline[0].ids[0], reservedAt: Date.now() };
  assert.equal(s.select().song.entryId, baseline[0].entryId,
    'le prochain annoncé garde sa garantie malgré le plan');
});

test('échec du solveur : repli disponible et erreur visible au bar', async () => {
  const s = new Scheduler();
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(a, { songId: 1001, title: 'Titre A', artist: 'Test' });
  s.chooseSong(b, { songId: 1002, title: 'Titre B', artist: 'Test' });
  s.solverBridge = { available: true, lastError: null,
    solve: async () => { throw new Error('JVM indisponible'); } };
  assert.equal(await s.whenPlanReady(), false);
  assert.equal(s.solverStatus().fallbackLastError, 'JVM indisponible');
  assert.equal(s.solverStatus().pending, false);
  assert.ok(s.select(), 'le repli hors Java continue la soirée');
});

test('la présence du prochain est annoncée tout de suite et le plan Timefold ne la change plus', async () => {
  const s = new Scheduler({ requirePresence: true });
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(a, { songId: 1001, title: 'Titre A', artist: 'Test' });
  s.chooseSong(b, { songId: 1002, title: 'Titre B', artist: 'Test' });
  const baseline = s.presenceView();
  let finish;
  s.solverBridge = { available: true, lastError: null,
    solve: request => new Promise(resolve => {
      finish = () => resolve({ requestId: request.requestId,
        order: baseline.map(item => item.entryId).reverse() });
    }) };
  const announced = s.reservePresenceNext();
  assert.ok(announced, 'aucune attente de Java pour annoncer le prochain');
  assert.equal(announced.ids[0], baseline[0].ids[0]);
  assert.equal(s.solverStatus().pending, true, 'Timefold continue en arrière-plan');
  finish();
  await s.solverPromise;
  assert.equal(s.reservePresenceNext().ids[0], announced.ids[0],
    'le résultat de Timefold ne retire pas l’annonce faite à la personne');
});

test('une note pendant le calcul ne relance pas Timefold et son résultat est publié une seule fois', async () => {
  const s = new Scheduler({ tableRotation: true });
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(a, { songId: 1011, title: 'A', artist: 'Test' });
  s.chooseSong(b, { songId: 1012, title: 'B', artist: 'Test' });
  const original = s.readyView().map(item => item.entryId);
  let finish, calls = 0;
  s.solverBridge = { available: true, lastError: null, solve: request => {
    calls++;
    assert.equal(request.budgetMs, 3000, 'une petite file obtient trois secondes');
    return new Promise(resolve => {
      finish = () => resolve({ requestId: request.requestId, order: [...original].reverse() });
    });
  } };
  assert.equal(s.select()?.song.entryId, original[0], 'l’ordre local répond sans attendre Java');
  assert.equal(s.solverStatus().pending, true, 'le calcul Timefold est signalé en cours');
  s.note('Une information du bar sans effet sur la file');
  s.select();
  assert.equal(calls, 1, 'une note ne lance pas une seconde optimisation');
  // Mesure de qualité simulée : l'ordre de Timefold est ici meilleur.
  s._planMetric = slots => slots[0]?.entryId === original[1] ? 0 : 1000;
  finish();
  assert.equal(await s.solverPromise, true, 'la réponse reste valable malgré le journal');
  assert.equal(s.solverStatus().plan, 'timefold');
  assert.equal(s.solverStatus().lastRun.improved, true);
  assert.deepEqual(s.readyView().map(item => item.entryId), [...original].reverse());
  s.note('Autre information sans effet sur la file');
  assert.deepEqual(s.readyView().map(item => item.entryId), [...original].reverse(),
    'un rafraîchissement de version ne déplace pas la file publiée');
  assert.equal(calls, 1, 'un état de file inchangé n’est pas recalculé en boucle');
});

test('à qualité égale, Timefold confirme l’ordre affiché sans le bouleverser', async () => {
  const s = new Scheduler();
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(a, { songId: 1021, title: 'A', artist: 'Test' });
  s.chooseSong(b, { songId: 1022, title: 'B', artist: 'Test' });
  const original = s.readyView().map(item => item.entryId);
  let finish;
  s.solverBridge = { available: true, lastError: null, solve: request => new Promise(resolve => {
    finish = () => resolve({ requestId: request.requestId, order: [...original].reverse() });
  }) };
  s.select();
  finish();
  assert.equal(await s.solverPromise, true);
  assert.equal(s.solverStatus().plan, 'confirmed');
  assert.equal(s.solverStatus().lastRun.improved, false);
  assert.deepEqual(s.readyView().map(item => item.entryId), original);
});

test('une modification réelle annule l’ancien plan ; 90 titres disposent de 15 secondes', async () => {
  const s = new Scheduler();
  const people = [];
  for (let i = 0; i < 60; i++) {
    const p = s.join({ tableId: `T${Math.floor(i / 10)}`, name: `P${i}`, headcount: 10 });
    people.push(p);
    s.chooseSong(p, { songId: 2000 + i, title: `Titre ${i}`, artist: 'Test' });
  }
  const finishes = [];
  const requests = [];
  s.solverBridge = { available: true, lastError: null, solve: request => {
    requests.push(request);
    return new Promise(resolve => finishes.push(order =>
      resolve({ requestId: request.requestId, order })));
  } };
  const old = s.whenPlanReady();
  assert.equal(requests[0].budgetMs, 15000);
  for (let i = 0; i < 30; i++) s.chooseSong(people[i], {
    songId: 3000 + i, title: `Reprise ${i}`, artist: 'Test',
  }, 'append');
  const current = s.whenPlanReady();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].budgetMs, 15000);
  finishes[0](requests[0].performances.map(row => row.id).reverse());
  assert.equal(await old, false, 'un ancien résultat ne déplace jamais le nouvel état');
  assert.equal(s.solverPlan, null);
  finishes[1](requests[1].performances.map(row => row.id));
  assert.equal(await current, true);
  assert.equal(s.readyView().length, 90);
});

test('file créée à partir du vide : choix immédiat, le calcul approfondi ne déplace pas le prochain', async () => {
  const s = new Scheduler();
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  s.chooseSong(a, { songId: 4001, title: 'A', artist: 'Test' });
  let calls = 0;
  const finishes = [];
  s.solverBridge = { available: true, lastError: null, solve: request => {
    calls++;
    return new Promise(resolve => finishes.push(order =>
      resolve({ requestId: request.requestId, order })));
  } };
  assert.equal(s.select()?.ids[0], a.id, 'un seul titre part sans attendre Timefold');
  assert.equal(calls, 0);
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(b, { songId: 4002, title: 'B', artist: 'Test' });
  assert.ok(s.select(), 'deux titres : l’ordre local répond immédiatement');
  assert.equal(s.solverStatus().blockingNext, false, 'plus aucune fenêtre d’attente');
  const next = s.reserveNext();
  assert.ok(next, 'un départ reste possible même si le deep solve continue');
  assert.equal(s.reservedNext.personId, next.ids[0]);
  assert.equal(calls, 1, 'la réservation du prochain réalise le plan : pas de nouveau calcul');
  const other = next.ids[0] === a.id ? b : a;
  s._planMetric = slots => slots[0]?.ids[0] === other.id ? 0 : 1000;
  finishes[0]([other.song.entryId, next.song.entryId]);
  await s.solverPromise;
  assert.equal(s.select().ids[0], next.ids[0], 'Timefold ne déplace pas le prochain annoncé');
});

test('la confirmation de présence réserve le prochain sans attendre Timefold', async () => {
  const s = new Scheduler({ requirePresence: true });
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(a, { songId: 4101, title: 'A', artist: 'Test' });
  s.chooseSong(b, { songId: 4102, title: 'B', artist: 'Test' });
  s.solverBridge = { available: true, lastError: null,
    solve: () => new Promise(() => {}) };
  const announced = s.reservePresenceNext();
  assert.ok(announced);
  assert.equal(s.reservedNext.personId, announced.ids[0]);
  assert.equal(s.reservePresenceNext().ids[0], announced.ids[0],
    'la même personne reçoit la notification malgré le calcul approfondi');
});

test('les arrivées répétées ne bloquent jamais la première chanson', () => {
  const s = new Scheduler();
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(a, { songId: 4201, title: 'A', artist: 'Test' });
  s.chooseSong(b, { songId: 4202, title: 'B', artist: 'Test' });
  const requests = [];
  s.solverBridge = { available: true, lastError: null, solve: request => {
    requests.push(request);
    return new Promise(() => {});
  } };
  assert.ok(s.select());
  for (let i = 0; i < 5; i++) {
    const p = s.join({ tableId: `N${i}`, name: `N${i}`, headcount: 1 });
    if (i % 2 === 0) s.chooseSong(p, {
      songId: 4300 + i, title: `N${i}`, artist: 'Test',
    });
    s.whenPlanReady();
    assert.ok(s.select(), 'le bar peut toujours envoyer un titre pendant le calcul');
  }
  assert.equal(requests.length, 4,
    'les inscriptions sans chanson ne lancent pas une optimisation inutile');
});

test('un invité sans ticket reste dans l’empreinte physique du plan', async () => {
  const s = new Scheduler();
  const a = s.join({ tableId: '1', name: 'A', headcount: 2 });
  const guest = s.join({ tableId: '1', name: 'Invité', headcount: 2 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.inviteDuet(a, guest.id, { songId: 4401, title: 'Duo', artist: 'Test' });
  s.chooseSong(b, { songId: 4402, title: 'Solo', artist: 'Test' });
  const requests = [];
  s.solverBridge = { available: true, lastError: null, solve: request => {
    requests.push(request);
    return new Promise(() => {});
  } };
  s.whenPlanReady();
  assert.equal(requests.length, 1);
  const unrelated = s.join({ tableId: '3', name: 'Sans chanson', headcount: 1 });
  assert.ok(unrelated);
  s.whenPlanReady();
  assert.equal(requests.length, 1, 'inscription sans titre : même problème de planification');
  guest.duetGuestCount = (guest.duetGuestCount || 0) + 1;
  s.version++;
  s.whenPlanReady();
  assert.equal(requests.length, 2, 'l’historique physique de l’invité change bien le score');
});

test('état A→B→A : aucune ancienne réponse ne remplace ni n’efface le nouveau calcul A', async () => {
  const s = new Scheduler();
  const a = s.join({ tableId: '1', name: 'A', headcount: 1 });
  const b = s.join({ tableId: '2', name: 'B', headcount: 1 });
  s.chooseSong(a, { songId: 4501, title: 'A', artist: 'Test' });
  s.chooseSong(b, { songId: 4502, title: 'B', artist: 'Test' });
  const jobs = [];
  s.solverBridge = { available: true, lastError: null, solve: request =>
    new Promise((resolve, reject) => jobs.push({ request, resolve, reject })) };
  const oldA = s.whenPlanReady();
  s.opts.tableRotation = true;
  const oldB = s.whenPlanReady();
  s.opts.tableRotation = false;
  const currentA = s.whenPlanReady();
  assert.equal(jobs.length, 3);
  jobs[0].resolve({ requestId: jobs[0].request.requestId,
    order: jobs[0].request.performances.map(row => row.id).reverse() });
  jobs[1].reject(new Error('Ancien plan remplacé'));
  assert.equal(await oldA, false);
  assert.equal(await oldB, false);
  assert.equal(s.solverPlan, null);
  assert.equal(s.solverStatus().pending, true,
    'la résolution et le rejet périmés conservent le nouveau calcul en cours');
  jobs[2].resolve({ requestId: jobs[2].request.requestId,
    order: jobs[2].request.performances.map(row => row.id) });
  assert.equal(await currentA, true);
  assert.equal(s.solverStatus().pending, false);
  assert.equal(s.solverStatus().fallbackLastError, null);
});

test('pont Timefold : A puis B puis C remplacés, la JVM reste chaude et seul C répond', async () => {
  const workers = [];
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.inputs = [];
    child.stdin.write = line => { child.inputs.push(JSON.parse(line)); };
    child.kill = () => { child.killed = true; };
    workers.push(child);
    return child;
  };
  const bridge = new TimefoldBridge({ jar: 'faux.jar', java: 'faux',
    spawn: fakeSpawn, settleMs: 0 });
  const tick = () => new Promise(resolve => setTimeout(resolve, 5));
  try {
    const a = bridge.solve({ requestId: 'A' });
    await tick();
    assert.equal(workers.length, 1);
    const b = bridge.solve({ requestId: 'B' });
    await assert.rejects(a, /remplacé/);
    await tick();
    const c = bridge.solve({ requestId: 'C' });
    await assert.rejects(b, /remplacé/);
    await tick();
    assert.equal(workers.length, 1, 'un seul processus Java pour toute la soirée');
    assert.notEqual(workers[0].killed, true, 'la JVM n’est pas redémarrée à chaque changement');
    assert.deepEqual(workers[0].inputs.map(input => input.requestId), ['A', 'B', 'C'],
      'chaque nouvelle ligne interrompt la recherche précédente côté Java');
    workers[0].stdout.emit('data', '{"requestId":"A","order":["ancien"]}\n');
    workers[0].stdout.emit('data', '{"requestId":"B","order":["ancien"]}\n');
    workers[0].stdout.emit('data', '{"requestId":"C","order":["dernier"]}\n');
    assert.deepEqual((await c).order, ['dernier']);
    assert.equal(bridge.lastError, null);
    assert.equal(bridge.available, true);
  } finally { bridge.close(); }
});

test('pont Timefold : un calcul forcé part sans fenêtre de regroupement', async () => {
  const workers = [];
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.stdin.write = line => { child.input = JSON.parse(line); };
    child.kill = () => {};
    workers.push(child);
    return child;
  };
  const bridge = new TimefoldBridge({ jar: 'faux.jar', java: 'faux', spawn: fakeSpawn, settleMs: 60000 });
  try {
    const forced = bridge.solve({ requestId: 'F', budgetMs: 30000 }, { immediate: true });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(workers[0]?.input?.requestId, 'F');
    workers[0].stdout.emit('data', '{"requestId":"F","order":[]}\n');
    assert.deepEqual((await forced).order, []);
  } finally { bridge.close(); }
});

test('pont Timefold : une écriture stdin qui échoue libère le job sans attendre le watchdog', async () => {
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.write = () => { throw new Error('EPIPE immédiat'); };
    child.kill = () => { child.killed = true; };
    return child;
  };
  const bridge = new TimefoldBridge({ jar: 'faux.jar', java: 'faux',
    spawn: fakeSpawn, settleMs: 0 });
  try {
    await assert.rejects(bridge.solve({ requestId: 'write-fails' }), /EPIPE immédiat/);
    assert.equal(bridge.active, null);
    assert.equal(bridge.child, null);
    assert.equal(bridge.queued, null);
    assert.equal(bridge.available, false, 'un worker défectueux déclenche le repli');
  } finally { bridge.close(); }
});

test('Timefold calcule une file réelle sans titre perdu et garde le prochain titre figé',
  { skip: !fs.existsSync(JAR) && !fs.existsSync(path.join(__dirname, '..', 'solver', 'karafun-solver.jar')) },
  async () => {
    const s = new Scheduler();
    const people = {};
    for (const [tableId, count, names] of [
      ['JP', 2, ['Marine', 'JP']],
      ['Leila', 4, ['Leila', 'Dam', 'Yannick', 'Kenny']],
      ['Sebastiano', 1, ['Sebastiano']],
      ['Comptoir', 40, ['Osark', 'Johnny']],
    ]) for (const name of names) people[name] = s.join({ tableId, name, headcount: count });
    let id = 1;
    const song = () => ({ songId: id++, title: `Titre ${id}`, artist: 'Test' });
    const duo = (owner, guest) => {
      const item = s.inviteDuet(people[owner], people[guest].id, song());
      if (item.duet.state === 'pending') s.answerDuet(people[guest], true, item.entryId);
    };
    duo('Marine', 'JP'); duo('Leila', 'Dam');
    s.chooseSong(people.Johnny, song()); s.chooseSong(people.Sebastiano, song());
    duo('Osark', 'Johnny'); duo('Yannick', 'Marine'); duo('Kenny', 'JP');
    duo('Dam', 'Yannick'); duo('JP', 'Marine');
    s.Q = ['Marine', 'Leila', 'Johnny', 'Sebastiano', 'Osark',
      'Yannick', 'Kenny', 'Dam', 'JP'].map(name => people[name].id);
    for (const name of ['Marine', 'Leila', 'Johnny', 'Sebastiano']) {
      s.reservedNext = { personId: people[name].id, reservedAt: Date.now() };
      const selected = s.select();
      assert.equal(selected.ids[0], people[name].id);
      s.commit(selected); s.songEnded(selected.ids);
    }
    s.opts.solverEnabled = true;
    s.solverBridge = new TimefoldBridge();
    try {
      assert.equal(await s.whenPlanReady(), true, 'un vrai résultat Timefold doit être appliqué');
      assert.equal(s.solverPlan.version, s.version);
      // Depuis le 30 novembre 2026, JP et Dam, qui n'ont été qu'invités,
      // gardent leur premier passage : Kenny & JP et Dam & Yannick partent
      // d'abord ; Yannick, invité de Dam juste avant, laisse ensuite passer
      // Osark & Johnny (espacement). Le plan retenu suit cet ordre.
      const rank = name => s.solverPlan.ranks.get(people[name].song.entryId);
      assert.ok(rank('Kenny') < rank('Osark') && rank('Dam') < rank('Osark'),
        'le plan retenu sert d’abord les premiers passages');
      assert.ok(rank('Osark') < rank('Yannick'), 'Yannick, invité juste avant, est espacé');
      const ready = s.readyView();
      assert.equal(ready.length, 5);
      assert.deepEqual(ready.map(item => item.ids.map(pid => s.people.get(pid).name).join(' & ')),
        ['Kenny & JP', 'Dam & Yannick', 'Osark & Johnny', 'Yannick & Marine', 'JP & Marine']);
      const entryIds = ready.map(item => item.entryId);
      assert.equal(new Set(entryIds).size, entryIds.length, 'aucune chanson dupliquée');
      s.reserveNext();
      const locked = s.select();
      assert.equal(locked.song.entryId, ready[0].entryId, 'le prochain annoncé reste garanti');
    } finally { s.closeSolver(); }
  });

test('Timefold supporte 60 clients, 90 titres et les deux modes de rotation',
  { skip: !fs.existsSync(JAR) && !fs.existsSync(path.join(__dirname, '..', 'solver', 'karafun-solver.jar')) },
  async () => {
    const bridge = new TimefoldBridge();
    const performances = [];
    for (let i = 0; i < 60; i++) {
      const singer = `P${i}`;
      const group = `T${Math.floor(i / 10)}`;
      for (let k = 0; k < (i % 2 ? 1 : 2); k++) performances.push({
        id: `${singer}-${k}`, owner: singer, ownerSongIndex: k,
        singers: [singer], groups: [group], previousIndex: performances.length,
      });
    }
    try {
      for (const [mode, weightedTables] of [
        ['libre', false], ['rotation', false], ['pondérée', true],
      ]) {
        const start = Date.now();
        const response = await bridge.solve({
          requestId: mode, performances, pastAppearance: {}, physicalCount: {},
          pinnedUntil: 0, roundPeople: [], lastGroups: [],
          tableRotation: mode !== 'libre', weightedTables,
        });
        assert.ok(Date.now() - start < 8000, `${mode}: réponse dans le délai du pont`);
        assert.equal(response.order.length, 90, `${mode}: aucun titre perdu`);
        assert.equal(new Set(response.order).size, 90, `${mode}: aucun titre doublé`);
        assert.equal(new Set(response.order.slice(0, 60).map(id => id.split('-')[0])).size, 60,
          `${mode}: les 60 premiers passages physiques précèdent les reprises`);
        for (let i = 0; i < 60; i++) {
          assert.ok(response.order.indexOf(`P${i}-0`) >= 0);
          if (i % 2 === 0) assert.ok(response.order.indexOf(`P${i}-0`) <
            response.order.indexOf(`P${i}-1`), `${mode}: liste personnelle préservée`);
        }
      }
    } finally { bridge.close(); }
  });

test('budget de production : 60 chanteurs et 90 titres sont réellement optimisés 15 secondes',
  { skip: !fs.existsSync(JAR) && !fs.existsSync(path.join(__dirname, '..', 'solver', 'karafun-solver.jar')) },
  async () => {
    const s = new Scheduler({ solverEnabled: true, tableRotation: true });
    const people = [];
    for (let i = 0; i < 60; i++) {
      const p = s.join({ tableId: `T${Math.floor(i / 10)}`, name: `P${i}`, headcount: 10 });
      people.push(p);
      s.chooseSong(p, { songId: 6000 + i, title: `Premier ${i}`, artist: 'Test' });
    }
    for (let i = 0; i < 30; i++) s.chooseSong(people[i], {
      songId: 7000 + i, title: `Second ${i}`, artist: 'Test',
    }, 'append');
    const bridge = s.solverBridge;
    const actualSolve = bridge.solve.bind(bridge);
    bridge.solve = request => {
      assert.equal(request.budgetMs, 15000);
      assert.equal(request.performances.length, 90);
      return actualSolve(request);
    };
    try {
      assert.equal(await s.whenPlanReady(), true);
      const view = s.readyView();
      assert.equal(view.length, 90);
      assert.equal(new Set(view.map(turn => turn.entryId)).size, 90);
      assert.equal(new Set(view.slice(0, 60).map(turn => turn.ids[0])).size, 60,
        'aucune deuxième chanson avant les 60 premiers passages');
      assert.equal(s.solverStatus().fallbackLastError, null);
    } finally { s.closeSolver(); }
  });

test('la variante pondérée privilégie la grande table à crédit égal',
  { skip: !fs.existsSync(JAR) && !fs.existsSync(path.join(__dirname, '..', 'solver', 'karafun-solver.jar')) },
  async () => {
    const bridge = new TimefoldBridge();
    const performances = [
      { id: 'small', owner: 'small', ownerSongIndex: 0, singers: ['small'],
        groups: ['small'], previousIndex: 0 },
      ...Array.from({ length: 3 }, (_, i) => ({ id: `middle-${i}`, owner: `middle-${i}`,
        ownerSongIndex: 0, singers: [`middle-${i}`], groups: ['middle'], previousIndex: i + 1 })),
      ...Array.from({ length: 10 }, (_, i) => ({ id: `large-${i}`, owner: `large-${i}`,
        ownerSongIndex: 0, singers: [`large-${i}`], groups: ['large'], previousIndex: i + 4 })),
    ];
    try {
      const response = await bridge.solve({ requestId: 'weighted-test', performances,
        pastAppearance: {}, physicalCount: {}, pinnedUntil: 1, roundPeople: [],
        roundGroups: [], lastGroups: [], tableServeCounts: {},
        groupReadyCounts: { small: 1, middle: 3, large: 10 },
        tableRotation: true, weightedTables: true });
      assert.equal(response.order[0], 'small');
      assert.match(response.order[1], /^large-/,
        'après la petite table, une grande table obtient le crédit à égalité');
    } finally { bridge.close(); }
  });

test('avec Timefold actif, JP attend bien Table 2 puis Table 3 avant de revenir',
  { skip: !fs.existsSync(JAR) && !fs.existsSync(path.join(__dirname, '..', 'solver', 'karafun-solver.jar')) },
  async () => {
    const s = new Scheduler({ solverEnabled: true });
    const jp = s.join({ tableId: '1', name: 'JP', headcount: 2 });
    s.chooseSong(jp, { songId: 201, title: 'JP 1', artist: 'Test' });
    const send = async () => {
      await s.whenPlanReady();
      const selected = s.select();
      assert.ok(selected);
      s.commit(selected); s.songEnded(selected.ids);
      return selected.names[0];
    };
    try {
      assert.equal(await send(), 'JP');
      const marine = s.join({ tableId: '1', name: 'Marine' });
      const t2 = s.join({ tableId: '2', name: 'Table 2', headcount: 1 });
      const t3 = s.join({ tableId: '3', name: 'Table 3', headcount: 1 });
      // Premiers passages dans l'ordre d'ajout : les tables 2 et 3 ajoutent
      // avant Marine (ajoutée avant elles, elle passerait la première).
      s.chooseSong(t2, { songId: 203, title: 'T2 1', artist: 'Test' });
      s.chooseSong(t3, { songId: 204, title: 'T3 1', artist: 'Test' });
      s.chooseSong(marine, { songId: 202, title: 'Marine 1', artist: 'Test' });
      await s.whenPlanReady();
      assert.deepEqual(s.readyView().map(x => x.name), ['Table 2', 'Table 3', 'Marine']);
      assert.deepEqual([await send(), await send(), await send()], ['Table 2', 'Table 3', 'Marine']);
      s.chooseSong(marine, { songId: 205, title: 'Marine 2', artist: 'Test' });
      assert.equal(await send(), 'Marine');
      // JP redemande après les tables 2 et 3 : à patience égale, la plus
      // ancienne attente d'abord (avant, la règle des tables seule).
      s.chooseSong(t2, { songId: 207, title: 'T2 2', artist: 'Test' });
      s.chooseSong(t3, { songId: 208, title: 'T3 2', artist: 'Test' });
      s.chooseSong(jp, { songId: 206, title: 'JP 2', artist: 'Test' });
      await s.whenPlanReady();
      assert.deepEqual(s.readyView().map(x => x.name), ['Table 2', 'Table 3', 'JP']);
    } finally { s.closeSolver(); }
  });

test('soirée réaliste six tables : arrivées, duos, listes, départs et prochain garanti dans les trois modes',
  { skip: !fs.existsSync(JAR) && !fs.existsSync(path.join(__dirname, '..', 'solver', 'karafun-solver.jar')) },
  async () => {
    for (const [mode, options] of [
      ['personnes', {}],
      ['tables', { tableRotation: true }],
      ['grandes tables', { tableRotation: true, weightedTables: true }],
    ]) {
      const s = new Scheduler({ solverEnabled: true, solverBudgetMs: 200, ...options });
      const members = new Map();
      let songId = 5000;
      const add = (tableId, headcount, name) => {
        const p = s.join({ tableId, headcount, name });
        if (!members.has(tableId)) members.set(tableId, []);
        members.get(tableId).push(p);
        return p;
      };
      const choose = (p, count = 1) => {
        for (let i = 0; i < count; i++) s.chooseSong(p, {
          songId: songId++, title: `${p.name} - ${songId}`, artist: 'Test',
        }, 'append');
      };
      const addTable = (tableId, headcount, singers) => {
        const people = Array.from({ length: singers }, (_, i) => add(tableId, headcount, `${tableId}-${i + 1}`));
        people.forEach(p => choose(p));
        return people;
      };
      const check = async stage => {
        assert.equal(await s.whenPlanReady(), true, `${mode}/${stage}: vrai plan Java`);
        assert.equal(s.solverPlan.version, s.version, `${mode}/${stage}: version courante`);
        assert.equal(s.solverStatus().fallbackLastError, null, `${mode}/${stage}: pas de repli`);
        const view = s.readyView();
        const expected = [...s.people.values()].filter(p => !p.withdrawnAt)
          .flatMap(p => s.songsOf(p).map(song => song.entryId));
        assert.equal(view.length, expected.length, `${mode}/${stage}: tous les titres prêts`);
        assert.deepEqual(new Set(view.map(item => item.entryId)), new Set(expected),
          `${mode}/${stage}: aucun titre perdu ni doublonné`);
        const seen = new Set([...s.people.values()]
          .filter(p => (p.sung || 0) + (p.duetGuestCount || 0) > 0).map(p => p.id));
        for (let i = 0; i < view.length; i++) {
          const current = view[i];
          const futureOwners = new Set();
          const futureFresh = view.slice(i + 1).some(item => {
            if (futureOwners.has(item.ids[0])) return false;
            futureOwners.add(item.ids[0]);
            return item.ids.every(pid => !seen.has(pid) && !current.ids.includes(pid));
          });
          const barPinned = i === 0 && s.reservedNext?.personId === current.ids[0];
          if (!barPinned && futureFresh) assert.ok(current.ids.every(pid => !seen.has(pid)),
            `${mode}/${stage}: retour physique avant un premier passage à la place ${i + 1}`);
          current.ids.forEach(pid => seen.add(pid));
        }
        return view;
      };
      const play = async () => {
        await s.whenPlanReady();
        const selected = s.select();
        assert.ok(selected, `${mode}: un titre prêt doit être sélectionnable`);
        s.commit(selected); s.songEnded(selected.ids);
        return selected;
      };
      try {
        // 10 chanteurs arrivent, puis trois autres tables complètent les six
        // groupes usuels du bar : 8/5, 4/4, 2/1, 4/2, 3/3, 2/1.
        const t1 = addTable('T1', 8, 5);
        const t2 = addTable('T2', 4, 4);
        addTable('T3', 2, 1);
        choose(t1[0]); choose(t2[0]);
        await check('première vague');
        const firstLocked = s.reserveNext();
        assert.ok(firstLocked);
        const t4 = addTable('T4', 4, 2);
        const t5 = addTable('T5', 3, 3);
        addTable('T6', 2, 1);
        const full = await check('six tables et listes personnelles');
        assert.equal(full.length, 18);
        assert.equal(full[0].entryId, firstLocked.song.entryId,
          `${mode}: arrivée de trois tables sans déplacer le prochain annoncé`);

        const cross = s.inviteDuet(t2[1], t4[0].id, {
          songId: songId++, title: 'Duo entre tables', artist: 'Test',
        });
        assert.equal(cross.duet.state, 'pending');
        s.answerDuet(t4[0], true, cross.entryId);
        const same = s.inviteDuet(t5[0], t5[1].id, {
          songId: songId++, title: 'Duo à la table', artist: 'Test',
        });
        assert.equal(same.duet.state, 'accepted');
        await check('duos confirmés');
        assert.equal((await play()).song.entryId, firstLocked.song.entryId);
        for (let i = 0; i < 4; i++) await play();

        // Une nouvelle chanteuse arrive à la table de huit ; quatre des cinq
        // inscrits initiaux s'en vont, laissant deux personnes présentes.
        const lateT1 = add('T1', 8, 'T1-arrivée-tardive'); choose(lateT1, 2);
        await check('arrivée tardive');
        for (const departed of t1.slice(1)) s.leave(departed);
        assert.equal(s.tableSingers('T1').filter(p => !p.withdrawnAt).length, 2);
        await check('départs de la table de huit');
        const lockedAfterDepartures = s.reserveNext();
        assert.ok(lockedAfterDepartures);
        const lateT4 = add('T4', 4, 'T4-arrivée-tardive'); choose(lateT4);
        const finalView = await check('nouvelle arrivée après départs');
        assert.equal(finalView[0].entryId, lockedAfterDepartures.song.entryId);
        assert.equal((await play()).song.entryId, lockedAfterDepartures.song.entryId);
        await check('après reprise');
      } finally { s.closeSolver(); }
    }
  });

// Soirée du 12 octobre avec Timefold actif : Timefold « améliorait » le 2e
// tour en faisant repasser la personne seule devant une table qui avait
// chanté avant elle, et ce plan était adopté. La règle de patience de _pick
// passe avant le plan : l'ordre du 1er tour reste, quel que soit le solveur.
test('avec Timefold actif, deux tables de 4 et une personne seule gardent l’ordre du 1er tour',
  { skip: !fs.existsSync(JAR) && !fs.existsSync(path.join(__dirname, '..', 'solver', 'karafun-solver.jar')) },
  async () => {
    const s = new Scheduler({ solverEnabled: true });
    s.setHeadcount('A', 6);
    s.setHeadcount('B', 6);
    const names = ['A1', 'B1', 'A2', 'B2', 'S', 'A3', 'B3', 'A4', 'B4'];
    const people = new Map(names.map(name =>
      [name, s.join({ tableId: name === 'S' ? 'Comptoir' : name[0], name })]));
    let songId = 9100;
    for (const name of names) for (let k = 0; k < 2; k++) {
      s.chooseSong(people.get(name), { songId: songId++, title: `${name} ${k + 1}`, artist: 'Test' }, 'append');
    }
    try {
      await s.whenPlanReady();
      const first = s.select();
      s.commit(first); s.songEnded(first.ids);
      assert.equal(await s.whenPlanReady(), true, 'un plan Timefold est confirmé ou adopté');
      const planned = [first.names[0], ...s.readyView().map(v => v.name)];
      assert.deepEqual(planned.slice(9), planned.slice(0, 9), 'le 2e tour reprend l’ordre du 1er');
    } finally { s.closeSolver(); }
  });

// Relecture : le score Java applique la règle de patience. Un ordre qui fait
// voir à quelqu'un un passage en double coûte au moins 4 000 en « medium »,
// moins que sortir des choix équitables (5 000).
test('QueueScore : un ordre qui fait voir un double coûte au moins 4 000 en medium', { skip: !fs.existsSync(JAR) }, async () => {
  const s = new Scheduler();
  s.setHeadcount('A', 6); s.setHeadcount('B', 6);
  const names = ['A1', 'B1', 'A2', 'B2', 'S', 'A3', 'B3', 'A4', 'B4'];
  const people = new Map(names.map(name => [name, s.join({ tableId: name === 'S' ? 'Comptoir' : name[0], name })]));
  let n = 9300;
  for (const name of names) for (let k = 0; k < 2; k++) s.chooseSong(people.get(name), { songId: n++, title: `${name} ${k}`, artist: 'x' }, 'append');
  const first = s.select(); s.commit(first); s.songEnded(first.ids);
  let request;
  s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
  s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
  const nameOf = row => s.people.get(row.owner).name;
  const node = request.performances;
  // Premier tour A1 B1 S A2… (cycle des tables) : au 2e tour, S avant B1
  // fait voir S deux fois pendant l'attente de B1.
  const i = node.findIndex((row, k) => k > 8 && nameOf(row) === 'B1');
  const broken = node.slice(); [broken[i], broken[i + 1]] = [broken[i + 1], broken[i]];
  assert.equal(nameOf(broken[i]), 'S');
  const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
  const bridge = new TimefoldBridge();
  try {
    const seed = async (rows, id) => (await bridge.solve({ ...request, requestId: id, budgetMs: 100,
      performances: rows.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore;
    const kept = medium(await seed(node, 'patience-kept')), doubled = medium(await seed(broken, 'patience-broken'));
    assert.ok(doubled <= kept - 4000, `${doubled} contre ${kept}`);
    assert.ok(doubled > kept - 5000 - 2000, `pénalité plafonnée : ${doubled} contre ${kept}`);
  } finally { bridge.close(); }
});

// Soirée du 15 octobre : la dette de l'invitée d'un duo (passage pris en
// avance) ne vaut que pour son propre titre. Le score Java suit la règle
// locale : le duo de l'autrice, qui ne doit rien, garde sa place dans le tour
// au lieu de passer derrière tout le monde.
test('QueueScore : la dette de l’invitée d’un duo ne retarde pas le duo de l’autrice', { skip: !fs.existsSync(JAR) }, async () => {
  const s = new Scheduler();
  let n = 9400;
  const song = () => ({ songId: n++, title: `T${n}`, artist: 'x' });
  const join = (tableId, name) => s.join({ tableId, name, headcount: 4 });
  const ana = join('T4', 'Ana'), bea = join('T4', 'Bea');
  const others = [['T1', 'Chris'], ['T2', 'Dina'], ['T3', 'Eli'], ['T5', 'Fred'], ['T6', 'Gus']]
    .map(([tableId, name]) => join(tableId, name));
  // Premier tour Ana Bea Chris Dina Eli Fred Gus : les autres tables ajoutent
  // après le passage d'Ana et Bea (sinon le cycle des tables ferait passer
  // Bea, deuxième de sa table, en dernier).
  const play = () => { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); };
  for (const p of [ana, bea]) s.chooseSong(p, song(), 'append');
  for (let i = 0; i < 2; i++) play();
  for (const p of others) s.chooseSong(p, song(), 'append');
  for (let i = 0; i < 5; i++) play();
  s.inviteDuet(ana, bea.id, song());
  for (const p of others) s.chooseSong(p, song(), 'append');
  s.roundUse.set(bea.id, 2); // passage de Bea pris sur le tour suivant
  let request;
  s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
  s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
  const nameOf = row => row.singers.map(pid => s.people.get(pid).name).join(' & ');
  const local = request.performances;
  const duo = local.findIndex(row => row.singers.length === 2);
  assert.ok(duo >= 0 && duo < local.length - 2, `duo avant la fin du tour : ${local.map(nameOf).join(', ')}`);
  const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
  const bridge = new TimefoldBridge();
  try {
    const { seedScore } = await bridge.solve({ ...request, requestId: 'guest-debt', budgetMs: 100,
      performances: local.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true });
    // Avant la correction, le score Java comptait Bea comme déjà passée et
    // sanctionnait ce duo comme hors des choix équitables (-5 000).
    assert.equal(medium(seedScore), 0, `ordre de la règle locale : ${local.map(nameOf).join(', ')}`);
  } finally { bridge.close(); }
});

// Même règle, auteur déjà compté dans le tour (passage réel ou dette) : la
// dette de son invitée compte encore, son duo ne devient pas un passage neuf.
// Y & Z, qui présente Z, doit passer d'abord, avec ou sans le repli de
// l'espacement (Y vient de chanter).
test('QueueScore : auteur déjà compté dans le tour, la dette de son invitée compte encore', { skip: !fs.existsSync(JAR) }, async () => {
  const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
  const bridge = new TimefoldBridge();
  try {
    for (const ownerDebt of [false, true]) for (const yJustSang of [false, true]) {
      let n = 9450;
      const song = () => ({ songId: n++, title: `T${n}`, artist: 'x' });
      const s = new Scheduler();
      s._maybeRequestSolver = () => {};
      const join = (tableId, name) => s.join({ tableId, name, headcount: 2 });
      const X = join('TX', 'X'), G = join('TG', 'G'), Y = join('TY', 'Y'), Z = join('TZ', 'Z'), W = join('TW', 'W');
      for (const p of [X, G, Y, Z, W]) s.chooseSong(p, song(), 'append');
      for (let i = 0; i < 5; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
      s.inviteDuet(X, G.id, song()); s.answerDuet(G, true);
      s.inviteDuet(Y, Z.id, song()); s.answerDuet(Z, true);
      s.roundPeople = new Set([X.id, G.id, Y.id, W.id]);
      s.roundApps = new Map(ownerDebt ? [[Y.id, 1], [W.id, 1]] : [[X.id, 1], [Y.id, 1], [W.id, 1]]);
      s.roundUse = new Map(ownerDebt ? [[X.id, 1], [G.id, 1]] : [[G.id, 1]]);
      s.roundOwed = new Set();
      s.appearanceSerial = 40;
      for (const p of [X, G, Y, Z]) p.lastAppearanceTurn = 10;
      W.lastAppearanceTurn = 40;
      if (yJustSang) Y.lastAppearanceTurn = 39;
      s.lastGroup = W.group;
      s.recentGroups = [];
      let request;
      s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
      s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
      const nameOf = row => row.singers.map(pid => s.people.get(pid).name).join(' & ');
      const local = request.performances;
      const label = JSON.stringify({ ownerDebt, yJustSang });
      assert.deepEqual(local.map(nameOf), ['Y & Z', 'X & G'], label);
      const seed = async (rows, id) => medium((await bridge.solve({ ...request, requestId: id, budgetMs: 100,
        performances: rows.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore);
      const kept = await seed(local, `owner-counted-${label}`), swapped = await seed([local[1], local[0]], `owner-counted-swap-${label}`);
      assert.ok(kept > swapped, `${label} : Y & Z d'abord ${kept}, X & G d'abord ${swapped}`);
    }
  } finally { bridge.close(); }
});

// Bonus étalé (lib/scheduler/rotation.js#_pick) : juste après le premier
// passage d'un tour de S1 (+3, dix personnes), son passage en plus vient
// environ 10/2 chansons plus tard. Le score Java suit la règle locale : le
// ramener dès que l'espacement le permet (quatre chansons) sort des choix
// équitables (-5 000), au lieu d'un simple écart de part.
// KARAFUN_TEST_SOLVER_JAR : jar d'une autre version (ancien solveur : échoue).
test('QueueScore : un bonus ne repasse pas avant son rythme étalé', { skip: !fs.existsSync(JAR) }, async () => {
  const s = new Scheduler();
  s._maybeRequestSolver = () => {};
  const people = {};
  for (const [tableId, count] of [['A', 3], ['B', 3], ['C', 2], ['S1', 1], ['S2', 1]]) {
    s.setHeadcount(tableId, count);
    for (let i = 1; i <= count; i++) people[count > 1 ? `${tableId}${i}` : tableId] = s.join({ tableId, name: count > 1 ? `${tableId}${i}` : tableId });
  }
  let n = 9600;
  const refill = () => {
    for (const p of Object.values(people)) while (s.songsOf(p).length < 2) s.chooseSong(p, { songId: n++, title: `T${n}`, artist: 'x' }, 'append');
  };
  refill();
  s.setPersonBonus(people.S1.id, 3);
  const s1 = s.people.get(people.S1.id);
  for (let i = 0; i < 80 && !(i > 30 && s1.lastAppearanceTurn === s.appearanceSerial && !s.roundPeople.has(s1.id)); i++) {
    const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); refill();
  }
  assert.ok(s1.lastAppearanceTurn === s.appearanceSerial && !s.roundPeople.has(s1.id), 'S1 vient de chanter, crédit ouvert');
  let request;
  s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
  s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
  const local = request.performances;
  const next = local.findIndex(row => row.owner === s1.id);
  assert.ok(next >= 4, `passage en plus de S1 au rang ${next}`);
  const tight = local.slice();
  tight.splice(3, 0, ...tight.splice(next, 1));
  const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
  const bridge = new TimefoldBridge(process.env.KARAFUN_TEST_SOLVER_JAR ? { jar: process.env.KARAFUN_TEST_SOLVER_JAR } : {});
  try {
    const seed = async (rows, id) => medium((await bridge.solve({ ...request, requestId: id, budgetMs: 100,
      performances: rows.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore);
    const kept = await seed(local, 'bonus-spread'), hurried = await seed(tight, 'bonus-hurried');
    assert.ok(hurried <= kept - 4500, `rythme étalé ${kept}, passage resserré ${hurried}`);
  } finally { bridge.close(); }
});

// Relecture (passe 4) : plancher du bonus étalé côté Java
// (QueueScore.BONUS_SPREAD_MIN_SPACING, pendant de celui de common.js). Dix
// personnes, A1 à +1, espacement réglé à 0 ou 1, « Tables à tour de rôle » ou
// « Compromis » : Node rend le passage d'A1 dès que le tour n'a plus que
// 2 × 3 autres passages neufs (bar-rotation-feedback.test.js tient ses
// écarts) ; Java le suit. Sans le plancher, Java le retenait jusqu'à la fin du
// tour et l'ordre local sortait des choix équitables (−5 000, du 41e au 55e
// passage).
// KARAFUN_TEST_SOLVER_JAR : jar d'une autre version.
test('QueueScore : espacement réglé bas, le bonus étalé garde son plancher de trois chansons',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: process.env.KARAFUN_TEST_SOLVER_JAR || JAR });
    try {
      for (const [mode, options] of [['tables', { tableRotation: true }], ['compromis', { tableRotation: true, weightedTables: true }]]) {
        for (const spacingSongs of [0, 1]) {
          const s = new Scheduler({ ...options, spacingSongs });
          s._maybeRequestSolver = () => {};
          const people = {};
          for (const [tableId, count] of [['A', 3], ['B', 3], ['C', 2], ['S1', 1], ['S2', 1]]) {
            s.setHeadcount(tableId, count);
            for (let i = 1; i <= count; i++) people[count > 1 ? `${tableId}${i}` : tableId] = s.join({ tableId, name: count > 1 ? `${tableId}${i}` : tableId });
          }
          let n = 9600;
          const refill = () => {
            for (const p of Object.values(people)) while (s.songsOf(p).length < 2) s.chooseSong(p, { songId: n++, title: `T${n}`, artist: 'x' }, 'append');
          };
          refill();
          for (let i = 0; i < 46; i++) {
            if (i === 10) s.setPersonBonus(people.A1.id, 1);
            const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); refill();
          }
          let request;
          s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
          s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
          const { seedScore } = await bridge.solve({ ...request, requestId: `spread-floor-${mode}-${spacingSongs}`, budgetMs: 100,
            performances: request.performances.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true });
          assert.ok(medium(seedScore) > -4500, `${mode}, espacement ${spacingSongs} : ordre local ${seedScore}`);
        }
      }
    } finally { bridge.close(); }
  });

// Bonus étalé, relecture : le bonus d'une invitée ne retient que ses propres
// titres. Bea (+3) vient de chanter son titre ; le duo de Gus (sans bonus),
// où elle est invitée, part dès que l'espacement le permet (rang 3) dans la
// prévision locale, et Java ne le pénalise pas (l'ancienne règle retenait ce
// duo jusqu'au rythme étalé de Bea : -10 000).
// KARAFUN_TEST_SOLVER_JAR : jar d'une autre version (solveur de 4ad7f62 : échoue).
test('QueueScore : l’invitée à bonus ne retarde pas le duo de la personne qui l’invite', { skip: !fs.existsSync(JAR) }, async () => {
  const s = new Scheduler();
  s._maybeRequestSolver = () => {};
  s.setHeadcount('T', 1); const bea = s.join({ tableId: 'T', name: 'Bea' });
  s.setHeadcount('G', 1); const gus = s.join({ tableId: 'G', name: 'Gus' });
  const solos = [];
  for (let i = 1; i <= 8; i++) { s.setHeadcount(`S${i}`, 1); solos.push(s.join({ tableId: `S${i}`, name: `X${i}` })); }
  let n = 9600;
  const next = () => ({ songId: n++, title: `T${n}`, artist: 'x' });
  const refill = () => {
    for (const p of [bea, ...solos]) while (s.songsOf(p).length < 2) s.chooseSong(p, next(), 'append');
    while (s.songsOf(gus).length < 2) {
      const duo = s.inviteDuet(gus, bea.id, next());
      if (duo.duet.state === 'pending') s.answerDuet(bea, true, duo.entryId);
    }
  };
  refill();
  s.setPersonBonus(bea.id, 3);
  let last = null;
  for (let i = 0; i < 120 && !(i > 20 && last.length === 1 && last[0] === bea.id &&
      !s.roundPeople.has(gus.id) && !s.roundPeople.has(bea.id)); i++) {
    const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); refill();
    last = sel.ids;
  }
  assert.deepEqual(last, [bea.id], 'Bea vient de chanter son titre, crédit ouvert');
  let request;
  s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
  s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
  const local = request.performances;
  const duo = local.findIndex(row => row.owner === gus.id);
  assert.equal(duo, 3, `duo de Gus au rang ${duo}`);
  assert.deepEqual(local[duo].singers, [gus.id, bea.id]);
  const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
  const bridge = new TimefoldBridge(process.env.KARAFUN_TEST_SOLVER_JAR ? { jar: process.env.KARAFUN_TEST_SOLVER_JAR } : {});
  try {
    const score = (await bridge.solve({ ...request, requestId: 'guest-bonus', budgetMs: 100,
      performances: local.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore;
    assert.ok(medium(score) > -4500, `ordre local ${score}`);
  } finally { bridge.close(); }
});

// Bonus et plus ancienne attente (fusion du 26 octobre) : un bonus déjà monté
// sur scène attend w fois plus vite, et à attente égale le plus fort bonus
// passe d'abord. « Tables à tour de rôle », A1 (+3) a chanté il y a cinq
// chansons, A2 il y a dix : A1 d'abord, comme Node ; Java coûte l'ordre
// inverse (avant : A2 d'abord, et les passages en plus d'A1 se serraient en
// fin de tour, deux chansons d'écart puis neuf).
test('QueueScore : un bonus attend plus vite, à attente égale il passe avant sa table',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const s = new Scheduler({ tableRotation: true });
    s._maybeRequestSolver = () => {};
    const people = {};
    for (const [tableId, count] of [['A', 3], ['B', 3], ['C', 2], ['S1', 1], ['S2', 1]]) {
      s.setHeadcount(tableId, count);
      for (let i = 1; i <= count; i++) people[count > 1 ? `${tableId}${i}` : tableId] = s.join({ tableId, name: count > 1 ? `${tableId}${i}` : tableId });
    }
    let n = 9700;
    const refill = () => { for (const p of Object.values(people)) if (!s.songsOf(p).length) s.chooseSong(p, { songId: n++, title: `T${n}`, artist: 'x' }); };
    refill();
    const order = [];
    for (let i = 0; i < 15; i++) {
      if (i === 10) s.setPersonBonus(people.A1.id, 3);
      const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); refill();
      order.push(sel.names.join('&'));
    }
    assert.deepEqual([order[5], order[10]], ['A2', 'A1'], order.join(' '));
    let request;
    s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
    s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
    const local = request.performances;
    const a1 = local.findIndex(row => row.owner === people.A1.id), a2 = local.findIndex(row => row.owner === people.A2.id);
    assert.ok(a1 === 0 && a2 > a1, `A1 au rang ${a1}, A2 au rang ${a2}`);
    const swapped = local.slice();
    [swapped[a1], swapped[a2]] = [swapped[a2], swapped[a1]];
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: JAR });
    try {
      const seed = async (rows, id) => medium((await bridge.solve({ ...request, requestId: id, budgetMs: 100,
        performances: rows.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore);
      const kept = await seed(local, 'bonus-faster'), late = await seed(swapped, 'bonus-faster-late');
      assert.ok(kept > late, `A1 d'abord ${kept}, A2 d'abord ${late}`);
    } finally { bridge.close(); }
  });

// Duo d'un bonus : l'invitée reposée d'un bonus reposé ne retient pas son duo
// par la patience. Gus (+3) invite Bea un titre sur deux ; dernier du premier
// tour, son duo et son solo passent en fin du troisième (66 et 68). Au 79e
// passage, son duo part au milieu du quatrième tour dans la prévision
// locale, avant dix solistes qui attendent depuis avant le dernier duo de
// Bea, et Java ne le compte pas comme un double (avant : le duo attendait la
// fin de chaque tour, le solo de Gus deux chansons après lui).
test('QueueScore : l’invitée reposée d’un bonus ne retient pas son duo par la patience',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const s = new Scheduler();
    s._maybeRequestSolver = () => {};
    s.setHeadcount('T', 1); const bea = s.join({ tableId: 'T', name: 'Bea' });
    s.setHeadcount('G', 1); const gus = s.join({ tableId: 'G', name: 'Gus' });
    const solos = [];
    for (let i = 1; i <= 20; i++) { s.setHeadcount(`S${i}`, 1); solos.push(s.join({ tableId: `S${i}`, name: `X${i}` })); }
    let n = 9900, turn = 0;
    const next = () => ({ songId: n++, title: `T${n}`, artist: 'x' });
    const refill = () => {
      for (const p of [bea, ...solos]) if (!s.songsOf(p).length) s.chooseSong(p, next());
      if (s.songsOf(gus).length) return;
      if (turn++ % 2 === 1) {
        const duo = s.inviteDuet(gus, bea.id, next());
        if (duo.duet.state === 'pending') s.answerDuet(bea, true, duo.entryId);
      } else s.chooseSong(gus, next());
    };
    refill();
    s.setPersonBonus(gus.id, 3);
    const ranks = [];
    for (let i = 0; i < 79; i++) {
      const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); refill();
      if (sel.ids.includes(gus.id)) ranks.push(`${i}:${sel.names.join('&')}`);
    }
    assert.deepEqual(ranks.slice(-2), ['66:Gus&Bea', '68:Gus'], ranks.join(' '));
    let request;
    s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
    s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
    const local = request.performances;
    const duo = local.findIndex(row => row.owner === gus.id);
    assert.deepEqual(local[duo].singers, [gus.id, bea.id]);
    assert.equal(duo, 0, `duo de Gus au rang ${duo}`);
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: JAR });
    try {
      const score = (await bridge.solve({ ...request, requestId: 'carried-guest', budgetMs: 100,
        performances: local.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore;
      assert.ok(medium(score) > -3500, `ordre local ${score}`);
    } finally { bridge.close(); }
  });

// Relecture (passe 3) : « Chacun son tour », un bonus reposé (deux passages
// depuis le sien) reste en lice face à la plus ancienne attente, en Node
// (rotation.js, `rested`) comme en Java (QueueScore#restedBonus). A1 et B1
// (+1) ont chanté aux passages 1 et 2 : au 6e, la prévision locale fait passer
// B1 avant A1, qui attend depuis plus longtemps, et Java ne le compte pas comme
// une sortie des choix équitables (-3 000). Sans la règle en Node, A1 passe
// d'abord ; sans elle en Java, l'ordre local coûte -6 207 (oldest-wait.test.js
// tient l'ordre des passages).
test('QueueScore : un bonus reposé reste en lice face à la plus ancienne attente',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const realNow = Date.now;
    let clock = Date.UTC(2026, 9, 23, 21, 0, 0);
    Date.now = () => clock;
    let request;
    const s = new Scheduler();
    try {
      s._maybeRequestSolver = () => {};
      let n = 9950, onStage = null;
      const add = p => { clock += 5000; s.chooseSong(p, { songId: n++, title: `T${n}`, artist: 'x' }, 'append'); };
      s.setHeadcount('A', 3);
      const [a1, a2, a3] = ['A1', 'A2', 'A3'].map(name => s.join({ tableId: 'A', name }));
      const b1 = s.join({ tableId: 'B', name: 'B1', headcount: 1 });
      const c1 = s.join({ tableId: 'C', name: 'C1', headcount: 1 });
      s.setPersonBonus(a1.id, 1);
      s.setPersonBonus(b1.id, 1);
      for (const p of [a1, a2, a3, b1, c1]) for (let k = 0; k < 4; k++) add(p);
      const passages = [];
      for (let k = 0; k < 5; k++) { // envoi 45 s après le début du titre en cours, trois minutes de chanson
        clock += 45000;
        const sel = s.select(); s.commit(sel);
        clock += 180000;
        if (onStage) { s.songEnded(onStage.ids); s.endStage(onStage); }
        s.recordStage(sel);
        onStage = sel;
        passages.push(sel.names.join(' & '));
      }
      assert.deepEqual(passages, ['A1', 'B1', 'C1', 'A2', 'A3']);
      s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
      s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
    } finally { Date.now = realNow; }
    const nameOf = row => row.singers.map(pid => s.people.get(pid).name).join('&');
    const local = request.performances;
    assert.deepEqual(local.slice(0, 2).map(nameOf), ['B1', 'A1'], 'Node : B1, bonus reposé, avant A1');
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: JAR });
    try {
      const score = (await bridge.solve({ ...request, requestId: 'rested-bonus', budgetMs: 100,
        performances: local.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore;
      assert.ok(medium(score) > -4500, `ordre local ${score}`);
    } finally { bridge.close(); }
  });

// Relecture (passe 4) : chaque élément de la clé de la plus ancienne attente
// de QueueScore (waitKey) a son test Java, comme son pendant Node
// (rotation.js#_pick). Plans faits à la main : chacun ne départage que par
// l'élément visé ; on compare le score de deux ordres. `people` : nom →
// { last (dernier passage, en rangs avant le plan), ready, weight, count } ;
// `rows` : [auteur, chanteurs, rang du titre dans sa liste]. Chacun est sa
// propre table (g + nom). KARAFUN_TEST_SOLVER_JAR : jar d'une autre version.
function handPlan({ rotation = 'people', people, rows, history = [], lastGroups = [], roundPeople = [], roundApps = {},
  addedOrder = {} }) {
  const pastAppearance = {}, physicalCount = {}, readyAt = {}, personWeights = {};
  for (const [name, p] of Object.entries(people)) {
    pastAppearance[name] = p.last; physicalCount[name] = p.count ?? 1; readyAt[name] = p.ready ?? -100;
    if (p.weight) personWeights[name] = p.weight;
  }
  return { budgetMs: 100, pastAppearance, physicalCount, readyAt, pinnedUntil: 0, roundPeople, roundUse: {}, roundApps,
    roundOwed: [], roundCap: 2, spacing: 3, personWeights, tableWeights: {}, groupSizes: {}, addedOrder, firstCycle: [],
    history, rotation, interleaveArrivals: true, lastGroups,
    rows: rows.map(([owner, singers, index = 0]) => ({ id: `${owner}-${index}`, owner, ownerSongIndex: index,
      singers, groups: singers.map(name => `g${name}`) })) };
}
async function handScores(plan, orders, id) {
  const { rows, ...request } = plan;
  const byId = new Map(rows.map(row => [row.id, row]));
  const bridge = new TimefoldBridge({ jar: process.env.KARAFUN_TEST_SOLVER_JAR || JAR });
  try {
    const out = [];
    for (const [k, order] of orders.entries()) {
      const { seedScore } = await bridge.solve({ ...request, requestId: `${id}-${k}`,
        performances: order.map((rowId, previousIndex) => ({ ...byId.get(rowId), previousIndex })) }, { immediate: true });
      out.push(Number(/(-?\d+)medium/.exec(seedScore)[1]));
    }
    return out;
  } finally { bridge.close(); }
}

// Malus (`w < 1`, premier élément) : il n'est pas protégé par la plus
// ancienne attente. Maud (−1) attend depuis plus longtemps que Hugo et Paulo :
// la servir en dernier ne coûte rien, la servir d'abord fait passer Hugo
// après une attente plus ancienne que la sienne (−3 000). Sans l'élément :
// l'inverse.
test('QueueScore : un malus n’est pas protégé par la plus ancienne attente',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const plan = handPlan({ people: { Maud: { last: -6, weight: 0.8 }, Hugo: { last: -5 }, Paulo: { last: -4 } },
      rows: [['Maud', ['Maud']], ['Hugo', ['Hugo']], ['Paulo', ['Paulo']]], addedOrder: { Maud: 0, Hugo: 1, Paulo: 2 } });
    const [last, first] = await handScores(plan, [['Hugo-0', 'Paulo-0', 'Maud-0'], ['Maud-0', 'Hugo-0', 'Paulo-0']], 'malus');
    assert.ok(last > first, `malus en dernier ${last}, d'abord ${first}`);
  });

// À attente égale, le plus fort bonus d'abord (troisième élément), celui de
// l'invitée comptant pour son duo. « Compromis » ou « Tables à tour de rôle »
// (−200 pour une attente plus ancienne servie après, à part égale) : Inès
// invite Zoé (+3) ; Gus a chanté au même rang qu'Inès et attend depuis plus
// tôt à l'heure. Le duo d'abord ne coûte rien, Gus d'abord −200. Sans
// l'élément, l'heure départage : l'inverse.
test('QueueScore : à attente égale, le plus fort bonus d’abord, celui de l’invitée pour son duo',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const plan = handPlan({ rotation: 'equal', people: { 'Inès': { last: -5 }, 'Zoé': { last: -6, weight: 2 }, Gus: { last: -5 } },
      rows: [['Inès', ['Inès', 'Zoé']], ['Gus', ['Gus']]], addedOrder: { Gus: 0, 'Inès': 1 } });
    const [duo, gus] = await handScores(plan, [['Inès-0', 'Gus-0'], ['Gus-0', 'Inès-0']], 'top');
    assert.ok(duo > gus, `duo de Zoé d'abord ${duo}, Gus d'abord ${gus}`);
  });

// Auteur déjà passé dans ce plan (dernier élément) : son passage n'est pas
// fini, il attend après toute demande. Max (+3) chante en tête du plan, puis
// trois autres ; au cinquième rang, son attente pondérée (5 − 4 × 2) égale
// celle de Gil, dont le duo avec Zoé (+3) a le même bonus. Gil d'abord ne
// coûte que l'écart de part ; sans l'élément, l'heure de Max (plus ancienne)
// le fait passer d'abord et Gil coûte −3 000.
test('QueueScore : un auteur déjà passé dans le plan attend après toute demande, à attente égale',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const plan = handPlan({ people: { Max: { last: -10, weight: 2 }, Elsa: { last: -9 }, Nina: { last: -8 }, Bea: { last: -7 },
      Gil: { last: -4 }, 'Zoé': { last: -6, weight: 2 } },
      rows: [['Max', ['Max'], 0], ['Max', ['Max'], 1], ['Elsa', ['Elsa']], ['Nina', ['Nina']], ['Bea', ['Bea']], ['Gil', ['Gil', 'Zoé']]],
      addedOrder: { Max: 0, Gil: 1, Elsa: 2, Nina: 3, Bea: 4 } });
    const head = ['Max-0', 'Elsa-0', 'Nina-0', 'Bea-0'];
    const [gil, max] = await handScores(plan, [[...head, 'Gil-0', 'Max-1'], [...head, 'Max-1', 'Gil-0']], 'later');
    assert.ok(gil > max - 3000, `Gil d'abord ${gil}, Max d'abord ${max}`);
  });

// Bonus pressé (rendu faute de place avant son rythme étalé) : son attente
// compte au moins un tour (pos − n). « Tables à tour de rôle », neuf
// personnes : Nina, Elsa et Gus ont chanté dans ce tour ; Max (+3), il y a
// quatre chansons (rythme 9/2), ne doit plus que deux passages dans un tour
// qui n'a que cinq autres passages neufs. Pressé, il attend comme Hugo, le
// plus ancien (9) ; à égalité, son bonus d'abord : Max puis Hugo ne coûte
// rien, Hugo puis Max −200. Sans le plancher : 4 × 2 = 8 seulement, l'inverse.
test('QueueScore : un bonus pressé compte au moins un tour d’attente',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const people = { Max: { last: -4, weight: 2 }, Nina: { last: -3 }, Elsa: { last: -2 }, Gus: { last: -1 },
      Hugo: { last: -9 }, Paulo: { last: -8 }, 'Inès': { last: -7 }, Maud: { last: -6 }, Bea: { last: -5 } };
    const sung = ['Hugo', 'Paulo', 'Inès', 'Maud', 'Bea', 'Max', 'Nina', 'Elsa', 'Gus'];
    const plan = handPlan({ rotation: 'equal', people, rows: Object.keys(people).map(name => [name, [name]]),
      history: sung.map(name => [`g${name}`]), lastGroups: ['gGus'],
      roundPeople: ['Nina', 'Elsa', 'Gus'], roundApps: { Nina: 1, Elsa: 1, Gus: 1 },
      addedOrder: Object.fromEntries(sung.map((name, k) => [name, k])) });
    const rest = ['Paulo-0', 'Inès-0', 'Maud-0', 'Bea-0', 'Nina-0', 'Elsa-0', 'Gus-0'];
    const [max, hugo] = await handScores(plan, [['Max-0', 'Hugo-0', ...rest], ['Hugo-0', 'Max-0', ...rest]], 'pressed');
    assert.ok(max > hugo, `Max d'abord ${max}, Hugo d'abord ${hugo}`);
  });

// Relecture (passe 4) : poids composé, attente pondérée au millième dans les
// deux copies (oldest-wait.test.js tient l'ordre de Node). Zoé : +2 à une
// table à −1 (1,5 × 0,8), chanté il y a cinq passages ; Maud : +2 (1,5), il y
// a quatre. « Compromis », parts égales : Node fait passer Maud (plus fort
// bonus) et Java ne compte pas cet ordre comme une attente plus ancienne
// servie après (−200), arrondi compris.
test('QueueScore : attente pondérée égale avec un poids composé, même ordre que Node',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const realNow = Date.now;
    let clock = Date.UTC(2026, 9, 23, 21);
    Date.now = () => clock;
    let request, s;
    try {
      s = new Scheduler({ tableRotation: true, weightedTables: true });
      s._maybeRequestSolver = () => {};
      const join = (tableId, name) => s.join({ tableId, name, headcount: 2 });
      const zoe = join('TZ', 'Zoé'), ines = join('TZ', 'Inès'), maud = join('TM', 'Maud'), gil = join('TM', 'Gil');
      const hugo = join('TH', 'Hugo'), paulo = join('TP', 'Paulo');
      const all = [zoe, ines, maud, gil, hugo, paulo];
      let n = 9990;
      // Un titre chacun : le reste du plan ne coûte rien, seule l'égalité compte.
      for (const p of all) { clock += 5000; s.chooseSong(p, { songId: n, title: `T${n++}`, artist: 'x' }, 'append'); }
      s.tables.get(zoe.tableId).bonus = -1; zoe.bonus = 2; maud.bonus = 2; gil.bonus = -3;
      s.appearanceSerial = 10;
      const last = new Map([[zoe, 6], [maud, 7], [ines, 8], [gil, 9], [hugo, 10], [paulo, 5]]);
      for (const [p, turn] of last) {
        p.sung = 1; p.lastAppearanceTurn = turn; p.readySerial = 0;
        s.stageEnds.set(turn, clock - (11 - turn) * 200000);
      }
      s.roundPeople = new Set([ines.id, gil.id, hugo.id, paulo.id]);
      s.lastGroup = hugo.group;
      s.recentGroups = [[paulo.group], [zoe.group], [maud.group], [ines.group], [gil.group], [hugo.group]];
      s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
      s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
    } finally { Date.now = realNow; }
    const local = request.performances;
    assert.equal(s.people.get(local[0].owner).name, 'Maud');
    const bridge = new TimefoldBridge({ jar: process.env.KARAFUN_TEST_SOLVER_JAR || JAR });
    try {
      const { seedScore } = await bridge.solve({ ...request, requestId: 'compound-weight', budgetMs: 100,
        performances: local.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true });
      assert.ok(Number(/(-?\d+)medium/.exec(seedScore)[1]) > -200, `ordre local ${seedScore}`);
    } finally { bridge.close(); }
  });

// « Compromis » : la taille d'une table envoyée à Timefold (groupSizes) compte
// ses chanteurs inscrits, titre prêt ou non, et change bien le score.
function compromiseRequest() {
  const s = new Scheduler({ tableRotation: true, weightedTables: true });
  s.setHeadcount('B', 4); s.setHeadcount('A', 6);
  const b = ['B1', 'B2'].map(name => s.join({ tableId: 'B', name }));
  const a = ['A1', 'A2', 'A3', 'A4'].map(name => s.join({ tableId: 'A', name }));
  let n = 9500;
  for (const p of [...b, a[0], a[1]]) for (let k = 0; k < 2; k++) s.chooseSong(p, { songId: n++, title: `T${n}`, artist: 'x' }, 'append');
  // A3 et A4 ont déjà chanté ce soir et n'ont plus de titre : seule la
  // taille envoyée les compte. Un prénom de B n'a rien choisi.
  for (const p of [a[2], a[3]]) p.sung = 1;
  s.join({ tableId: 'B', name: 'B3' });
  let request;
  s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
  s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
  return { request, a, b };
}

test('compromis : Timefold reçoit la taille des tables (inscrits)', () => {
  const { request, a, b } = compromiseRequest();
  assert.deepEqual(request.groupSizes, { [a[0].group]: 4, [b[0].group]: 2 });
});

test('compromis : Timefold utilise la taille des tables (inscrits)',
  { skip: !fs.existsSync(JAR) && !fs.existsSync(path.join(__dirname, '..', 'solver', 'karafun-solver.jar')) }, async () => {
  const { request } = compromiseRequest();
  const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
  const bridge = new TimefoldBridge();
  try {
    const seed = async (req, id) => medium((await bridge.solve({ ...req, requestId: id, budgetMs: 100,
      performances: req.performances.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore);
    const bFirst = { ...request, performances: [request.performances[1], request.performances[0], ...request.performances.slice(2)] };
    // Sans l'ordre d'ajout des premiers passages : il départage les parts
    // égales, qui ne sont pas les mêmes avec et sans les tailles.
    const plain = { ...bFirst, addedOrder: {} };
    const withSizes = await seed(plain, 'sizes-with'), withoutSizes = await seed({ ...plain, groupSizes: {} }, 'sizes-without');
    assert.ok(withSizes < withoutSizes, `${withSizes} contre ${withoutSizes}`);
  } finally { bridge.close(); }
});

test('Timefold : une demande arrivée pendant la préparation de la précédente ne l’attend pas',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const bridge = new TimefoldBridge({ jar: JAR, settleMs: 0 });
    const performances = [];
    for (let i = 0; i < 60; i++) {
      for (let k = 0; k < (i % 2 ? 1 : 2); k++) performances.push({
        id: `P${i}-${k}`, owner: `P${i}`, ownerSongIndex: k,
        singers: [`P${i}`], groups: [`T${Math.floor(i / 10)}`], previousIndex: performances.length,
      });
    }
    const request = (requestId, budgetMs) => ({ requestId, budgetMs, performances, pastAppearance: {}, physicalCount: {},
      pinnedUntil: 0, roundPeople: [], lastGroups: [], tableRotation: true, weightedTables: false });
    try {
      await bridge.solve(request('chauffe', 100));
      // La seconde ligne arrive pendant que Java prépare la première (90
      // titres) : la première ne doit pas chercher ses 5 s avant elle.
      for (let k = 0; k < 5; k++) {
        const stale = bridge.solve(request(`ancienne-${k}`, 5000)).catch(() => null);
        await new Promise(resolve => setTimeout(resolve, 2));
        const start = Date.now();
        const fresh = await bridge.solve(request(`nouvelle-${k}`, 200));
        assert.equal(fresh.requestId, `nouvelle-${k}`);
        // gstack-timing-ok: réponse en 0,2 à 0,7 s ; une recherche périmée non coupée la retarde de 5 s.
        assert.ok(Date.now() - start < 3000, `réponse en ${Date.now() - start} ms (essai ${k + 1})`);
        await stale;
      }
    } finally { bridge.close(); }
  });

// Classe Java lancée sur le jar (java en mode fichier source, JDK 11 et plus) :
// appelle Main.solve avec une « demande plus récente » qui n'apparaît qu'après
// le début de la recherche, sans arrêt du fil de lecture. Seule la veille de
// Main peut alors couper la recherche (Timefold efface au démarrage de solve()
// un arrêt reçu juste avant).
const WATCH_PROBE = `import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.lang.reflect.Method;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

public class WatchProbe {
    public static void main(String[] args) throws Exception {
        ObjectMapper json = new ObjectMapper();
        JsonNode request = json.readTree(System.in);
        Method solve = Class.forName("fr.karafun.plus.solver.Main")
            .getDeclaredMethod("solve", JsonNode.class, AtomicReference.class, BooleanSupplier.class);
        solve.setAccessible(true);
        // Faux au contrôle qui précède la recherche, vrai 50 ms plus tard.
        AtomicLong first = new AtomicLong();
        BooleanSupplier later = () -> {
            long now = System.nanoTime();
            first.compareAndSet(0, now);
            return now - first.get() > 50_000_000L;
        };
        Object response = solve.invoke(null, request, new AtomicReference<>(), later);
        System.out.println(json.writeValueAsString(response));
        // Durée de la recherche seule, depuis le contrôle qui la précède
        // (sans la préparation de la demande, longue sur une JVM froide).
        System.out.println((System.nanoTime() - first.get()) / 1_000_000);
    }
}
`;

test('Timefold : une demande plus récente arrête la recherche même après son démarrage',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, t => {
    const { spawnSync } = require('node:child_process');
    const os = require('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karafun-watch-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    fs.writeFileSync(path.join(dir, 'WatchProbe.java'), WATCH_PROBE);
    const performances = [];
    for (let i = 0; i < 60; i++) {
      for (let k = 0; k < (i % 2 ? 1 : 2); k++) performances.push({
        id: `P${i}-${k}`, owner: `P${i}`, ownerSongIndex: k,
        singers: [`P${i}`], groups: [`T${Math.floor(i / 10)}`], previousIndex: performances.length,
      });
    }
    const request = { requestId: 'veille', budgetMs: 5000, performances, pastAppearance: {}, physicalCount: {},
      pinnedUntil: 0, roundPeople: [], lastGroups: [], tableRotation: true, weightedTables: false };
    const run = spawnSync('java', ['-cp', JAR, path.join(dir, 'WatchProbe.java')], {
      input: JSON.stringify(request), encoding: 'utf8', timeout: 60000,
      env: { ...process.env, JAVA_TOOL_OPTIONS: '-Dorg.slf4j.simpleLogger.defaultLogLevel=warn' },
    });
    if (run.error?.code === 'ENOENT') return t.skip('java absent du PATH');
    assert.equal(run.status, 0, run.stderr || String(run.error));
    const [line, searchMs] = run.stdout.trim().split('\n').slice(-2);
    assert.equal(JSON.parse(line).requestId, 'veille');
    // gstack-timing-ok: arrêt redemandé toutes les 5 ms dès 50 ms ; sans veille, la recherche court son budget de 5 s.
    assert.ok(Number(searchMs) < 2500, `recherche arrêtée après ${searchMs} ms`);
  });

// ---------------------------------------------------------------- options JVM
// Issue #26 (deux modes) : KARAOKE_SOLVER_JVM_ARGS avant -jar, JAVA_TOOL_OPTIONS
// complétée et non écrasée, environnement pris dans l'option `env` du pont.
const { jvmArgsFrom, javaToolOptions } = require('../solver/bridge');
const LOG_OPTION = '-Dorg.slf4j.simpleLogger.defaultLogLevel=warn';
// Nos options, en tête : journal, ramasse-miettes simple, mémoire plafonnée, arrêt net.
const OPTIONS = `${LOG_OPTION} -XX:+UseSerialGC -Xmx96m -XX:+ExitOnOutOfMemoryError`;

// Lance le faux processus Java d'un pont réglé par `env` et rend son appel.
async function spawnedWith(env) {
  const calls = [];
  const fakeSpawn = (file, args, options) => {
    calls.push({ file, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.stdin.write = () => {};
    child.kill = () => {};
    return child;
  };
  const bridge = new TimefoldBridge({ jar: 'faux.jar', java: 'faux', spawn: fakeSpawn, settleMs: 0, env });
  const pending = bridge.solve({ requestId: 'J' }, { immediate: true }).catch(error => error);
  await new Promise(resolve => setTimeout(resolve, 5));
  bridge.close();
  assert.match((await pending).message, /Solveur fermé/);
  assert.equal(calls.length, 1);
  return calls[0];
}

// Demande de 60 titres de « une demande arrivée pendant la préparation… »
// (plus haut), budget de 200 ms, pour B4 et B7.
function sixtyTitles(requestId) {
  const performances = [];
  for (let i = 0; i < 60; i++) {
    for (let k = 0; k < (i % 2 ? 1 : 2); k++) performances.push({
      id: `P${i}-${k}`, owner: `P${i}`, ownerSongIndex: k,
      singers: [`P${i}`], groups: [`T${Math.floor(i / 10)}`], previousIndex: performances.length,
    });
  }
  return { requestId, budgetMs: 200, performances, pastAppearance: {}, physicalCount: {}, pinnedUntil: 0,
    roundPeople: [], lastGroups: [], tableRotation: true, weightedTables: false };
}

test('B1 pont Timefold : KARAOKE_SOLVER_JVM_ARGS passe avant -jar, dans l’ordre, sans jeton vide', async () => {
  const call = await spawnedWith({ KARAOKE_SOLVER_JVM_ARGS: '  -Xmx256m   -XX:+UseSerialGC ' });
  assert.equal(call.file, 'faux');
  assert.deepEqual(call.args, ['-Xmx256m', '-XX:+UseSerialGC', '-jar', 'faux.jar']);
  assert.deepEqual(jvmArgsFrom('  -Xmx256m   -XX:+UseSerialGC '), ['-Xmx256m', '-XX:+UseSerialGC']);
});

test('B2 pont Timefold : sans réglage, exactement -jar et le jar (forme du rejeu)', async () => {
  for (const env of [{}, { KARAOKE_SOLVER_JVM_ARGS: '' }, { KARAOKE_SOLVER_JVM_ARGS: '   ' }]) {
    assert.deepEqual((await spawnedWith(env)).args, ['-jar', 'faux.jar'], JSON.stringify(env));
  }
  for (const value of [undefined, null, '', '   ']) assert.deepEqual(jvmArgsFrom(value), [], String(value));
});

test('B3 pont Timefold : JAVA_TOOL_OPTIONS complétée après l’option de journal, environnement de l’option env', async () => {
  const call = await spawnedWith({ JAVA_TOOL_OPTIONS: ' -Dessai=1 ', PATH: '/x' });
  assert.deepEqual(call.options.env, { JAVA_TOOL_OPTIONS: `${OPTIONS} -Dessai=1`, PATH: '/x' },
    'la valeur de l’exploitant suit nos options ; rien d’autre que l’option env');
  assert.equal(call.options.cwd, path.join(__dirname, '..'));
  assert.equal(call.options.windowsHide, true);
  assert.deepEqual(call.options.stdio, ['pipe', 'pipe', 'pipe']);
  for (const env of [{}, { JAVA_TOOL_OPTIONS: '  ' }]) {
    assert.equal((await spawnedWith(env)).options.env.JAVA_TOOL_OPTIONS, OPTIONS, JSON.stringify(env));
  }
  assert.equal(javaToolOptions(' -Dessai=1 '), `${OPTIONS} -Dessai=1`);
  for (const value of [undefined, '', '  ']) assert.equal(javaToolOptions(value), OPTIONS, String(value));
  // Sans option env : l'environnement du processus (suivi jusqu'à la JVM par B3 bis).
  const bridge = new TimefoldBridge({ jar: 'faux.jar', java: 'faux' });
  assert.equal(bridge.env, process.env);
});

// Relecture de #26 : chemin du constructeur de Scheduler (`new TimefoldBridge()` sans
// option env), les réglages de l'exploitant viennent de process.env.
test('B3 bis pont Timefold : sans option env, KARAOKE_SOLVER_JVM_ARGS et JAVA_TOOL_OPTIONS lus dans process.env', async () => {
  const saved = { KARAOKE_SOLVER_JVM_ARGS: process.env.KARAOKE_SOLVER_JVM_ARGS, JAVA_TOOL_OPTIONS: process.env.JAVA_TOOL_OPTIONS };
  process.env.KARAOKE_SOLVER_JVM_ARGS = '-Xmx64m';
  process.env.JAVA_TOOL_OPTIONS = '-Dessai=2';
  try {
    const call = await spawnedWith(undefined);
    assert.deepEqual(call.args, ['-Xmx64m', '-jar', 'faux.jar']);
    assert.equal(call.options.env.JAVA_TOOL_OPTIONS, `${OPTIONS} -Dessai=2`);
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('B3 ter pont Timefold : le ramasse-miettes et la mémoire de l’exploitant remplacent les nôtres', () => {
  const nous = `${LOG_OPTION} -Xmx96m -XX:+ExitOnOutOfMemoryError`;
  assert.equal(javaToolOptions('-XX:+UseG1GC'), `${nous} -XX:+UseG1GC`, 'Java refuse deux ramasse-miettes');
  assert.equal(javaToolOptions('', ['-XX:+UseZGC']), nous);
  assert.equal(javaToolOptions('-XX:MaxRAMPercentage=50'),
    `${LOG_OPTION} -XX:+UseSerialGC -XX:+ExitOnOutOfMemoryError -XX:MaxRAMPercentage=50`, '-Xmx annulerait ce pourcentage');
  assert.doesNotMatch(javaToolOptions('', ['-Xms256m']), /-Xmx/, 'Java refuse un départ au-dessus du plafond');
  // Un -Xmx écrit après le nôtre l'emporte : rien à retirer.
  assert.equal(javaToolOptions('-Xmx512m'), `${OPTIONS} -Xmx512m`);
});

// Faux Java qui répond dès qu'on lui écrit.
function quickSpawn(seen) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.kill = () => {};
    child.stdin.write = line => {
      const { requestId } = JSON.parse(line);
      seen.push(requestId);
      setImmediate(() => child.stdout.emit('data', `${JSON.stringify({ requestId, order: [requestId] })}\n`));
    };
    return child;
  };
}

test('pont Timefold : réponse gardée jusqu’à la fin du budget, remplacée par une demande plus récente', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const rest = async () => { for (let k = 0; k < 5; k++) await new Promise(resolve => setImmediate(resolve)); };
  const seen = [], done = [];
  const bridge = new TimefoldBridge({ jar: 'faux.jar', java: 'faux', settleMs: 0, spawn: quickSpawn(seen) });
  const ask = (requestId, options) => bridge.solve({ requestId, budgetMs: 3000 }, { immediate: true, ...options })
    .then(r => done.push(r.requestId), error => done.push(error.message));
  ask('A', { keepPace: true });
  t.mock.timers.tick(0); await rest();
  assert.deepEqual([seen, done], [['A'], []], 'Java a répondu, le plan attend son heure');
  t.mock.timers.tick(2000);
  ask('B', { keepPace: true });
  t.mock.timers.tick(0); await rest();
  assert.deepEqual(done, ['Plan remplacé par un état plus récent.'], 'comme un calcul encore en cours');
  t.mock.timers.tick(2999); await rest();
  assert.equal(done.length, 1);
  t.mock.timers.tick(1); await rest();
  assert.equal(done[1], 'B');
  // « Recalculer », demandé par le bar : répondu aussitôt.
  ask('C');
  t.mock.timers.tick(0); await rest();
  assert.equal(done[2], 'C');
  bridge.close();
});

test('demande à Timefold : nombre de mouvements fixé par la file et le budget, rythme gardé sauf « Recalculer »', async () => {
  const { s } = firstArrivals({ solverEnabled: true, continuousSolver: false, waitLine: false });
  const sent = [];
  s.solverBridge = { available: true, solve: (request, options) => { sent.push([request, options]); return new Promise(() => {}); }, close() {} };
  s.whenPlanReady();
  s.forceReplan();
  // 12 titres : 11 170 mouvements par seconde.
  assert.deepEqual(sent.map(([r, o]) => [r.performances.length, r.budgetMs, r.moveLimit, o.keepPace]),
    [[12, 3000, 33510, true], [12, 30000, 335100, false]]);
  // Trois titres : six ordres possibles, 6 000 mouvements au lieu de 90 000.
  const few = new Scheduler({ solverEnabled: true, continuousSolver: false, waitLine: false });
  for (let k = 0; k < 3; k++) {
    few.chooseSong(few.join({ tableId: `T${k}`, name: `P${k}`, headcount: 1 }), { songId: 9800 + k, title: `Titre ${k}`, artist: 'Test' });
  }
  few.solverBridge = s.solverBridge;
  few.forceReplan();
  assert.equal(sent.at(-1)[0].performances.length, 3);
  assert.equal(sent.at(-1)[0].moveLimit, 6000);
});

test('vraie JVM : la recherche s’arrête au nombre de mouvements, même ordre quel que soit le temps permis',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const bridge = new TimefoldBridge({ jar: JAR, settleMs: 0 });
    try {
      const ask = (requestId, more) => bridge.solve({ ...sixtyTitles(requestId), ...more });
      const a = await ask('a', { budgetMs: 30000, moveLimit: 3000 });
      const b = await ask('b', { budgetMs: 25000, moveLimit: 3000 });
      assert.deepEqual([b.order, b.score], [a.order, a.score]);
      // gstack-timing-ok: 3 000 mouvements se font en moins de 2 s ; sans limite, la recherche court ses 25 s.
      assert.ok(b.elapsedMs < 15000, `arrêt après ${b.elapsedMs} ms`);
      // Limite hors d'atteinte : le temps arrête la recherche, avec le meilleur ordre trouvé.
      const late = await ask('c', { budgetMs: 200, moveLimit: 1000000 });
      assert.equal(late.order.length, 90);
      await assert.rejects(ask('d', { moveLimit: -1 }), /Limite de mouvements invalide/);
    } finally { bridge.close(); }
  });

// Timefold garde les essais d'une étape qui n'aboutit pas : deux titres à
// classer pendant 30 s épuisaient 96 Mo.
test('vraie JVM : deux titres à classer, une longue recherche tient dans peu de mémoire',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const bridge = new TimefoldBridge({ jar: JAR, settleMs: 0, env: { ...process.env, KARAOKE_SOLVER_JVM_ARGS: '-Xmx32m' } });
    const s = new Scheduler({ solverEnabled: true, continuousSolver: false, waitLine: false });
    try {
      for (let k = 0; k < 2; k++) {
        s.chooseSong(s.join({ tableId: `T${k}`, name: `P${k}`, headcount: 1 }), { songId: 9900 + k, title: `Titre ${k}`, artist: 'Test' });
      }
      let answer;
      s.solverBridge = { available: true, close() {}, solve: (request, options) => (answer = bridge.solve(request, options)) };
      s.forceReplan();
      assert.equal((await answer).order.length, 2);
      assert.equal(bridge.available, true);
    } finally { bridge.close(); }
  });

test('vraie JVM : mémoire épuisée, Java s’arrête et l’ordre local continue',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const bridge = new TimefoldBridge({ jar: JAR, settleMs: 0, env: { ...process.env, KARAOKE_SOLVER_JVM_ARGS: '-Xmx4m' } });
    try {
      await assert.rejects(bridge.solve(sixtyTitles('sans-memoire')), /s’est arrêté|EPIPE/);
      assert.equal(bridge.available, false, 'pause de 30 s : rotation locale de secours');
      assert.equal(bridge.child, null);
    } finally { bridge.close(); }
  });

test('B4 vraie JVM : options de l’exploitant acceptées, 60 titres résolus',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const bridge = new TimefoldBridge({ jar: JAR, settleMs: 0, env: { ...process.env,
      KARAOKE_SOLVER_JVM_ARGS: '-Xmx256m -XX:+UseSerialGC', JAVA_TOOL_OPTIONS: '-Dkarafun.essai=1' } });
    try {
      const response = await bridge.solve(sixtyTitles('options-jvm'));
      assert.equal(response.requestId, 'options-jvm');
      assert.equal(bridge.lastError, null);
      assert.deepEqual(bridge.child.spawnargs.slice(1), ['-Xmx256m', '-XX:+UseSerialGC', '-jar', JAR]);
      assert.equal(bridge.javaToolOptions, `${LOG_OPTION} -Xmx96m -XX:+ExitOnOutOfMemoryError -Dkarafun.essai=1`);
    } finally { bridge.close(); }
  });

test('B5 vraie JVM : option refusée, repli local en quelques secondes, sans plantage',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const uncaught = [];
    const onUncaught = error => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    const bridge = new TimefoldBridge({ jar: JAR, settleMs: 0,
      env: { ...process.env, KARAOKE_SOLVER_JVM_ARGS: '-XX:+OptionInconnueKaraoke' } });
    try {
      const start = Date.now();
      const error = await bridge.solve({ requestId: 'refus', budgetMs: 200, performances: [] }).then(
        () => assert.fail('la JVM a accepté une option inconnue'), failure => failure);
      // gstack-timing-ok: la JVM refuse l'option en quelques dizaines de ms ; sans repli, le pont attendrait 30 s.
      assert.ok(Date.now() - start < 5000, `refus après ${Date.now() - start} ms`);
      assert.match(error.message, /s’est arrêté|EPIPE/);
      assert.equal(bridge.available, false, 'pause de 30 s : rotation locale de secours');
      // Erreurs tardives des flux (EPIPE) : ignorées par la garde d'identité.
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.deepEqual(uncaught, []);
    } finally {
      bridge.close();
      process.off('uncaughtException', onUncaught);
    }
  });

// Relecture de #26 : une option JVM qui journalise sur stdout (-Xlog:gc,
// -verbose:gc, -XX:+PrintCommandLineFlags) ne coupe pas Timefold ; une ligne
// qui commence comme un objet JSON et ne se lit pas reste refusée.
function talkingSpawn(noise) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.kill = () => {};
    child.stdin.write = line => {
      const { requestId } = JSON.parse(line);
      setImmediate(() => {
        child.stdout.emit('data', noise);
        child.stdout.emit('data', `${JSON.stringify({ requestId, order: ['A'] })}\n`);
      });
      return true;
    };
    return child;
  };
}

test('B6 pont Timefold : lignes de la JVM sur stdout ignorées, ligne JSON abîmée refusée', async () => {
  const bridge = new TimefoldBridge({ jar: 'faux.jar', java: 'faux', settleMs: 0,
    spawn: talkingSpawn('[0.004s][info][gc] Using Serial\n-XX:InitialHeapSize=16777216 -XX:+UseSerialGC\n') });
  try {
    const response = await bridge.solve({ requestId: 'journal-jvm' }, { immediate: true });
    assert.deepEqual(response.order, ['A']);
    assert.equal(bridge.lastError, null);
    assert.equal(bridge.available, true);
  } finally { bridge.close(); }
  const broken = new TimefoldBridge({ jar: 'faux.jar', java: 'faux', settleMs: 0, spawn: talkingSpawn('{"requestId":\n') });
  try {
    await assert.rejects(broken.solve({ requestId: 'abimee' }, { immediate: true }), /Réponse de l’optimiseur illisible\./);
    assert.equal(broken.available, false, 'pause de 30 s : rotation locale de secours');
  } finally { broken.close(); }
});

test('B7 vraie JVM : -Xlog:gc (journal sur stdout) laisse Timefold répondre',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const bridge = new TimefoldBridge({ jar: JAR, settleMs: 0,
      env: { ...process.env, KARAOKE_SOLVER_JVM_ARGS: '-Xmx256m -Xlog:gc' } });
    try {
      const response = await bridge.solve(sixtyTitles('xlog-gc'), { immediate: true });
      assert.equal(response.requestId, 'xlog-gc');
      assert.equal(bridge.lastError, null);
      assert.equal(bridge.available, true);
    } finally { bridge.close(); }
  });

// Premiers passages (constats du gérant des 25 et 26 octobre) : 12 personnes
// ajoutent leur premier titre l'une après l'autre. Timefold reçoit l'ordre
// d'ajout et le cycle des tables et ne les contredit pas : en « Chacun son
// tour » le cycle puis l'ordre d'ajout, avant la règle des tables ; dans les
// modes de tables, l'ordre d'ajout à part égale.
const FIRST_ARRIVALS = [['Comptoir', 'S1'], ['A', 'A1'], ['B', 'B1'], ['A', 'A2'], ['C', 'C1'], ['A', 'A3'],
  ['B', 'B2'], ['A', 'A4'], ['C', 'C2'], ['B', 'B3'], ['C', 'C3'], ['Comptoir', 'S2']];
function firstArrivals(options = {}) {
  const s = new Scheduler(options);
  const people = FIRST_ARRIVALS.map(([tableId, name], k) => {
    const p = s.join({ tableId, name, headcount: { A: 4, B: 3, C: 3 }[tableId] });
    s.chooseSong(p, { songId: 9700 + k, title: `Premier ${name}`, artist: 'Test' });
    return p;
  });
  return { s, people };
}
// Ordre que Timefold lui-même propose pour la demande de Node, avant que
// Node ne le relise : la règle locale filtre avant le plan, et la file
// affichée ne montre donc pas ce que le score Java préfère.
async function javaOrder(s, request, id) {
  const bridge = new TimefoldBridge({ jar: JAR });
  try {
    const response = await bridge.solve({ ...request, requestId: id, budgetMs: 1000 }, { immediate: true });
    const owner = new Map(request.performances.map(row => [row.id, s.people.get(row.owner).name]));
    return response.order.map(entryId => owner.get(entryId));
  } finally { bridge.close(); }
}
function firstArrivalsRequest(options = {}) {
  const { s, people } = firstArrivals(options);
  let request;
  s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
  s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
  return { s, people, request };
}

// Ordre attendu en « Chacun son tour » : cycle des tables (premier de chaque
// table, les tables dans l'ordre d'ajout de leur candidat), décision du
// gérant du 26 octobre.
const FIRST_CYCLES = ['S1', 'A1', 'B1', 'C1', 'S2', 'A2', 'B2', 'C2', 'A3', 'B3', 'C3', 'A4'];

test('premiers passages : Timefold reçoit l’ordre d’ajout des auteurs et le cycle des tables', () => {
  const { s, people, request } = firstArrivalsRequest();
  assert.deepEqual(people.map(p => request.addedOrder[p.id]), people.map((_, k) => k));
  assert.deepEqual(request.firstCycle, [], 'aucune table encore passée');
  assert.deepEqual(request.performances.map(row => s.people.get(row.owner).name), FIRST_CYCLES,
    'l’ordre de départ suit déjà le cycle des tables');
  const sel = s.select(); s.commit(sel);
  let next;
  s.solverBridge = { available: true, solve: req => { next = req; return new Promise(() => {}); } };
  s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
  assert.deepEqual(next.firstCycle, [people[0].group], 'la table de S1 est passée dans ce cycle');
});

test('QueueScore : un premier passage servi avant un autre ajouté plus tôt coûte',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: JAR });
    try {
      for (const [mode, options, moved] of [
        // Ordre de l'ancien ordonnanceur : S1 dépassé par les grandes tables.
        ['chacun son tour', {}, ['A1', 'B1', 'C1', 'S1', 'A2', 'S2', 'B2', 'A3', 'C2', 'A4', 'B3', 'C3']],
        // Premier ajouté, premier servi sans le cycle des tables : A2 avant C1.
        ['chacun son tour', {}, ['S1', 'A1', 'B1', 'A2', 'C1', 'A3', 'B2', 'A4', 'C2', 'B3', 'C3', 'S2']],
        // Même part pour toutes les tables au départ : S2, ajoutée la dernière, passe avant A1.
        ['tables à tour de rôle', { tableRotation: true }, ['S1', 'S2', 'A1', 'B1', 'C1', 'A2', 'B2', 'A3', 'C2', 'B3', 'A4', 'C3']],
      ]) {
        const { s, request } = firstArrivalsRequest(options);
        const byName = new Map(request.performances.map(row => [s.people.get(row.owner).name, row]));
        const seed = async (rows, id, extra = {}) => medium((await bridge.solve({ ...request, ...extra, requestId: id, budgetMs: 100,
          performances: rows.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore);
        const local = request.performances, other = moved.map(name => byName.get(name));
        const kept = await seed(local, `fifo-${mode}`), swapped = await seed(other, `fifo-swap-${mode}`);
        assert.ok(kept > swapped, `${mode} : ordre d’ajout ${kept}, ancien ordre ${swapped}`);
        // Sans l'ordre d'ajout (ancien client), l'écart est moindre ou s'inverse.
        const keptOld = await seed(local, `fifo-old-${mode}`, { addedOrder: {} });
        const swappedOld = await seed(other, `fifo-old-swap-${mode}`, { addedOrder: {} });
        assert.ok(kept - swapped > keptOld - swappedOld, `${mode} : la règle pèse (${kept - swapped} contre ${keptOld - swappedOld})`);
      }
    } finally { bridge.close(); }
  });

// Relecture (passe 9, test manquant) : en « tables à tour de rôle », à part
// égale, un premier passage suit l'ordre d'ajout même avec un bonus ou un
// malus (clé {0, 0, -1000, added} de QueueScore.java, comme Node) : servir
// d'abord la personne pondérée coûte plus que l'ordre d'ajout.
test('QueueScore : tables à tour de rôle, un bonus ou un malus ne change pas l’ordre d’ajout des premiers passages',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: JAR });
    try {
      for (const [who, level, moved] of [['A1', -3, ['B1', 'C1', 'A1']], ['C1', 3, ['C1', 'A1', 'B1']]]) {
        const s = new Scheduler({ tableRotation: true });
        const people = ['A', 'B', 'C'].map(table => s.join({ tableId: table, name: `${table}1`, headcount: 1 }));
        s.setPersonBonus(people.find(p => p.name === who).id, level);
        people.forEach((p, k) => s.chooseSong(p, { songId: 9800 + k, title: `Premier ${p.name}`, artist: 'Test' }));
        let request;
        s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
        s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
        const byName = new Map(request.performances.map(row => [s.people.get(row.owner).name, row]));
        assert.deepEqual(request.performances.map(row => s.people.get(row.owner).name), ['A1', 'B1', 'C1'], `${who} : ordre de départ`);
        const seed = async (rows, id) => medium((await bridge.solve({ ...request, requestId: id, budgetMs: 100,
          performances: rows.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore);
        const kept = await seed(request.performances, `bonus-fifo-${who}`);
        const swapped = await seed(moved.map(name => byName.get(name)), `bonus-fifo-swap-${who}`);
        assert.ok(kept > swapped, `${who} à ${level} : ordre d’ajout ${kept}, ${moved.join(' ')} ${swapped}`);
      }
    } finally { bridge.close(); }
  });

// Relecture (passe 14, test manquant) : en « tables à tour de rôle », la table
// qui vient de chanter laisse passer l'autre sans coût, même si sa personne a
// ajouté la première (garde de la règle des tables dans le départage par
// l'ordre d'ajout de QueueScore.java, comme le filtre otherTable de Node).
test('QueueScore : tables à tour de rôle, la table qui vient de chanter laisse passer l’autre sans coût, même ajoutée la première',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: process.env.KARAFUN_TEST_SOLVER_JAR || JAR });
    try {
      const base = { budgetMs: 100, pastAppearance: { A0: -1, B0: -2 }, physicalCount: { A0: 1, B0: 1, A1: 0, B1: 0 },
        readyAt: { A1: -100, B1: -100 }, pinnedUntil: 0, roundPeople: [], roundUse: {}, roundApps: {}, roundOwed: [],
        roundCap: 2, spacing: 3, personWeights: {}, tableWeights: {}, groupSizes: {}, firstCycle: [],
        history: [['gB'], ['gA']], rotation: 'equal', interleaveArrivals: true, lastGroups: ['gA'] };
      const rows = { A1: { id: 'A1-0', owner: 'A1', ownerSongIndex: 0, singers: ['A1'], groups: ['gA'] },
        B1: { id: 'B1-0', owner: 'B1', ownerSongIndex: 0, singers: ['B1'], groups: ['gB'] } };
      const seed = async (addedOrder, id) => medium((await bridge.solve({ ...base, addedOrder, requestId: id,
        performances: ['B1', 'A1'].map((name, previousIndex) => ({ ...rows[name], previousIndex })) }, { immediate: true })).seedScore);
      // La table A vient de chanter : B1 d'abord (règle des tables), sans coût même si A1 a été ajouté avant.
      assert.equal(await seed({ A1: 0, B1: 1 }, 'table-a-first'), await seed({ B1: 0, A1: 1 }, 'table-b-first'));
    } finally { bridge.close(); }
  });

test('premiers passages : le plan Timefold garde l’ordre d’ajout dans les trois modes',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    for (const [mode, options] of [['chacun son tour', {}], ['tables à tour de rôle', { tableRotation: true }],
      ['compromis', { tableRotation: true, weightedTables: true }]]) {
      const local = firstArrivals(options).s.readyView().map(item => item.name);
      const asked = firstArrivalsRequest(options);
      assert.deepEqual(await javaOrder(asked.s, asked.request, `fifo-plan-${mode}`), local,
        `${mode} : l’ordre optimisé par Timefold lui-même`);
      const { s } = firstArrivals({ solverEnabled: true, solverBudgetMs: 1000, ...options });
      try {
        assert.equal(await s.whenPlanReady(), true, `${mode} : vrai plan Java`);
        const view = s.readyView().map(item => item.name);
        assert.deepEqual(view, local, `${mode} : Timefold ${view.join(' ')} ; règle locale ${local.join(' ')}`);
        if (!options.weightedTables) assert.equal(view[0], 'S1', `${mode} : la première arrivée passe la première`);
        for (const table of ['A', 'B', 'C']) {
          const members = view.filter(name => name[0] === table);
          assert.deepEqual(members, [...members].sort(), `${mode} : table ${table} dans l’ordre d’ajout`);
        }
      } finally { s.closeSolver(); }
    }
  });

// À patience égale, la plus ancienne attente d'abord (soirée du 24 octobre :
// un retour qui redemandait un titre tard chantait devant onze personnes qui
// attendaient depuis 16 à 88 min). Timefold applique la même règle : un plan
// qui fait passer Kilian, qui vient de redemander, devant les autres coûte,
// en « Chacun son tour » autant qu'un premier passage hors de son ordre ;
// le plan réel la garde.
function kilianEvening(options = {}) {
  const realNow = Date.now;
  let clock = Date.UTC(2026, 9, 24, 23, 0, 0);
  Date.now = () => clock;
  try {
    const s = new Scheduler(options);
    s.setHeadcount('K', 5);
    let n = 9800;
    const song = () => ({ songId: n++, title: `T${n}`, artist: 'x' });
    const [kilian, ...table] = ['Kilian', 'K2', 'K3', 'K4'].map(name => s.join({ tableId: 'K', name }));
    const others = ['O1', 'O2', 'O3'].map((name, k) => s.join({ tableId: `O${k}`, name, headcount: 1 }));
    for (const p of [kilian, ...others, ...table]) { clock += 5000; s.chooseSong(p, song()); }
    for (const p of [...others, ...table]) { clock += 5000; s.chooseSong(p, song(), 'append'); }
    for (let k = 0; k < 8; k++) {
      clock += 45000;
      const sel = s.select(); s.commit(sel);
      clock += 180000;
      s.recordStage(sel); s.songEnded(sel.ids);
    }
    clock += 600000;
    s.chooseSong(kilian, song());
    return { s, kilian };
  } finally { Date.now = realNow; }
}

test('QueueScore : un retour servi avant une attente plus ancienne coûte',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: JAR });
    try {
      for (const [mode, options, least] of [['chacun son tour', {}, 3000], ['tables à tour de rôle', { tableRotation: true }, 1]]) {
        const { s } = kilianEvening(options);
        let request;
        s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
        s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
        const nameOf = row => s.people.get(row.owner).name;
        const local = request.performances;
        assert.equal(nameOf(local.at(-1)), 'Kilian', `${mode} : ${local.map(nameOf).join(' ')}`);
        const seed = async (rows, id) => medium((await bridge.solve({ ...request, requestId: id, budgetMs: 100,
          performances: rows.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore);
        const moved = [local.at(-1), ...local.slice(0, -1)];
        const kept = await seed(local, `oldest-${mode}`), early = await seed(moved, `oldest-early-${mode}`);
        assert.ok(kept - early >= least, `${mode} : plus ancienne attente d’abord ${kept}, Kilian d’abord ${early}`);
      }
    } finally { bridge.close(); }
  });

// À compteur égal, à l'heure (soirée du 24 octobre à 01:55) : Tess redemande
// pendant la chanson de Yves (`pendant`) ou après sa fin (`après`) ; Timefold
// classe comme Node, par la fin du passage et l'heure de la demande. Yves
// arrivé avec un seul titre peut aussi le redemander pendant sa chanson,
// avant Tess (`redemandé`) : son attente commence quand même à la fin de
// celle-ci (rotation.js#_waitSince), Tess passe d'abord.
function yvesEvening(moment, options = {}) {
  const realNow = Date.now;
  let clock = Date.UTC(2026, 9, 25, 0, 0, 0);
  Date.now = () => clock;
  try {
    const s = new Scheduler(options);
    let n = 9900;
    const song = () => ({ songId: n++, title: `T${n}`, artist: 'x' });
    const [o, tess, yves] = ['O', 'Tess', 'Yves'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    for (const p of [o, o, tess, yves, ...(moment === 'redemandé' ? [] : [yves])]) { clock += 5000; s.chooseSong(p, song(), 'append'); }
    let onStage = null;
    for (let k = 0; k < 3; k++) {
      clock += 45000;
      const sel = s.select(); s.commit(sel);
      clock += 180000;
      if (onStage) { s.songEnded(onStage.ids); s.endStage(onStage); }
      s.recordStage(sel);
      onStage = sel;
    }
    const end = () => { s.songEnded(onStage.ids); s.endStage(onStage); };
    if (moment === 'pendant') { clock += 60000; s.chooseSong(tess, song()); clock += 60000; end(); }
    else if (moment === 'redemandé') {
      clock += 30000; s.chooseSong(yves, song()); clock += 30000; s.chooseSong(tess, song()); clock += 60000; end();
    } else { clock += 120000; end(); clock += 60000; s.chooseSong(tess, song()); }
    return { s };
  } finally { Date.now = realNow; }
}

test('QueueScore : à compteur égal, la fin du passage d’un chanteur et une demande se départagent à l’heure',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const medium = score => Number(/(-?\d+)medium/.exec(score)[1]);
    const bridge = new TimefoldBridge({ jar: JAR });
    try {
      for (const [moment, expected] of [['pendant', ['O', 'Tess', 'Yves']], ['après', ['O', 'Yves', 'Tess']],
        ['redemandé', ['O', 'Tess', 'Yves']]]) {
        const { s } = yvesEvening(moment);
        let request;
        s.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
        s._requestSolver(s.solverContextFingerprint(), { budgetMs: 100 });
        const nameOf = row => s.people.get(row.owner).name;
        const local = request.performances;
        assert.deepEqual(local.map(nameOf), expected, moment);
        const seed = async (rows, id, extra = {}) => medium((await bridge.solve({ ...request, ...extra, requestId: id, budgetMs: 100,
          performances: rows.map((row, previousIndex) => ({ ...row, previousIndex })) }, { immediate: true })).seedScore);
        const swapped = [local[0], local[2], local[1]];
        const kept = await seed(local, `tie-${moment}`), other = await seed(swapped, `tie-swap-${moment}`);
        assert.ok(kept > other, `${moment} : ordre à l’heure ${kept}, inversé ${other}`);
        // Sans la règle (ancien client, sans addedOrder) : l'écart tient au
        // reste du score ; la règle y ajoute 3 000.
        const keptOld = await seed(local, `tie-old-${moment}`, { addedOrder: {} });
        const otherOld = await seed(swapped, `tie-old-swap-${moment}`, { addedOrder: {} });
        assert.equal((kept - other) - (keptOld - otherOld), 3000, `${moment} : ${kept - other} contre ${keptOld - otherOld}`);
      }
    } finally { bridge.close(); }
  });

test('à patience égale : le plan Timefold garde la plus ancienne attente d’abord',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, async () => {
    const local = kilianEvening().s.readyView().map(item => item.name);
    assert.equal(local.at(-1), 'Kilian', local.join(' '));
    for (const moment of ['kilian', 'pendant', 'après', 'redemandé']) {
      const asked = moment === 'kilian' ? kilianEvening().s : yvesEvening(moment).s;
      let request;
      asked.solverBridge = { available: true, solve: req => { request = req; return new Promise(() => {}); } };
      asked._requestSolver(asked.solverContextFingerprint(), { budgetMs: 100 });
      const expected = asked.readyView().map(item => item.name);
      assert.deepEqual(await javaOrder(asked, request, `oldest-plan-${moment}`), expected,
        `${moment} : l’ordre optimisé par Timefold lui-même`);
    }
    const { s } = kilianEvening({ solverEnabled: true, solverBudgetMs: 1000 });
    try {
      assert.equal(await s.whenPlanReady(), true, 'vrai plan Java');
      assert.deepEqual(s.readyView().map(item => item.name), local);
    } finally { s.closeSolver(); }
  });
