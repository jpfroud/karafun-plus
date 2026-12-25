'use strict';
// Routes de la page du bar que la suite n'exerçait pas encore : déplacer et
// prioriser un titre, retirer plusieurs titres, marquer une personne partie
// puis la réactiver, préparer les tables et les invitations En solo, régler
// la soirée, piloter Spotify et lire l'état du bar. Les gestionnaires de
// server.js sont appelés directement dans un bac à sable (--demo) : aucun
// port ouvert, aucun réseau, un faux pont KaraFun et un faux Spotify.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));

// Même harnais que review-v04-fixes.test.js : server.js sans son point
// d'entrée, fichiers de données neutralisés.
function harness() {
  const entry = source.lastIndexOf('main().catch(');
  assert.ok(entry > 0, 'point d’entrée du serveur introuvable');
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, renameSync() {},
    readdirSync() { return []; }, unlinkSync() {} };
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [...process.argv, '--demo'];
  const context = { require: name => name === 'fs' ? quietFs : fromServer(name),
    __dirname: root, process: fixtureProcess, console, Buffer, URL, setTimeout, setImmediate, AbortSignal };
  vm.runInNewContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, settings, handlers, access, spotify, spotifyAutomation, staffState, publicState, battleVote, journalRules, clearEvening,
      tracked: () => tracked, setBridge: b => { bridge = b; }, setPending: p => { pending = p; },
      getPending: () => pending, setRecoveredPending: value => { recoveredPending = value; }, rememberBattleSongs };
  `, context, { filename: 'server.js' });
  const f = context.fixture;
  f.settings.auto = false;
  f.settings.autoPlay = false;
  // Appel d'une route comme le ferait le serveur HTTP (req, res, corps JSON).
  f.call = (route, body = {}) => {
    const handler = f.handlers[route];
    assert.equal(typeof handler, 'function', `route absente : ${route}`);
    return handler({}, {}, body);
  };
  return f;
}

// Les objets du bac à sable viennent d'un autre domaine : comparer leurs valeurs.
const plain = value => JSON.parse(JSON.stringify(value));
const lastNote = f => f.sched.log.at(-1);
const notes = f => f.sched.log.map(line => line.msg);

// Faux pont KaraFun : journal des commandes, file et lecture configurables.
function fakeBridge(queue = [], playingId = null) {
  const calls = [];
  return { calls, ready: true, connected: true, queue, events: [], permissions: {},
    snapshot: () => ({ ready: true, connected: true, queue, events: [] }),
    status: playingId == null ? { state: 'idle' } : { state: 'playing', songPlaying: { queueId: playingId } },
    add: (songId, singer, pos) => calls.push(['add', songId, pos]), remove: async id => { calls.push(['remove', id]); return { ok: true }; },
    next: () => calls.push(['next']), play: () => calls.push(['play']) };
}

// Un chanteur par table, chacun avec un titre.
function singers(f, names, headcount = 2) {
  return names.map((name, i) => {
    const p = f.sched.join({ tableId: String(i + 1), name, headcount });
    f.sched.chooseSong(p, { songId: 900 + i, title: `Titre ${name}` });
    return p;
  });
}

const order = f => f.sched.presenceView().filter(v => !v.future).map(v => v.name);

// Envoie le prochain passage à KaraFun et le suit sous `queueId`.
function sendNext(f, queueId, extra = {}) {
  const sel = f.sched.select();
  f.sched.commit(sel);
  const tr = { queueId, sel, addedAt: Date.now(), startedAt: null, ...extra };
  f.tracked().push(tr);
  return tr;
}

// ---------------------------------------------------------------- déplacer, prioriser
test('priorité : le titre passe en tête, le bar voit l’intervention et peut l’annuler', async () => {
  const f = harness();
  const [, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé']);

  const result = await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 0, priority: true });
  assert.deepEqual(plain(result), { ok: true, firstFreePosition: 1, message: null });
  assert.deepEqual(plain(order(f)), ['Chloé', 'Alice', 'Bruno']);
  assert.equal(lastNote(f).msg, 'Le bar a déplacé Chloé de la place 3 à la place 1');
  assert.equal(lastNote(f).kind, 'staff');

  const state = f.staffState();
  assert.deepEqual(plain(state.priorityUndo), { available: true, name: 'Chloé' });
  assert.equal(state.manualChanges.length, 1);
  const [change] = plain(state.manualChanges);
  assert.equal(change.kind, 'priority');
  assert.equal(change.name, 'Chloé');
  assert.equal(change.from, 3);
  assert.equal(change.to, 1);
  assert.equal(change.canUndo, true);
  assert.equal(change.unavailableReason, null);

  assert.deepEqual(plain(await f.call('POST /api/staff/priority-undo')), { ok: true });
  assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé']);
  assert.equal(lastNote(f).msg, 'Le bar a annulé la priorité de Chloé');
  assert.equal(f.staffState().priorityUndo, null);
  await assert.rejects(f.call('POST /api/staff/priority-undo'),
    { message: 'La dernière intervention du bar n’est pas une priorité.' });
});

test('déplacement simple : pas une priorité, deux interventions annulées dans l’ordre inverse', async () => {
  const f = harness();
  const [alice, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 1 });
  assert.deepEqual(plain(order(f)), ['Alice', 'Chloé', 'Bruno']);
  assert.equal(f.sched.manualChanges.at(-1).kind, 'move');
  // `priority` n'a de sens que vers la première place.
  await f.call('POST /api/staff/move', { personId: alice.id, toIndex: 2, priority: true });
  assert.deepEqual(plain(order(f)), ['Chloé', 'Bruno', 'Alice']);
  assert.equal(f.sched.manualChanges.at(-1).kind, 'move');
  assert.equal(f.staffState().priorityUndo, null, 'aucune priorité à annuler');
  await assert.rejects(f.call('POST /api/staff/priority-undo'),
    { message: 'La dernière intervention du bar n’est pas une priorité.' });

  const views = plain(f.staffState().manualChanges);
  assert.deepEqual(views.map(v => [v.name, v.from, v.to, v.canUndo]), [['Alice', 1, 3, true], ['Chloé', 3, 2, false]]);
  assert.equal(views[1].unavailableReason, 'Annule d’abord les interventions plus récentes.');
  // Annuler la plus ancienne d'abord est refusé.
  await assert.rejects(f.call('POST /api/staff/manual-change-undo', { id: views[1].id }),
    { message: 'Annule d’abord le changement manuel le plus récent.' });
  await assert.rejects(f.call('POST /api/staff/manual-change-undo', {}),
    { message: 'Indique le changement manuel à annuler.' });
  await f.call('POST /api/staff/manual-change-undo', { id: views[0].id });
  assert.deepEqual(plain(order(f)), ['Alice', 'Chloé', 'Bruno']);
  assert.equal(lastNote(f).msg, 'Le bar a annulé le déplacement de Alice');
});

test('déplacement : même place, déjà premier, chanteur absent ou place invalide', async () => {
  const f = harness();
  const [alice, bruno] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  const same = await f.call('POST /api/staff/move', { personId: bruno.id, toIndex: 1 });
  assert.deepEqual(plain(same), { ok: true, changed: false, message: 'Ce titre est déjà à cette place.' });
  assert.equal(f.sched.manualChanges.length, 0, 'rien n’est enregistré');
  await assert.rejects(f.call('POST /api/staff/move', { personId: alice.id, toIndex: 0, priority: true }),
    { message: 'Ce titre est déjà le prochain passage libre.' });
  await assert.rejects(f.call('POST /api/staff/move', { personId: 'inconnu', toIndex: 0 }),
    { message: 'Cette chanson n’est plus dans la file du helper.' });
  await assert.rejects(f.call('POST /api/staff/move', { personId: bruno.id, toIndex: 7 }),
    { message: 'Place de destination invalide.' });
  await assert.rejects(f.call('POST /api/staff/move', { personId: bruno.id, toIndex: 'x' }),
    { message: 'Place de destination invalide.' });
  assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé'], 'aucun refus ne change l’ordre');
});

test('priorité avec des titres déjà chargés dans KaraFun : première place libre annoncée', async () => {
  const f = harness();
  const [alice, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  // Deux titres ajoutés hors de l'application attendent dans KaraFun.
  const bridge = fakeBridge([{ queueId: 51, songId: 1, title: 'Natif 1', singer: 'Zoé' },
    { queueId: 52, songId: 2, title: 'Natif 2', singer: 'Yann' }]);
  f.setBridge(bridge);
  await assert.rejects(f.call('POST /api/staff/move', { personId: alice.id, toIndex: 0, priority: true }),
    { message: 'Ce titre est déjà le prochain passage libre. 2 titres sont déjà chargés dans KaraFun devant lui.' });
  const result = plain(await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 0, priority: true }));
  assert.equal(result.firstFreePosition, 3);
  assert.equal(result.message, 'Passage avancé à la première place libre, après 2 titres déjà chargés dans KaraFun.');
  assert.equal(plain(order(f))[0], 'Chloé');
  assert.deepEqual(bridge.calls, [], 'KaraFun ne reçoit aucune commande');

  // Un seul titre natif : accord au singulier.
  bridge.queue.splice(1, 1);
  await assert.rejects(f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 0, priority: true }),
    { message: 'Ce titre est déjà le prochain passage libre. 1 titre est déjà chargé dans KaraFun devant lui.' });
});

// Une priorité donnée à la personne encore sur scène (son titre suivant)
// était remplacée au balayage suivant quand « Je suis là » est obligatoire :
// quelqu'un d'autre était annoncé et passait devant.
test('priorité pour la personne sur scène : elle reste la prochaine, « Je suis là » ne vise personne d’autre', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  f.sched.chooseSong(alice, { songId: 990, title: 'Encore Alice' }, 'append');
  f.sched.opts.requirePresence = true;
  f.sched.confirm(alice);
  const live = sendNext(f, 11, { startedAt: Date.now() - 20000 });
  assert.equal(live.sel.ids[0], alice.id);
  f.setBridge(fakeBridge([{ queueId: 11, songId: live.sel.song.songId, title: live.sel.song.title, status: 'playing' }], 11));
  await f.call('POST /api/staff/move', { personId: alice.id, toIndex: 0, priority: true });
  assert.equal(f.sched.reservedNext?.personId, alice.id, 'la priorité tient pendant sa chanson');
  assert.equal(f.sched.reservedNext?.byStaff, true);
  assert.deepEqual(plain(f.staffState().presencePending), [], '« Je suis là » n’est demandé à personne d’autre');
  assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé']);
});

test('recalcul de la file : toutes les interventions du bar sont défaites d’un coup', async () => {
  const f = harness();
  const [alice, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  await assert.rejects(f.call('POST /api/staff/queue-recalculate'), { message: 'Aucun changement manuel à annuler.' });
  await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 0, priority: true });
  await f.call('POST /api/staff/move', { personId: alice.id, toIndex: 2 });
  assert.deepEqual(plain(order(f)), ['Chloé', 'Bruno', 'Alice']);
  assert.deepEqual(plain(await f.call('POST /api/staff/queue-recalculate')), { ok: true, undone: 2 });
  assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé']);
  assert.equal(lastNote(f).msg, 'Le bar a annulé 2 changements manuels dans la file');
});

test('optimisation forcée sans optimiseur : la règle locale reprend et les déplacements sont abandonnés', async () => {
  // Dans la file d'attente (mode par défaut) comme dans les modes par tours.
  for (const [waitLine, message] of [[true, 'File recalculée : chacun reprend sa place dans la file d’attente.'],
    [false, 'Optimisation indisponible : la file a été recalculée par la règle locale.']]) {
    const f = harness();
    if (!waitLine) await f.call('POST /api/staff/settings', { waitLine });
    assert.equal(f.sched.opts.waitLine, waitLine);
    const [, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
    await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 1 });
    assert.deepEqual(plain(order(f)), ['Alice', 'Chloé', 'Bruno']);
    assert.equal(f.staffState().solver.plan, 'manual');
    const result = plain(await f.call('POST /api/staff/queue-optimize'));
    assert.deepEqual(result, { ok: true, started: false, message });
    // Les gestes sont d'abord annulés comme par « Annuler tous les changements
    // manuels » (relecture, passe 8), puis le calcul repart.
    assert.deepEqual(f.sched.log.slice(-2).map(line => line.msg),
      ['Le bar a annulé 1 changement manuel dans la file', 'Le bar relance le calcul de la file']);
    assert.equal(f.sched.manualChanges.length, 0);
    assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé']);
    assert.equal(f.staffState().solver.plan, 'local');
    assert.equal(f.staffState().solver.line, waitLine, 'la page du bar sait quel mode calcule la file');
  }
});

// Regression: trouvé en écrivant les tests manquants (2 octobre) — une
// priorité survivait à « Recalculer la file » sans pouvoir être annulée.
test('optimisation forcée après une priorité : la priorité est abandonnée avec les autres déplacements', async () => {
  const f = harness();
  const [, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 0, priority: true });
  assert.deepEqual(plain(order(f)), ['Chloé', 'Alice', 'Bruno']);
  await f.call('POST /api/staff/queue-optimize');
  assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé'], 'la règle locale reprend tout l’ordre');
  assert.equal(f.sched.reservedNext, null);
});

test('optimisation forcée avec optimiseur : calcul complet de 30 s demandé et annoncé au bar', async () => {
  const f = harness();
  // Modes par tours : Timefold n'est pas demandé dans la file d'attente.
  await f.call('POST /api/staff/settings', { waitLine: false });
  singers(f, ['Alice', 'Bruno']);
  const requests = [];
  // Optimiseur factice : accepte la demande sans lancer Java.
  f.sched.solverBridge = { available: true };
  f.sched._requestSolver = (fingerprint, options) => { requests.push(plain(options)); return true; };
  const result = plain(await f.call('POST /api/staff/queue-optimize'));
  assert.equal(result.started, true);
  assert.equal(result.message, 'Calcul complet lancé : 30 secondes au plus, puis la recherche continue tant que la file ne change pas. La file affichée reste utilisable pendant ce temps.');
  assert.deepEqual(requests, [{ budgetMs: 30000, forced: true }]);
  assert.equal(lastNote(f).msg, 'Le bar relance le calcul de la file');
});

test('file d’attente, optimiseur présent : « Recalculer la file » ne lance aucun calcul Timefold et le dit', async () => {
  const f = harness();
  const [, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  const requests = [];
  f.sched.solverBridge = { available: true };
  f.sched._requestSolver = (fingerprint, options) => { requests.push(plain(options)); return true; };
  await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 0, priority: true });
  assert.deepEqual(plain(order(f)), ['Chloé', 'Alice', 'Bruno']);
  const result = plain(await f.call('POST /api/staff/queue-optimize'));
  assert.deepEqual(result, { ok: true, started: false, message: 'File recalculée : chacun reprend sa place dans la file d’attente.' });
  assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé'], 'les gestes du bar sont abandonnés');
  assert.deepEqual(requests, []);
  const solver = plain(f.staffState().solver);
  assert.equal(solver.line, true);
  assert.equal(solver.pending, false);
});

// ---------------------------------------------------------------- retrait groupé
test('retrait groupé : un titre suivant d’une liste et un titre courant, refus expliqués', async () => {
  const f = harness();
  const [alice, bruno] = singers(f, ['Alice', 'Bruno']);
  f.sched.chooseSong(alice, { songId: 990, title: 'Deuxième Alice' }, 'append');
  const second = alice.backlog[0].entryId;
  await assert.rejects(f.call('POST /api/staff/remove-many', {}), { message: 'Coche au moins un titre à retirer.' });
  await assert.rejects(f.call('POST /api/staff/remove-many', { items: 'tout', queueIds: [] }),
    { message: 'Coche au moins un titre à retirer.' });

  const result = plain(await f.call('POST /api/staff/remove-many', { items: [
    { personId: alice.id, entryId: second },
    { personId: bruno.id },
    { personId: 'personne' },
    { personId: alice.id, entryId: 'absent' },
  ] }));
  assert.equal(result.removed, 2);
  assert.equal(result.skipped, 2);
  assert.equal(result.message, '2 titres retirés ; 2 ignorés (Chanteur inconnu., Titre introuvable dans la liste de ce chanteur.).');
  assert.equal(alice.song.title, 'Titre Alice', 'le titre courant d’Alice reste');
  assert.equal(alice.backlog.length, 0);
  assert.equal(bruno.song, null);
  assert.ok(notes(f).includes('Le bar a retiré « Deuxième Alice » de la liste de Alice'));
  assert.ok(notes(f).includes('Le bar a retiré « Titre Bruno » de Bruno'));
  assert.deepEqual(plain(order(f)), ['Alice']);

  const single = plain(await f.call('POST /api/staff/remove-many', { items: [{ personId: alice.id }] }));
  assert.equal(single.message, '1 titre retiré.');
});

test('retrait groupé : le titre en cours d’envoi à KaraFun est protégé', async () => {
  const f = harness();
  const [alice, bruno] = singers(f, ['Alice', 'Bruno']);
  f.setPending({ sel: { ids: [alice.id], song: alice.song, label: 'Alice · Table 1', names: ['Alice'] }, cancelled: false,
    before: new Set(), at: Date.now() });
  const result = plain(await f.call('POST /api/staff/remove-many', { items: [
    { personId: alice.id, entryId: alice.song.entryId }, { personId: alice.id }, { personId: bruno.id }] }));
  assert.equal(result.removed, 1);
  assert.equal(result.skipped, 2);
  assert.equal(result.message, '1 titre retiré ; 2 ignorés (titre en cours d’envoi à KaraFun).');
  assert.ok(alice.song, 'le titre d’Alice reste');
  assert.equal(bruno.song, null);
  // Un envoi annulé ne protège plus rien.
  f.getPending().cancelled = true;
  const after = plain(await f.call('POST /api/staff/remove-many', { items: [{ personId: alice.id }] }));
  assert.equal(after.removed, 1);
  assert.equal(alice.song, null);
});

test('retrait groupé de titres KaraFun : seuls les titres suivis et pas sur scène partent', async () => {
  const f = harness();
  singers(f, ['Alice', 'Bruno', 'Chloé']);
  const onStage = sendNext(f, 11, { startedAt: Date.now() });
  const next = sendNext(f, 12);
  const queue = [{ queueId: 11, songId: onStage.sel.song.songId, singer: onStage.sel.label },
    { queueId: 12, songId: next.sel.song.songId, singer: next.sel.label }];
  const bridge = fakeBridge(queue, 11);
  f.setBridge(bridge);
  const result = plain(await f.call('POST /api/staff/remove-many', { queueIds: [12, 11, 99] }));
  assert.deepEqual(bridge.calls, [['remove', 12]], 'jamais le titre en cours ni un titre inconnu');
  assert.equal(result.removed, 1);
  assert.equal(result.message, '1 titre retiré ; 2 ignorés (titre déjà sur scène ou absent de KaraFun).');

  // KaraFun refuse le retrait : le refus est rapporté au bar.
  bridge.remove = () => { throw new Error('KaraFun occupé'); };
  const refused = plain(await f.call('POST /api/staff/remove-many', { queueIds: ['12'] }));
  assert.equal(refused.removed, 0);
  assert.equal(refused.message, '0 titre retiré ; 1 ignoré (KaraFun occupé).');
});

// ---------------------------------------------------------------- partir, revenir
test('personne partie : titres suivants retirés de KaraFun, envoi en cours annulé, titre sur scène gardé', async () => {
  const f = harness();
  const [alice, bruno] = singers(f, ['Alice', 'Bruno']);
  f.sched.chooseSong(alice, { songId: 991, title: 'Encore Alice' }, 'append');
  const stage = sendNext(f, 21, { startedAt: Date.now() }); // Alice chante
  assert.deepEqual(plain(stage.sel.ids), [alice.id]);
  const upcoming = sendNext(f, 22); // Bruno est chargé ensuite
  assert.deepEqual(plain(upcoming.sel.ids), [bruno.id]);
  const queue = [{ queueId: 21, songId: stage.sel.song.songId, singer: stage.sel.label },
    { queueId: 22, songId: upcoming.sel.song.songId, singer: upcoming.sel.label }];
  const bridge = fakeBridge(queue, 21);
  f.setBridge(bridge);

  // Alice part pendant son titre : rien à retirer, sa liste est vidée.
  const aliceLeft = plain(await f.call('POST /api/staff/person/leave', { personId: alice.id }));
  assert.deepEqual(aliceLeft, { ok: true, removedFromKaraFun: 0, pendingCancelled: false, songsDropped: 1 });
  assert.deepEqual(bridge.calls, []);
  assert.ok(alice.withdrawnAt);
  assert.equal(alice.backlog.length, 0);
  assert.ok(!f.sched.Q.includes(alice.id));
  assert.equal(stage.cancelled, undefined, 'le titre sur scène continue');

  // Bruno part : son titre chargé est retiré, l'envoi en cours est annulé.
  f.setPending({ sel: { ids: [bruno.id], song: { entryId: 'x', songId: 5, title: 'Envoi' }, label: 'Bruno', names: ['Bruno'] },
    cancelled: false, before: new Set([21, 22]), at: Date.now() });
  const brunoLeft = plain(await f.call('POST /api/staff/person/leave', { personId: bruno.id }));
  assert.deepEqual(brunoLeft, { ok: true, removedFromKaraFun: 1, pendingCancelled: true, songsDropped: 2 });
  assert.deepEqual(bridge.calls, [['remove', 22]]);
  assert.equal(upcoming.cancelled, true);
  assert.equal(f.staffState().removalPending, 1, 'le bar voit le retrait en attente');
  assert.ok(notes(f).includes('Bruno a retiré ses chansons ; son identité reste inscrite à la table'));

  await assert.rejects(f.call('POST /api/staff/person/leave', { personId: 'fantôme' }), { message: 'Chanteur inconnu.' });
});

test('personne partie : un retrait refusé par KaraFun est signalé au bar', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice', 'Bruno']);
  const tr = sendNext(f, 31);
  const bridge = fakeBridge([{ queueId: 31, songId: tr.sel.song.songId, singer: tr.sel.label }]);
  bridge.remove = () => { throw new Error('connexion perdue'); };
  f.setBridge(bridge);
  const result = plain(await f.call('POST /api/staff/person/leave', { personId: alice.id }));
  assert.equal(result.removedFromKaraFun, 1);
  assert.ok(f.sched.log.some(l => l.msg === 'Retrait KaraFun à vérifier : connexion perdue' && l.kind === 'error'));
});

test('réactiver une personne partie : historique gardé, table pleine ou fermée refusée', async () => {
  const f = harness();
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 2 });
  const bruno = f.sched.join({ tableId: '1', name: 'Bruno' });
  alice.sung = 2;
  await assert.rejects(f.call('POST /api/staff/person/reactivate', { personId: alice.id }),
    { message: 'Cette personne n’est pas marquée partie.' });
  await assert.rejects(f.call('POST /api/staff/person/reactivate', {}),
    { message: 'Cette personne n’est pas marquée partie.' });

  await f.call('POST /api/staff/person/leave', { personId: alice.id });
  assert.equal(f.staffState().people.find(p => p.id === alice.id).active, false);
  // La table est réduite à une place, occupée par Bruno.
  f.sched.setHeadcount('1', 1, 'staff');
  await assert.rejects(f.call('POST /api/staff/person/reactivate', { personId: alice.id }),
    { message: 'La table est pleine. Ajuste son effectif avant de réactiver cette personne.' });
  f.sched.setHeadcount('1', 2, 'staff');
  assert.deepEqual(plain(await f.call('POST /api/staff/person/reactivate', { personId: alice.id })), { ok: true });
  assert.equal(alice.withdrawnAt, null);
  assert.equal(alice.sung, 2, 'les passages déjà faits comptent toujours');
  assert.equal(lastNote(f).msg, 'Alice revient à Table 1 ; son historique de passages est conservé');
  const view = f.staffState().people.find(p => p.id === alice.id);
  assert.equal(view.active, true);
  assert.equal(f.staffState().tables.find(t => t.id === '1').activeCount, 2);

  // Table fermée entre-temps (soirée restaurée partiellement).
  f.sched.leave(bruno);
  f.sched.tables.delete('1');
  await assert.rejects(f.call('POST /api/staff/person/reactivate', { personId: bruno.id }),
    { message: 'La table n’est plus ouverte.' });
});

test('réactiver En solo : pas de nombre de places à respecter', async () => {
  const f = harness();
  const solo = f.sched.table('Comptoir');
  solo.headcount = 1;
  const a = f.sched.join({ tableId: 'Comptoir', name: 'Solène' });
  f.sched.join({ tableId: 'Comptoir', name: 'Théo' });
  f.sched.leave(a);
  assert.deepEqual(plain(await f.call('POST /api/staff/person/reactivate', { personId: a.id })), { ok: true });
  assert.equal(a.withdrawnAt, null);
});

// ---------------------------------------------------------------- « Pas prêt » puis « Je suis prêt »
test('« Je suis prêt » : le passage repoussé reprend sa place, sans report rien n’est changé', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  const secret = f.access.issue('1');
  const body = { table: '1', access: secret, personId: alice.id, token: alice.token };
  await assert.rejects(f.call('POST /api/table/defer/cancel', body),
    { message: 'Aucun passage repoussé pour cette personne.' });
  const deferred = plain(await f.call('POST /api/table/defer', { ...body, songs: 1 }));
  assert.equal(deferred.deferral.remaining, 1);
  assert.equal(plain(order(f))[0], 'Bruno');
  assert.deepEqual(plain(await f.call('POST /api/table/defer/cancel', body)), { ok: true });
  assert.equal(alice.deferral, null);
  assert.equal(plain(order(f))[0], 'Alice');
  assert.equal(lastNote(f).msg, 'Alice est prêt : son passage reprend sa place');
  // Mauvais téléphone : refus avant tout changement.
  await assert.rejects(f.call('POST /api/table/defer/cancel', { ...body, token: 'autre' }), { code: 'PERSON_ACCESS' });
});

test('« Je suis prêt » pendant le retrait KaraFun : le report est effacé, le titre reviendra sans report', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice', 'Bruno']);
  const tr = sendNext(f, 41, { pulled: { reason: 'defer', at: Date.now() } });
  assert.deepEqual(plain(tr.sel.ids), [alice.id]);
  alice.deferral = { entryId: tr.sel.song.entryId, ids: [alice.id], remaining: 1, total: 1, until: Date.now() + 60000 };
  const secret = f.access.issue('1');
  await f.call('POST /api/table/defer/cancel', { table: '1', access: secret, personId: alice.id, token: alice.token });
  assert.equal(alice.deferral, null);
  assert.equal(lastNote(f).msg, 'Alice est prêt : son titre reprend sa place dès son retrait de KaraFun');
  assert.deepEqual(plain(tr.pulled), { reason: 'defer', at: tr.pulled.at }, 'le retrait KaraFun continue');
});

// ---------------------------------------------------------------- tables et En solo
test('préparer les tables : QR émis, effectif réglé, bornes respectées', async () => {
  const f = harness();
  assert.deepEqual(plain(await f.call('POST /api/staff/tables-create', { count: 3, headcount: 4 })), { ok: true });
  for (const id of ['1', '2', '3']) {
    assert.equal(f.sched.table(id, false).headcount, 4);
    assert.ok(f.access.get(id), `QR de la table ${id}`);
  }
  assert.equal(f.sched.table('4', false), undefined);
  assert.ok(f.access.get('Comptoir'), 'le groupe En solo a toujours son QR');
  assert.equal(f.sched.table('Comptoir', false).individual, true);
  await f.call('POST /api/staff/settings', { baseUrl: 'https://chant.exemple.fr' });
  const tables = f.staffState().tables;
  const one = tables.find(t => t.id === '1');
  assert.match(one.url, /^https:\/\/chant\.exemple\.fr\/t\/1\/[A-Za-z0-9_-]{22}$/);
  assert.equal(one.qrUrl, '/qr/1.svg');
  assert.equal(one.count, 0);

  // Une seconde préparation garde les QR déjà imprimés.
  const secret = f.access.get('2');
  await f.call('POST /api/staff/tables-create', { count: 3 });
  assert.equal(f.access.get('2'), secret);
  assert.equal(f.sched.table('2', false).headcount, 4, 'sans effectif, rien ne change');

  const g = harness();
  await g.call('POST /api/staff/tables-create', { count: 'beaucoup' });
  assert.ok(g.sched.table('10', false) && !g.sched.table('11', false), '10 tables par défaut');
  const h = harness();
  await h.call('POST /api/staff/tables-create', { count: 500 });
  // 60 tables au plus, « En solo » compris (C2, Scheduler.TABLE_LIMIT).
  assert.equal(h.sched.tables.size, 60, '60 tables au plus, « En solo » compris');
  assert.ok(h.sched.table('59', false) && !h.sched.table('60', false) && h.sched.table('Comptoir', false));
});

// Avant : une table renommée « Table 7 » et une table 7 créée au formulaire
// portaient le même nom sur la page du bar et chez les chanteurs.
test('créer une table : un nom affiché déjà porté par une autre est refusé, sans rien créer', async () => {
  const f = harness();
  await f.call('POST /api/staff/table', { id: '3', headcount: 4 });
  await f.call('POST /api/staff/table/rename', { tableId: '3', name: 'Table 7' });
  await assert.rejects(f.call('POST /api/staff/table', { id: '7', headcount: 2 }),
    refusedWith('TABLE_NAME', 'Une table s’appelle déjà « Table 7 ».'));
  assert.equal(f.sched.table('7', false), undefined);
  await f.call('POST /api/staff/table', { id: '3', headcount: 5 });
  assert.equal(f.sched.table('3', false).headcount, 5, 'la table qui existe se règle toujours');
  await f.call('POST /api/staff/table', { id: '8', headcount: 2 });
  assert.equal(f.sched.table('8', false).name, 'Table 8');
});

test('invitation En solo : lien et QR à usage unique, secret absent de l’état du bar', async () => {
  const f = harness();
  await assert.rejects(f.call('POST /api/staff/solo-invite', {}), { message: 'Groupe de personnes seules indisponible.' });
  await f.call('POST /api/staff/tables-create', { count: 2 });
  await f.call('POST /api/staff/settings', { baseUrl: 'http://192.168.1.20:3000' });
  await assert.rejects(f.call('POST /api/staff/solo-invite', { tableId: '1' }),
    { message: 'Groupe de personnes seules indisponible.' });

  const invite = plain(await f.call('POST /api/staff/solo-invite', {}));
  const secret = f.access.get('Comptoir');
  const url = new URL(invite.url);
  assert.equal(url.origin, 'http://192.168.1.20:3000');
  assert.equal(url.pathname, `/t/Comptoir/${secret}`);
  const token = url.searchParams.get('invitation');
  assert.match(token, /^[A-Za-z0-9_-]{32}$/);
  assert.match(invite.qr, /^data:image\/png;base64,/);
  assert.ok(invite.expiresAt > Date.now() + 25 * 60000);
  assert.equal(lastNote(f).msg, 'Le bar a préparé une invitation individuelle pour Comptoir.');

  const state = f.staffState();
  assert.deepEqual(state.soloInvitations.map(i => i.id), [invite.id]);
  assert.ok(!JSON.stringify(state).includes(token), 'le jeton de l’invitation ne quitte pas la réponse');

  assert.deepEqual(plain(await f.call('POST /api/staff/solo-invite/revoke', { id: invite.id })), { ok: true });
  assert.equal(lastNote(f).msg, 'Le bar a annulé une invitation individuelle.');
  assert.equal(f.staffState().soloInvitations.length, 0);
  await assert.rejects(f.call('POST /api/staff/solo-invite/revoke', { id: invite.id }),
    { message: 'Invitation inconnue ou déjà utilisée.' });
});

test('groupe En solo : ses tours restent individuels ; une table occupée ne change plus de mode', async () => {
  const f = harness();
  await assert.rejects(f.call('POST /api/staff/table', { id: 'Comptoir', individual: false }),
    { message: 'Le groupe En solo garde ses tours individuels pendant toute la soirée.' });
  await f.call('POST /api/staff/table', { id: '7', headcount: 3 });
  assert.equal(f.sched.table('7', false).headcount, 3);
  assert.ok(f.access.get('7'));
  f.sched.join({ tableId: '7', name: 'Inès' });
  await assert.rejects(f.call('POST /api/staff/table', { id: '7', individual: true }),
    { message: 'Le mode individuel ne peut pas changer après l’inscription de chanteurs. Crée un autre groupe.' });
  assert.equal(f.sched.table('7', false).individual, false);
});

test('renommer une table et renouveler son QR : l’ancien lien ne fonctionne plus', async () => {
  const f = harness();
  await f.call('POST /api/staff/tables-create', { count: 2 });
  await f.call('POST /api/staff/settings', { baseUrl: 'https://chant.exemple.fr' });
  const renamed = plain(await f.call('POST /api/staff/table/rename', { tableId: '1', name: '  Terrasse   nord ' }));
  assert.deepEqual(renamed, { ok: true, table: { id: '1', name: 'Terrasse nord' } });
  await assert.rejects(f.call('POST /api/staff/table/rename', { tableId: '2', name: 'terrasse NORD' }),
    { message: 'Ce nom est déjà utilisé par une autre table.' });
  const old = f.access.get('1');
  const rotated = plain(await f.call('POST /api/staff/table-rotate', { id: '1' }));
  assert.notEqual(f.access.get('1'), old);
  assert.equal(rotated.url, `https://chant.exemple.fr/t/1/${f.access.get('1')}`);
  assert.equal(f.access.verify('1', old), false);
  assert.equal(lastNote(f).msg, 'Nouveau QR pour Terrasse nord : ancien lien désactivé');
  await assert.rejects(f.call('POST /api/staff/table-rotate', { id: '42' }), { message: 'Table inconnue.' });
});

