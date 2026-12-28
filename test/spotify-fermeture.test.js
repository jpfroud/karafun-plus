'use strict';
// Deuxième essai réel au bar (PR #10) :
// - Spotify ne reprend que quand la file est vide, jamais entre deux chansons,
//   et le silence avant la relance peut descendre sous 5 secondes ;
// - quand Spotify reprend en fin de file, la lecture automatique attend le
//   bar (le temps de redonner le micro) ; « Lecture » la rétablit ;
// - Spotify se coupe un court instant avant le lancement d'un titre ;
// - à l'heure de fermeture, les titres qui ne passeraient plus ne partent
//   pas vers KaraFun et ne démarrent pas : Spotify reprend.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { SpotifyLink, SpotifyAutomation } = require('../spotify');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));

function harness({ logs = null } = {}) {
  const entry = source.lastIndexOf('main().catch(');
  assert.ok(entry > 0, 'point d’entrée du serveur introuvable');
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, renameSync() {},
    readdirSync() { return []; }, unlinkSync() {} };
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [...process.argv, '--demo'];
  const context = { require: name => name === 'fs' ? quietFs : fromServer(name),
    __dirname: root, process: fixtureProcess, Buffer,
    console: logs ? { ...console, log: (...parts) => logs.push(parts.join(' ')) } : console, URL, setTimeout, setImmediate, AbortSignal };
  vm.runInNewContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, tracked, settings, handlers, spotify, spotifyAutomation, spotifyTick, sync, analyze,
      karaokeOutlook, playKaraFun, staffState, access, battleVote, journal, getTracked: () => tracked, closingBlocksStart, catalogPhoneError, catalogDurations,
      setBridge: b => { bridge = b; }, getPending: () => pending, getPlayStarting: () => playStarting };
  `, context, { filename: 'server.js' });
  context.fixture.settings.auto = false;
  context.fixture.settings.autoPlay = false;
  return context.fixture;
}

const json = (body, status = 200) => ({ ok: status < 300, status, headers: { get: () => null },
  json: async () => body, text: async () => JSON.stringify(body) });

// Faux Spotify : journal des appels, lecture en cours ou non.
function fakeSpotify(f, { playing = false, ...options } = {}) {
  const calls = [];
  // Vérification de la minute : liste des appareils (comptée à part).
  const state = { playing, checks: 0, devices: [{ id: 'pc', name: 'PC', is_active: true }] };
  f.spotify.fetchImpl = async (url, request = {}) => {
    if (url.endsWith('/api/token')) return json({ access_token: 't', expires_in: 3600 });
    if (url.endsWith('/me/player')) return json({ is_playing: state.playing, device: { id: 'pc', name: 'PC' } });
    if (url.endsWith('/me/player/devices')) { state.checks++; return json({ devices: state.devices }); }
    if (url.includes('/me/player/play')) { calls.push(['spotify-play', Date.now()]); state.playing = true; return { ok: true, status: 204, text: async () => '' }; }
    if (url.includes('/me/player/pause')) { calls.push(['spotify-pause', Date.now()]); state.playing = false; return { ok: true, status: 204, text: async () => '' }; }
    throw new Error(`inattendu : ${url} ${request.method || ''}`);
  };
  f.spotify.config = { ...f.spotify.config, clientId: '0123456789abcdef0123456789abcdef', refreshToken: 'r',
    autoResume: true, autoPause: true, resumeDelaySec: 0, pauseLeadSec: 0, ...options };
  return { calls, state };
}

// Faux KaraFun : `playing` = queueId en lecture, ou rien.
function fakeBridge(calls, queue, playing = null) {
  return { ready: true, connected: true, queue, events: [], permissions: {},
    snapshot: () => ({ ready: true, connected: true, queue, events: [] }),
    status: playing == null ? { state: 'idle' } : { state: 'playing', songPlaying: { queueId: playing } },
    add: songId => calls.push(['add', songId, Date.now()]), remove: id => calls.push(['remove', id]),
    next: () => calls.push(['next']), play: () => calls.push(['karafun-play', Date.now()]) };
}

function singers(f, names) {
  return names.map((name, i) => {
    const p = f.sched.join({ tableId: String(i + 1), name, headcount: 1 });
    f.sched.chooseSong(p, { songId: 800 + i, title: `Titre ${name}` });
    return p;
  });
}

// Le titre de la première personne est chargé dans KaraFun, rien ne joue.
function loadedNext(f, calls) {
  const sel = f.sched.select(); f.sched.commit(sel);
  const queue = [{ queueId: 5, songId: sel.song.songId, singer: sel.label }];
  f.setBridge(fakeBridge(calls, queue));
  f.tracked.push({ queueId: 5, sel, startedAt: null, addedAt: Date.now() });
  return sel;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------------------------------------------------------------- automate seul
test('automate Spotify : rien entre deux chansons, relance sans délai quand la file est vide', () => {
  let now = 0;
  const automation = new SpotifyAutomation({ now: () => now });
  const config = { autoResume: true, autoPause: true, resumeDelaySec: 0 };
  assert.equal(automation.step('between', config), null);
  now += 600000;
  assert.equal(automation.step('between', config), null, 'jamais de relance tant qu’un titre arrive');
  assert.equal(automation.step('silent', config), 'resume', 'file vide : relance immédiate avec un délai de 0 s');
});

test('réglages Spotify : relance de 0 à 300 s, silence avant un titre de 0 à 10 s', () => {
  const link = new SpotifyLink({ file: null });
  link.setOptions({ resumeDelaySec: 0, pauseLeadSec: 0 });
  assert.equal(link.config.resumeDelaySec, 0);
  assert.equal(link.config.pauseLeadSec, 0);
  link.setOptions({ resumeDelaySec: 2, pauseLeadSec: 2 });
  assert.equal(link.view().pauseLeadSec, 2);
  assert.throws(() => link.setOptions({ resumeDelaySec: -1 }), /entre 0 et 300/);
  assert.throws(() => link.setOptions({ resumeDelaySec: 301 }), /entre 0 et 300/);
  assert.throws(() => link.setOptions({ pauseLeadSec: 11 }), /entre 0 et 10/);
  assert.throws(() => link.setOptions({ pauseLeadSec: 1.5 }), /entre 0 et 10/);
});

// ---------------------------------------------------------------- serveur
test('Spotify ne reprend pas entre deux chansons : titre chargé dans KaraFun ou prêt dans la file', async () => {
  const f = harness();
  const { calls } = fakeSpotify(f);
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  assert.equal(f.karaokeOutlook(), 'between');
  await f.spotifyTick();
  await f.spotifyTick();
  assert.deepEqual(calls, [], 'titre suivant chargé : pas de Spotify');
  // Plus rien dans KaraFun, mais un titre prêt dans la file avec l'envoi automatique.
  f.tracked.length = 0;
  f.setBridge(fakeBridge(kf, []));
  f.settings.auto = true;
  assert.equal(f.karaokeOutlook(), 'between');
  await f.spotifyTick();
  assert.deepEqual(calls, []);
});

test('fin de file : Spotify reprend et la lecture automatique attend le bar ; « Lecture » la rétablit', async () => {
  const f = harness();
  const { calls, state } = fakeSpotify(f);
  const kf = [];
  f.setBridge(fakeBridge(kf, []));
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  assert.equal(f.karaokeOutlook(), 'silent');
  await f.spotifyTick();
  assert.deepEqual(calls.map(c => c[0]), ['spotify-play']);
  assert.equal(f.settings.autoPlay, false, 'lecture automatique suspendue');
  assert.equal(f.settings.autoPlayHeld, true);
  assert.ok(f.sched.log.some(line => /lecture automatique suspendue/i.test(line.msg)));
  assert.equal(f.staffState().settings.autoPlayHeld, true, 'le bar le voit');
  // Un titre arrive dans KaraFun : il attend le bar.
  singers(f, ['Alice']);
  loadedNext(f, kf);
  f.sync();
  await wait(20);
  assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 0, 'pas de lancement automatique');
  // Le bar touche « Lecture » : Spotify d'abord coupé, puis le titre.
  f.spotify.config.pauseLeadSec = 1;
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  const pause = calls.find(c => c[0] === 'spotify-pause');
  const play = kf.find(c => c[0] === 'karafun-play');
  assert.ok(pause && play, 'Spotify coupé puis KaraFun lancé');
  assert.ok(play[1] - pause[1] >= 950, `silence de transition : ${play[1] - pause[1]} ms`);
  assert.equal(state.playing, false);
  assert.equal(f.settings.autoPlay, true, 'lecture automatique rétablie');
  assert.equal(f.settings.autoPlayHeld, false);
});

// Lancer la soirée (demande du 26 décembre 2026) : la lecture automatique est coupée
// chaque soir, rien ne démarre sans le bar, et rien ne le lui disait.
test('première chanson prête : la page du bar dit qui lancer, jusqu’au premier titre ou à la croix, une fois par soirée', async () => {
  const f = harness(), kf = [], launch = () => f.staffState().launchReminder;
  const done = at => f.handlers['POST /api/staff/launch-reminder/done'](null, null, { at });
  f.setBridge(fakeBridge(kf, []));
  assert.equal(launch(), null, 'aucune chanson');
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  const { at, name, title, held } = launch();
  assert.deepEqual([at, name, title, held], [f.journal.startedAt, 'Alice', f.tracked[0].sel.song.title, false]);
  // Ce qui l'emporte : chacun masque le rappel, qui revient ensuite.
  const hides = async (change, back, why) => { await change(); assert.equal(launch(), null, why); await back(); assert.ok(launch(), `${why} : fini`); };
  await hides(() => { f.settings.autoPlay = true; }, () => { f.settings.autoPlay = false; }, 'lecture automatique');
  await hides(() => { f.sched.opts.requirePresence = true; }, () => { f.sched.opts.requirePresence = false; }, '« Je suis là » attendu');
  await hides(() => { f.settings.closingAt = Date.now() - 1000; }, () => { f.settings.closingAt = null; }, 'fermeture');
  await hides(() => { f.settings.queueClearPending = true; }, () => { f.settings.queueClearPending = false; }, 'vidage');
  await hides(() => { f.tracked[0].absent = true; }, () => { f.tracked[0].absent = false; }, 'absent');
  await hides(() => { f.battleVote.automation = { status: 'after', songId: 1 }; }, () => { f.battleVote.automation = null; }, 'Battle');
  // Suspendue par Spotify : le bar lance lui-même, sans la case.
  f.settings.autoPlayHeld = true;
  assert.equal(launch().held, true);
  f.settings.autoPlayHeld = false;
  await assert.rejects(done(at - 1), { status: 409, code: 'NEW_EVENING' });
  assert.ok(launch(), 'page d’une autre soirée : rien n’est fermé');
  await done(at);
  assert.equal(launch(), null, 'fermé pour la soirée');
  delete f.settings.launchReminderDone;
  // La première chanson part : le rappel ne revient pas, même scène vide.
  const head = f.tracked[0], song = { queueId: head.queueId, songId: head.sel.song.songId, singer: head.sel.label };
  f.setBridge(fakeBridge(kf, [song], head.queueId));
  f.sync();
  assert.equal(launch(), null, 'sur scène');
  f.setBridge(fakeBridge(kf, []));
  f.sync();
  const sel = f.sched.select(); f.sched.commit(sel);
  f.setBridge(fakeBridge(kf, [{ queueId: 6, songId: sel.song.songId, singer: sel.label }]));
  f.getTracked().push({ queueId: 6, sel, startedAt: null, addedAt: Date.now() });
  assert.equal(launch(), null, 'soirée lancée');
  delete f.settings.launchReminderDone;
  assert.ok(launch(), 'sans cette mémoire, il reviendrait');
});

test('changer soi-même la lecture automatique lève la suspension', async () => {
  const f = harness();
  fakeSpotify(f);
  f.setBridge(fakeBridge([], []));
  f.settings.autoPlay = true;
  await f.spotifyTick();
  assert.equal(f.settings.autoPlayHeld, true);
  await f.handlers['POST /api/staff/settings'](null, null, { autoPlay: true });
  assert.equal(f.settings.autoPlay, true);
  assert.equal(f.settings.autoPlayHeld, false);
});

test('lecture automatique : Spotify coupé avant le titre, avec le silence réglé', async () => {
  const f = harness();
  const { calls } = fakeSpotify(f, { playing: true, pauseLeadSec: 1 });
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.sync();
  f.sync();
  // Le lancement attend la coupure de Spotify puis le silence : on attend sa fin.
  assert.ok(f.getPlayStarting(), 'lancement en cours');
  await f.getPlayStarting();
  const pause = calls.find(c => c[0] === 'spotify-pause');
  const plays = kf.filter(c => c[0] === 'karafun-play');
  assert.ok(pause, 'Spotify coupé');
  assert.equal(plays.length, 1, 'un seul lancement');
  assert.ok(plays[0][1] - pause[1] >= 950, `silence de transition : ${plays[0][1] - pause[1]} ms`);
});

test('lancement sans Spotify en lecture : pas d’attente', async () => {
  const f = harness();
  const { calls } = fakeSpotify(f, { playing: false, pauseLeadSec: 5 });
  const kf = [];
  singers(f, ['Alice']);
  loadedNext(f, kf);
  const started = Date.now();
  await f.playKaraFun();
  assert.ok(Date.now() - started < 1000, 'aucun silence ajouté quand Spotify ne joue pas');
  assert.deepEqual(calls, []);
  assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 1);
});

// ---------------------------------------------------------------- fermeture
test('fermeture : un titre qui passerait après l’heure ne part pas vers KaraFun', async () => {
  const f = harness();
  const kf = [];
  const [alice] = singers(f, ['Alice', 'Bruno', 'Chloé']);
  const stage = f.sched.select(); f.sched.commit(stage);
  assert.equal(stage.ids[0], alice.id);
  const queue = [{ queueId: 1, songId: stage.song.songId, singer: stage.label }];
  f.setBridge(fakeBridge(kf, queue, 1));
  f.tracked.push({ queueId: 1, sel: stage, startedAt: Date.now() - 5000, addedAt: Date.now() - 10000 });
  f.settings.auto = true;
  f.settings.pushDelaySec = 0;
  const slot = f.sched.avgSlotSec() * 1000;
  // Le titre suivant commencerait à la fin de celui-ci : sa moitié dépasse l'heure.
  f.settings.closingAt = Date.now() - 5000 + slot + slot / 2 - 2000;
  f.sync(); await wait(1100); f.sync();
  assert.equal(f.getPending(), null, 'rien n’est envoyé');
  assert.deepEqual(kf.filter(c => c[0] === 'add'), []);
  assert.equal(f.sched.log.filter(line => /Fermeture/.test(line.msg) && /plus aucun titre n’est envoyé/.test(line.msg)).length, 1);
  f.sync();
  assert.equal(f.sched.log.filter(line => /Fermeture/.test(line.msg) && /plus aucun titre n’est envoyé/.test(line.msg)).length, 1, 'annoncé une fois');
  // Le bar décale l'heure : l'envoi reprend.
  await f.handlers['POST /api/staff/closing'](null, null, { extendMin: 30 });
  f.sync();
  assert.ok(f.getPending(), 'après décalage, le titre suivant part');
});

test('fermeture : un titre chargé ne démarre plus après l’heure, et Spotify reprend', async () => {
  const f = harness();
  const { calls } = fakeSpotify(f);
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  const slot = f.sched.avgSlotSec() * 1000;
  f.settings.closingAt = Date.now() + slot / 2 - 3000;
  assert.equal(f.karaokeOutlook(), 'silent', 'fermeture : plus rien ne sera lancé');
  f.sync(); f.sync();
  await wait(50);
  assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 0, 'le titre chargé ne démarre pas');
  assert.ok(kf.some(c => c[0] === 'remove' && c[1] === 5), 'le titre chargé est retiré de KaraFun');
  await f.spotifyTick();
  assert.deepEqual(calls.map(c => c[0]), ['spotify-play'], 'Spotify reprend à la fermeture');
  // KaraFun retire le titre ; le bar ajoute lui-même un titre dans KaraFun et le lance.
  const bridge = f.analyze && fakeBridge(kf, [{ queueId: 9, songId: 999, singer: 'Le bar' }]);
  f.setBridge(bridge);
  f.sync();
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 1, '« Lecture » du bar reste possible après l’heure');
});

test('fermeture encore loin : envoi et lancement normaux', async () => {
  const f = harness();
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.settings.closingAt = Date.now() + 3 * 3600000;
  assert.equal(f.karaokeOutlook(), 'between');
  f.sync(); f.sync();
  await wait(50);
  assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 1);
});

// ---------------------------------------------------------------- relecture
// Regression: relecture gstack du 2 octobre (suspension levée par n'importe
// quel lancement, fermeture sans suspension, « Je suis là », état revérifié
// avant de lancer, délai Spotify enregistré, retrait annulé, Battle après l'heure).

// Lecture automatique suspendue (Spotify a repris en fin de file).
async function heldAutoPlay(f) {
  fakeSpotify(f);
  f.setBridge(fakeBridge([], []));
  f.settings.autoPlay = true;
  await f.spotifyTick();
  assert.equal(f.settings.autoPlayHeld, true);
}

test('suspension levée dès qu’un titre démarre, même lancé dans KaraFun', async () => {
  const f = harness();
  await heldAutoPlay(f);
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  const sel = loadedNext(f, kf);
  // Le bar lance le titre directement dans KaraFun.
  f.setBridge(fakeBridge(kf, [{ queueId: 5, songId: sel.song.songId, singer: sel.label }], 5));
  f.sync();
  assert.equal(f.settings.autoPlayHeld, false);
  assert.equal(f.settings.autoPlay, true, 'la lecture automatique reprend pour les titres suivants');
});

test('fermeture : Spotify reprend sans suspendre la lecture automatique, et le journal dit pourquoi', async () => {
  const logs = [];
  const f = harness({ logs });
  const { calls } = fakeSpotify(f);
  singers(f, ['Alice']);
  f.setBridge(fakeBridge([], []));
  f.settings.auto = true;
  f.settings.autoPlay = true;
  f.settings.closingAt = Date.now() - 60000;
  await f.spotifyTick();
  assert.deepEqual(calls.map(c => c[0]), ['spotify-play']);
  assert.equal(f.settings.autoPlay, true, '« +10 min » relancera la file d’elle-même');
  assert.equal(f.settings.autoPlayHeld, false);
  assert.ok(!f.sched.log.some(line => /fin de file/.test(line.msg)));
  assert.ok(logs.some(line => /Spotify relancé : heure de fermeture\./.test(line)), logs.join('\n'));
  // Sans fermeture, le journal donne l'autre raison.
  const endLogs = [];
  const g = harness({ logs: endLogs });
  fakeSpotify(g);
  g.setBridge(fakeBridge([], []));
  await g.spotifyTick();
  assert.ok(endLogs.some(line => /Spotify relancé : la file est vide\./.test(line)), endLogs.join('\n'));
});

test('« Je suis là » attendu : Spotify ne reprend pas entre deux chansons', async () => {
  const f = harness();
  const { calls } = fakeSpotify(f);
  f.sched.opts.requirePresence = true;
  singers(f, ['Alice', 'Bruno']);
  f.setBridge(fakeBridge([], []));
  f.settings.auto = true;
  assert.equal(f.karaokeOutlook(), 'between', 'un chanteur attend sa confirmation : la file n’est pas vide');
  await f.spotifyTick();
  assert.deepEqual(calls, []);
});

test('lancement annulé si le titre a été retiré de KaraFun pendant la coupure de Spotify', async () => {
  const f = harness();
  fakeSpotify(f, { playing: true, pauseLeadSec: 1 });
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.sync();
  const starting = f.getPlayStarting();
  assert.ok(starting);
  // Pendant le silence, KaraFun retire le titre (« Pas prêt », duo, fermeture…).
  f.setBridge(fakeBridge(kf, []));
  await starting;
  assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 0, 'rien n’est lancé à la place');
});

test('lancement : pause Spotify en échec, KaraFun démarre quand même sans silence ; deux appels, un seul lancement', async () => {
  const f = harness();
  fakeSpotify(f, { playing: true, pauseLeadSec: 5 });
  const base = f.spotify.fetchImpl;
  f.spotify.fetchImpl = async (url, request) => url.includes('/me/player/pause') ?
    json({ error: { message: 'panne' } }, 500) : base(url, request);
  const kf = [];
  singers(f, ['Alice']);
  loadedNext(f, kf);
  const started = Date.now();
  await Promise.all([f.playKaraFun(), f.playKaraFun()]);
  assert.ok(Date.now() - started < 1000, 'pas de silence quand la pause a échoué');
  assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 1);
  assert.ok(f.spotify.lastError);
});

test('réglages Spotify enregistrés : l’ancien délai par défaut de 15 s passe à 3 s, un choix du bar est gardé', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'spotify-'));
  try {
    const file = path.join(dir, 'spotify.json');
    fs.writeFileSync(file, JSON.stringify({ clientId: '0123456789abcdef', resumeDelaySec: 15 }));
    assert.equal(new SpotifyLink({ file }).config.resumeDelaySec, 3);
    fs.writeFileSync(file, JSON.stringify({ clientId: '0123456789abcdef', resumeDelaySec: 5 }));
    assert.equal(new SpotifyLink({ file }).config.resumeDelaySec, 5);
    const link = new SpotifyLink({ file });
    link.setOptions({ resumeDelaySec: 15 });
    assert.equal(new SpotifyLink({ file }).config.resumeDelaySec, 15, '15 s choisi après la mise à jour : gardé');
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test('fermeture : « +10 min » avant le retrait, le titre reste chargé ; alerte propre à la fermeture', async () => {
  const f = harness();
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  f.settings.auto = true;
  f.settings.closingAt = Date.now() - 60000;
  f.sync();
  const tr = f.tracked.find(item => item.queueId === 5);
  assert.equal(tr.pulled?.reason, 'closing');
  // KaraFun n'a pas encore retiré le titre : l'alerte parle de la fermeture.
  tr.pulled.at -= 46000;
  f.sync();
  assert.ok(f.sched.log.some(line => /passerait après la fermeture : retire-le dans KaraFun/.test(line.msg)));
  await f.handlers['POST /api/staff/closing'](null, null, { extendMin: 30 });
  const removals = kf.filter(c => c[0] === 'remove').length;
  f.sync();
  assert.equal(tr.pulled, null, 'le titre n’est plus à retirer');
  tr.removeRequestedAt = 0;
  f.sync();
  assert.equal(kf.filter(c => c[0] === 'remove').length, removals, 'plus de retrait demandé');
});

test('fermeture : titre ajouté par le bar sur scène, estimation à partir de maintenant', () => {
  const f = harness();
  const kf = [];
  singers(f, ['Alice']);
  f.setBridge(fakeBridge(kf, [{ queueId: 9, songId: 999, singer: 'Le bar' }], 9));
  const slot = f.sched.avgSlotSec() * 1000;
  const current = f.analyze().current;
  assert.ok(current);
  f.settings.closingAt = Date.now() + slot + 5000;
  assert.equal(f.closingBlocksStart(current, 0), false, 'la moitié du titre suivant tient encore');
  f.settings.closingAt = Date.now() + slot - 5000;
  assert.equal(f.closingBlocksStart(current, 0), true);
});

test('fermeture : plus de proposition de Battle après l’heure', async () => {
  const f = harness();
  const [alice] = singers(f, ['Alice']);
  const secret = f.access.issue('1');
  f.settings.closingAt = Date.now() - 60000;
  await assert.rejects(f.handlers['POST /api/table/battle/propose'](null, null,
    { table: '1', access: secret, personId: alice.id, token: alice.token, songs: [{ songId: 1, title: 'X' }] }),
  error => error.code === 'CLOSING' && /Battle/.test(error.message));
});

test('catalogue : message montré aux téléphones selon la panne', () => {
  const f = harness();
  const unavailable = extra => Object.assign(new Error('x'), { catalogUnavailable: true, ...extra });
  assert.match(f.catalogPhoneError(unavailable({ status: 403 })), /KaraFun refuse la demande/);
  assert.match(f.catalogPhoneError(unavailable({ kind: 'timeout' })), /délai dépassé/);
  assert.match(f.catalogPhoneError(unavailable({ kind: 'json' })), /réponse illisible/);
  assert.match(f.catalogPhoneError(unavailable({ kind: 'network' })), /réseau injoignable/);
  assert.equal(f.catalogPhoneError(new Error('Filtre de catalogue invalide')), 'Filtre de catalogue invalide');
});

test('soirée sauvegardée : la suspension de la lecture automatique survit à un redémarrage', () => {
  const { Scheduler } = require('../scheduler');
  const { TableAccess } = require('../table-access');
  const { snapshotNight, restoreNight } = require('../night-state');
  const s = new Scheduler();
  const settings = { auto: true, autoPlay: false, autoPlayHeld: true, pushDelaySec: 45, playDelaySec: 8 };
  const snapshot = JSON.parse(JSON.stringify(snapshotNight({ scheduler: s, access: new TableAccess(), settings })));
  const restored = {};
  restoreNight(snapshot, { scheduler: new Scheduler(), access: new TableAccess(), settings: restored });
  assert.equal(restored.autoPlayHeld, true);
  snapshot.settings.autoPlayHeld = 'oui';
  assert.throws(() => restoreNight(snapshot, { scheduler: new Scheduler(), access: new TableAccess(), settings: {} }), /réglages mal formés/);
});

// ---------------------------------------------------------------- seconde relecture
// Regression: seconde relecture gstack du 2 octobre (retrait de fermeture
// annulé pendant que KaraFun l'applique, estimation incohérente au début
// d'un titre, lancements concurrents, titre absent, suspension pendant la
// relance de Spotify).

// Le titre d'Alice, chargé dans KaraFun, a été retiré pour la fermeture.
function closingPulled(f, kf) {
  singers(f, ['Alice', 'Bruno']);
  const sel = loadedNext(f, kf);
  f.settings.closingAt = Date.now() - 60000;
  f.sync();
  assert.equal(f.tracked.find(item => item.queueId === 5).pulled?.reason, 'closing');
  return sel;
}

test('fermeture : « +10 min » pendant le retrait, KaraFun retire quand même le titre : le chanteur le garde', async () => {
  const f = harness();
  const kf = [];
  const sel = closingPulled(f, kf);
  const owner = f.sched.people.get(sel.ids[0]);
  await f.handlers['POST /api/staff/closing'](null, null, { extendMin: 30 });
  f.sync();
  assert.equal(f.tracked.find(item => item.queueId === 5).pulled, null, 'le titre tient de nouveau avant l’heure');
  // Le retrait envoyé avant le décalage arrive ensuite dans KaraFun.
  f.setBridge(fakeBridge(kf, []));
  f.sync();
  assert.equal(owner.song?.songId, sel.song.songId, 'le titre revient dans la liste du chanteur');
  assert.match(f.sched.log.at(-1).msg, /retiré de KaraFun juste avant le changement de l’heure de fermeture/);
  assert.deepEqual(f.sched.inboxOf(owner).filter(n => n.kind === 'closingPulled'), [], 'son téléphone ne dit pas qu’il passerait après la fermeture');
  assert.ok(!f.sched.log.some(line => /passée dans KaraFun avant la lecture/.test(line.msg)),
    f.sched.log.map(line => line.msg).join('\n'));
});

test('fermeture : « +10 min » quand le retrait doit être renvoyé et l’alerte partir : ni l’un ni l’autre', async () => {
  const f = harness();
  const kf = [];
  closingPulled(f, kf);
  const tr = f.tracked.find(item => item.queueId === 5);
  tr.removeRequestedAt -= 21000;
  tr.pulled.at -= 46000;
  const removals = kf.filter(c => c[0] === 'remove').length;
  await f.handlers['POST /api/staff/closing'](null, null, { extendMin: 30 });
  f.sync();
  assert.equal(tr.pulled, null, 'le titre tient de nouveau avant l’heure');
  assert.equal(kf.filter(c => c[0] === 'remove').length, removals, 'pas de retrait renvoyé');
  assert.ok(!f.sched.log.some(line => /n’a pas retiré/.test(line.msg)), 'pas d’alerte pour un titre qui tient');
});

test('fermeture : longtemps après « +10 min », un titre retiré dans KaraFun est un choix du bar', async () => {
  const f = harness();
  const kf = [];
  const sel = closingPulled(f, kf);
  const owner = f.sched.people.get(sel.ids[0]);
  await f.handlers['POST /api/staff/closing'](null, null, { extendMin: 30 });
  f.sync();
  f.tracked.find(item => item.queueId === 5).unpulled.at -= 21000;
  f.setBridge(fakeBridge(kf, []));
  f.sync();
  assert.ok(f.sched.log.some(line => /passée dans KaraFun avant la lecture/.test(line.msg)));
  assert.notEqual(owner.song?.songId, sel.song.songId, 'le titre n’est pas renvoyé');
});

test('fermeture : au début d’un titre, un retrait en attente n’est ni annulé ni renvoyé', () => {
  const f = harness();
  const kf = [];
  const [alice, bruno] = singers(f, ['Alice', 'Bruno']);
  const stage = f.sched.select(); f.sched.commit(stage);
  assert.equal(stage.ids[0], alice.id);
  const next = f.sched.select(); f.sched.commit(next);
  assert.equal(next.ids[0], bruno.id);
  const queue = [{ queueId: 1, songId: stage.song.songId, singer: stage.label },
    { queueId: 2, songId: next.song.songId, singer: next.label }];
  // Le titre d'Alice vient de démarrer : startedAt n'est pas encore noté.
  f.setBridge(fakeBridge(kf, queue, 1));
  const pulledAt = Date.now() - 50000;
  f.tracked.push({ queueId: 1, sel: stage, startedAt: null, addedAt: Date.now() - 60000 },
    { queueId: 2, sel: next, startedAt: null, addedAt: Date.now() - 60000,
      pulled: { reason: 'closing', at: pulledAt, alerted: true }, removeRequestedAt: Date.now() });
  // Bruno commencerait entre une et une fois et demie la durée moyenne d'un titre.
  const slot = f.sched.avgSlotSec() * 1000;
  f.settings.closingAt = Date.now() + slot * 1.25;
  f.sync();
  const tr = f.tracked.find(item => item.queueId === 2);
  assert.deepEqual({ ...tr.pulled }, { reason: 'closing', at: pulledAt, alerted: true }, 'retrait gardé tel quel');
  assert.equal(kf.filter(c => c[0] === 'remove').length, 0, 'pas de retrait renvoyé ni de nouvelle alerte');
});

test('lancement automatique abandonné : deux « Lecture » du bar en attente, un seul lancement', async () => {
  const f = harness();
  fakeSpotify(f, { playing: true, pauseLeadSec: 1 });
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.sync();
  const auto = f.getPlayStarting();
  assert.ok(auto, 'lancement automatique en cours');
  const taps = [f.playKaraFun(), f.playKaraFun()];
  // Pendant le silence, la tête de la file change : le lancement automatique renonce.
  f.setBridge(fakeBridge(kf, [{ queueId: 6, songId: 999, singer: 'Le bar' }]));
  assert.equal(await auto, false);
  assert.deepEqual(await Promise.all(taps), [true, true]);
  assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 1, 'un seul lancement pour les deux appuis');
  assert.equal(f.getPlayStarting(), null);
});

test('lancement automatique revérifié après le silence : autre titre, titre en cours ou titre retiré', async () => {
  const cases = {
    'autre titre en tête': (f, kf) => f.setBridge(fakeBridge(kf, [{ queueId: 6, songId: 999, singer: 'Le bar' },
      { queueId: 5, songId: 800, singer: 'Alice' }])),
    'titre déjà en cours': (f, kf) => f.setBridge(fakeBridge(kf, [{ queueId: 6, songId: 999, singer: 'Le bar' },
      { queueId: 5, songId: 800, singer: 'Alice' }], 6)),
    'titre retiré entre-temps': f => { f.tracked.find(item => item.queueId === 5).pulled = { reason: 'defer', at: Date.now() }; },
    'heure de fermeture passée': f => { f.settings.closingAt = Date.now() - 60000; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const f = harness();
    fakeSpotify(f, { playing: true, pauseLeadSec: 1 });
    const kf = [];
    singers(f, ['Alice', 'Bruno']);
    loadedNext(f, kf);
    const starting = f.playKaraFun({ queueId: '5' });
    change(f, kf);
    assert.equal(await starting, false, name);
    assert.equal(kf.filter(c => c[0] === 'karafun-play').length, 0, name);
  }
});

test('titre marqué absent en tête : pas de lancement automatique, Spotify n’est pas coupé', async () => {
  const f = harness();
  const { calls } = fakeSpotify(f, { playing: true });
  const kf = [];
  singers(f, ['Alice', 'Bruno']);
  loadedNext(f, kf);
  f.tracked.find(item => item.queueId === 5).absent = true;
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.sync(); f.sync();
  await wait(50);
  assert.equal(f.getPlayStarting(), null, 'aucun lancement tenté');
  assert.deepEqual(calls, [], 'Spotify continue');
});

test('Spotify relancé pendant qu’un titre démarre : la lecture automatique n’est pas suspendue', async () => {
  const f = harness();
  const { calls } = fakeSpotify(f);
  const base = f.spotify.fetchImpl;
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  f.spotify.fetchImpl = async (url, request) => {
    if (url.includes('/me/player/play')) await slow;
    return base(url, request);
  };
  const kf = [];
  f.setBridge(fakeBridge(kf, []));
  f.settings.autoPlay = true;
  const tick = f.spotifyTick();
  await wait(20);
  // Pendant la relance, le bar lance un titre dans KaraFun.
  f.setBridge(fakeBridge(kf, [{ queueId: 9, songId: 999, singer: 'Le bar' }], 9));
  release();
  await tick;
  assert.deepEqual(calls.map(c => c[0]), ['spotify-play']);
  assert.equal(f.settings.autoPlayHeld, false, 'un titre est en cours : rien à suspendre');
  assert.equal(f.settings.autoPlay, true);
});

test('Spotify relancé pendant qu’un titre arrive dans la file : la lecture automatique attend le bar', async () => {
  const f = harness();
  fakeSpotify(f);
  const base = f.spotify.fetchImpl;
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  f.spotify.fetchImpl = async (url, request) => {
    if (url.includes('/me/player/play')) await slow;
    return base(url, request);
  };
  const kf = [];
  f.setBridge(fakeBridge(kf, []));
  f.settings.autoPlay = true;
  const tick = f.spotifyTick();
  await wait(20);
  f.setBridge(fakeBridge(kf, [{ queueId: 9, songId: 999, singer: 'Le bar' }]));
  assert.equal(f.karaokeOutlook(), 'between');
  release();
  await tick;
  assert.equal(f.settings.autoPlayHeld, true, 'Spotify a repris : le bar redonne le micro');
});

test('réglages Spotify : la migration du délai de 15 s ne touche que les réglages d’avant la v0.4', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'spotify-'));
  try {
    const file = path.join(dir, 'spotify.json');
    fs.writeFileSync(file, JSON.stringify({ clientId: '0123456789abcdef', resumeDelaySec: 15, configVersion: 3 }));
    assert.equal(new SpotifyLink({ file }).config.resumeDelaySec, 15, 'réglage plus récent : gardé');
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test('soirée sauvegardée : une « Priorité » du bar le reste après un redémarrage, puis « Recalculer » l’abandonne', () => {
  const { Scheduler } = require('../scheduler');
  const { TableAccess } = require('../table-access');
  const { snapshotNight, restoreNight } = require('../night-state');
  const s = new Scheduler();
  const access = new TableAccess();
  const people = ['Alice', 'Bruno', 'Chloé'].map((name, i) => {
    access.issue(String(i + 1));
    const p = s.join({ tableId: String(i + 1), name, headcount: 1 });
    s.chooseSong(p, { songId: 900 + i, title: `Titre ${name}` });
    return p;
  });
  s.staffMove(people[2].id, 0);
  assert.equal(s.reservedNext?.byStaff, true);
  const settings = { auto: true, autoPlay: true, pushDelaySec: 45, playDelaySec: 8 };
  const snapshot = JSON.parse(JSON.stringify(snapshotNight({ scheduler: s, access, settings })));
  const restored = new Scheduler();
  restoreNight(snapshot, { scheduler: restored, access: new TableAccess(), settings: {} });
  assert.equal(restored.reservedNext?.personId, people[2].id);
  assert.equal(restored.reservedNext?.byStaff, true, 'la priorité reste celle du bar');
  restored.forceReplan();
  assert.equal(restored.reservedNext, null);
  assert.ok(restored.log.some(line => /déplacements manuels sont abandonnés/.test(line.msg)), 'le bar sait que la priorité est abandonnée');
  snapshot.scheduler.reservedNext.byStaff = 'oui';
  const loose = new Scheduler();
  restoreNight(snapshot, { scheduler: loose, access: new TableAccess(), settings: {} });
  assert.equal(loose.reservedNext?.byStaff, undefined, 'valeur non booléenne ignorée');
});

test('« Recalculer » après une « Priorité » et une nouvelle table : le bar sait qu’elle est abandonnée', () => {
  const { Scheduler } = require('../scheduler');
  const s = new Scheduler();
  const people = ['Alice', 'Bruno', 'Chloé'].map((name, i) => {
    const p = s.join({ tableId: String(i + 1), name, headcount: 1 });
    s.chooseSong(p, { songId: 900 + i, title: `Titre ${name}` });
    return p;
  });
  s.staffMove(people[2].id, 0);
  // Une nouvelle table ne touche ni à la priorité ni à l'ordre fixé par le
  // bar (retours du 23 octobre) ; seul l'ordre figé des autres est recalculé.
  s.chooseSong(s.join({ tableId: '4', name: 'Dan', headcount: 1 }), { songId: 950, title: 'Titre Dan' });
  s.presenceView();
  assert.equal(s.manualOrderActive, true);
  assert.deepEqual(s.manualOrder, [people[2].id]);
  assert.notEqual(s.planStatus().plan, 'manual');
  assert.equal(s.reservedNext?.byStaff, true);
  s.forceReplan();
  assert.equal(s.reservedNext, null);
  assert.equal(s.manualOrderActive, false);
  assert.match(s.log.at(-1).msg, /déplacements manuels sont abandonnés/);
});

// Regression: relecture PR #11 — l'invitée d'un duo retiré pour la fermeture
// lisait que le titre restait « dans sa liste » : il revient chez l'auteur.
test('fermeture : duo retiré de KaraFun, l’avis de l’invitée nomme l’auteur du titre', () => {
  const f = harness();
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const bruno = f.sched.join({ tableId: '2', name: 'Bruno', headcount: 1 });
  const duo = f.sched.inviteDuet(alice, bruno.id, { songId: 900, title: 'Duo T' });
  f.sched.answerDuet(bruno, true, duo.entryId);
  const kf = [];
  const sel = loadedNext(f, kf);
  assert.deepEqual([...sel.ids], [alice.id, bruno.id]);
  f.settings.closingAt = Date.now() - 60000;
  f.sync();
  assert.equal(f.tracked.find(item => item.queueId === 5).pulled?.reason, 'closing');
  const notice = p => (p.inbox || []).filter(n => n.kind === 'closingPulled').map(n => ({ ...n.params }));
  // KaraFun peut refuser le retrait (« Rotation des chanteurs », file non
  // administrateur) : « il est retiré de KaraFun » attend que ce soit vrai.
  f.sync();
  assert.deepEqual([notice(alice), notice(bruno)], [[], []], 'rien d’annoncé tant que KaraFun garde le titre');
  f.setBridge(fakeBridge(kf, []));
  f.sync();
  f.sync();
  assert.deepEqual(notice(alice), [{ title: 'Duo T' }]);
  assert.deepEqual(notice(bruno), [{ title: 'Duo T', name: 'Alice' }]);
});

// Regression: retours de la soirée du 4 octobre — après trois relances en
// échec (appareil fermé ou identifiant périmé), plus rien ne repartait avant
// le silence suivant ; et la pause d'avant-titre sautait si une lecture
// d'état Spotify était en cours.
function closedDeviceSpotify(f, now) {
  const state = { devices: [], active: null, playing: false, plays: [], resumes: 0, devicesCalls: 0 };
  const empty = { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
  const notFound = () => json({ error: { status: 404, message: 'Device not found', reason: 'NO_ACTIVE_DEVICE' } }, 404);
  f.spotify.fetchImpl = async (url, request = {}) => {
    if (url.endsWith('/api/token')) return json({ access_token: 't', expires_in: 3600 });
    const method = request.method || 'GET';
    if (url.endsWith('/me/player/devices')) { state.devicesCalls++; return json({ devices: state.devices.map(d => ({ ...d, is_active: d.id === state.active })) }); }
    if (url.endsWith('/me/player') && method === 'GET') {
      const device = state.devices.find(d => d.id === state.active);
      return device ? json({ is_playing: state.playing, device }) : empty;
    }
    if (url.includes('/me/player/play')) {
      state.resumes++;
      const id = new URL(url).searchParams.get('device_id') || state.active;
      if (!state.devices.some(d => d.id === id)) return notFound();
      state.active = id; state.playing = true; state.plays.push(now());
      return empty;
    }
    if (url.includes('/me/player/pause')) { state.playing = false; return empty; }
    throw new Error(`inattendu : ${url} ${method}`);
  };
  f.spotify.config = { ...f.spotify.config, clientId: '0123456789abcdef0123456789abcdef', refreshToken: 'r',
    deviceId: 'pc-OLD', deviceName: 'PC du bar', deviceType: 'Computer', autoResume: true, autoPause: true, resumeDelaySec: 0, pauseLeadSec: 0 };
  return state;
}

test('Spotify rétabli : la relance abandonnée après trois essais repart seule, avec l’appareil repris', async () => {
  const logs = [];
  const f = harness({ logs });
  let now = Date.now();
  f.spotifyAutomation.now = () => now;
  f.spotify.now = () => now;
  const state = closedDeviceSpotify(f, () => now);
  f.setBridge(fakeBridge([], []));
  for (let i = 0; i < 3; i++) { await f.spotifyTick(); now += 30000; }
  assert.equal(state.resumes, 3, 'trois essais');
  assert.equal(f.spotifyAutomation.done, true, 'abandon pour ce silence');
  assert.equal(f.staffState().spotify.health.state, 'no-device', 'le bar voit qu’aucun appareil ne répond');
  assert.match(f.spotify.lastError, /Aucun appareil Spotify actif/);
  await f.spotifyTick();
  assert.equal(state.resumes, 3, 'plus de relance : seulement la vérification');
  // Le gérant rouvre Spotify sur le PC : nouvel identifiant, même nom.
  state.devices = [{ id: 'pc-NEW', name: 'PC du bar', type: 'Computer' }];
  now += 60000;
  await f.spotifyTick();
  assert.equal(f.spotify.config.deviceId, 'pc-NEW', 'appareil repris et enregistré');
  assert.equal(f.staffState().spotify.health.state, 'ready');
  assert.equal(f.spotify.lastError, null, 'l’erreur ancienne disparaît');
  assert.ok(logs.some(line => /Appareil Spotify retrouvé : PC du bar/.test(line)), logs.join('\n'));
  assert.ok(logs.some(line => /Spotify rétabli : la relance automatique reprend\./.test(line)), logs.join('\n'));
  now += 3000;
  await f.spotifyTick();
  assert.equal(state.plays.length, 1, 'la musique repart sans toucher au bar');
  assert.equal(state.active, 'pc-NEW');
  assert.equal(f.spotifyAutomation.done, true);
  // Une vérification « prête » de plus ne relance rien (pas de relances répétées).
  state.playing = false;
  now += 60000;
  await f.spotifyTick();
  now += 3000;
  await f.spotifyTick();
  assert.equal(state.plays.length, 1, 'une seule action par silence');
});

test('Spotify rétabli après une pause du bar : la musique coupée par le bar reste coupée', async () => {
  const f = harness();
  let now = Date.now();
  f.spotifyAutomation.now = () => now;
  f.spotify.now = () => now;
  const state = closedDeviceSpotify(f, () => now);
  f.setBridge(fakeBridge([], []));
  await f.spotifyTick();
  assert.equal(state.resumes, 1, 'première relance en échec');
  await f.handlers['POST /api/staff/spotify'](null, null, { action: 'pause' });
  state.devices = [{ id: 'pc-OLD', name: 'PC du bar', type: 'Computer' }];
  const checked = await f.handlers['POST /api/staff/spotify'](null, null, { action: 'refresh' });
  assert.equal(checked.health.state, 'ready');
  for (let i = 0; i < 3; i++) { now += 30000; await f.spotifyTick(); }
  assert.deepEqual(state.plays, [], 'choix du bar respecté');
});

test('lancement : la pause d’avant-titre attend une vérification Spotify en cours au lieu de sauter', async () => {
  const f = harness();
  const { calls, state } = fakeSpotify(f, { playing: true, pauseLeadSec: 0 });
  const base = f.spotify.fetchImpl;
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  f.spotify.fetchImpl = async (url, request) => {
    if (url.endsWith('/me/player/devices')) await slow;
    return base(url, request);
  };
  const kf = [];
  singers(f, ['Alice']);
  loadedNext(f, kf);
  const tick = f.spotifyTick();
  await wait(10);
  assert.equal(state.checks, 0, 'vérification en route');
  const starting = f.playKaraFun();
  await wait(10);
  assert.deepEqual(kf, [], 'KaraFun attend la pause');
  await f.spotifyTick();
  assert.equal(state.checks, 0, 'pas de second passage de l’automate pendant ce temps');
  release();
  await tick;
  assert.equal(await starting, true);
  const pause = calls.find(c => c[0] === 'spotify-pause');
  const play = kf.find(c => c[0] === 'karafun-play');
  assert.ok(pause && play, 'Spotify coupé avant le titre');
  assert.ok(pause[1] <= play[1]);
  assert.equal(state.playing, false);
  assert.equal(state.checks, 1);
});

// Regression: deuxième relecture finale R5 — PUT /me/player/play refusé alors
// que la liste des appareils et le lecteur répondent. Un refus (403) ne
// touche pas l'état de santé : rien n'est « rétabli ». Une panne 5xx du seul
// appel de relance mettait la santé en erreur ; la vérification suivante la
// voyait « prête » et relançait trois essais de plus, avec un faux
// « Spotify rétabli », toutes les quelques minutes. Une relance abandonnée
// ne repart qu'une fois par 10 minutes au plus, et jamais quand c'est l'appel
// de relance lui-même qui échoue en 5xx.
function failingPlaySpotify(f, now, failure) {
  const state = { playing: false, plays: 0, transfers: 0 };
  const empty = { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
  f.spotify.fetchImpl = async (url, request = {}) => {
    if (url.endsWith('/api/token')) return json({ access_token: 't', expires_in: 3600 });
    if (url.endsWith('/me/player/devices')) return json({ devices: [{ id: 'pc', name: 'PC du bar', type: 'Computer', is_active: true }] });
    if (url.endsWith('/me/player') && (request.method || 'GET') === 'GET') return json({ is_playing: state.playing, device: { id: 'pc', name: 'PC du bar' } });
    if (url.endsWith('/me/player')) { state.transfers++; return empty; }
    if (url.includes('/me/player/play')) {
      state.plays++;
      const answer = failure();
      if (answer === 'network') throw new TypeError('fetch failed');
      if (answer) return json({ error: { status: answer, message: 'refus' } }, answer);
      state.playing = true;
      return empty;
    }
    throw new Error(`inattendu : ${url} ${request.method || ''}`);
  };
  f.spotify.config = { ...f.spotify.config, clientId: '0123456789abcdef0123456789abcdef', refreshToken: 'r',
    deviceId: 'pc', deviceName: 'PC du bar', deviceType: 'Computer', autoResume: true, autoPause: true, resumeDelaySec: 0, pauseLeadSec: 0 };
  return state;
}
// Silence de file vide pendant `minutes`, un passage de l'automate toutes les 30 s.
async function silence(f, clock, minutes) {
  for (let i = 0; i < minutes * 2; i++) { await f.spotifyTick(); clock.now += 30000; }
}

for (const status of [403, 503]) {
  test(`Spotify : relance refusée (${status}) avec des appareils en bonne santé, pas de relance en boucle ni de faux « rétabli »`, async () => {
    const logs = [];
    const f = harness({ logs });
    const clock = { now: Date.now() };
    f.spotifyAutomation.now = () => clock.now;
    f.spotify.now = () => clock.now;
    const state = failingPlaySpotify(f, clock, () => status);
    f.setBridge(fakeBridge([], []));
    const checked = await f.handlers['POST /api/staff/spotify'](null, null, { action: 'refresh' });
    assert.equal(checked.health.state, 'ready', 'appareils en bonne santé');
    await silence(f, clock, 30);
    assert.equal(state.plays, 3, 'trois essais pour ce silence, puis plus rien');
    assert.equal(state.transfers, 0, 'pas de transfert : seul le 404 en demande un');
    assert.equal(f.spotifyAutomation.done, true, 'abandon gardé');
    assert.equal(logs.some(line => /Spotify rétabli/.test(line)), false, logs.join('\n'));
  });
}

test('Spotify : relance coupée par le réseau, appareils en bonne santé : repart au plus une fois par 10 minutes', async () => {
  const logs = [];
  const f = harness({ logs });
  const clock = { now: Date.now() };
  f.spotifyAutomation.now = () => clock.now;
  f.spotify.now = () => clock.now;
  const state = failingPlaySpotify(f, clock, () => 'network');
  f.setBridge(fakeBridge([], []));
  await silence(f, clock, 30);
  const recovered = logs.filter(line => /Spotify rétabli/.test(line)).length;
  assert.ok(recovered >= 1 && recovered <= 3, `au plus une reprise par 10 minutes (${recovered})`);
  assert.equal(state.plays, 3 * (recovered + 1), 'trois essais par reprise');
});

// Regression: vérification de la deuxième relecture R5 — Spotify entier en
// panne (lecteur, appareils et relance en 503) au début d'un silence : la
// lecture du lecteur (GET) échouait dans resume() et l'échec était pris pour
// celui de l'appel de relance ; la vérification « prête » d'après la panne ne
// reprenait rien et la musique restait coupée. Et la limite d'une reprise par
// 10 minutes valait pour toute la soirée : un appareil perdu de nouveau au
// silence suivant, moins de 10 minutes après, n'était plus jamais repris.
function outageSpotify(f, mode) {
  const state = { playing: false, plays: 0 };
  const empty = { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
  const noDevice = () => json({ error: { status: 404, message: 'no device' } }, 404);
  f.spotify.fetchImpl = async (url, request = {}) => {
    if (url.endsWith('/api/token')) return json({ access_token: 't', expires_in: 3600 });
    const now = mode(url);
    if (typeof now === 'number') return json({ error: { status: now, message: 'panne' } }, now);
    const lost = now === 'nodevice';
    if (url.endsWith('/me/player/devices')) return json({ devices: lost ? [] : [{ id: 'pc', name: 'PC du bar', type: 'Computer', is_active: true }] });
    if (url.endsWith('/me/player') && (request.method || 'GET') === 'GET') return json({ is_playing: state.playing, device: lost ? null : { id: 'pc', name: 'PC du bar' } });
    if (url.endsWith('/me/player')) { if (lost) return noDevice(); state.playing = true; return empty; }
    if (url.includes('/me/player/play')) { state.plays++; if (lost) return noDevice(); state.playing = true; return empty; }
    if (url.includes('/me/player/pause')) { state.playing = false; return empty; }
    throw new Error(`inattendu : ${url}`);
  };
  f.spotify.config = { ...f.spotify.config, clientId: '0123456789abcdef0123456789abcdef', refreshToken: 'r',
    deviceId: 'pc', deviceName: 'PC du bar', deviceType: 'Computer', autoResume: true, autoPause: true, resumeDelaySec: 0, pauseLeadSec: 0 };
  return state;
}
async function ticks(f, clock, seconds) { for (let t = 0; t < seconds; t += 3) { await f.spotifyTick(); clock.now += 3000; } }

test('Spotify : panne de toute l’API (lecteur compris) au début d’un silence, la relance reprend quand Spotify revient', async () => {
  const logs = [];
  const f = harness({ logs });
  const clock = { now: Date.now() };
  f.spotifyAutomation.now = () => clock.now;
  f.spotify.now = () => clock.now;
  let outage = true;
  const state = outageSpotify(f, () => outage ? 503 : null);
  f.setBridge(fakeBridge([], []));
  await ticks(f, clock, 150);
  assert.equal(state.plays, 0, 'pendant la panne, le lecteur ne répond pas : aucune relance envoyée');
  assert.equal(f.spotifyAutomation.done, true, 'trois essais en échec');
  outage = false;
  await ticks(f, clock, 15 * 60);
  assert.equal(state.playing, true, 'Spotify revenu : la relance abandonnée repart');
  assert.equal(logs.filter(line => /Spotify rétabli/.test(line)).length, 1, logs.join('\n'));
  assert.ok(logs.some(line => /Spotify relancé : la file est vide/.test(line)));
});

test('Spotify : appareil perdu à deux silences de suite à moins de 10 minutes, chaque relance reprend', async () => {
  const logs = [];
  const f = harness({ logs });
  const clock = { now: Date.now() };
  f.spotifyAutomation.now = () => clock.now;
  f.spotify.now = () => clock.now;
  let mode = 'nodevice';
  const state = outageSpotify(f, () => mode);
  f.setBridge(fakeBridge([], []));
  await ticks(f, clock, 120);
  mode = null; // le bar rouvre Spotify
  await ticks(f, clock, 120);
  assert.equal(state.playing, true, 'première reprise');
  // Un titre chanté (nouvelle période), puis un nouveau silence, appareil de nouveau perdu.
  f.setBridge(fakeBridge([], [], 'q1'));
  await ticks(f, clock, 60);
  state.playing = false;
  mode = 'nodevice';
  f.setBridge(fakeBridge([], []));
  await ticks(f, clock, 120);
  mode = null;
  await ticks(f, clock, 2 * 60);
  assert.equal(state.playing, true, 'seconde reprise, dans un autre silence');
  assert.equal(logs.filter(line => /Spotify rétabli/.test(line)).length, 2, logs.join('\n'));
});

// Regression: troisième relecture finale R1 — l'appel de relance échoue en 5xx
// (appareil qui ne répond plus), puis la vérification voit Spotify sans
// appareil ou toute l'API en panne, puis Spotify revient. Seule la panne
// « error » marquait l'échec comme non propre à l'appel de relance : après
// « aucun appareil », la vérification « prête » ne reprenait rien et la
// musique restait coupée tout le silence.
for (const between of ['nodevice', 503]) {
  test(`Spotify : relance en 503, puis ${between === 'nodevice' ? 'plus d’appareil' : 'toute l’API en panne'}, puis retour : la musique repart, un seul « rétabli »`, async () => {
    const logs = [];
    const f = harness({ logs });
    const clock = { now: Date.now() };
    f.spotifyAutomation.now = () => clock.now;
    f.spotify.now = () => clock.now;
    let phase = 'play';
    let refused = 0;
    const state = outageSpotify(f, url => phase !== 'play' ? phase : url.includes('/me/player/play') ? (refused++, 503) : null);
    f.setBridge(fakeBridge([], []));
    await ticks(f, clock, 150);
    assert.equal(refused, 3, 'trois essais refusés en 503');
    assert.equal(f.spotifyAutomation.done, true);
    phase = between;
    await ticks(f, clock, 150);
    assert.equal(f.staffState().spotify.health.state, between === 'nodevice' ? 'no-device' : 'error');
    phase = null;
    await ticks(f, clock, 150);
    assert.equal(state.playing, true, 'Spotify revenu : la relance abandonnée repart');
    assert.equal(logs.filter(line => /Spotify rétabli/.test(line)).length, 1, logs.join('\n'));
  });
}

// Regression: troisième relecture finale R2 — la règle « pas de reprise après
// un 5xx de l'appel » visait aussi la pause : un 502 sur la pause laissait
// Spotify jouer par-dessus le chanteur toute la chanson. Elle ne vaut que
// pour la relance ; une pause en échec reprend quand Spotify répond de nouveau.
test('Spotify : pause refusée en 502 pendant un titre, puis Spotify sain : la pause reprend', async () => {
  const logs = [];
  const f = harness({ logs });
  const clock = { now: Date.now() };
  f.spotifyAutomation.now = () => clock.now;
  f.spotify.now = () => clock.now;
  // Les trois essais de la pause échouent en 502, puis Spotify répond de nouveau.
  let pauses = 0;
  const state = outageSpotify(f, url => url.includes('/me/player/pause') && ++pauses <= 3 ? 502 : null);
  state.playing = true;
  f.setBridge(fakeBridge([], [], 'q1'));
  assert.equal(f.karaokeOutlook(), 'singing');
  for (let i = 0; i < 100 && pauses < 3; i++) { await f.spotifyTick(); clock.now += 3000; }
  assert.equal(pauses, 3);
  assert.equal(f.spotifyAutomation.done, true, 'trois essais de pause en échec');
  assert.equal(state.playing, true, 'Spotify joue toujours');
  await ticks(f, clock, 150);
  assert.equal(state.playing, false, 'pause reprise quand Spotify répond de nouveau');
  assert.equal(logs.filter(line => /Spotify rétabli/.test(line)).length, 1, logs.join('\n'));
  // Relecture finale, quatrième passe (K3) : le journal disait « la relance
  // automatique reprend » pour une pause reprise.
  assert.ok(logs.some(line => /Spotify rétabli : la pause automatique reprend\./.test(line)), logs.join('\n'));
});

test('Spotify : pause toujours refusée en 502 pendant un titre : reprise au plus une fois par 10 minutes', async () => {
  const logs = [];
  const f = harness({ logs });
  const clock = { now: Date.now() };
  f.spotifyAutomation.now = () => clock.now;
  f.spotify.now = () => clock.now;
  let pauses = 0;
  const state = outageSpotify(f, url => url.includes('/me/player/pause') ? (pauses++, 502) : null);
  state.playing = true;
  f.setBridge(fakeBridge([], [], 'q1'));
  await ticks(f, clock, 25 * 60);
  const recovered = logs.filter(line => /Spotify rétabli/.test(line)).length;
  assert.ok(recovered >= 1 && recovered <= 3, `au plus une reprise par 10 minutes (${recovered})`);
  assert.equal(pauses, 3 * (recovered + 1), 'trois essais par reprise');
});

// Soirée du 10 octobre : à 02:51, fin d'un titre (228 s, durée connue).
// « Début + passage moyen » laissait encore 1 min 30 de chanson : « Hello »
// de Bea, déjà chargé, était retiré pour la fermeture (Bea prévenue), puis
// renvoyé une seconde plus tard. La durée connue du titre en cours compte.
test('fermeture : à la fin d’un titre de durée connue, le titre suivant n’est pas retiré à tort', () => {
  const f = harness();
  const kf = [];
  f.sched.opts.defaultSlotSec = 300;
  singers(f, ['Ana', 'Bea']);
  const onStage = f.sched.select(); f.sched.commit(onStage);
  onStage.song.duration = 228;
  const next = f.sched.select(); f.sched.commit(next);
  f.setBridge(fakeBridge(kf, [{ queueId: 5, songId: onStage.song.songId, singer: onStage.label },
    { queueId: 6, songId: next.song.songId, singer: next.label }], 5));
  f.tracked.push({ queueId: 5, sel: onStage, startedAt: Date.now() - 225000, addedAt: Date.now() - 300000 });
  f.tracked.push({ queueId: 6, sel: next, startedAt: null, addedAt: Date.now() });
  // Fermeture dans 3 min 30 : la moitié du titre de Bea tient encore.
  f.settings.closingAt = Date.now() + 210000;
  f.sync();
  assert.ok(!kf.some(call => call[0] === 'remove'), 'le titre de Bea reste chargé');
  assert.equal(f.tracked.find(item => item.queueId === 6).pulled ?? null, null);
  assert.equal(f.sched.inboxOf(f.sched.people.get(next.ids[0])).length, 0, 'Bea n’est pas prévenue d’un retrait');
  // Fermeture dans 2 min : il ne tiendrait plus, il est retiré.
  f.settings.closingAt = Date.now() + 120000;
  f.sync();
  assert.ok(kf.some(call => call[0] === 'remove' && call[1] === 6));
});

// Relecture du 11 octobre : la durée du catalogue de KaraFun décide de la fin
// du titre en cours, au tempo réglé, plutôt que le passage moyen.
const closingTimeOf = view => view.closing.at;
function closingCase(f, { catalogSec, tempo = null, closingInSec }) {
  const kf = [];
  f.sched.opts.defaultSlotSec = 300;
  // Écart entre deux titres du bar (la démo enchaîne sans écart).
  f.sched.opts.defaultSongGapSec = 10;
  singers(f, ['Ana', 'Bea']);
  const onStage = f.sched.select(); f.sched.commit(onStage);
  const next = f.sched.select(); f.sched.commit(next);
  f.catalogDurations.set(Number(onStage.song.songId), catalogSec);
  const bridge = fakeBridge(kf, [{ queueId: 5, songId: onStage.song.songId, singer: onStage.label },
    { queueId: 6, songId: next.song.songId, singer: next.label }], 5);
  if (tempo != null) bridge.status.tempo = tempo;
  f.setBridge(bridge);
  f.tracked.push({ queueId: 5, sel: onStage, startedAt: Date.now() - 60000, addedAt: Date.now() - 120000 });
  f.tracked.push({ queueId: 6, sel: next, startedAt: null, addedAt: Date.now() });
  f.settings.closingAt = Date.now() + closingInSec * 1000;
  f.sync();
  return { kf, view: f.staffState() };
}

test('fermeture : une durée du catalogue plus longue que le passage moyen fait retirer le titre suivant', () => {
  const { kf, view } = closingCase(harness(), { catalogSec: 600, closingInSec: 400 });
  assert.ok(kf.some(call => call[0] === 'remove' && call[1] === 6));
  assert.equal(view.closing.fitCount, 0, 'le repère du bar dit la même chose');
  const row = view.queue.find(item => String(item.queueId) === '6');
  assert.equal(row?.afterClosing, true, 'ligne marquée après la fermeture');
  assert.ok(row.eta + 150000 > closingTimeOf(view), 'son heure affichée est cohérente avec ce repère');
});

// Relecture du 12 octobre : titre en cours au-delà de sa durée du catalogue
// (30 s, sur scène depuis 60 s) : la scène se libère au plus tôt maintenant,
// jamais dans le passé, plus l'écart entre deux titres (10 s) : la moitié du
// titre suivant finirait dans 160 s (130 s si la scène s'était libérée il y a
// 30 s).
test('fermeture : titre en cours qui dépasse sa durée du catalogue, la scène se libère au plus tôt maintenant', () => {
  for (const [closingInSec, removed] of [[155, true], [200, false]]) {
    const { kf } = closingCase(harness(), { catalogSec: 30, closingInSec });
    assert.equal(kf.some(call => call[0] === 'remove' && call[1] === 6), removed, `fermeture dans ${closingInSec} s`);
  }
});

test('fermeture : tempo +50 % raccourcit la fin du titre en cours', () => {
  const { kf } = closingCase(harness(), { catalogSec: 600, tempo: 50, closingInSec: 600 });
  assert.ok(!kf.some(call => call[0] === 'remove'));
});

// Relecture du 11 octobre : au changement de titre, la décision de garder un
// titre retiré pour la fermeture est prise avant le relevé de l'horloge de
// scène, puis celle de le retirer après : elles doivent coïncider.
for (const tempo of [0, -20]) {
  test(`fermeture, titre tout juste sur scène (tempo ${tempo}) : même décision avant et après le relevé de l’horloge`, () => {
    const f = harness();
    const kf = [];
    f.sched.opts.defaultSlotSec = 300;
    singers(f, ['Ana', 'Bea']);
    const onStage = f.sched.select(); f.sched.commit(onStage);
    const next = f.sched.select(); f.sched.commit(next);
    f.catalogDurations.set(Number(onStage.song.songId), 200);
    const bridge = fakeBridge(kf, [{ queueId: 5, songId: onStage.song.songId, singer: onStage.label },
      { queueId: 6, songId: next.song.songId, singer: next.label }], 5);
    bridge.status.tempo = tempo;
    f.setBridge(bridge);
    f.tracked.push({ queueId: 5, sel: onStage, startedAt: null, addedAt: Date.now() - 120000 });
    const pulled = { queueId: 6, sel: next, startedAt: null, addedAt: Date.now(),
      pulled: { reason: 'closing', at: Date.now() - 1000 }, removeRequestedAt: Date.now() - 1000 };
    f.tracked.push(pulled);
    f.settings.closingAt = Date.now() + 400000;
    const owner = f.sched.people.get(next.ids[0]);
    const notices = f.sched.inboxOf(owner).length;
    f.sync();
    if (tempo === 0) assert.ok(pulled.unpulled && !pulled.pulled, 'durée du catalogue : le titre tient');
    else {
      assert.deepEqual(kf.filter(call => call[0] === 'remove'), [], 'pas de second retrait');
      assert.equal(f.sched.inboxOf(owner).length, notices, 'pas de second message');
    }
  });
}

// Relecture du 11 octobre : la durée vient du téléphone qui a choisi le titre
// (non vérifiée). Une durée gonflée ne doit pas faire retirer le titre d'un autre.
test('fermeture : une durée de titre envoyée par un téléphone ne fait pas retirer le titre suivant', () => {
  const f = harness();
  const kf = [];
  f.sched.opts.defaultSlotSec = 300;
  singers(f, ['Ana', 'Bea']);
  const onStage = f.sched.select(); f.sched.commit(onStage);
  onStage.song.duration = 1200;
  const next = f.sched.select(); f.sched.commit(next);
  f.setBridge(fakeBridge(kf, [{ queueId: 5, songId: onStage.song.songId, singer: onStage.label },
    { queueId: 6, songId: next.song.songId, singer: next.label }], 5));
  f.tracked.push({ queueId: 5, sel: onStage, startedAt: Date.now() - 60000, addedAt: Date.now() - 120000 });
  f.tracked.push({ queueId: 6, sel: next, startedAt: null, addedAt: Date.now() });
  // Passage moyen : la scène se libère dans 4 min, la moitié du titre de Bea tient.
  f.settings.closingAt = Date.now() + 400000;
  f.sync();
  assert.ok(!kf.some(call => call[0] === 'remove'), 'le titre de Bea reste chargé');
});
