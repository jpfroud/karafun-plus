'use strict';
// Spotify pendant l'attente de la Battle (demande du gérant du 26 octobre
// 2026) : « La battle arrive dans KaraFun dès que la chanson qui précède la
// battle se termine. Et dès qu'on lance la battle manuellement depuis
// l'interface de l'application, il faut couper Spotify. Et le relancer de
// nouveau en attendant qu'on relance le prochain titre de manière manuelle
// aussi. » Ces reprises ne suspendent pas la lecture automatique et
// respectent un choix du bar. Serveur chargé en mémoire (--demo), faux
// KaraFun (file et état de lecture) et faux Spotify : aucun réseau.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { SpotifyAutomation } = require('../spotify');
const { BATTLE_MOD } = require('../karafun');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));

// Promesses en cours menées à leur terme : rien n'attend une vraie horloge
// quand le serveur a la sienne (serverClock).
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
}

// Horloge du serveur réglée par le test (Date.now et setTimeout du bac à
// sable) : un délai se franchit sans l'attendre (advance), et rien ne part
// avant son heure, quelle que soit la charge de la machine.
function serverClock() {
  let now = Date.now();
  const timers = [];
  return {
    now: () => now,
    setTimeout(fn, ms = 0, ...args) {
      const timer = { fn, args, at: now + Math.max(0, Number(ms) || 0), unref: () => timer, ref: () => timer };
      timers.push(timer);
      return timer;
    },
    async advance(ms) {
      const until = now + ms;
      for (let due; (due = timers.filter(timer => timer.at <= until).sort((a, b) => a.at - b.at)[0]);) {
        timers.splice(timers.indexOf(due), 1);
        now = due.at;
        due.fn(...due.args);
        await settle();
      }
      now = until;
      await settle();
    },
  };
}