// ---------------------------------------------------------------- réglages
test('réglages Battle : vote de 15 min et 30 min entre Battles par défaut, vote jusqu’à 120 min', async () => {
  const f = harness();
  const s = () => plain(f.staffState().settings);
  assert.deepEqual([s().battleVoteMin, s().battleCooldownMin, s().battleRejectedCooldownMin], [15, 30, 5]);
  await f.call('POST /api/staff/settings', { battleVoteMin: 45 });
  assert.equal(s().battleVoteMin, 45, 'plus de limite de 10 minutes');
  await f.call('POST /api/staff/settings', { battleVoteMin: 120 });
  assert.equal(s().battleVoteMin, 120);
  await assert.rejects(f.call('POST /api/staff/settings', { battleVoteMin: 121 }),
    { message: 'La durée du vote Battle doit être de 1 à 120 minutes.' });
  assert.equal(s().battleVoteMin, 120);
});

test('réglages : chaque valeur hors bornes est refusée sans rien modifier', async () => {
  const f = harness();
  const before = plain(f.staffState().settings);
  const refusals = [
    [{ weightedTables: true, tableRotation: false }, 'Active d’abord la rotation des tables.'],
    [{ pushDelaySec: 181 }, 'Le délai d’envoi doit être entre 0 et 180 secondes.'],
    [{ pushDelaySec: 2.5 }, 'Le délai d’envoi doit être entre 0 et 180 secondes.'],
    [{ playDelaySec: 31 }, 'La pause avant lecture doit être entre 0 et 30 secondes.'],
    [{ playDelaySec: -1 }, 'La pause avant lecture doit être entre 0 et 30 secondes.'],
    [{ battleCooldownMin: 0 }, 'Le délai entre Battles doit être de 1 à 120 minutes.'],
    [{ battleRejectedCooldownMin: 121 }, 'Le délai après un refus de Battle doit être de 1 à 120 minutes.'],
    [{ battleVoteMin: 121 }, 'La durée du vote Battle doit être de 1 à 120 minutes.'],
    [{ repeatWarnMin: 241 }, 'L’alerte « titre déjà chanté » doit être entre 0 et 240 minutes (0 la désactive).'],
    [{ presenceGraceSec: 9 }, 'Le délai pour confirmer « Je suis là » doit être entre 10 et 300 secondes.'],
    [{ presenceMaxSkips: 11 }, 'Le nombre de passages manqués doit être entre 1 et 10.'],
    [{ battleMinVoters: 0 }, 'Le nombre minimal de votants doit être de 1 à 100.'],
    [{ baseUrl: 'http://chant.exemple.fr' }, 'Une adresse accessible depuis Internet doit utiliser HTTPS.'],
    [{ baseUrl: 'https://chant.exemple.fr/file' }, 'Indique seulement l’adresse de base, sans chemin, paramètres ni identifiants.'],
    [{ baseUrl: 'pas une adresse' }, 'Adresse invalide : indique une origine HTTPS, par exemple https://chant.exemple.fr.'],
  ];
  for (const [body, message] of refusals) {
    // Les autres champs valides de la même requête ne passent pas non plus.
    await assert.rejects(f.call('POST /api/staff/settings', { gap: 9, autoPlay: true, ...body }), { message },
      JSON.stringify(body));
  }
  assert.deepEqual(plain(f.staffState().settings), before);
});

