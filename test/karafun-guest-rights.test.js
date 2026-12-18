'use strict';
// Invités de la télécommande KaraFun qui ont encore des droits (demande du
// 18 décembre 2026) : un titre arrivé dans KaraFun sans passer par la file est
// signalé au bar. Ni nos envois, ni une Battle, ni la copie d'une relance ⏮,
// ni l'essai du bar, ni les titres déjà là à la première vue ne comptent.
// server.js tourne dans un bac à sable `vm` (--demo, aucun port ouvert), avec
// le vrai KaraFunBridge sur un faux canal KCS.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { KaraFunBridge, normalizeKcsItem, BATTLE_MOD } = require('../karafun');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));

function harness() {
  const entry = source.lastIndexOf('main().catch(');
  assert.ok(entry > 0, 'point d’entrée du serveur introuvable');
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, renameSync() {},
    readdirSync() { return []; }, unlinkSync() {} };
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [process.argv[0], path.join(root, 'server.js'), '--demo'];
  const logs = [];
  const context = { require: name => name === 'fs' ? quietFs : fromServer(name), __dirname: root, process: fixtureProcess,
    console: { ...console, log: (...args) => logs.push(args.join(' ')) }, Buffer, URL,
    setTimeout: () => ({ unref() {} }), clearTimeout() {}, setImmediate, AbortSignal };
  vm.runInNewContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, settings, journal, sync, staffState, clearEvening, handlers, battleVote,
      tracked: () => tracked, pending: () => pending, restartOp: () => restartOp, setBridge: b => { bridge = b; } };
  `, context, { filename: 'server.js' });
  const f = context.fixture;
  f.logs = logs;
  f.settings.auto = false;
  f.settings.autoPlay = false;
  f.settings.pushDelaySec = 0;
  f.journal.start({ rules: {} });
  f.events = type => f.journal.current.events.filter(e => e.ev === type).map(plain);
  return f;
}

const plain = value => JSON.parse(JSON.stringify(value));
const ADMIN = { manageQueue: true, viewQueue: true, addToQueue: true, managePlayback: true, manageVolumes: true,
  sendPhotos: true, shownTypes: { karaoke: true, community: false, quiz: false, battle: true } };

function kcsBridge(f, queue = []) {
  const bridge = new KaraFunBridge();
  const sent = [];
  Object.assign(bridge, { protocol: 'kcs', ready: true, connected: true, queue, status: { state: 'idle', current: null } });
  bridge.raw.configuration = { compatibleMods: { battle: [1] } };
  bridge.raw.permissions = ADMIN;
  bridge.permissions = { ...ADMIN, managePlayer: true };
  bridge.socket = { send(type, payload) { sent.push({ type, payload }); return sent.length; }, close() {}, removeAllListeners() {} };
  f.setBridge(bridge);
  return { bridge, sent };
}
const kfItem = (queueId, songId, singer, options = {}) => normalizeKcsItem({ id: queueId,
  song: { id: { type: 1, id: songId }, title: `Titre ${songId}`, artist: 'Artiste', songTracks: [{ type: 4 }, { type: 5 }],
    options: { singer, ...options } } });
const foreign = f => plain(f.staffState().foreignSongs).map(({ queueId, title, singer }) => ({ queueId, title, singer }));

test('titre ajouté dans KaraFun sans passer par la file : signalé au bar, une fois, et oublié en fin de soirée', () => {
  const f = harness();
  // Déjà là à la première vue de KaraFun (avant le démarrage de la file) : pas compté.
  const before = kfItem('q-avant', 300, 'Bar');
  const { bridge } = kcsBridge(f, [before]);
  bridge.status = { state: 'playing', current: before };
  f.sync();
  assert.deepEqual(foreign(f), []);
  // Notre envoi, vu dans KaraFun avant d'être rattaché : jamais compté.
  const table = f.sched.table('1');
  table.headcount = 4;
  const lea = f.sched.join({ tableId: '1', name: 'Léa' });
  f.sched.chooseSong(lea, { songId: 101, title: 'Titre 101', artist: 'Artiste' });
  f.settings.auto = true;
  f.sync();
  f.settings.auto = false;
  const label = f.pending().sel.label;
  bridge.queue = [...bridge.queue, kfItem('q-lea', 101, label)];
  f.sync();
  assert.equal(f.tracked()[0].queueId, 'q-lea');
  // Battle, essai du bar : pas comptés non plus.
  bridge.queue = [...bridge.queue, kfItem('q-battle', 400, '', { mod: BATTLE_MOD }), kfItem('q-test', 500, 'Test file karaoké')];
  f.sync();
  assert.deepEqual(foreign(f), []);
  // Un invité ajoute un titre depuis la télécommande.
  bridge.queue = [...bridge.queue, kfItem('q-invite', 301, 'Invité')];
  f.sync();
  f.sync();
  assert.deepEqual(foreign(f), [{ queueId: 'q-invite', title: 'Titre 301', singer: 'Invité' }], 'signalé une seule fois');
  assert.deepEqual(f.events('karafun.foreignSong').map(({ queueId, songId, title }) => ({ queueId, songId, title })),
    [{ queueId: 'q-invite', songId: 301, title: 'Titre 301' }], 'noté au journal, sans le prénom de l’invité');
  assert.ok(f.logs.some(line => line.includes('Titre ajouté dans KaraFun sans passer par la file : « Titre 301 »')));
  // Joué ou retiré, il reste dans l'alerte ; les trois derniers seulement.
  bridge.queue = bridge.queue.filter(item => item.queueId !== 'q-invite');
  f.sync();
  for (const n of [302, 303, 304]) {
    bridge.queue = [...bridge.queue, kfItem(`q-${n}`, n, '')];
    f.sync();
  }
  assert.deepEqual(foreign(f).map(song => song.queueId), ['q-302', 'q-303', 'q-304']);
  assert.equal(foreign(f)[0].singer, '', 'sans chanteur indiqué');
  // Titre lancé directement sur scène (file vide) : compté aussi.
  bridge.status = { state: 'playing', current: kfItem('q-scene', 305, 'Invité') };
  f.sync();
  assert.equal(foreign(f).at(-1).queueId, 'q-scene');
  // Nouvelle soirée : l'alerte de la veille ne revient pas.
  f.clearEvening();
  assert.deepEqual(foreign(f), []);
});

test('relance ⏮ d’un titre ajouté dans KaraFun : sa copie n’est pas un ajout d’invité', async () => {
  const f = harness();
  const { bridge, sent } = kcsBridge(f);
  const added = kfItem('n-1', 12300, 'Bar');
  bridge.queue = [added];
  bridge.status = { state: 'playing', pitch: 0, tempo: 0, tracks: [], current: added };
  f.sync();
  await f.handlers['POST /api/staff/kf']({}, {}, { action: 'restart' });
  assert.equal(sent.at(-1).type, 'remote.AddToQueueRequest', 'copie demandée à KaraFun');
  bridge.queue = [added, kfItem('n-2', 12300, 'Bar')];
  f.sync();
  assert.deepEqual(foreign(f), []);
});

test('titre de la Battle arrivé dans KaraFun sans son mode Battle : pas un ajout d’invité', () => {
  // KaraFun peut ajouter le titre d'une Battle en chanson normale, le temps que
  // la page le passe en mode Battle (duo, soirée du 10 octobre) ; le bar peut
  // aussi l'ajouter lui-même pour une Battle à préparer dans KaraFun.
  const f = harness();
  const { bridge, sent } = kcsBridge(f);
  f.sync();
  f.settings.auto = true;
  f.battleVote.staffLaunch({ song: { songId: 18179, title: 'Titre 18179', artist: 'Artiste' } });
  f.sync();
  assert.equal(sent.at(-1).type, 'remote.AddToQueueRequest', 'Battle envoyée à KaraFun');
  const copy = normalizeKcsItem({ id: 'copie-battle', song: { id: { type: 1, id: 18179 }, title: 'Titre 18179', artist: 'Artiste' } });
  bridge.queue = [copy];
  f.sync();
  assert.equal(f.battleVote.automation.plainId, 'copie-battle', 'copie normale attribuée à la Battle');
  assert.deepEqual(foreign(f), [], 'copie sans mode Battle : pas d’alerte');
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  bridge.queue = [{ ...copy, options: { mod: BATTLE_MOD } }];
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued', 'Battle confirmée');
  // Pendant la Battle, un autre titre ajouté par un invité reste signalé.
  bridge.queue = [...bridge.queue, kfItem('q-invite', 301, 'Invité')];
  f.sync();
  assert.deepEqual(foreign(f), [{ queueId: 'q-invite', title: 'Titre 301', singer: 'Invité' }]);
});

test('copie ⏮ arrivée après l’abandon de la relance : retirée par la file, pas un ajout d’invité', async () => {
  // KaraFun n'a pas montré la copie dans les 15 s : relance abandonnée, et les
  // copies tardives sont retirées pendant une minute (sweepRestartCopies).
  const f = harness();
  const { bridge, sent } = kcsBridge(f);
  const added = kfItem('n-1', 12300, 'Bar');
  bridge.queue = [added];
  bridge.status = { state: 'playing', pitch: 0, tempo: 0, tracks: [], current: added };
  f.sync();
  await f.handlers['POST /api/staff/kf']({}, {}, { action: 'restart' });
  f.restartOp().at -= 16000;
  f.sync();
  assert.equal(f.restartOp(), null, 'relance abandonnée');
  bridge.queue = [added, kfItem('n-2', 12300, 'Bar')];
  f.sync();
  assert.deepEqual(sent.at(-1), { type: 'remote.RemoveFromQueueRequest', payload: { queueItemId: 'n-2' } }, 'copie tardive retirée');
  assert.deepEqual(foreign(f), [], 'copie de la file : pas d’alerte');
});