// Même harnais que spotify-fermeture.test.js, avec le vote Battle exposé.
function harness({ logs = null, clock = null } = {}) {
  const entry = source.lastIndexOf('main().catch(');
  assert.ok(entry > 0, 'point d’entrée du serveur introuvable');
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, renameSync() {},
    readdirSync() { return []; }, unlinkSync() {} };
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [...process.argv, '--demo'];
  const context = vm.createContext({ require: name => name === 'fs' ? quietFs : fromServer(name),
    __dirname: root, process: fixtureProcess, Buffer,
    console: logs ? { ...console, log: (...parts) => logs.push(parts.join(' ')) } : console, URL,
    setTimeout: clock ? clock.setTimeout : setTimeout, setImmediate, AbortSignal });
  if (clock) {
    context.clockNow = clock.now;
    vm.runInContext('Date.now = () => clockNow();', context);
  }
  vm.runInContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, tracked, settings, handlers, spotify, spotifyAutomation, spotifyTick, sync,
      karaokeOutlook, battleVote, publicState, journalOutlook, analyze, setBridge: b => { bridge = b; }, setPending: p => { pending = p; } };
  `, context, { filename: 'server.js' });
  context.fixture.settings.auto = false;
  context.fixture.settings.autoPlay = true;
  return context.fixture;
}

const json = (body, status = 200) => ({ ok: status < 300, status, headers: { get: () => null },
  json: async () => body, text: async () => JSON.stringify(body) });

// Faux Spotify : relance (« spotify-play ») et pause (« spotify-pause »)
// notées dans `order`, avec les commandes du faux KaraFun.
function fakeSpotify(f, order, options = {}) {
  const state = { playing: false };
  f.spotify.fetchImpl = async (url, request = {}) => {
    if (url.endsWith('/api/token')) return json({ access_token: 't', expires_in: 3600 });
    if (url.endsWith('/me/player')) return json({ is_playing: state.playing, device: { id: 'pc', name: 'PC' } });
    if (url.endsWith('/me/player/devices')) return json({ devices: [{ id: 'pc', name: 'PC', is_active: true }] });
    if (url.includes('/me/player/play')) { order.push('spotify-play'); state.playing = true; return { ok: true, status: 204, text: async () => '' }; }
    if (url.includes('/me/player/pause')) { order.push('spotify-pause'); state.playing = false; return { ok: true, status: 204, text: async () => '' }; }
    throw new Error(`inattendu : ${url} ${request.method || ''}`);
  };
  f.spotify.config = { ...f.spotify.config, clientId: '0123456789abcdef0123456789abcdef', refreshToken: 'r',
    autoResume: true, autoPause: true, resumeDelaySec: 3, pauseLeadSec: 0, ...options };
  return state;
}

// Faux KaraFun : sa file, et le titre en lecture (queueId) ou rien.
function fakeBridge(order, queue, playing = null) {
  return { ready: true, connected: true, queue, events: [], permissions: {}, protocol: 'kcs', raw: {},
    snapshot: () => ({ ready: true, connected: true, queue, events: [] }),
    status: playing == null ? { state: 'idle' } : { state: 'playing', songPlaying: { queueId: playing } },
    battleModForSong: () => BATTLE_MOD, addBattle: () => order.push('karafun-add-battle'),
    add: songId => order.push(`karafun-add-${songId}`), remove: id => order.push(`karafun-remove-${id}`),
    next: () => order.push('karafun-next'), play: () => order.push('karafun-play') };
}
const BATTLE_SONG = { songId: 900, title: 'Tube collectif', artist: 'Groupe' };
const battleItem = (queueId = 50) => ({ queueId, ...BATTLE_SONG, singer: '', options: { mod: BATTLE_MOD } });
const plainItem = (queueId, songId = 700) => ({ queueId, songId, title: `Titre ${songId}`, singer: 'KaraFun' });

// Passages de l'automate : un toutes les 3 s, comme au bar (spotifyTick).
async function ticks(f, clock, count) {
  for (let i = 0; i < count; i++) { clock.now += 3000; await f.spotifyTick(); }
}
// `serverTime` : horloge du serveur réglée par le test (serverClock).
function setup({ logs = null, spotify = {}, serverTime = null } = {}) {
  const f = harness({ logs, clock: serverTime });
  const clock = { now: Date.now() };
  f.spotifyAutomation.now = () => clock.now;
  const order = [];
  const player = fakeSpotify(f, order, spotify);
  return { f, clock, order, player };
}
// Titre d'Alice suivi par la file, chargé dans KaraFun derrière la Battle.
function aliceLoaded(f, queueId = 60) {
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(alice, { songId: 801, title: 'Titre Alice' });
  const sel = f.sched.select(); f.sched.commit(sel);
  f.tracked.push({ queueId, sel, startedAt: null, addedAt: Date.now() });
  return { queueId, songId: sel.song.songId, singer: sel.label };
}

// ---------------------------------------------------------------- automate seul
test('automate Spotify : l’attente de la Battle relance comme un silence, une seule fois, et un geste du bar reste respecté', () => {
  let now = 0;
  const automation = new SpotifyAutomation({ now: () => now });
  const config = { autoResume: true, autoPause: true, resumeDelaySec: 3 };
  assert.equal(automation.step('singing', config), 'pause');
  automation.settle(true);
  assert.equal(automation.step('battle', config), null, 'pas avant le délai de relance');
  now += 3000;
  assert.equal(automation.step('battle', config), 'resume', 'Battle prête, rien sur scène : relance après 3 s');
  automation.settle(true);
  now += 600000;
  assert.equal(automation.step('battle', config), null, 'une seule action par attente');
  assert.equal(automation.step('between', config), null, 'jamais entre deux chansons');
  now += 600000;
  assert.equal(automation.step('between', config), null);

  // Geste du bar juste après la fin d'un titre, avant que l'automate ait vu
  // l'attente : il vaut pour l'attente qui commence, pas pour le titre fini.
  assert.equal(automation.step('singing', config), 'pause');
  automation.settle(true);
  automation.handled('battle');
  now += 60000;
  assert.equal(automation.step('battle', config), null, 'Spotify coupé par le bar : pas relancé');
  assert.equal(automation.step('singing', config), 'pause', 'le titre suivant repart de zéro');

  const off = new SpotifyAutomation({ now: () => now });
  const noResume = { ...config, autoResume: false };
  off.step('battle', noResume);
  now += 60000;
  assert.equal(off.step('battle', noResume), null, 'relance automatique coupée : rien');
});

// ---------------------------------------------------------------- serveur
test('Battle suivie par la file : Spotify reprend après le titre d’avant, « Lecture » de la Battle le coupe avant KaraFun, puis reprend après la Battle jusqu’au titre suivant', async () => {
  const logs = [];
  const { f, clock, order, player } = setup({ logs });
  const alice = aliceLoaded(f);
  f.battleVote.staffLaunch({ song: BATTLE_SONG });
  // Le titre d'avant chante ; la Battle est arrivée derrière lui dans KaraFun.
  f.setBridge(fakeBridge(order, [plainItem(40), battleItem(), alice], 40));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued', 'Battle reconnue dans KaraFun');
  assert.equal(f.karaokeOutlook(), 'singing');
  await ticks(f, clock, 3);
  assert.deepEqual(order, [], 'pendant le titre d’avant : rien');

  // ---- Critère 1 : titre fini, Battle en tête → relance après 3 s.
  f.setBridge(fakeBridge(order, [battleItem(), alice]));
  f.sync();
  assert.equal(f.karaokeOutlook(), 'battle');
  await f.spotifyTick();
  assert.deepEqual(order, [], 'pas avant le délai');
  await ticks(f, clock, 1);
  assert.deepEqual(order, ['spotify-play'], 'Spotify reprend pendant l’attente de la Battle');
  assert.equal(f.settings.autoPlay, true, 'lecture automatique gardée');
  assert.equal(f.settings.autoPlayHeld, false);
  assert.ok(!f.sched.log.some(line => /lecture automatique suspendue/i.test(line.msg)), 'pas d’avis de suspension');
  assert.ok(logs.some(line => /Spotify relancé : la Battle attend le bar\./.test(line)), logs.join('\n'));
  await ticks(f, clock, 5);
  assert.deepEqual(order, ['spotify-play'], 'une seule relance');
  assert.ok(!order.includes('karafun-play'), 'la lecture automatique ne lance pas la Battle');

  // ---- Critère 2 : « Lecture » du bar sur la Battle → pause avant bridge.play().
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  assert.deepEqual(order, ['spotify-play', 'spotify-pause', 'karafun-play']);
  assert.equal(player.playing, false);
  // KaraFun met quelques secondes à annoncer la Battle : Spotify ne repart pas.
  await ticks(f, clock, 3);
  assert.deepEqual(order, ['spotify-play', 'spotify-pause', 'karafun-play'], 'aucune relance pendant le lancement');
  f.setBridge(fakeBridge(order, [battleItem(), alice], 50));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing');
  assert.equal(f.karaokeOutlook(), 'singing');
  await ticks(f, clock, 3);
  assert.deepEqual(order, ['spotify-play', 'spotify-pause', 'karafun-play'], 'Spotify déjà coupé : rien de plus');

  // ---- Critère 3 : Battle finie (« after ») → relance ; « Lecture » du titre suivant → pause.
  f.setBridge(fakeBridge(order, [alice]));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'after');
  assert.equal(f.karaokeOutlook(), 'battle', 'le titre suivant attend le bar');
  await ticks(f, clock, 4);
  assert.deepEqual(order.slice(3), ['spotify-play'], 'Spotify reprend après la Battle');
  assert.equal(f.settings.autoPlay, true, 'lecture automatique gardée');
  assert.equal(f.settings.autoPlayHeld, false);
  assert.ok(!order.slice(3).includes('karafun-play'), 'le titre suivant attend toujours le bar');
  // Deux appuis rapprochés : un seul lancement, sans erreur (le second
  // attend le premier).
  const taps = await Promise.all([f.handlers['POST /api/staff/kf'](null, null, { action: 'play' }),
    f.handlers['POST /api/staff/kf'](null, null, { action: 'play' })]);
  assert.deepEqual(taps.map(answer => answer.ok), [true, true]);
  assert.equal(f.battleVote.automation.status, 'resuming');
  const resumed = order.slice(3);
  assert.equal(resumed.filter(step => step === 'karafun-play').length, 1, 'un seul lancement');
  assert.ok(resumed.indexOf('spotify-pause') > 0 && resumed.indexOf('spotify-pause') < resumed.indexOf('karafun-play'),
    `Spotify coupé avant le titre suivant : ${resumed.join(', ')}`);
  assert.equal(resumed.at(-1), 'karafun-play');
  assert.equal(player.playing, false);
  await ticks(f, clock, 3);
  assert.deepEqual(order.slice(3), resumed, 'pas de relance pendant que KaraFun démarre');
  f.setBridge(fakeBridge(order, [alice], alice.queueId));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'released', 'la file reprend');
  assert.equal(f.settings.autoPlay, true);
});

test('Battle ajoutée et lancée dans KaraFun : relance pendant l’attente, pause automatique au lancement, relance après, pause au titre suivant lancé dans KaraFun', async () => {
  const { f, clock, order } = setup();
  f.setBridge(fakeBridge(order, [battleItem(77)]));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued', 'Battle de KaraFun reconnue');
  assert.equal(f.karaokeOutlook(), 'battle');
  await ticks(f, clock, 2);
  assert.deepEqual(order, ['spotify-play']);
  // Lancée depuis KaraFun : la pause d'un titre qui démarre la coupe.
  f.setBridge(fakeBridge(order, [battleItem(77)], 77));
  f.sync();
  await f.spotifyTick();
  assert.deepEqual(order, ['spotify-play', 'spotify-pause']);
  // Finie : Spotify reprend jusqu'au titre suivant.
  f.setBridge(fakeBridge(order, [plainItem(78)]));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'after');
  await ticks(f, clock, 2);
  assert.deepEqual(order, ['spotify-play', 'spotify-pause', 'spotify-play']);
  // Le bar lance le titre suivant dans KaraFun : la file reprend, Spotify se coupe.
  f.setBridge(fakeBridge(order, [plainItem(78)], 78));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'released');
  await f.spotifyTick();
  assert.deepEqual(order, ['spotify-play', 'spotify-pause', 'spotify-play', 'spotify-pause']);
  assert.equal(f.settings.autoPlay, true, 'jamais suspendue par la Battle');
  assert.equal(f.settings.autoPlayHeld, false);
});

test('attente de la Battle : Spotify coupé par le bar juste après le titre d’avant, ou relance automatique coupée, reste coupé', async () => {
  const { f, clock, order } = setup();
  f.setBridge(fakeBridge(order, [plainItem(40), battleItem()], 40));
  f.sync();
  await f.spotifyTick();
  assert.equal(f.spotifyAutomation.phase, 'singing');
  // Titre fini : le bar coupe Spotify avant le passage suivant de l'automate.
  f.setBridge(fakeBridge(order, [battleItem()]));
  f.sync();
  await f.handlers['POST /api/staff/spotify'](null, null, { action: 'pause' });
  await ticks(f, clock, 5);
  assert.deepEqual(order, [], 'choix du bar respecté pendant toute l’attente');

  const other = setup({ spotify: { autoResume: false } });
  other.f.setBridge(fakeBridge(other.order, [battleItem()]));
  other.f.sync();
  await ticks(other.f, other.clock, 5);
  assert.deepEqual(other.order, [], 'relance automatique coupée : rien pendant la Battle');
});

test('« Lecture » de la Battle dès la fin du titre d’avant : Spotify ne repart pas pendant que KaraFun la démarre', async () => {
  const { f, clock, order } = setup();
  f.battleVote.staffLaunch({ song: BATTLE_SONG });
  f.setBridge(fakeBridge(order, [plainItem(40), battleItem()], 40));
  f.sync();
  await f.spotifyTick();
  f.setBridge(fakeBridge(order, [battleItem()]));
  f.sync();
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  assert.deepEqual(order, ['karafun-play'], 'Spotify ne jouait pas : rien à couper');
  // KaraFun n'annonce la Battle qu'au bout de 9 s : toujours rien sur scène.
  await ticks(f, clock, 3);
  assert.deepEqual(order, ['karafun-play'], 'pas de relance par-dessus le lancement');
  f.setBridge(fakeBridge(order, [battleItem()], 50));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing');
});

// Remarque de relecture : si KaraFun retire la Battle de sa file avant
// d'annoncer sa lecture et que rien ne suit, la période passait à « silent » :
// Spotify repartait par-dessus le lancement et la lecture automatique était
// suspendue. Le départ de la Battle (`queued` qui patiente, puis `after` après
// 1,5 s) reste l'attente de la Battle. Horloge du serveur réglée : la borne
// de 1,5 s est vérifiée des deux côtés sans attendre.
test('« Lancer la Battle », rien derrière : KaraFun la retire de sa file avant de l’annoncer, Spotify ne repart pas', async () => {
  const serverTime = serverClock();
  const { f, clock, order } = setup({ serverTime });
  f.battleVote.staffLaunch({ song: BATTLE_SONG });
  f.setBridge(fakeBridge(order, [plainItem(40), battleItem()], 40));
  f.sync();
  await f.spotifyTick();
  f.setBridge(fakeBridge(order, [battleItem()]));
  f.sync();
  await ticks(f, clock, 2);
  assert.deepEqual(order, ['spotify-play'], 'Spotify reprend pendant l’attente');
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  assert.deepEqual(order, ['spotify-play', 'spotify-pause', 'karafun-play']);
  f.setBridge(fakeBridge(order, []));
  f.sync();
  assert.ok(f.battleVote.automation.missingSince, 'la file patiente');
  assert.equal(f.karaokeOutlook(), 'battle', 'toujours l’attente de la Battle');
  await ticks(f, clock, 3);
  // Au bout de 1,5 s sans nouvelle, le suivi conclut « after » : même période.
  await serverTime.advance(1499);
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued', 'encore 1 ms : la file patiente');
  await serverTime.advance(1);
  f.sync();
  assert.equal(f.battleVote.automation.status, 'after');
  assert.equal(f.karaokeOutlook(), 'battle');
  await ticks(f, clock, 3);
  assert.deepEqual(order, ['spotify-play', 'spotify-pause', 'karafun-play'], 'pas de relance par-dessus le lancement');
  assert.equal(f.settings.autoPlayHeld, false, 'lecture automatique pas suspendue');
});

// Remarque de relecture : un second appui sur « Lancer le prochain titre »
// pendant le court silence d'avant-titre trouvait Spotify déjà coupé et
// lançait aussitôt (517 ms au lieu de 2 s). Il attend désormais le premier.
// Horloge du serveur réglée : rien n'est lancé avant la fin du silence.
test('« Lancer le prochain titre » touché deux fois pendant le court silence : un seul lancement, silence gardé', async () => {
  const serverTime = serverClock();
  const { f, clock, order } = setup({ spotify: { pauseLeadSec: 1 }, serverTime });
  f.setBridge(fakeBridge(order, [battleItem(77), plainItem(78)])); f.sync();
  f.setBridge(fakeBridge(order, [battleItem(77), plainItem(78)], 77)); f.sync();
  f.setBridge(fakeBridge(order, [plainItem(78)])); f.sync();
  assert.equal(f.battleVote.automation.status, 'after');
  await ticks(f, clock, 2);
  assert.deepEqual(order, ['spotify-play']);
  const first = f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  await settle();
  assert.deepEqual(order, ['spotify-play', 'spotify-pause'], 'Spotify coupé, le silence commence');
  await serverTime.advance(300);
  const second = f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  await settle();
  await serverTime.advance(699);
  assert.deepEqual(order, ['spotify-play', 'spotify-pause'], 'second appui à 300 ms : rien de lancé pendant le silence');
  await serverTime.advance(1);
  const answers = await Promise.all([first, second]);
  assert.deepEqual(answers.map(answer => answer.ok), [true, true]);
  assert.deepEqual(order, ['spotify-play', 'spotify-pause', 'karafun-play'], 'une pause, un lancement, au bout du silence de 1 s');
  assert.equal(f.battleVote.automation.status, 'resuming');
});

// F2, critère 4 : aucun changement hors Battle. Geste « ⏸/▶ Spotify » du bar
// juste après la fin du dernier titre, avant le passage de l'automate : il
// vaut, comme avant, pour la période que l'automate a vue (le titre fini) ;
// la fin de file relance alors Spotify et suspend la lecture automatique.
test('hors Battle : geste Spotify du bar juste après le dernier titre, comportement d’avant', async () => {
  for (const gesture of ['pause', 'play']) {
    const { f, clock, order, player } = setup();
    if (gesture === 'pause') player.playing = true;
    f.setBridge(fakeBridge(order, [plainItem(40)], 40));
    f.sync();
    await f.spotifyTick();
    f.setBridge(fakeBridge(order, []));
    f.sync();
    assert.equal(f.karaokeOutlook(), 'silent');
    await f.handlers['POST /api/staff/spotify'](null, null, { action: gesture });
    await ticks(f, clock, 3);
    assert.deepEqual(order, gesture === 'pause' ? ['spotify-pause', 'spotify-play'] : ['spotify-play'], gesture);
    assert.equal(player.playing, true, gesture);
    assert.equal(f.settings.autoPlayHeld, true, `${gesture} : fin de file, lecture automatique suspendue`);
  }
});

test('hors Battle : file vide, Spotify reprend et la lecture automatique attend toujours le bar', async () => {
  const { f, clock, order } = setup();
  f.setBridge(fakeBridge(order, []));
  assert.equal(f.karaokeOutlook(), 'silent');
  await ticks(f, clock, 2);
  assert.deepEqual(order, ['spotify-play']);
  assert.equal(f.settings.autoPlayHeld, true, 'comportement de fin de file inchangé');
  // Un titre ordinaire en tête : « between », jamais de relance.
  const next = setup();
  next.f.setBridge(fakeBridge(next.order, [plainItem(41)]));
  assert.equal(next.f.karaokeOutlook(), 'between');
  await ticks(next.f, next.clock, 5);
  assert.deepEqual(next.order, []);
});

// Regression: relecture gstack-review de la branche finale (passe
// contradictoire) — pendant l'alerte « Message de KaraFun illisible » (état
// seul illisible, file lisible), une Battle lancée dans KaraFun quitte sa file
// avant d'être annoncée : la file concluait d'après l'état figé que la Battle
// était finie (« Battle terminée », délai entre deux Battles lancé dès son
// départ). Rien n'est conclu pendant l'alerte ; la première vue lisible juge.
test('Battle lancée pendant l’alerte d’un état illisible : rien de conclu d’après l’état figé', async () => {
  const serverTime = serverClock();
  const { f, order } = setup({ serverTime });
  const bridge = fakeBridge(order, [battleItem(50)]);
  f.setBridge(bridge);
  f.sync();
  assert.equal(f.battleVote.automation?.status, 'queued', 'Battle ajoutée dans KaraFun, suivie');
  bridge.queue.length = 0; // lancée dans KaraFun : sortie de sa file avant d'être annoncée
  bridge.unreadable = 'remote.StatusEvent';
  f.sync();
  await serverTime.advance(5000);
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued', 'rien de conclu pendant l’alerte');
  // Passe 2 de la relecture (machines à états) : sa sortie de la file reste datée, le lien
  // « Rejoindre la Battle » des téléphones reste donc (battleStarting).
  assert.ok(f.battleVote.automation.missingSince, 'sortie de la file datée pendant l’alerte');
  assert.ok(!f.sched.log.some(line => /Battle terminée/.test(line.msg)), 'pas de « Battle terminée »');
  // Fin de l'alerte : l'état lisible montre la Battle sur scène.
  bridge.unreadable = null;
  bridge.status = { state: 'playing', songPlaying: { queueId: 50 } };
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing', 'Battle vue sur scène à la fin de l’alerte');
});

// Regression: relecture gstack-review de la branche finale, passe 2 (passe
// contradictoire, équipe rouge) — pendant l'alerte, « ▶ Lancer le prochain titre » après
// une Battle coupait Spotify, répondait OK et ne lançait rien avant la fin de l'alerte
// (syncBattle attend une vue lisible), puis lançait seul. Refusé avant tout changement :
// le bar lance le titre dans KaraFun.
test('après une Battle, pendant l’alerte d’un message illisible : « Lancer le prochain titre » refusé sans couper Spotify', async () => {
  const { f, order, player } = setup();
  player.playing = true;
  f.battleVote.observeExternalBattle({ queueId: 50, songId: 900, title: 'Tube collectif' });
  f.battleVote.updateAutomation('playing');
  f.battleVote.updateAutomation('after');
  const bridge = fakeBridge(order, [plainItem(41)]);
  f.setBridge(bridge);
  bridge.unreadable = 'remote.StatusEvent';
  await assert.rejects(f.handlers['POST /api/staff/kf'](null, null, { action: 'play' }),
    /Un message de KaraFun est illisible : lance le titre suivant depuis KaraFun/);
  assert.deepEqual(order, [], 'Spotify pas coupé, rien envoyé');
  assert.equal(f.battleVote.automation.status, 'after');
});

// Relecture gstack-review de la branche finale, passe 2 (machines à états, case sans
// essai) : Battle sur scène, finie pendant l'alerte d'une file de KaraFun illisible (file
// figée, état lisible) : rien de conclu avant une vue lisible, puis la fin de l'alerte la
// voit finie.
test('Battle sur scène, finie pendant l’alerte d’une file illisible : rien de conclu avant une vue lisible', async () => {
  const serverTime = serverClock();
  const { f, order } = setup({ serverTime });
  const bridge = fakeBridge(order, [battleItem(50)]);
  f.setBridge(bridge);
  f.sync();
  bridge.queue.length = 0; // lancée : sortie de la file de KaraFun
  bridge.status = { state: 'playing', songPlaying: { queueId: 50 } };
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing', 'Battle sur scène');
  Object.assign(bridge, { unreadable: 'remote.QueueEvent', queueUnreadable: true, status: { state: 'idle' } });
  f.sync();
  await serverTime.advance(5000);
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing', 'rien de conclu pendant l’alerte');
  assert.ok(!f.sched.log.some(line => /Battle terminée/.test(line.msg)), 'pas de « Battle terminée »');
  Object.assign(bridge, { unreadable: null, queueUnreadable: false });
  f.sync();
  assert.equal(f.battleVote.automation.status, 'after', 'fin de l’alerte : Battle finie');
  assert.ok(f.sched.log.some(line => /Battle terminée/.test(line.msg)));
});

// Regression: relecture du cycle 3 — « ▶ Lancer le prochain titre » après une Battle,
// Spotify en lecture : la demande coupe Spotify, puis attend le court silence. Une alerte
// « Message de KaraFun illisible » arrivée pendant ce temps passait inaperçue : la reprise
// était notée (« resuming »), la réponse disait OK sans que rien parte, puis syncBattle
// lançait seul le titre suivant à la fin de l'alerte, alors que le bar le lançait peut-être
// déjà depuis KaraFun. Refusé comme si l'alerte était là dès l'appui, et rien ne demande
// ensuite à KaraFun de jouer. Horloge du serveur réglée : l'alerte tombe dans le silence.
test('après une Battle, alerte d’un message illisible pendant la coupure de Spotify : « Lancer le prochain titre » refusé, rien lancé à la fin de l’alerte', async () => {
  const serverTime = serverClock();
  const { f, clock, order, player } = setup({ spotify: { pauseLeadSec: 1 }, serverTime });
  f.setBridge(fakeBridge(order, [battleItem(77), plainItem(78)])); f.sync();
  f.setBridge(fakeBridge(order, [battleItem(77), plainItem(78)], 77)); f.sync();
  const bridge = fakeBridge(order, [plainItem(78)]);
  f.setBridge(bridge); f.sync();
  assert.equal(f.battleVote.automation.status, 'after');
  await ticks(f, clock, 2);
  assert.deepEqual(order, ['spotify-play'], 'Spotify reprend après la Battle');
  assert.equal(player.playing, true);
  // Réponse gardée dès l'appui (acceptée ou motif du refus) : elle arrive pendant
  // l'avance de l'horloge.
  const answer = f.handlers['POST /api/staff/kf'](null, null, { action: 'play' })
    .then(() => 'acceptée', error => error.message);
  await settle();
  assert.deepEqual(order, ['spotify-play', 'spotify-pause'], 'Spotify coupé, le court silence commence');
  // L'alerte arrive pendant le silence.
  bridge.unreadable = 'remote.StatusEvent';
  await serverTime.advance(1000);
  assert.equal(await answer, 'Un message de KaraFun est illisible : lance le titre suivant depuis KaraFun.', 'demande refusée');
  assert.equal(f.battleVote.automation.status, 'after', 'pas de reprise notée (« resuming »)');
  // Fin de l'alerte : le titre suivant attend toujours le bar.
  bridge.unreadable = null;
  f.sync();
  await ticks(f, clock, 3);
  await serverTime.advance(5000);
  f.sync();
  assert.ok(!order.includes('karafun-play'), `rien demandé à KaraFun : ${order.join(', ')}`);
  assert.equal(f.battleVote.automation.status, 'after', 'le titre suivant attend toujours le bar');
});

// Regression: relecture 2, cycle 1 — « ▶ Lancer le prochain titre » touché deux fois après
// une Battle, Spotify en lecture : le premier appui coupe Spotify puis attend le court
// silence, le second attend le premier. Une alerte « Message de KaraFun illisible » arrivée
// pendant ce silence faisait refuser le premier appui, mais le second répondait OK : le bar
// croyait le titre suivant lancé alors que rien ne partait, ni pendant l'alerte ni à sa fin.
// Les deux appuis sont refusés, que l'alerte arrive après le second ou entre les deux, et
// rien n'est demandé à KaraFun à la fin de l'alerte : le bar lance le titre depuis KaraFun.
// Horloge du serveur réglée : l'alerte tombe dans le silence d'une seconde.
test('après une Battle, deux appuis sur « Lancer le prochain titre » et une alerte d’un message illisible pendant la coupure de Spotify : les deux refusés, rien lancé à la fin de l’alerte', async () => {
  const refused = 'Un message de KaraFun est illisible : lance le titre suivant depuis KaraFun.';
  for (const when of ['après le second appui', 'entre les deux appuis']) {
    const serverTime = serverClock();
    const { f, clock, order, player } = setup({ spotify: { pauseLeadSec: 1 }, serverTime });
    f.setBridge(fakeBridge(order, [battleItem(77), plainItem(78)])); f.sync();
    f.setBridge(fakeBridge(order, [battleItem(77), plainItem(78)], 77)); f.sync();
    const bridge = fakeBridge(order, [plainItem(78)]);
    f.setBridge(bridge); f.sync();
    assert.equal(f.battleVote.automation.status, 'after', when);
    await ticks(f, clock, 2);
    assert.deepEqual(order, ['spotify-play'], `${when} : Spotify reprend après la Battle`);
    assert.equal(player.playing, true, when);
    // Réponses gardées dès l'appui (acceptée ou motif du refus) : elles arrivent pendant
    // l'avance de l'horloge.
    const tap = () => f.handlers['POST /api/staff/kf'](null, null, { action: 'play' })
      .then(() => 'acceptée', error => error.message);
    const first = tap();
    await settle();
    assert.deepEqual(order, ['spotify-play', 'spotify-pause'], `${when} : Spotify coupé, le court silence commence`);
    await serverTime.advance(300);
    if (when === 'entre les deux appuis') bridge.unreadable = 'remote.StatusEvent';
    const second = tap();
    await settle();
    await serverTime.advance(200);
    bridge.unreadable = 'remote.StatusEvent'; // au plus tard à 500 ms : toujours pendant le silence
    await serverTime.advance(500);
    assert.deepEqual(await Promise.all([first, second]), [refused, refused], `${when} : les deux appuis refusés`);
    assert.deepEqual(order, ['spotify-play', 'spotify-pause'], `${when} : une seule coupure de Spotify, rien demandé à KaraFun`);
    assert.equal(f.battleVote.automation.status, 'after', `${when} : pas de reprise notée (« resuming »)`);
    // Fin de l'alerte : le titre suivant attend toujours le bar.
    bridge.unreadable = null;
    f.sync();
    await ticks(f, clock, 3);
    await serverTime.advance(5000);
    f.sync();
    assert.ok(!order.includes('karafun-play'), `${when} : rien demandé à KaraFun : ${order.join(', ')}`);
    assert.equal(f.battleVote.automation.status, 'after', `${when} : le titre suivant attend toujours le bar`);
  }
});

// ---------------------------------------------------------------- titre devant la Battle
// Signalé par le gérant le 30 novembre 2026 : « une battle lancée est ajoutée
// à la file d'attente, après une chanson qui était déjà prévue. Mais elle
// bloque la lecture de cette chanson qui la précède. Le bouton lecture ne
// fait plus rien, obligé de démarrer directement depuis KaraFun. »
test('Battle arrivée dans KaraFun derrière un titre prévu : « Lecture » et la lecture automatique lancent ce titre, jamais une copie sans le mode Battle', async () => {
  const f = harness();
  f.sched.opts.requirePresence = false;
  f.settings.autoPlay = false;
  const order = [];
  const alice = aliceLoaded(f);
  f.battleVote.staffLaunch({ song: BATTLE_SONG });
  // Titre d'Alice en tête de KaraFun, la Battle juste derrière ; rien ne joue.
  f.setBridge(fakeBridge(order, [alice, battleItem()]));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued', 'Battle reconnue dans KaraFun');
  assert.equal(f.journalOutlook({ ...f.analyze(), awaitingPresence: false }, Date.now()), 'autoplay-off',
    'au journal, le titre devant la Battle attend la lecture automatique, pas la Battle');
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  await settle();
  assert.deepEqual(order, ['karafun-play'], '« Lecture » lance le titre prévu devant la Battle');

  order.length = 0;
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.sync();
  await settle();
  assert.deepEqual(order, ['karafun-play'], 'la lecture automatique lance le titre prévu devant la Battle');

  // Titre d'Alice mis en pause dans KaraFun : « Lecture » le reprend.
  order.length = 0;
  f.settings.autoPlay = false;
  const paused = fakeBridge(order, [alice, battleItem()]);
  paused.status = { state: 'paused', songPlaying: { queueId: alice.queueId } };
  f.setBridge(paused);
  f.sync();
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  await settle();
  assert.deepEqual(order, ['karafun-play'], '« Lecture » reprend le titre en pause devant la Battle');

  // Copie du titre de la Battle sans son mode, en tête (ajout en échec) :
  // « Lecture » ne la lance toujours pas en chanson normale.
  order.length = 0;
  f.battleVote.updateAutomation('failed', 'Copie normale');
  f.setBridge(fakeBridge(order, [plainItem(70, BATTLE_SONG.songId)]));
  await assert.rejects(f.handlers['POST /api/staff/kf'](null, null, { action: 'play' }), /pas le prochain titre/);
  assert.deepEqual(order, [], 'rien demandé à KaraFun');
});

// ---------------------------------------------------------------- « 1re fois »
// Demande du 30 novembre 2026 : la file des téléphones marque « 1re fois » un
// passage dont personne n'a encore chanté un de ses titres (règle 1 de la
// file), titre déjà envoyé à KaraFun compris : son envoi compte déjà pour son
// auteur. Un duo où l'on n'était qu'invité ne compte pas (1er décembre 2026).
test('file des téléphones : « 1re fois » sur un premier passage envoyé à KaraFun ou prévu, pas sur un deuxième titre', () => {
  const f = harness();
  f.sched.opts.requirePresence = false;
  f.settings.autoPlay = false;
  const alice = aliceLoaded(f);
  const bob = f.sched.join({ tableId: '2', name: 'Bob', headcount: 1 });
  f.sched.chooseSong(bob, { songId: 802, title: 'Titre Bob' });
  f.sched.chooseSong([...f.sched.people.values()].find(p => p.name === 'Alice'), { songId: 803, title: 'Deuxième Alice' });
  f.setBridge(fakeBridge([], [alice]));
  f.sync();
  assert.deepEqual(f.publicState().queue.map(line => [line.name, line.source, line.isNew]),
    [['Alice', 'karafun', true], ['Bob', 'helper', true], ['Alice', 'helper', false]]);
  // Bob déjà monté sur scène en invité d'un duo : son titre reste un premier
  // passage, pour la file comme pour les téléphones ; plus après l'un des siens.
  bob.duetGuestCount = 1;
  assert.equal(f.publicState().queue.find(line => line.name === 'Bob').isNew, true);
  f.sched.opts.guestIsTurn = true; // case du bar décochée : le duo compte, comme avant
  assert.equal(f.publicState().queue.find(line => line.name === 'Bob').isNew, false);
  f.sched.opts.guestIsTurn = false;
  bob.sung = 1;
  assert.equal(f.publicState().queue.find(line => line.name === 'Bob').isNew, false);
});

// Relecture du 1er décembre 2026 : la Battle part (KaraFun l'a retirée de sa
// file et la nomme déjà, pendant son chargement ou son annonce). Le titre
// d'Alice, resté en tête de la file, attend la fin de la Battle : ni
// « Lecture » ni la lecture automatique ne le lancent pendant ce temps.
test('Battle en train de partir : « Lecture » et la lecture automatique ne lancent pas le titre resté dans KaraFun', async () => {
  const f = harness();
  f.sched.opts.requirePresence = false;
  f.settings.autoPlay = false;
  const order = [];
  const alice = aliceLoaded(f);
  f.battleVote.staffLaunch({ song: BATTLE_SONG });
  f.setBridge(fakeBridge(order, [battleItem(), alice]));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued');
  const starting = fakeBridge(order, [alice]);
  starting.status = { state: 'loading', current: { queueId: 50 } };
  f.setBridge(starting);
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued', 'la Battle part, pas encore en lecture');
  await assert.rejects(f.handlers['POST /api/staff/kf'](null, null, { action: 'play' }), /La Battle démarre dans KaraFun/);
  assert.equal(f.karaokeOutlook(), 'battle', 'téléphones (« Rejoindre la Battle ») et Spotify la voient partir');
  assert.equal(f.journalOutlook({ ...f.analyze(), awaitingPresence: false }, Date.now()), 'battle-hold');
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.sync();
  await settle();
  assert.deepEqual(order, [], 'aucune commande à KaraFun pendant le départ de la Battle');
});

// Relecture du 1er décembre 2026 : les autres gardes du départ. Un titre en
// lecture devant la Battle : « Lecture » le dit. La Battle sortie de la file
// de KaraFun sans y être encore nommée, ou une Battle montée à la main au bar
// (sans numéro de suivi) que KaraFun charge : le titre resté attend.
test('Battle derrière un titre en lecture, sortie de la file sans être nommée, ou montée à la main : « Lecture » le dit et rien ne part', async () => {
  const f = harness({ clock: serverClock() });
  f.sched.opts.requirePresence = false;
  f.settings.autoPlay = false;
  const order = [];
  const alice = aliceLoaded(f);
  f.battleVote.staffLaunch({ song: BATTLE_SONG });
  f.setBridge(fakeBridge(order, [alice, battleItem()], alice.queueId));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued');
  await assert.rejects(f.handlers['POST /api/staff/kf'](null, null, { action: 'play' }), /Un titre est en cours/);
  f.setBridge(fakeBridge(order, [alice]));
  f.sync();
  assert.ok(f.battleVote.automation.missingSince, 'départ de la Battle noté');
  await assert.rejects(f.handlers['POST /api/staff/kf'](null, null, { action: 'play' }), /La Battle démarre dans KaraFun/);
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.sync();
  await settle();
  assert.deepEqual(order, [], 'rien ne part tant que la Battle démarre');

  const g = harness({ clock: serverClock() });
  g.sched.opts.requirePresence = false;
  g.settings.autoPlay = false;
  const manualOrder = [];
  const ahead = aliceLoaded(g);
  g.battleVote.staffLaunch({ song: BATTLE_SONG });
  g.battleVote.resolve({ outcome: 'done' }); // le bar l'organise lui-même dans KaraFun
  assert.equal(g.battleVote.automation.status, 'manual');
  const loading = fakeBridge(manualOrder, [ahead]);
  loading.status = { state: 'loading', current: { queueId: 77, options: { mod: BATTLE_MOD } } };
  g.setBridge(loading);
  g.sync();
  await assert.rejects(g.handlers['POST /api/staff/kf'](null, null, { action: 'play' }), /La Battle démarre dans KaraFun/);
  g.settings.autoPlay = true;
  g.settings.playDelaySec = 0;
  g.sync();
  await settle();
  assert.deepEqual(manualOrder, [], 'Battle montée à la main : rien ne part pendant son chargement');
});

// Relecture du 1er décembre 2026 : « 1re fois » suit l'ordre affiché. Une
// personne qui chante plus haut (invitée d'un duo prévu avant son titre) n'a
// plus son premier passage plus bas ; un duo ne l'a que si ses deux
// chanteurs sont nouveaux ; l'envoi en cours, pas encore compté, l'a.
test('file des téléphones : « 1re fois » une fois par personne dans l’ordre affiché, duo de deux nouveaux, envoi en cours', () => {
  const f = harness();
  f.sched.opts.requirePresence = false;
  f.settings.autoPlay = false;
  f.setBridge(fakeBridge([], []));
  const dan = f.sched.join({ tableId: '3', name: 'Dan', headcount: 2 });
  const cleo = f.sched.join({ tableId: '3', name: 'Cléo' });
  f.sched.chooseSong(cleo, { songId: 805, title: 'Titre Cléo' });
  f.sched.inviteDuet(dan, cleo.id, { songId: 804, title: 'Duo Dan' });
  f.sync();
  const withCleo = () => f.publicState().queue.filter(line => line.ids?.includes(cleo.id));
  assert.equal(withCleo().length, 2, 'Cléo chante deux fois : son titre et le duo de Dan');
  assert.deepEqual(withCleo().map(line => line.isNew), [true, false], 'seul son premier passage affiché porte « 1re fois »');
  cleo.sung = 1;
  assert.equal(f.publicState().queue.find(line => line.ids?.length === 2).isNew, false, 'duo avec une invitée déjà montée sur scène');
  cleo.sung = 0;
  f.setPending({ sel: f.sched.select(), before: [], at: Date.now(), attempts: 1, retryAt: null });
  assert.deepEqual(withCleo().map(line => [line.source, line.isNew]), [['envoi', true], ['helper', false]],
    'envoi en cours : encore un premier passage, et Cléo le perd plus bas');
});

// Règle du duo invité (1er décembre 2026) : invitée d'un duo prévu avant son
// propre titre, une nouvelle garde « 1re fois » sur son titre, plus bas : il
// reste un premier passage dans la file.
test('file des téléphones : « 1re fois » gardé sur le titre d’une invitée d’un duo prévu plus haut', () => {
  const f = harness();
  f.sched.opts.requirePresence = false;
  f.settings.autoPlay = false;
  f.setBridge(fakeBridge([], []));
  const fred = f.sched.join({ tableId: '4', name: 'Fred', headcount: 1 });
  const eva = f.sched.join({ tableId: '5', name: 'Eva', headcount: 1 });
  const duo = f.sched.inviteDuet(fred, eva.id, { songId: 806, title: 'Duo Fred' });
  f.sched.answerDuet(eva, true, duo.entryId);
  f.sched.chooseSong(eva, { songId: 807, title: 'Titre Eva' });
  f.sync();
  assert.deepEqual(f.publicState().queue.map(line => [line.ids.length, line.isNew]), [[2, true], [1, true]]);
  fred.sung = 1;
  assert.deepEqual(f.publicState().queue.map(line => line.isNew), [false, true], 'Fred a déjà chanté un de ses titres');
});

// Relecture du 2 décembre 2026 : un duo de deux nouveaux déjà envoyé à
// KaraFun garde « 1re fois » : son envoi compte pour son auteur, pas pour
// l'invitée ; case du duo décochée, pour chacun des deux.
test('file des téléphones : « 1re fois » sur un duo de deux nouveaux déjà dans KaraFun', () => {
  const f = harness();
  f.sched.opts.requirePresence = false;
  f.settings.autoPlay = false;
  const fred = f.sched.join({ tableId: '4', name: 'Fred', headcount: 1 });
  const eva = f.sched.join({ tableId: '5', name: 'Eva', headcount: 1 });
  const duo = f.sched.inviteDuet(fred, eva.id, { songId: 806, title: 'Duo Fred' });
  f.sched.answerDuet(eva, true, duo.entryId);
  const sel = f.sched.select();
  f.sched.commit(sel);
  f.tracked.push({ queueId: 61, sel, startedAt: null, addedAt: Date.now() });
  f.setBridge(fakeBridge([], [{ queueId: 61, songId: 806, singer: sel.label }]));
  f.sync();
  const line = () => f.publicState().queue.find(item => item.source === 'karafun');
  assert.equal(line().isNew, true);
  f.sched.opts.guestIsTurn = true;
  assert.equal(line().isNew, true, 'case décochée : envoyé, le duo compte déjà pour chacun');
});

// Relecture du 1er décembre 2026 (passe 3) : KaraFun nomme aussi la Battle
// qui attend en tête de sa file (état 1, titre annoncé ; état 3, chargé et
// prêt). Elle ne part pas encore : « ▶ Lancer la Battle » la lance.
test('Battle en tête de KaraFun, nommée en attendant « Lecture » : le bar la lance depuis sa page', async () => {
  for (const kcsState of [1, 3]) {
    const f = harness();
    f.settings.autoPlay = false;
    const order = [];
    f.battleVote.staffLaunch({ song: BATTLE_SONG });
    const waiting = fakeBridge(order, [battleItem()]);
    waiting.status = { state: 'idle', kcsState, current: battleItem() };
    f.setBridge(waiting);
    f.sync();
    assert.equal(f.battleVote.automation.status, 'queued', `état ${kcsState}`);
    await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
    await settle();
    assert.deepEqual(order, ['karafun-play'], `état ${kcsState} : la Battle part`);
  }
});


// Soirée du 17 décembre 2026 (signalé le 18) : à la fin du titre d'avant,
// KaraFun passe un instant par un état « lecture » sans titre, qui fait
// passer la Battle en tête de sa file pour la scène, puis la garde chargée
// en attendant « Lecture ». Le suivi la croyait partie : « Lecture » répondait
// « La Battle est déjà en cours. » et le bar devait la lancer sur le PC.
// Confirmée sur la durée, cette attente remet la Battle à lancer depuis la
// page du bar. Une Battle vraiment partie, en pause, le reste.
test('Battle crue partie sur la transition de fin du titre d’avant, puis gardée en tête de KaraFun : le bar la lance depuis sa page', async () => {
  const serverTime = serverClock();
  const f = harness({ clock: serverTime });
  f.settings.autoPlay = false;
  const order = [];
  const alice = aliceLoaded(f);
  f.battleVote.staffLaunch({ song: BATTLE_SONG });
  f.setBridge(fakeBridge(order, [plainItem(40), battleItem(), alice], 40));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued');
  const view = (queue, status) => Object.assign(fakeBridge(order, queue), { status, seenLoading: () => false });
  f.setBridge(view([battleItem(), alice], { state: 'playing', kcsState: 4 }));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing', 'transition prise pour le départ, comme le 17 décembre');
  f.setBridge(view([battleItem(), alice], { state: 'idle', kcsState: 3, current: battleItem() }));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing', 'rien de conclu sur une seule vue');
  await serverTime.advance(1500);
  f.sync();
  assert.equal(f.battleVote.automation.status, 'queued', 'la Battle attend de nouveau « Lecture »');
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'play' });
  await settle();
  assert.deepEqual(order, ['karafun-play'], 'lancée depuis la page du bar');
  // KaraFun la retire de sa file, l'annonce puis la joue ; en pause, elle reste partie.
  f.setBridge(view([alice], { state: 'idle', kcsState: 1, current: battleItem() }));
  f.sync();
  f.setBridge(view([alice], { state: 'playing', kcsState: 4, current: battleItem() }));
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing');
  f.setBridge(view([alice], { state: 'paused', kcsState: 5, current: battleItem() }));
  f.sync();
  await serverTime.advance(3000);
  f.sync();
  assert.equal(f.battleVote.automation.status, 'playing', 'Battle en pause : toujours partie');
});