test('réglages : valeurs enregistrées et visibles dans l’état du bar', async () => {
  const f = harness();
  await f.call('POST /api/staff/settings', { pushDelaySec: 0, playDelaySec: 30, repeatWarnMin: 0,
    presenceGraceSec: 300, presenceMaxSkips: 1, battleCooldownMin: 45, battleRejectedCooldownMin: 5,
    battleVoteMin: 3, battleMinVoters: 4, gap: 9, cap: '12', autoPlay: true,
    baseUrl: 'https://chant.exemple.fr' });
  const s = plain(f.staffState().settings);
  assert.equal(s.pushDelaySec, 0);
  assert.equal(s.playDelaySec, 30);
  assert.equal(s.repeatWarnMin, 0);
  assert.equal(s.presenceGraceSec, 300);
  assert.equal(s.presenceMaxSkips, 1);
  assert.equal(s.battleCooldownMin, 45);
  assert.equal(s.battleRejectedCooldownMin, 5);
  assert.equal(s.battleVoteMin, 3);
  assert.equal(s.battleMinVoters, 4);
  assert.equal(s.gap, 9);
  assert.equal(s.cap, 12, 'nombre écrit en texte accepté');
  assert.equal(s.autoPlay, true);
  assert.equal(s.autoPlayHeld, false);
  assert.equal(s.baseUrl, 'https://chant.exemple.fr');
  assert.equal(f.staffState().phoneBase, 'https://chant.exemple.fr');
  // Adresse vide : retour à l'adresse du réseau local.
  await f.call('POST /api/staff/settings', { baseUrl: '' });
  assert.equal(f.settings.baseUrl, null);
});

test('réglages de rotation : chaque mode est annoncé et les déplacements manuels tiennent', async () => {
  const f = harness();
  const [, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 0, priority: true });
  // La page du bar coupe la file d'attente en choisissant un mode par tours.
  assert.equal(f.staffState().settings.waitLine, true, 'file d’attente par défaut');
  await f.call('POST /api/staff/settings', { waitLine: false, tableRotation: true, weightedTables: false });
  assert.equal(lastNote(f).msg, 'Rotation : tables à tour de rôle');
  assert.equal(f.staffState().settings.waitLine, false);
  // Le geste du bar passe avant le calcul, quel que soit le mode.
  assert.equal(f.sched.manualChanges.length, 1, 'l’intervention du bar reste annulable');
  assert.equal(plain(order(f))[0], 'Chloé', 'la priorité reste la prochaine');
  assert.equal(f.staffState().settings.tableRotation, true);
  await f.call('POST /api/staff/settings', { weightedTables: true });
  assert.equal(lastNote(f).msg, 'Rotation : compromis, grandes tables un peu plus tôt dans le tour');
  assert.equal(f.staffState().settings.weightedTables, true);
  await f.call('POST /api/staff/settings', { tableRotation: false, weightedTables: false });
  assert.equal(lastNote(f).msg, 'Rotation : chacun son tour, la patience d’abord');
  const count = f.sched.log.length;
  await f.call('POST /api/staff/settings', { tableRotation: false });
  assert.equal(f.sched.log.length, count, 'un réglage inchangé n’ajoute rien au journal');

  await f.call('POST /api/staff/settings', { interleaveArrivals: false });
  assert.equal(lastNote(f).msg, 'Grande table qui arrive : passe d’abord en entier');
  assert.equal(f.staffState().settings.interleaveArrivals, false);
  await f.call('POST /api/staff/settings', { interleaveArrivals: true });
  assert.equal(lastNote(f).msg, 'Grande table qui arrive : intercalée avec la rotation');
  const again = f.sched.log.length;
  await f.call('POST /api/staff/settings', { interleaveArrivals: true });
  assert.equal(f.sched.log.length, again);
});

test('réglages : « Je suis là » désactivé efface les reprises en attente', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice', 'Bruno']);
  await f.call('POST /api/staff/settings', { requirePresence: true });
  assert.equal(f.staffState().settings.requirePresence, true);
  alice.presenceRetry = true;
  alice.presenceSkips = 2;
  await f.call('POST /api/staff/settings', { requirePresence: false });
  assert.equal(f.staffState().settings.requirePresence, false);
  assert.equal(f.staffState().people.find(p => p.id === alice.id).presenceRetry, false);
});

test('réglages : envoi automatique refusé si KaraFun interdit l’ajout de titres', async () => {
  const f = harness();
  const bridge = fakeBridge();
  bridge.permissions = { addToQueue: false };
  f.setBridge(bridge);
  await assert.rejects(f.call('POST /api/staff/settings', { auto: true }),
    { message: 'KaraFun refuse l’ajout de titres au compte FileKaraoke. Vérifie ses permissions.' });
  assert.equal(f.settings.auto, false);
  bridge.permissions = { addToQueue: true };
  await f.call('POST /api/staff/settings', { auto: true });
  assert.equal(f.settings.auto, true);
  await f.call('POST /api/staff/settings', { auto: false });
  assert.equal(f.settings.auto, false);
});

// ---------------------------------------------------------------- bonus, fiche, présence
test('bonus, fiche privée et « toujours là » depuis la page du bar', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice']);
  await f.call('POST /api/staff/bonus', { tableId: '1', level: 2 });
  assert.equal(f.staffState().tables.find(t => t.id === '1').bonus, 2);
  await f.call('POST /api/staff/bonus', { personId: alice.id, level: -1 });
  assert.equal(f.staffState().people.find(p => p.id === alice.id).bonus, -1);
  await assert.rejects(f.call('POST /api/staff/bonus', { personId: alice.id, level: 4 }),
    { message: 'Le bonus doit être un niveau de -3 à +3.' });
  await assert.rejects(f.call('POST /api/staff/bonus', {}), { message: 'Choisis une table ou une personne.' });

  const identified = plain(await f.call('POST /api/staff/person/identify',
    { personId: alice.id, note: '  veste   rouge ' }));
  assert.deepEqual(identified, { ok: true, personId: alice.id });
  const view = f.staffState().people.find(p => p.id === alice.id);
  assert.equal(view.privateNote, 'veste rouge');
  assert.ok(!f.sched.log.some(l => l.msg.includes('veste rouge')), 'la note privée ne va pas au journal');

  alice.maybeGone = { title: 'Titre Alice', skips: 3, at: Date.now() };
  assert.deepEqual(plain(f.staffState().maybeGone.map(m => [m.name, m.table, m.skips])), [['Alice', 'Table 1', 3]]);
  // « Toujours là » ferme seulement l'alerte ; le message donne son prochain
  // passage selon l'état : option coupée, « Je suis là » redemandé, aucun
  // passage prévu, alerte déjà fermée (même suite, ou passage déjà envoyé).
  const present = async () => plain(await f.call('POST /api/staff/person/present', { personId: alice.id })).message;
  assert.equal(await present(), 'Alerte fermée pour Alice (Table 1). Prochain passage : « Titre Alice ».');
  assert.equal(f.staffState().maybeGone.length, 0);
  assert.equal(lastNote(f).msg, 'Alerte fermée par le bar : Alice (Table 1) serait toujours là. Prochain passage : « Titre Alice ».');
  assert.equal(await present(), 'Alerte déjà fermée pour Alice (Table 1). Prochain passage : « Titre Alice ».');
  f.sched.opts.requirePresence = true;
  alice.maybeGone = { title: 'Titre Alice', skips: 3, at: Date.now() };
  assert.equal(await present(), 'Alerte fermée pour Alice (Table 1). Prochain passage : « Titre Alice ». Ce passage redemandera « Je suis là ».');
  f.setPending({ sel: { ids: [alice.id], song: { title: 'Titre Alice' } }, before: new Set(), at: Date.now() });
  assert.equal(await present(), 'Alerte déjà fermée pour Alice (Table 1) : son passage « Titre Alice » est déjà dans KaraFun.');
  f.setPending(null);
  for (const song of f.sched.songsOf(alice)) f.sched.removeSong(alice, song.entryId, 'staff');
  alice.maybeGone = { title: 'Titre Alice', skips: 3, at: Date.now() };
  assert.equal(await present(), 'Alerte fermée pour Alice (Table 1). Aucun passage prévu : un titre à rechoisir sur son téléphone.');
  // Page d'un autre appareil en retard : déjà marquée partie, refus explicite.
  f.sched.leave(alice, 'staff');
  assert.deepEqual(plain(await f.call('POST /api/staff/person/present', { personId: alice.id })),
    { ok: false, message: '« Parti » déjà noté pour Alice (Table 1) : ses titres ont été retirés. Si cette personne est là : « Réactiver » dans « Repères », puis un titre à rechoisir sur son téléphone.' });
  await assert.rejects(f.call('POST /api/staff/person/present', { personId: 'x' }), { message: 'Personne introuvable.' });
});

// ---------------------------------------------------------------- état du bar
test('état du bar : invitation en attente dans la file, envoi en cours, titres suivis et réglages Battle', async () => {
  const f = harness();
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 2 });
  const bruno = f.sched.join({ tableId: '2', name: 'Bruno', headcount: 2 });
  f.sched.inviteDuet(alice, bruno.id, { songId: 700, title: 'Duo en attente', artist: 'Les Deux' });
  // Une invitation sans réponse ne retient pas le titre : il est à sa place
  // dans la file, marqué, et personne n'est « sauté ».
  const waiting = f.staffState();
  assert.equal(waiting.blocked, undefined);
  assert.deepEqual(plain(waiting.queue.map(q => [q.source, q.ids, q.song.duet?.state])), [['helper', [alice.id], 'pending']]);
  f.setPending({ sel: { ids: [alice.id], song: alice.song, label: 'Alice · Table 1', names: ['Alice'] }, cancelled: false,
    before: new Set(), at: Date.now() });
  const state = f.staffState();
  assert.deepEqual(plain(state.pending), { label: 'Alice · Table 1', title: 'Duo en attente' });
  f.setPending(null);
  // Accepté : le même titre, en duo.
  f.sched.answerDuet(bruno, true);
  assert.deepEqual(plain(f.staffState().queue.map(q => [q.ids, q.kind])), [[[alice.id, bruno.id], 'duo']]);

  const chloe = f.sched.join({ tableId: '3', name: 'Chloé', headcount: 1 });
  f.sched.chooseSong(chloe, { songId: 701, title: 'Solo' });
  const tr = sendNext(f, 61);
  const s = plain(f.staffState());
  assert.deepEqual(s.tracked, [{ queueId: 61, label: tr.sel.label, title: tr.sel.song.title,
    ids: plain(tr.sel.ids), startedAt: null }]);
  assert.equal(s.kf, null, 'KaraFun non connecté');
  assert.equal(s.restarting, false);
  assert.equal(s.queueClearPending, false);
  assert.equal(s.removalPending, 0);
  assert.equal(s.recoveredPending, false);
  assert.equal(s.persistenceError, null);
  assert.equal(typeof s.staffKey, 'string');
  assert.equal(s.battle.registered, 3);
  assert.equal(s.settings.battleVoteMin, f.battleVote.voteDurationMs / 60000);
  assert.equal(s.settings.battleMinVoters, f.battleVote.minVoters);
  assert.ok(Array.isArray(s.log) && s.log[0].t >= s.log.at(-1).t, 'journal du plus récent au plus ancien');
  assert.deepEqual(s.people.map(p => p.name).sort(), ['Alice', 'Bruno', 'Chloé']);

  f.setBridge(fakeBridge([{ queueId: 61, songId: tr.sel.song.songId, singer: tr.sel.label }]));
  assert.deepEqual(plain(f.staffState().kf.queue.map(q => q.queueId)), [61]);
});

test('état du bar : titre en double et « Je suis là » manqués signalés sur la ligne concernée', () => {
  const f = harness();
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const bruno = f.sched.join({ tableId: '2', name: 'Bruno', headcount: 1 });
  const chloe = f.sched.join({ tableId: '3', name: 'Chloé', headcount: 1 });
  f.sched.chooseSong(alice, { songId: 501, title: 'Même titre', artist: 'Groupe' });
  f.sched.chooseSong(bruno, { songId: 501, title: 'Même titre', artist: 'Groupe' });
  f.sched.chooseSong(chloe, { songId: 502, title: 'Autre titre' });
  alice.presenceEntryId = alice.song.entryId;
  alice.presenceSkips = 2;
  const lines = f.staffState().queue.filter(line => line.source === 'helper' && !line.future);
  const byName = name => lines.find(line => line.name === name);
  assert.equal(byName('Alice').presenceSkips, 2);
  assert.equal(byName('Bruno').presenceSkips, undefined);
  assert.ok(byName('Alice').repeat && byName('Bruno').repeat, 'les deux lignes du même titre sont marquées');
  assert.equal(byName('Chloé').repeat, undefined);
  assert.equal(byName('Chloé').presenceSkips, undefined);
  // Repères réservés au bar : l'état public n'en porte aucun.
  const pub = f.publicState(null, null).queue;
  assert.ok(pub.length >= 3);
  assert.ok(!pub.some(line => 'presenceSkips' in line || 'repeat' in line));
});

// Retours du 23 octobre : « La file a changé depuis cette intervention »
// refusait l'annulation après n'importe quel changement de la file.
test('état du bar : une intervention reste annulable quand KaraFun change, sans toucher à KaraFun', async () => {
  const f = harness();
  const [, , chloe] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  const bridge = fakeBridge([]);
  f.setBridge(bridge);
  await f.call('POST /api/staff/move', { personId: chloe.id, toIndex: 0, priority: true });
  assert.equal(f.staffState().manualChanges[0].canUndo, true);
  const placed = f.staffState().queue.find(line => line.source === 'helper' && line.name === 'Chloé');
  assert.equal(placed.placed, true, 'la page du bar montre la ligne placée');
  assert.ok(!f.publicState(null, null).queue.some(line => 'placed' in line), 'repère réservé au bar');
  bridge.queue.push({ queueId: 71, songId: 3, title: 'Ajout natif', singer: 'Zoé' });
  const [change] = plain(f.staffState().manualChanges);
  assert.equal(change.canUndo, true);
  assert.equal(change.unavailableReason, null);
  assert.deepEqual(plain(f.staffState().priorityUndo), { available: true, name: 'Chloé' });
  await f.call('POST /api/staff/manual-change-undo', { id: change.id });
  assert.equal(f.sched.manualChanges.length, 0);
  assert.equal(f.sched.reservedNext?.byStaff, undefined, 'la priorité est rendue au calcul');
  assert.deepEqual(plain(order(f)), ['Alice', 'Bruno', 'Chloé']);
  assert.deepEqual(bridge.calls, [], 'KaraFun ne reçoit aucune commande');
});

// ---------------------------------------------------------------- Spotify
const json = (body, status = 200) => ({ ok: status < 300, status, headers: { get: () => null },
  json: async () => body, text: async () => JSON.stringify(body) });

// Faux Spotify : journal des appels, état du lecteur.
function fakeSpotify(f, player = { is_playing: false }) {
  const calls = [];
  const state = { player, failNext: null };
  f.spotify.fetchImpl = async (url, request = {}) => {
    calls.push([request.method || 'GET', url.replace('https://api.spotify.com/v1', '')]);
    if (url.endsWith('/api/token')) return json({ access_token: 'jeton-factice', expires_in: 3600 });
    if (state.failNext) { const status = state.failNext; state.failNext = null; return json({ error: { message: 'non' } }, status); }
    if (url.endsWith('/me/player')) return json(state.player);
    if (url.endsWith('/me/player/devices')) return json({ devices: [
      { id: 'pc-bar', name: 'PC du bar', type: 'Computer', is_active: true },
      { id: '', name: 'Sans identifiant' },
      { id: 'enceinte', type: 'Speaker' }] });
    if (url.includes('/me/player/play')) { state.player = { ...state.player, is_playing: true }; return { ok: true, status: 204 }; }
    if (url.includes('/me/player/pause')) { state.player = { ...state.player, is_playing: false }; return { ok: true, status: 204 }; }
    throw new Error(`appel inattendu : ${url}`);
  };
  return { calls, state };
}

test('Spotify : identifiant, adresse de connexion, appareils et options depuis le bar', async () => {
  const f = harness();
  await assert.rejects(f.call('POST /api/staff/spotify', { action: 'auth-url' }),
    { message: 'Indique d’abord le Client ID de l’application Spotify du bar.' });
  await assert.rejects(f.call('POST /api/staff/spotify', { action: 'client', clientId: 'trop-court' }),
    { message: 'Identifiant Spotify invalide : copie le « Client ID » de ton application Spotify.' });
  await f.call('POST /api/staff/spotify', { action: 'client', clientId: '0123456789abcdef0123456789abcdef' });
  let view = plain(f.staffState().spotify);
  assert.equal(view.configured, true);
  assert.equal(view.connected, false);
  assert.equal(view.clientId, '0123456789abcdef0123456789abcdef');

  const { url } = plain(await f.call('POST /api/staff/spotify', { action: 'auth-url' }));
  const auth = new URL(url);
  assert.equal(auth.origin + auth.pathname, 'https://accounts.spotify.com/authorize');
  assert.equal(auth.searchParams.get('client_id'), '0123456789abcdef0123456789abcdef');
  assert.equal(auth.searchParams.get('redirect_uri'), `http://127.0.0.1:${f.staffState().port}/spotify/callback`);
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(view.redirectUri, auth.searchParams.get('redirect_uri'));

  // Connecté (jeton factice) : « Vérifier Spotify » garde la liste des
  // appareils sur le serveur pour la page, sans ceux sans identifiant.
  f.spotify.config.refreshToken = 'renouvellement-factice';
  const { calls } = fakeSpotify(f);
  assert.equal(plain(await f.call('POST /api/staff/spotify', { action: 'refresh' })).health.state, 'ready');
  assert.deepEqual(plain(f.staffState().spotify.devices), [
    { id: 'pc-bar', name: 'PC du bar', type: 'Computer', active: true },
    { id: 'enceinte', name: 'Appareil', type: 'Speaker', active: false }]);
  assert.deepEqual(calls.map(c => c[1]), ['https://accounts.spotify.com/api/token', '/me/player/devices', '/me/player']);

  // Choix d'un appareil : vérifié tout de suite, type repris de la liste.
  calls.length = 0;
  await f.call('POST /api/staff/spotify', { action: 'device', deviceId: 'pc-bar', deviceName: 'PC du bar' });
  assert.deepEqual(calls.map(c => c[1]), ['/me/player/devices', '/me/player'], 'vérification après le choix');
  assert.equal(f.staffState().spotify.deviceType, 'Computer');
  assert.equal(f.staffState().spotify.health.state, 'ready');
  assert.equal(f.staffState().spotify.devices.length, 2, 'liste gardée sur le serveur');
  await f.call('POST /api/staff/spotify', { action: 'options', autoResume: false, autoPause: 0,
    resumeDelaySec: '12', pauseLeadSec: 4 });
  view = plain(f.staffState().spotify);
  assert.equal(view.deviceId, 'pc-bar');
  assert.equal(view.deviceName, 'PC du bar');
  assert.equal(view.autoResume, false);
  assert.equal(view.autoPause, false);
  assert.equal(view.resumeDelaySec, 12);
  assert.equal(view.pauseLeadSec, 4);
  assert.ok(!JSON.stringify(f.staffState()).includes('renouvellement-factice'), 'le jeton reste sur le serveur');
  await assert.rejects(f.call('POST /api/staff/spotify', { action: 'options', resumeDelaySec: 301 }),
    { message: 'Le délai avant de relancer Spotify doit être entre 0 et 300 secondes.' });
  await assert.rejects(f.call('POST /api/staff/spotify', { action: 'options', pauseLeadSec: 11 }),
    { message: 'Le silence entre Spotify et un titre doit être entre 0 et 10 secondes.' });
  assert.equal(f.staffState().spotify.resumeDelaySec, 12, 'un refus ne change rien');
  // Seules les options envoyées changent.
  await f.call('POST /api/staff/spotify', { action: 'options', autoPause: true });
  view = plain(f.staffState().spotify);
  assert.equal(view.autoPause, true);
  assert.equal(view.autoResume, false);

  await assert.rejects(f.call('POST /api/staff/spotify', { action: 'volume' }), { message: 'Action Spotify inconnue.' });
  await assert.rejects(f.call('POST /api/staff/spotify', {}), { message: 'Action Spotify inconnue.' });
  // L'ancienne liste à la demande n'existe plus : la page lit `devices` de l'état.
  await assert.rejects(f.call('POST /api/staff/spotify', { action: 'devices' }), { message: 'Action Spotify inconnue.' });

  await f.call('POST /api/staff/spotify', { action: 'disconnect' });
  view = plain(f.staffState().spotify);
  assert.equal(view.connected, false);
  assert.equal(view.configured, true, 'l’identifiant de l’application reste');
  assert.equal(view.deviceId, '');
  assert.deepEqual(view.devices, [], 'liste oubliée à la déconnexion');
  assert.equal(plain(await f.call('POST /api/staff/spotify', { action: 'refresh' })).health.state, 'disconnected');
});

test('Spotify : lecture et pause du bar, l’automate ne les défait pas', async () => {
  const f = harness();
  f.spotify.config = { ...f.spotify.config, clientId: '0123456789abcdef0123456789abcdef',
    refreshToken: 'renouvellement-factice', deviceId: 'pc-bar', deviceName: 'PC du bar' };
  const { calls, state } = fakeSpotify(f, { is_playing: false, device: { id: 'pc-bar', name: 'PC du bar' },
    item: { name: 'Ambiance', artists: [{ name: 'Groupe' }] } });

  const played = plain(await f.call('POST /api/staff/spotify', { action: 'play' }));
  assert.deepEqual(played, { ok: true, result: 'done' });
  assert.deepEqual(calls.slice(1), [['GET', '/me/player'], ['PUT', '/me/player/play?device_id=pc-bar']]);
  assert.equal(f.spotifyAutomation.done, true, 'choix du bar respecté');
  assert.deepEqual(plain(await f.call('POST /api/staff/spotify', { action: 'play' })), { ok: true, result: 'already' });

  f.spotifyAutomation.done = false;
  calls.length = 0;
  assert.deepEqual(plain(await f.call('POST /api/staff/spotify', { action: 'pause' })), { ok: true, result: 'done' });
  assert.deepEqual(calls, [['GET', '/me/player'], ['PUT', '/me/player/pause?device_id=pc-bar']]);
  assert.equal(f.spotifyAutomation.done, true);
  assert.equal(state.player.is_playing, false);

  // « Vérifier Spotify » : appareils et lecteur, l'état revient à la page.
  calls.length = 0;
  const checked = plain(await f.call('POST /api/staff/spotify', { action: 'refresh' }));
  assert.equal(checked.ok, true);
  assert.equal(checked.health.state, 'ready');
  assert.deepEqual(checked.health.device, { id: 'pc-bar', name: 'PC du bar', active: true });
  assert.equal(checked.health.adopted, false);
  assert.deepEqual(calls, [['GET', '/me/player/devices'], ['GET', '/me/player']]);
  const view = plain(f.staffState().spotify);
  assert.equal(view.player.isPlaying, false);
  assert.deepEqual(view.player.track, { title: 'Ambiance', artist: 'Groupe' });
  assert.deepEqual(view.player.device, { id: 'pc-bar', name: 'PC du bar' });
  assert.equal(view.lastAction.kind, 'pause');

  // Échec Spotify : message lisible, l'automate garde la main.
  f.spotifyAutomation.done = false;
  state.failNext = 404;
  await assert.rejects(f.call('POST /api/staff/spotify', { action: 'play' }),
    { message: 'Aucun appareil Spotify actif : ouvre Spotify sur l’appareil choisi, puis réessaie.' });
  assert.equal(f.spotifyAutomation.done, false);
  assert.equal(f.staffState().spotify.lastError, 'Aucun appareil Spotify actif : ouvre Spotify sur l’appareil choisi, puis réessaie.');
});

// ---------------------------------------------------------------- v1.4 : retours du bar
test('« Arrêter la soirée » n’existe plus sur la page du bar ; l’arrêt local reste', () => {
  const f = harness();
  assert.equal(f.handlers['POST /api/staff/shutdown'], undefined, 'route du bouton supprimée');
  assert.match(source, /p === '\/internal\/shutdown'/, 'ARRETER.bat garde son arrêt local');
});

test('réglages : écart et recul invalides refusés comme les autres champs', async () => {
  const f = harness();
  const before = plain(f.staffState().settings);
  for (const [body, message] of [[{ gap: 0 }, 'L’écart entre chanteurs d’une table doit être de 1 à 10 places.'],
    [{ gap: '' }, 'L’écart entre chanteurs d’une table doit être de 1 à 10 places.'],
    [{ gap: 11 }, 'L’écart entre chanteurs d’une table doit être de 1 à 10 places.'],
    [{ cap: 'beaucoup' }, 'Le recul maximal doit être de 1 à 50 places.'],
    [{ cap: 51 }, 'Le recul maximal doit être de 1 à 50 places.'], [{ cap: 2.5 }, 'Le recul maximal doit être de 1 à 50 places.'],
    ...[-1, 51, 1.5, '', 'deux'].map(firstRunMax => [{ firstRunMax },
      'Le nombre de nouveaux de suite doit être de 0 à 50 (0 : sans limite).'])]) {
    await assert.rejects(f.call('POST /api/staff/settings', { autoPlay: true, ...body }), { message }, JSON.stringify(body));
  }
  assert.deepEqual(plain(f.staffState().settings), before, 'rien n’a changé');
  await f.call('POST /api/staff/settings', { gap: '7', cap: 12 });
  assert.equal(f.sched.opts.gap, 7);
  assert.equal(f.sched.opts.cap, 12);
});

// Demande du gérant du 1er décembre 2026 : six ou sept arrivées passaient
// devant tout le monde, et « Recul maximal » n'y changeait rien. Réglage
// « Nouveaux de suite au plus » : 0 (sans limite) par défaut, noté dans le
// journal de la soirée (rejeu) et dans la page du bar.
test('réglages : nouveaux de suite au plus, 0 par défaut, noté et relu', async () => {
  const f = harness();
  assert.equal(f.staffState().settings.firstRunMax, 0, 'sans limite par défaut, comme avant');
  await f.call('POST /api/staff/settings', { firstRunMax: '2' });
  assert.equal(f.sched.opts.firstRunMax, 2);
  assert.equal(f.staffState().settings.firstRunMax, 2);
  assert.equal(f.journalRules().firstRunMax, 2, 'règle notée au début d’une soirée');
  assert.match(lastNote(f).msg, /^Arrivées : 2 nouveaux de suite au plus/);
  await f.call('POST /api/staff/settings', { firstRunMax: 0 });
  assert.equal(f.sched.opts.firstRunMax, 0);
  assert.equal(lastNote(f).msg, 'Arrivées : les nouveaux passent tous d’abord');
});

// Règle du duo invité (1er décembre 2026), case du bar cochée par défaut :
// décochée (`guestIsTurn`), le duo compte comme le premier titre de la
// personne invitée, comme avant.
test('réglages : un duo où l’on est invité ne fait pas perdre son premier titre, sauf case décochée', async () => {
  const f = harness();
  assert.equal(f.staffState().settings.guestIsTurn, false, 'règle active par défaut');
  await assert.rejects(f.call('POST /api/staff/settings', { guestIsTurn: 'oui' }),
    { message: 'Le duo où l’on est invité compte comme son premier titre, ou non (oui ou non).' });
  await f.call('POST /api/staff/settings', { guestIsTurn: true });
  assert.equal(f.sched.opts.guestIsTurn, true);
  assert.equal(f.staffState().settings.guestIsTurn, true);
  assert.equal(f.journalRules().guestIsTurn, true, 'règle notée au début d’une soirée');
  assert.equal(lastNote(f).msg, 'Duo invité : il compte comme le premier titre de la personne invitée, comme avant');
  await f.call('POST /api/staff/settings', { guestIsTurn: false });
  assert.equal(f.sched.opts.guestIsTurn, false);
  assert.equal(lastNote(f).msg, 'Duo invité : la personne invitée garde la priorité de son premier titre');
});

// Soirée du 18 décembre 2026 : « File d'attente », mode par défaut de toute
// soirée, que le bar peut couper ; l'avance d'une première chanson se règle
// de 0 à 120 minutes. Notés dans le journal (rejeu) et lus par les pages.
test('réglages : file d’attente par défaut, avance de 0 à 120 minutes, notées et relues', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice', 'Bruno']);
  const read = () => {
    const staff = plain(f.staffState().settings), rules = plain(f.journalRules());
    const client = plain(f.publicState(alice, '1').rules);
    return [[staff.waitLine, staff.lineHeadStartMin], [rules.waitLine, rules.lineHeadStartMin], [client.waitLine, client.lineHeadStartMin]];
  };
  assert.deepEqual(read(), [[true, 45], [true, 45], [true, 45]]);
  // Refus : rien ne change, pas même un autre réglage de la même demande.
  const before = plain(f.staffState().settings);
  for (const [body, message] of [[{ waitLine: 'oui' }, 'La file d’attente est en service ou non (oui ou non).'],
    [{ waitLine: 1 }, 'La file d’attente est en service ou non (oui ou non).'],
    [{ waitLine: null }, 'La file d’attente est en service ou non (oui ou non).'],
    ...[-1, 121, 12.5, '', 'longtemps'].map(lineHeadStartMin => [{ lineHeadStartMin },
      'L’avance dans la file d’attente doit être de 0 à 120 minutes.'])]) {
    await assert.rejects(f.call('POST /api/staff/settings', { autoPlay: true, ...body }), { message }, JSON.stringify(body));
  }
  assert.deepEqual(plain(f.staffState().settings), before, 'rien n’a changé');
  // Avance.
  await f.call('POST /api/staff/settings', { lineHeadStartMin: '30' });
  assert.equal(lastNote(f).msg, 'File d’attente : une première chanson ou un retour passe comme après 30 min d’attente');
  assert.deepEqual(read(), [[true, 30], [true, 30], [true, 30]]);
  await f.call('POST /api/staff/settings', { lineHeadStartMin: 0 });
  assert.equal(lastNote(f).msg, 'File d’attente : sans avance, dans l’ordre des demandes');
  await f.call('POST /api/staff/settings', { lineHeadStartMin: 120 });
  assert.equal(f.sched.opts.lineHeadStartMin, 120);
  let count = f.sched.log.length;
  await f.call('POST /api/staff/settings', { lineHeadStartMin: 120, waitLine: true });
  assert.equal(f.sched.log.length, count, 'des réglages inchangés n’ajoutent rien au journal');
  // Une page du bar restée ouverte depuis une version précédente choisit un
  // mode par tours sans couper la file : il est gardé en réserve, et dit ainsi.
  await f.call('POST /api/staff/settings', { tableRotation: true, weightedTables: true });
  assert.equal(lastNote(f).msg,
    'Mode par tours gardé en réserve : compromis, grandes tables un peu plus tôt dans le tour (la file d’attente reste en service)');
  assert.equal(f.sched._lineOn(), true);
  await f.call('POST /api/staff/settings', { tableRotation: false, weightedTables: false });
  assert.equal(lastNote(f).msg, 'Mode par tours gardé en réserve : chacun son tour, la patience d’abord (la file d’attente reste en service)');
  // Le bar coupe la file : le mode par tours en réserve s'applique ; il la remet.
  await f.call('POST /api/staff/settings', { waitLine: false });
  assert.equal(lastNote(f).msg, 'Rotation : chacun son tour, la patience d’abord');
  assert.deepEqual(read(), [[false, 120], [false, 120], [false, 120]]);
  assert.equal(f.staffState().solver.line, false);
  await f.call('POST /api/staff/settings', { waitLine: true });
  assert.equal(lastNote(f).msg, 'Rotation : file d’attente, la plus ancienne attente d’abord');
  assert.equal(f.staffState().solver.line, true);
  count = f.sched.log.length;
  await f.call('POST /api/staff/settings', { waitLine: true });
  assert.equal(f.sched.log.length, count);
});

// Demande du gérant du 20 décembre 2026 : dans la file d'attente, les tables
// alternent par défaut (réglage qu'il peut couper), et il peut remettre les
// premiers passages d'abord à la place de l'avance (coupé par défaut). Notés
// dans le journal (rejeu) et lus par la page du bar et les téléphones.
test('réglages de la file d’attente : tables qui alternent par défaut, premiers passages d’abord au choix du bar', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice', 'Bruno']);
  const read = () => {
    const staff = plain(f.staffState().settings), rules = plain(f.journalRules());
    const client = plain(f.publicState(alice, '1').rules);
    return [staff, rules, client].map(x => [x.lineTableTurn, x.lineFirstFirst]);
  };
  assert.deepEqual(read(), [[true, false], [true, false], [true, false]]);
  // Refus : rien ne change, pas même un autre réglage de la même demande.
  const before = plain(f.staffState().settings);
  for (const value of ['oui', 1, 0, null]) {
    await assert.rejects(f.call('POST /api/staff/settings', { autoPlay: true, lineTableTurn: value }),
      { message: 'L’alternance des tables est en service ou non (oui ou non).' }, String(value));
    await assert.rejects(f.call('POST /api/staff/settings', { autoPlay: true, lineFirstFirst: value }),
      { message: 'Les premiers passages passent d’abord ou non (oui ou non).' }, String(value));
  }
  assert.deepEqual(plain(f.staffState().settings), before, 'rien n’a changé');
  const version = f.sched.version;
  await f.call('POST /api/staff/settings', { lineTableTurn: false });
  assert.equal(lastNote(f).msg, 'File d’attente : alternance des tables coupée, seule l’attente compte');
  assert.equal(f.sched._lineTableTurnSongs(), 0);
  assert.ok(f.sched.version > version, 'les pages relisent la file');
  await f.call('POST /api/staff/settings', { lineFirstFirst: true });
  assert.equal(lastNote(f).msg, 'File d’attente : une première chanson de la soirée passe avant ceux qui ont déjà chanté');
  assert.equal(f.sched._lineFirstFirst(), true);
  assert.deepEqual(read(), [[false, true], [false, true], [false, true]]);
  let count = f.sched.log.length;
  await f.call('POST /api/staff/settings', { lineTableTurn: false, lineFirstFirst: true });
  assert.equal(f.sched.log.length, count, 'des réglages inchangés n’ajoutent rien au journal');
  await f.call('POST /api/staff/settings', { lineTableTurn: true });
  assert.equal(lastNote(f).msg, 'File d’attente : les tables alternent quand les attentes se valent');
  await f.call('POST /api/staff/settings', { lineFirstFirst: false });
  assert.equal(lastNote(f).msg,
    'File d’attente : une première chanson reprend son avance, sans passer devant ceux qui attendent depuis plus longtemps');
  assert.deepEqual(read(), [[true, false], [true, false], [true, false]]);
  // Les deux réglages restent ceux du bar quand il coupe puis remet la file.
  await f.call('POST /api/staff/settings', { lineTableTurn: false, lineFirstFirst: true });
  await f.call('POST /api/staff/settings', { waitLine: false });
  await f.call('POST /api/staff/settings', { waitLine: true });
  assert.deepEqual(read(), [[false, true], [false, true], [false, true]]);
});

test('repère privé : un simple indice sur la personne, sans aucune vérification', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice']);
  const view = () => plain(f.staffState().people.find(p => p.id === alice.id));
  await f.call('POST /api/staff/person/identify', { personId: alice.id, note: '  veste   rouge ' });
  assert.equal(view().privateNote, 'veste rouge');
  assert.ok(!('verified' in view()) && !('verifiedAt' in view()), 'aucun état de vérification envoyé au bar');
  // Un ancien champ « verified » envoyé par une page restée ouverte est ignoré.
  await f.call('POST /api/staff/person/identify', { personId: alice.id, verified: true });
  assert.equal(view().privateNote, 'veste rouge', 'sans texte, le repère est gardé');
  assert.ok(!('verifiedAt' in f.sched.people.get(alice.id)), 'rien de tel n’est gardé sur la personne');
  assert.equal(typeof f.sched.staffIdentify, 'undefined', 'plus de « staffIdentify » : le repère s’enregistre avec setPrivateNote');
  f.sched.setPrivateNote(alice.id, 'veste verte');
  assert.equal(view().privateNote, 'veste verte');
  await f.call('POST /api/staff/person/identify', { personId: alice.id, note: '' });
  assert.equal(view().privateNote, '', 'un repère vidé est retiré');
});

// ---------------------------------------------------------------- QA navigateur du 2026-10-03
// Found by /qa on 2026-10-03
// Report: .gstack/qa-reports/run-20261003T140104Z/qa-report-127.0.0.1-2026-10-03.md

// Regression: ISSUE-003 — « Supprimer toutes les tables » coupait l'envoi automatique sans l'annoncer
test('nouvelle soirée : le titre sur scène seul ne coupe pas l’envoi automatique, un titre à retirer de KaraFun le coupe et le dit', async () => {
  const confirm = { confirmation: 'SUPPRIMER TOUTES LES TABLES' };
  // Seulement le titre en cours : il continue, l'envoi automatique reste actif.
  const f = harness();
  singers(f, ['Alice', 'Bruno']);
  const live = sendNext(f, 11, { startedAt: Date.now() - 20000 });
  f.setBridge(fakeBridge([{ queueId: 11, songId: live.sel.song.songId, title: live.sel.song.title, status: 'playing' }], 11));
  f.settings.auto = true;
  const calm = plain(await f.call('POST /api/staff/tables-clear', confirm));
  assert.equal(calm.autoStopped, false);
  assert.equal(calm.currentStillPlaying, true);
  assert.equal(f.settings.auto, true, 'l’envoi automatique reste coché après la fin du titre en cours');
  // Un titre suivant déjà chargé dans KaraFun doit en être retiré : envoi coupé, réponse explicite.
  const g = harness();
  singers(g, ['Alice', 'Bruno']);
  const onStage = sendNext(g, 21, { startedAt: Date.now() - 20000 });
  const upcoming = sendNext(g, 22);
  const bridge = fakeBridge([{ queueId: 21, songId: onStage.sel.song.songId, status: 'playing' },
    { queueId: 22, songId: upcoming.sel.song.songId, status: 'ready' }], 21);
  g.setBridge(bridge);
  g.settings.auto = true;
  const busy = plain(await g.call('POST /api/staff/tables-clear', confirm));
  assert.equal(busy.autoStopped, true);
  assert.equal(busy.removalPending, 1);
  assert.equal(g.settings.auto, false);
  assert.deepEqual(plain(bridge.calls).filter(call => call[0] === 'remove'), [['remove', 22]]);
  // Envoi automatique déjà coupé : rien n'est « coupé » par la remise à zéro.
  const h = harness();
  singers(h, ['Alice']);
  sendNext(h, 31);
  h.setBridge(fakeBridge([{ queueId: 31, status: 'ready' }], null));
  assert.equal(plain(await h.call('POST /api/staff/tables-clear', confirm)).autoStopped, false);
});

// Regression: ISSUE-008 — une invitation de duo en attente n'apparaissait nulle part sur la page du bar
test('état du bar : invitations de duo en attente, avec l’état vu / pas encore vue', async () => {
  const f = harness();
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 2 });
  const zoe = f.sched.join({ tableId: '2', name: 'Zoé', headcount: 2 });
  const mate = f.sched.join({ tableId: '1', name: 'Marc', headcount: 2 });
  f.sched.chooseSong(alice, { songId: 900, title: 'Premier' });
  const song = f.sched.inviteDuet(alice, zoe.id, { songId: 901, title: 'Hotel California', artist: 'Eagles' });
  f.sched.inviteDuet(alice, mate.id, { songId: 902, title: 'Même table' });
  let invites = plain(f.staffState().duoInvites);
  assert.deepEqual(invites, [{ ownerId: alice.id, ownerName: 'Alice', partnerId: zoe.id, partnerName: 'Zoé',
    entryId: song.entryId, title: 'Hotel California', seenAt: null }], 'seule l’invitation vers une autre table attend une réponse');
  f.sched.markDuetSeen(zoe, song.entryId);
  invites = plain(f.staffState().duoInvites);
  assert.ok(invites[0].seenAt > 0, 'vue sur le téléphone de l’invitée');
  f.sched.answerDuet(zoe, true, song.entryId);
  assert.deepEqual(plain(f.staffState().duoInvites), [], 'acceptée : plus en attente');
});

// Retours du 11 octobre : « Duos uniquement » pour une soirée chargée.
test('duos uniquement : plus de solo depuis les téléphones, duos et titres déjà choisis gardés', async () => {
  const f = harness();
  const [ana] = singers(f, ['Ana']);
  const ben = f.sched.join({ tableId: '1', name: 'Ben' });
  await f.call('POST /api/staff/settings', { duoOnly: true });
  assert.equal(f.staffState().settings.duoOnly, true);
  assert.equal(f.publicState(null, '1').rules.duoOnly, true, 'annoncé aux téléphones');
  assert.match(lastNote(f).msg, /^Duos uniquement : les clients n’ajoutent plus que des duos/);
  const access = f.access.issue('1');
  const as = person => ({ table: '1', access, personId: person.id, token: person.token });
  for (const mode of ['append', 'replace']) {
    await assert.rejects(f.call('POST /api/table/song', { ...as(ana), mode, song: { songId: 4001, title: 'Solo' } }),
      error => error.code === 'DUO_ONLY', `solo refusé (${mode})`);
  }
  await f.call('POST /api/table/duet', { ...as(ana), partnerId: ben.id, song: { songId: 4002, title: 'Duo' } });
  assert.deepEqual(f.sched.songsOf(ana).map(song => [song.title, !!song.duet]), [['Titre Ana', false], ['Duo', true]],
    'le solo déjà choisi reste, le duo s’ajoute');
  // Inviter puis annuler ne laisse pas un solo : le duo reste, le titre peut être retiré.
  const duo = f.sched.songsOf(ana).at(-1);
  for (const route of ['POST /api/table/duet/cancel', 'POST /api/table/duet/solo']) {
    await assert.rejects(f.call(route, { ...as(ana), entryId: duo.entryId }), error => error.code === 'DUO_ONLY', route);
  }
  await assert.rejects(f.handlers['POST /api/duet/cancel']({}, {}, { entryId: duo.entryId }, ana),
    error => error.code === 'DUO_ONLY', 'POST /api/duet/cancel');
  // L'invitée de la même table (duo accepté d'office) non plus.
  await assert.rejects(f.call('POST /api/table/duet/leave', { ...as(ben), ownerId: ana.id, entryId: duo.entryId }),
    error => error.code === 'DUO_ONLY' && /l’auteur du titre peut le retirer/.test(error.message));
  assert.equal(f.sched.songsOf(ana).at(-1).duet?.partnerId, ben.id, 'toujours un duo');
  assert.equal(f.journalRules().duoOnly, true, 'règle notée au début d’une soirée');
  // Restent possibles : retirer le titre, annuler une invitation en attente,
  // et pour une invitée d'une autre table, se retirer (comme refuser).
  await f.call('POST /api/table/song/remove', { ...as(ana), entryId: duo.entryId });
  assert.ok(!f.sched.songsOf(ana).some(song => song.entryId === duo.entryId), 'titre retiré');
  const chloe = f.sched.join({ tableId: '2', name: 'Chloé', headcount: 1 });
  const chloeAs = { table: '2', access: f.access.issue('2'), personId: chloe.id, token: chloe.token };
  await f.call('POST /api/table/duet', { ...as(ana), partnerId: chloe.id, song: { songId: 4005, title: 'Invitation' } });
  const pending = f.sched.songsOf(ana).at(-1);
  assert.equal(pending.duet?.state, 'pending');
  await f.call('POST /api/table/duet/cancel', { ...as(ana), entryId: pending.entryId });
  assert.equal(pending.duet ?? null, null, 'invitation en attente annulée, comme si elle expirait');
  await f.call('POST /api/table/duet', { ...as(ana), partnerId: chloe.id, song: { songId: 4006, title: 'Accepté' } });
  const accepted = f.sched.songsOf(ana).at(-1);
  await f.call('POST /api/table/duet/answer', { ...chloeAs, accept: true, entryId: accepted.entryId });
  assert.equal(accepted.duet?.state, 'accepted');
  await f.call('POST /api/table/duet/leave', { ...chloeAs, ownerId: ana.id, entryId: accepted.entryId });
  assert.equal(accepted.duet ?? null, null, 'invitée d’une autre table : elle peut se retirer');
  await assert.rejects(f.call('POST /api/staff/settings', { duoOnly: 'oui' }), /Duos uniquement/);
  await f.call('POST /api/staff/settings', { duoOnly: false });
  await f.call('POST /api/table/song', { ...as(ben), mode: 'append', song: { songId: 4003, title: 'Solo de Ben' } });
  assert.equal(f.sched.songsOf(ben).length, 1);
  await f.call('POST /api/staff/settings', { duoOnly: true });
  f.clearEvening();
  assert.equal(f.settings.duoOnly, false, 'nouvelle soirée : les solos sont de nouveau permis');
});

test('duos uniquement : le blocage vise le duo nommé, pas un autre duo de la personne', async () => {
  const f = harness();
  const [ana] = singers(f, ['Ana']);
  const ben = f.sched.join({ tableId: '1', name: 'Ben' });
  const chloe = f.sched.join({ tableId: '2', name: 'Chloé', headcount: 2 });
  await f.call('POST /api/staff/settings', { duoOnly: true });
  const access = f.access.issue('1');
  const as = person => ({ table: '1', access, personId: person.id, token: person.token });
  await f.call('POST /api/table/duet', { ...as(ana), partnerId: ben.id, song: { songId: 4101, title: 'Gardé' } });
  const kept = f.sched.songsOf(ana).at(-1);
  await f.call('POST /api/table/duet', { ...as(ana), partnerId: chloe.id, song: { songId: 4102, title: 'En attente' } });
  const pending = f.sched.songsOf(ana).at(-1);
  await f.call('POST /api/table/duet/cancel', { ...as(ana), entryId: pending.entryId });
  assert.equal(pending.duet ?? null, null, 'invitation en attente annulée');
  assert.equal(kept.duet?.state, 'accepted', 'le duo accepté reste');
  const zoe = f.sched.join({ tableId: '2', name: 'Zoé' });
  const zoeAs = { table: '2', access: f.access.issue('2'), personId: zoe.id, token: zoe.token };
  await f.call('POST /api/table/duet', { ...zoeAs, partnerId: ben.id, song: { songId: 4103, title: 'Ailleurs' } });
  const other = f.sched.songsOf(zoe).at(-1);
  await f.call('POST /api/table/duet/answer', { ...as(ben), accept: true, entryId: other.entryId });
  await f.call('POST /api/table/duet/leave', { ...as(ben), ownerId: zoe.id, entryId: other.entryId });
  assert.equal(other.duet ?? null, null, 'duo d’une autre table quitté');
  await assert.rejects(f.call('POST /api/table/duet/leave', { ...as(ben), ownerId: ana.id, entryId: kept.entryId }),
    error => error.code === 'DUO_ONLY', 'duo de sa table : refusé');
});

// Regression: relecture (passe 6) — en « Duos uniquement », un duo ouvert
// sans volontaire attend hors de la file, et les titres suivants de son
// auteur avec lui (_openHeld) : un duo accepté avec une personne de sa table
// n'apparaissait nulle part sur la page du bar, qui ne pouvait ni le retirer
// ni le faire passer. L'état du bar donne ces titres (`waiting`) sur la ligne
// du duo ouvert ; « Retirer » (remove-many) enlève l'un ou l'autre, et le
// titre suivant reprend la place de son auteur dans la file.
test('duos uniquement : duo ouvert retenu, titres de son auteur qui attendent derrière lui listés pour le bar et retirables', async () => {
  const f = harness();
  await f.call('POST /api/staff/settings', { duoOnly: true });
  const zoe = f.sched.join({ tableId: '1', name: 'Zoé', headcount: 2 });
  const ines = f.sched.join({ tableId: '1', name: 'Inès', headcount: 2 });
  const gil = f.sched.join({ tableId: '2', name: 'Gil', headcount: 1 });
  f.sched.chooseSong(gil, { songId: 4200, title: 'Titre Gil' });
  const open = f.sched.openDuet(zoe, { song: { songId: 4201, title: 'Valse', artist: 'Strauss' } });
  const tango = f.sched.inviteDuet(zoe, ines.id, { songId: 4202, title: 'Tango', artist: 'Piazzolla' });
  const rock = f.sched.inviteDuet(zoe, gil.id, { songId: 4203, title: 'Rock', artist: 'Groupe' });
  assert.equal(tango.duet?.state, 'accepted', 'même table : duo accepté d’office');
  assert.equal(rock.duet?.state, 'pending', 'autre table : invitation en attente');
  let state = plain(f.staffState());
  assert.deepEqual(state.queue.map(line => line.name), ['Gil'], 'Zoé, son duo avec Inès et son invitation hors de la file');
  let row = state.openDuets.find(item => item.entryId === open.entryId);
  assert.equal(row.held, true);
  assert.deepEqual(row.waiting, [
    { entryId: tango.entryId, title: 'Tango', artist: 'Piazzolla', duo: 'accepted', partnerName: 'Inès' },
    { entryId: rock.entryId, title: 'Rock', artist: 'Groupe', duo: 'pending', partnerName: 'Gil' }]);
  // Le bar retire un titre en attente : les autres restent derrière le duo ouvert.
  await f.call('POST /api/staff/remove-many', { items: [{ personId: zoe.id, entryId: rock.entryId }] });
  row = plain(f.staffState()).openDuets.find(item => item.entryId === open.entryId);
  assert.deepEqual(row.waiting.map(item => item.title), ['Tango']);
  // Puis le duo ouvert : « Tango » reprend la place de Zoé dans la file, où
  // « Priorité » et les déplacements s'appliquent.
  await f.call('POST /api/staff/remove-many', { items: [{ personId: zoe.id, entryId: open.entryId }] });
  state = plain(f.staffState());
  assert.deepEqual(state.openDuets, []);
  assert.deepEqual(state.queue.map(line => line.name).sort(), ['Gil', 'Zoé & Inès']);
  await f.call('POST /api/staff/move', { personId: zoe.id, toIndex: 0, priority: true });
  assert.deepEqual(order(f), ['Zoé & Inès', 'Gil'], 'priorité donnée au titre suivant');
  // Hors « Duos uniquement », un duo ouvert passe comme un solo : rien n'attend derrière lui.
  await f.call('POST /api/staff/settings', { duoOnly: false });
  const free = f.sched.openDuet(zoe, { song: { songId: 4204, title: 'Slow', artist: 'Groupe' } });
  row = plain(f.staffState()).openDuets.find(item => item.entryId === free.entryId);
  assert.equal(row.held, false);
  assert.equal(row.waiting, undefined);
});

// Retours du 11 octobre : remettre le système prêt pour une nouvelle soirée
// quand quelqu'un a changé des réglages, sans toucher aux connexions.
test('options par défaut : réglages d’origine, connexions, adresse des QR, tables et file gardées', async () => {
  const f = harness();
  const [ana] = singers(f, ['Ana']);
  f.settings.baseUrl = 'http://192.168.1.20:3000';
  f.spotify.config = { ...f.spotify.config, clientId: '0123456789abcdef0123456789abcdef', refreshToken: 'jeton',
    deviceId: 'pc', deviceName: 'PC du bar' };
  await f.call('POST /api/staff/settings', { autoPlay: true, pushDelaySec: 10, playDelaySec: 2, repeatWarnMin: 0,
    presenceGraceSec: 60, presenceMaxSkips: 5, requirePresence: true, tableRotation: true, weightedTables: true,
    interleaveArrivals: false, firstRunMax: 3, guestIsTurn: true, gap: 2, cap: 5, singerSongSettings: false, maxSongSec: 300, duoOnly: true,
    waitLine: false, lineHeadStartMin: 20, lineTableTurn: false, lineFirstFirst: true,
    battleCooldownMin: 10, battleRejectedCooldownMin: 2, battleVoteMin: 3, battleMinVoters: 2 });
  assert.deepEqual([f.sched.opts.waitLine, f.sched.opts.lineHeadStartMin, f.sched.opts.lineTableTurn, f.sched.opts.lineFirstFirst],
    [false, 20, false, true]);
  await f.call('POST /api/staff/closing', { time: '23:30' });
  await f.call('POST /api/staff/spotify', { action: 'options', autoResume: false, autoPause: false, resumeDelaySec: 30, pauseLeadSec: 5 });
  await assert.rejects(f.call('POST /api/staff/settings-reset', {}), /Confirmation/);
  assert.equal(f.settings.duoOnly, true, 'sans confirmation, rien ne change');
  const result = await f.call('POST /api/staff/settings-reset', { confirmation: 'OPTIONS PAR DÉFAUT' });
  assert.deepEqual(plain(result.kept), []);
  const s = plain(f.staffState().settings);
  assert.deepEqual([s.auto, s.autoPlay, s.pushDelaySec, s.playDelaySec, s.repeatWarnMin, s.presenceGraceSec, s.presenceMaxSkips,
    s.requirePresence, s.tableRotation, s.weightedTables, s.interleaveArrivals, s.firstRunMax, s.guestIsTurn, s.gap, s.cap,
    s.singerSongSettings, s.maxSongSec, s.duoOnly, s.closingAt, s.battleCooldownMin, s.battleRejectedCooldownMin, s.battleVoteMin,
    s.battleMinVoters],
  [true, false, 15, 8, 45, 30, 3, false, false, false, true, 0, false, 4, 2, true, null, false, null, 30, 5, 15, 5]);
  assert.deepEqual([s.waitLine, s.lineHeadStartMin, s.lineTableTurn, s.lineFirstFirst], [true, 45, true, false],
    'file d’attente, son avance, ses tables qui alternent et ses premiers passages d’origine');
  const spotify = plain(f.spotify.config);
  assert.deepEqual([spotify.autoResume, spotify.autoPause, spotify.resumeDelaySec, spotify.pauseLeadSec], [true, true, 3, 2]);
  assert.deepEqual([spotify.clientId, spotify.refreshToken, spotify.deviceId], ['0123456789abcdef0123456789abcdef', 'jeton', 'pc'],
    'connexion et appareil Spotify gardés');
  assert.equal(f.settings.baseUrl, 'http://192.168.1.20:3000', 'adresse des QR gardée');
  assert.equal(f.sched.songsOf(ana).length, 1, 'file gardée');
  assert.match(lastNote(f).msg, /^Options remises par défaut/);
  // KaraFun interdit l'ajout de titres : l'envoi automatique reste coupé.
  f.settings.auto = false;
  f.setBridge({ ...fakeBridge(), permissions: { addToQueue: false } });
  const blocked = await f.call('POST /api/staff/settings-reset', { confirmation: 'OPTIONS PAR DÉFAUT' });
  assert.deepEqual(plain(blocked.kept), ['auto']);
  assert.equal(blocked.autoBlocked, 'KaraFun refuse l’ajout de titres');
  assert.equal(f.settings.auto, false);
  assert.equal(lastNote(f).msg, 'Options remises par défaut (envoi automatique laissé coupé : KaraFun refuse l’ajout de titres).');
  // Envoi interrompu à vérifier : cette raison passe avant les droits KaraFun.
  f.setRecoveredPending(true);
  const recovered = await f.call('POST /api/staff/settings-reset', { confirmation: 'OPTIONS PAR DÉFAUT' });
  assert.equal(recovered.autoBlocked, 'un envoi interrompu est à vérifier dans KaraFun');
  assert.equal(f.settings.auto, false);
  f.setRecoveredPending(false);
  // Écriture des réglages Spotify impossible : le reste est remis, l'échec est dit.
  f.spotify.setOptions = () => { throw new Error('disque plein'); };
  await f.call('POST /api/staff/settings', { duoOnly: true });
  const partial = await f.call('POST /api/staff/settings-reset', { confirmation: 'OPTIONS PAR DÉFAUT' });
  assert.deepEqual(plain(partial.kept), ['auto', 'spotify']);
  assert.equal(partial.spotifyError, 'disque plein');
  assert.equal(f.settings.duoOnly, false);
  assert.match(lastNote(f).msg, /Automatismes Spotify non remis : disque plein/);
});

// Relecture du 11 octobre : le suivi de l'ajout Battle et ses consignes au bar
// (mode Battle demandé à KaraFun, copie normale) n'ont rien à faire sur les
// téléphones.
test('Battle : suivi de l’ajout à KaraFun et consignes réservés à la page du bar', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice']);
  f.battleVote.staffLaunch({ song: { songId: 18179, title: 'Sarà perché ti amo', artist: 'Ricchi e Poveri' } });
  f.battleVote.beginAutomation([]);
  f.battleVote.automation.modeCaption = 'Angela Brambati';
  f.battleVote.updateAutomation('failed', 'KaraFun a ajouté « Sarà perché ti amo » en chanson normale, sans le mode Battle.');
  const phone = plain(f.publicState(alice, alice.tableId).battle);
  assert.equal(phone.phase, 'requested');
  assert.equal(phone.selectedSong.title, 'Sarà perché ti amo', 'la salle voit toujours la Battle décidée');
  assert.equal('automation' in phone, false);
  const bar = plain(f.staffState().battle);
  assert.match(bar.automation.failure, /en chanson normale/);
  assert.equal(bar.automation.modeCaption, 'Angela Brambati');
});

// Relecture du 11 octobre : la réponse d'un vote (route du téléphone) suit la
// même vue que l'état des téléphones, pas la vue complète du bar.
test('Battle : la réponse d’un vote du téléphone ne donne ni consignes du bar ni électeurs des autres tables', async () => {
  const f = harness();
  const [alice, bruno] = singers(f, ['Alice', 'Bruno']);
  f.battleVote.setMinVoters(1);
  const songs = [{ songId: 5091, title: 'Battle', artist: 'Groupe' }];
  f.battleVote.propose({ personId: bruno.id, personName: 'Bruno', eligiblePersonIds: [alice.id, bruno.id], songs, proposerChoice: 5091 });
  const access = f.access.issue(alice.tableId);
  const result = plain(await f.call('POST /api/table/battle/vote', { table: alice.tableId, access, personId: alice.id, token: alice.token, choice: 5091 }));
  assert.equal(result.ok, true);
  assert.equal('automation' in result.battle, false);
  assert.deepEqual(result.battle.eligiblePersonIds, [alice.id], 'électeurs de sa table seulement');
  assert.deepEqual(result.battle.votedPersonIds, [alice.id]);
  assert.deepEqual(plain(f.staffState().battle.votedPersonIds).sort(), [alice.id, bruno.id].sort(), 'le bar voit tout');
});

test('Battle : la réponse d’une proposition et la vue « En solo » suivent la vue des téléphones', async () => {
  const f = harness();
  const [alice, bruno] = singers(f, ['Alice', 'Bruno']);
  f.battleVote.setMinVoters(1);
  const songs = [{ songId: 5091, title: 'Battle', artist: 'Groupe' }];
  f.rememberBattleSongs(songs);
  const access = f.access.issue(alice.tableId);
  const proposed = plain(await f.call('POST /api/table/battle/propose', { table: alice.tableId, access, personId: alice.id, token: alice.token,
    songs, proposerChoice: 5091 }));
  assert.equal('automation' in proposed.battle, false);
  assert.deepEqual(proposed.battle.eligiblePersonIds, [alice.id], 'électeurs de sa table seulement');
  assert.ok(plain(f.staffState().battle.eligiblePersonIds).includes(bruno.id));
  // « En solo » : chaque personne ne voit qu'elle-même.
  const solo1 = f.sched.join({ tableId: 'Comptoir', name: 'Solène' });
  const solo2 = f.sched.join({ tableId: 'Comptoir', name: 'Sacha' });
  f.sched.table('Comptoir').individual = true;
  f.battleVote.admit([solo1.id, solo2.id]);
  const solo = plain(f.publicState(solo1, 'Comptoir').battle);
  assert.deepEqual(solo.eligiblePersonIds, [solo1.id]);
  assert.equal('automation' in solo, false);
});

// ---------------------------------------------------------------- lot C : déplacer des personnes, compteurs de titres
const MOVE = 'POST /api/staff/people/move';
const refusedWith = (code, message, status = 409) => error =>
  error.code === code && error.status === status && error.message === message;

function moveNight(f) {
  const lea = f.sched.join({ tableId: '4', name: 'Léa', headcount: 3 });
  const max = f.sched.join({ tableId: '4', name: 'Max' });
  const zoe = f.sched.join({ tableId: '5', name: 'Zoé', headcount: 2 });
  const sam = f.sched.join({ tableId: 'Comptoir', name: 'Sam' });
  for (const id of ['4', '5', 'Comptoir']) f.access.issue(id);
  const events = [];
  const journal = f.sched.onEvent;
  f.sched.onEvent = (type, fields) => { events.push(type); journal?.(type, fields); };
  return { lea, max, zoe, sam, events };
}

test('C2 : people/move refuse un corps mal formé (400, nom du champ), sans table ni QR ni journal', async () => {
  const f = harness();
  const { lea, events } = moveNight(f);
  const tables = [...f.sched.tables.keys()].join(), version = f.sched.version;
  for (const [body, field] of [
    [{ from: 4, personIds: [lea.id], to: '5' }, 'from'],
    [{ from: '4', personIds: [lea.id], to: 5 }, 'to'],
    [{ from: '4', personIds: [lea.id], to: '5', newTable: true }, 'to'],
    [{ from: '4', personIds: [lea.id] }, 'to'],
    [{ from: '4', personIds: [lea.id], newTable: 'oui' }, 'newTable'],
    [{ from: '4', personIds: [lea.id], to: '5', closeSource: 1 }, 'closeSource'],
    [{ from: '4', personIds: [lea.id, lea.id], to: '5' }, 'personIds'],
    [{ from: '4', personIds: [], to: '5' }, 'personIds'],
  ]) {
    await assert.rejects(f.call(MOVE, body), refusedWith('BAD_REQUEST',
      `Requête invalide (${field}) : recharge la page du bar, puis refais le geste.`, 400), JSON.stringify(body));
  }
  assert.equal([...f.sched.tables.keys()].join(), tables);
  assert.equal(f.sched.version, version);
  assert.deepEqual(events, []);
});

test('C2 : people/move, refus d’état en 409 avec code et texte, rien ne change', async () => {
  const f = harness();
  const { lea, max, sam, events } = moveNight(f);
  const version = f.sched.version;
  await assert.rejects(f.call(MOVE, { from: '4', personIds: ['0123456789ab'], to: '5' }),
    refusedWith('MOVE_STALE', 'Une personne cochée n\'est plus inscrite : rien n\'a été déplacé.'));
  await assert.rejects(f.call(MOVE, { from: '4', personIds: [lea.id], to: '9' }),
    refusedWith('MOVE_TARGET_GONE', 'Table 9 n\'existe plus : rien n\'a été déplacé. Choisis une autre table.'));
  assert.ok(!f.sched.tables.has('9') && !f.access.get('9'), 'ni table ni QR');
  await assert.rejects(f.call(MOVE, { from: '4', personIds: [lea.id], to: '5', closeSource: true }),
    refusedWith('CLOSE_SOURCE_NOT_EMPTY', 'Table 4 ne sera pas vide : rien n\'a été déplacé. Coche toutes ses personnes, ou décoche « Fermer Table 4 une fois vide ».'));
  await assert.rejects(f.call(MOVE, { from: 'Comptoir', personIds: [sam.id], to: '5', closeSource: true }),
    refusedWith('BAD_REQUEST', 'Requête invalide (closeSource) : recharge la page du bar, puis refais le geste.', 400));
  f.setPending({ sel: { ids: [lea.id], song: { entryId: 'x', songId: 5, title: 'Toxic' }, label: 'Léa', names: ['Léa'] },
    cancelled: false, before: new Set(), at: Date.now() });
  await assert.rejects(f.call(MOVE, { from: '4', personIds: [lea.id, max.id], to: '5' }),
    refusedWith('MOVE_SENDING', '« Toxic » de Léa part vers KaraFun : rien n\'a été déplacé. Refais ce déplacement dans un instant.'));
  f.setRecoveredPending(true);
  await assert.rejects(f.call(MOVE, { from: '4', personIds: [lea.id], newTable: true }),
    refusedWith('MOVE_UNCONFIRMED', 'Un envoi interrompu est à vérifier dans KaraFun (alerte en haut de la page) : rien n\'a été déplacé. Vérifie-le, puis refais ce déplacement.'));
  assert.ok(!f.sched.tables.has('1') && !f.access.get('1'), '« Nouvelle table » refusée : ni table ni QR');
  assert.equal(f.sched.version, version);
  assert.deepEqual(events, []);
});

test('C2 : people/move réussi : fusion qui ferme la source, puis « Nouvelle table » avec son QR, un seul envoi compté', async () => {
  const f = harness();
  const { lea, max, zoe } = moveNight(f);
  const sent = (() => { f.sched.chooseSong(lea, { songId: 77, title: 'Déjà chargé' }); return sendNext(f, 31); })();
  const merged = plain(await f.call(MOVE, { from: '4', personIds: [lea.id, max.id], to: '5', closeSource: true }));
  assert.deepEqual(merged, { ok: true, moved: [{ id: lea.id, name: 'Léa' }, { id: max.id, name: 'Max' }], followers: [], renamed: [],
    target: { id: '5', name: 'Table 5', individual: false, created: false }, source: { id: '4', name: 'Table 4', closed: true },
    message: 'Léa et Max sont maintenant à Table 5.' });
  assert.ok(!f.sched.tables.has('4') && !f.access.get('4'), 'source fermée, QR révoqué');
  assert.deepEqual(plain(sent.sel.groups), ['5'], 'le titre déjà dans KaraFun ne bloque pas : son reçu suit');
  const body = { from: '5', personIds: [zoe.id], newTable: true };
  const created = plain(await f.call(MOVE, body));
  assert.equal(created.target.id, '1');
  assert.equal(created.target.created, true);
  assert.ok(f.access.get('1'), 'QR de la nouvelle table');
  assert.equal(created.message, 'Zoé est maintenant à Table 1.');
  await assert.rejects(f.call(MOVE, body), refusedWith('MOVE_STALE', 'Zoé est maintenant à Table 1 : rien n\'a été déplacé.'));
  assert.deepEqual([...f.sched.tables.keys()].filter(id => /^\d+$/.test(id)).sort(), ['1', '5'], 'une seule table créée');
  // Vers « En solo » avec deux personnes : la ligne de succès le dit.
  const solo = plain(await f.call(MOVE, { from: '5', personIds: [lea.id, max.id], to: 'Comptoir' }));
  assert.equal(solo.message, 'Léa et Max sont maintenant en solo. Un téléphone ne garde qu\'une personne : dans « Solistes », donne un « QR de reprise » à chaque soliste marqué « sans téléphone ».');
  const people = plain(f.staffState().people);
  assert.deepEqual(people.filter(p => p.noPhone).map(p => p.name).sort(), ['Léa', 'Max']);
  assert.equal(people.find(p => p.name === 'Sam').noPhone, false, 'soliste inscrit par son QR : jamais');
});

test('C2 : 60 tables au plus, « En solo » compris, pour le déplacement comme pour POST /api/staff/table', async () => {
  const f = harness();
  const { lea } = moveNight(f);
  for (let n = 10; f.sched.tables.size < 60; n++) await f.call('POST /api/staff/table', { id: String(n), headcount: 2 });
  const limit = 'La limite de 60 tables est atteinte : marque partie une table qui n\'est plus là (« Détails » → « Table partie »), puis réessaie.';
  await assert.rejects(f.call(MOVE, { from: '4', personIds: [lea.id], newTable: true }), refusedWith('TABLE_LIMIT', limit));
  await assert.rejects(f.call('POST /api/staff/table', { id: '99', headcount: 2 }), refusedWith('TABLE_LIMIT', limit));
  await f.call('POST /api/staff/table', { id: '5', headcount: 6 });
  assert.equal(f.sched.tables.get('5').headcount, 6, 'à 60 tables, les places d’une table qui existe changent encore');
  assert.equal(plain(f.staffState()).tableLimit, 60);
});

test('C2 : compteurs de titres (liste, KaraFun, en route, scène, duo d’une autre table) et songsDropped au départ', async () => {
  const f = harness();
  const lea = f.sched.join({ tableId: '4', name: 'Léa', headcount: 3 });
  const max = f.sched.join({ tableId: '4', name: 'Max' });
  const tom = f.sched.join({ tableId: '4', name: 'Tom' });
  const bob = f.sched.join({ tableId: '2', name: 'Bob', headcount: 1 });
  for (let k = 0; k < 4; k++) f.sched.chooseSong(lea, { songId: 600 + k, title: `Léa ${k}` }, 'append');
  const inKaraFun = sendNext(f, 41);                       // un titre de Léa dans KaraFun
  f.sched.chooseSong(max, { songId: 700, title: 'Max sur scène' });
  const stage = sendNext(f, 42, { startedAt: Date.now() }); // sur scène : compté nulle part
  assert.deepEqual(plain([inKaraFun.sel.ids, stage.sel.ids]), [[lea.id], [max.id]]);
  f.tracked().push({ queueId: 43, sel: { ids: [bob.id, max.id], song: { entryId: 'd', songId: 701, title: 'Duo' }, label: 'Bob & Max' },
    addedAt: Date.now(), startedAt: null });
  f.setBridge(fakeBridge([{ queueId: 42, songId: 700 }, { queueId: 41, songId: 600 }, { queueId: 43, songId: 701 }], 42));
  f.setPending({ sel: { ids: [tom.id], song: { entryId: 'x', songId: 702, title: 'En route' }, label: 'Tom', names: ['Tom'] },
    cancelled: false, before: new Set(), at: Date.now() });
  const state = plain(f.staffState());
  const table = id => state.tables.find(t => t.id === id);
  const person = id => state.people.find(p => p.id === id);
  assert.deepEqual([table('4').songCount, table('4').sentCount], [3, 2], 'liste 3 ; KaraFun 1 et en route 1');
  assert.deepEqual([table('2').songCount, table('2').sentCount], [0, 1], 'le duo compte pour la table de son auteur');
  assert.deepEqual([person(lea.id).songCount, person(lea.id).sentCount, person(max.id).sentCount, person(tom.id).sentCount], [3, 1, 0, 1]);
  const lines = [];
  const journal = f.sched.onEvent;
  f.sched.onEvent = (type, fields) => { lines.push([type, fields]); journal?.(type, fields); };
  const left = plain(await f.call('POST /api/staff/table-left', { id: '4' }));
  assert.equal(left.songsDropped, 5);
  assert.equal(left.pendingCancelled, true);
  assert.equal(left.keptAsSolo, 1, 'le duo reste à son auteur');
  assert.equal(lines.find(([type]) => type === 'table.left')[1].songsDropped, 3, 'la ligne du journal garde la liste');
  // Sans titre : 0.
  const g = harness();
  const ana = g.sched.join({ tableId: '7', name: 'Ana', headcount: 1 });
  assert.equal(plain(await g.call('POST /api/staff/person/leave', { personId: ana.id })).songsDropped, 0);
});
