'use strict';
// Rejoue les transitions observées dans le journal KCS sans ouvrir KaraFun ni un port.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Scheduler } = require('../scheduler');
const { TableAccess } = require('../table-access');
const { snapshotNight, restoreNight } = require('../night-state');
const { KaraFunBridge, BATTLE_MOD, isBattleItem, normalizeKcsItem, normalizeResults } = require('../karafun');
const { normalizeSong } = require('../catalog');

const root = path.join(__dirname, '..');
const fromServer = createRequire(path.join(root, 'server.js'));
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

function harness() {
  const entry = source.lastIndexOf('main().catch(');
  assert.ok(entry > 0, 'point d’entrée du serveur introuvable');
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {},
    readdirSync() { return []; }, unlinkSync() {} };
  // Ce harnais rejoue seulement l'ordonnanceur et le pont KaraFun en mémoire.
  // Il ne doit ni charger ni écraser la sauvegarde d'une vraie soirée.
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [...process.argv, '--demo'];
  const context = {
    require: name => name === 'fs' ? quietFs : fromServer(name),
    __dirname: root, process: fixtureProcess, console, Buffer, URL, setTimeout, setImmediate,
  };
  vm.runInNewContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, access, sync, publicState, presenceCandidate, battleModeAnswer, journal, wireBridge,
      settings, clearEvening, clearQueue, battleVote, rememberBattleSongs,
      staffPlay() { return handlers['POST /api/staff/kf'](null, null, { action: 'play' }); },
      finishBattle() { return handlers['POST /api/staff/battle/resolve'](null, null, { outcome: 'finished' }); },
      handle(route, body) { return handlers[route](null, null, body); },
      setBridge(value) { bridge = value; },
      setIdleSince(value) { idleSince = value; },
      setEmptySince(value) { emptySince = value; },
      tracked() { return tracked; }, pending() { return pending; } };
  `, context, { filename: 'server.js' });
  const f = context.fixture;
  // Ces rejeux n'ont qu'un votant : le minimum de la salle ne les concerne pas.
  f.battleVote.setMinVoters(1);
  f.sched.table('1');
  f.access.issue('1');
  const adds = [];
  const battleAdds = [];
  const battleModes = [];
  const removes = [];
  const plays = [];
  const bridge = {
    ready: true, connected: true, queue: [], status: { state: 'idle' },
    add(songId, singer) { adds.push({ songId, singer }); },
    addBattle(songId, position, mod) { battleAdds.push({ songId, position }); battleModes.push({ add: songId, mod }); },
    setBattleMode(queueId, mod) { battleModes.push({ queueId, mod }); },
    battleModForSong() { return BATTLE_MOD; },
    play() { plays.push(Date.now()); }, next() {}, remove(queueId) { removes.push(queueId); },
  };
  f.setBridge(bridge);
  return { ...f, bridge, adds, battleAdds, battleModes, removes, plays };
}

const song = (id, title = `Titre ${id}`) => ({ songId: id, title, artist: 'Artiste' });
const item = (id, s, singer) => ({ queueId: id, songId: s.songId, title: s.title, artist: s.artist, singer });
const battleItem = (id, s) => ({ ...item(id, s, 'Battle collective'), options: { mod: BATTLE_MOD } });
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
// Essais écrits pour les modes par tours (test/rotation-classique.js) : le
// serveur du harnais démarre avec eux, puis le mode par défaut revient.
const { classicRotation } = require('./rotation-classique');
function classicTest(name, fn) {
  test(name, async () => {
    const undo = [];
    classicRotation({ after: restore => undo.push(restore) });
    try { await fn(); } finally { undo.forEach(restore => restore()); }
  });
}

test('la trame KCS Battle reprend le mode observé dans les événements réels', () => {
  const bridge = new KaraFunBridge();
  const sent = [];
  bridge.protocol = 'kcs';
  bridge.ready = bridge.connected = true;
  bridge.raw.configuration = { compatibleMods: { battle: [1] } };
  bridge.socket = { send(type, payload) { sent.push({ type, payload }); } };
  bridge.raw.permissions = { addToQueue: true, shownTypes: { battle: false } };
  assert.throws(() => bridge.addBattle(5091, 1), /permission Battle/i,
    'KaraFun peut annoncer le mode Battle compatible tout en refusant son ajout à cette télécommande');
  assert.equal(sent.length, 0, 'une permission Battle refusée ne doit pas émettre de commande');
  bridge.raw.permissions.shownTypes.battle = true;
  bridge.addBattle(5091, 1);
  assert.equal(sent[0].type, 'remote.AddToQueueRequest');
  assert.deepEqual(sent[0].payload.song, { type: 1, id: 5091 });
  assert.equal(sent[0].payload.position, 1);
  assert.deepEqual(sent[0].payload.options.mod, BATTLE_MOD);
  assert.equal(Object.hasOwn(sent[0].payload.options, 'singer'), false,
    'la trame Battle observée dans KaraFun ne comporte pas de chanteur solo');
  const confirmed = normalizeKcsItem({ id: 'battle-uuid', song: {
    id: { id: 5091 }, title: 'Battle', options: { mod: BATTLE_MOD },
  } });
  assert.equal(isBattleItem(confirmed), true);
  bridge.raw.configuration.compatibleMods.battle = [];
  assert.throws(() => bridge.addBattle(5091), /ne confirme pas le mode Battle/);
  assert.equal(sent.length, 1, 'un mode non annoncé par KaraFun ne doit jamais être envoyé');
});

test('le vote Battle signale immédiatement la permission refusée et attend le bar', () => {
  const f = harness();
  const remote = new KaraFunBridge();
  const sent = [];
  remote.protocol = 'kcs';
  remote.ready = remote.connected = true;
  remote.raw.configuration = { compatibleMods: { battle: [1] } };
  remote.raw.permissions = { addToQueue: true, shownTypes: { battle: false } };
  remote.socket = { send(type, payload) { sent.push({ type, payload }); } };
  f.bridge.addBattle = (...args) => remote.addBattle(...args);
  f.battleVote.propose({ personId: 'client', personName: 'Client',
    eligiblePersonIds: ['client'], songs: [song(5091, 'Battle demandée')] });
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'failed');
  assert.match(f.battleVote.view().automation.failure, /permission Battle refusée/i);
  assert.equal(sent.length, 0, 'aucune commande rejetée par KaraFun ne part');
  assert.equal(f.adds.length, 0, 'la file ordinaire attend que le bar traite la Battle');
});

test('une Battle approuvée est confirmée en mode Battle, attend les joueurs puis le bar après les résultats', () => {
  const f = harness();
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.settings.pushDelaySec = 0;
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(alice, song(91, 'Après la Battle'));
  const choice = song(5091, 'Battle collective');
  f.battleVote.propose({ personId: 'client', personName: 'Client', eligiblePersonIds: ['client'],
    songs: [choice], proposerChoice: choice.songId });
  assert.equal(f.battleVote.view().phase, 'requested');
  f.sync();
  assert.deepEqual(f.battleAdds, [{ songId: 5091, position: 0 }]);
  assert.equal(f.adds.length, 0, 'le prochain solo n’est pas ajouté derrière la Battle');
  assert.equal(f.battleVote.view().automation.status, 'sending');
  const battle = battleItem('battle-uuid', choice);
  f.bridge.queue = [battle];
  f.sync();
  assert.equal(f.battleVote.view().phase, 'cooldown', 'pause de 15 min après confirmation, pas après le vote');
  assert.equal(f.battleVote.view().automation.status, 'queued');
  f.setIdleSince(Date.now() - 9_000);
  f.sync();
  assert.equal(f.plays.length, 0, 'aucune lecture helper pendant la connexion des joueurs');
  assert.equal(f.publicState(null, '1').queue[0].kind, 'battle');
  f.bridge.status = { state: 'playing', current: battle };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'playing');
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'after');
  assert.equal(f.adds.length, 0, 'le titre suivant attend les félicitations');
  f.battleVote.updateAutomation('resuming'); // clic manuel du bar
  f.setEmptySince(Date.now() - 2_000);
  f.sync();
  assert.equal(f.adds.length, 1, 'le prochain titre n’est envoyé que sur action du bar');
  const next = item('solo-uuid', song(91, 'Après la Battle'), f.adds[0].singer);
  f.bridge.queue = [next];
  f.sync();
  assert.equal(f.plays.length, 1, 'le clic manuel lance le titre confirmé');
  f.sync();
  assert.equal(f.plays.length, 1, 'pas de double lecture pendant la réponse KaraFun');
  f.bridge.status = { state: 'playing', current: next };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'released');
});

test('la Battle attend le chanteur suivant déjà garanti et un accusé perdu ne provoque pas de doublon', () => {
  const f = harness();
  f.settings.pushDelaySec = 0;
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(alice, song(92, 'Passage garanti'));
  f.sched.reserveNext();
  const choice = song(5091, 'Battle collective');
  f.battleVote.propose({ personId: 'client', personName: 'Client', eligiblePersonIds: ['client'],
    songs: [choice], proposerChoice: choice.songId });
  f.sync();
  assert.equal(f.battleAdds.length, 0, 'une Battle ne prend pas la place garantie');
  assert.equal(f.adds.length, 1, 'le chanteur garanti est bien envoyé');
  const stage = item('garanti', song(92, 'Passage garanti'), f.adds[0].singer);
  f.bridge.queue = [stage];
  f.bridge.status = { state: 'playing', current: stage };
  f.sync(); // réception KaraFun : commit du passage promis
  f.sync(); // tick suivant : la place d'après est libre pour la Battle
  assert.deepEqual(f.battleAdds, [{ songId: 5091, position: 1 }]);
  f.battleVote.automation.sentAt = Date.now() - 16000;
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'failed');
  f.sync();
  assert.equal(f.battleAdds.length, 1, 'une commande Battle sans accusé ne repart jamais');
  f.bridge.queue.push(battleItem('late-battle', choice));
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued', 'un accusé tardif est rapproché');
  assert.equal(f.battleAdds.length, 1);
});

// Soirée du 10 octobre (journal KaraFun du bar) : « Sarà perché ti amo » est
// un duo. Demandée avec le mode « Battle » des titres à une voix, la Battle est
// arrivée en chanson normale, sans aucune option (deux fois) ; le bar l'a
// passée en mode Battle dans KaraFun, sur la voix d'Angela Brambati (numéro 2),
// et la page ne l'a pas reconnue. Trames réelles, sans les prénoms des clients.
const SARA = song(18179, 'Sarà perché ti amo');
const SARA_TRACKS = [{ caption: 'Angela Brambati', type: 5 }, { caption: 'Angelo Sotgiu', type: 6 }];
const SARA_MOD = { id: 2, caption: 'Angela Brambati', data: { battle: { subtype: 1 } } };
const saraCopy = (id, options = null) => normalizeKcsItem({ id, song: { id: { type: 1, id: 18179 }, artist: 'Ricchi e Poveri',
  songTracks: SARA_TRACKS, title: 'Sarà perché ti amo', ...(options ? { options } : {}) } });
const PLAIN_SARA = 'KaraFun a ajouté « Sarà perché ti amo » en chanson normale, sans le mode Battle. ' +
  'Passe ce titre en mode Battle dans KaraFun (la page reconnaîtra la Battle), ou retire-le et touche « Ne pas lancer cette fois »';

test('duo ajouté sans mode Battle (10 octobre) : la page le passe en mode Battle sur sa première voix, Battle confirmée', () => {
  const f = harness();
  const other = song(30193, 'Je veux');
  f.battleVote.propose({ personId: 'client', personName: 'Client', eligiblePersonIds: ['client', 'b', 'c', 'd'],
    songs: [other, SARA], proposerChoice: SARA.songId });
  f.battleVote.vote({ personId: 'b', choice: SARA.songId });
  f.battleVote.vote({ personId: 'c', choice: other.songId });
  f.battleVote.closeNow();
  f.sync();
  assert.deepEqual(f.battleAdds.map(add => add.songId), [SARA.songId]);
  assert.deepEqual(f.battleModes[0], { add: SARA.songId, mod: BATTLE_MOD }, 'titre jamais vu : mode « Battle »');
  // Réponse réelle de KaraFun : même titre, sans option.
  const copy = saraCopy('920bd91b-d963-48b6-9d9f-6b5bfe82be94');
  f.bridge.queue = [copy];
  f.sync();
  assert.equal(f.battleModes.length, 1, 'une trame seule ne suffit pas : le mode Battle peut suivre');
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  assert.deepEqual(f.battleModes.at(-1), { queueId: copy.queueId, mod: SARA_MOD }, 'mode de la première voix, comme dans KaraFun');
  assert.deepEqual(f.removes, [], 'rien n’est retiré de KaraFun');
  const view = f.battleVote.view();
  assert.equal(view.selectedSong.songId, SARA.songId, 'le titre voté par la salle reste celui de la Battle');
  assert.equal(view.automation.status, 'sending');
  assert.equal(view.automation.modeCaption, 'Angela Brambati');
  assert.match(f.sched.log.at(-1).msg, /la page le passe en mode Battle sur la voix « Angela Brambati »/);
  f.sync();
  assert.equal(f.battleModes.length, 2, 'une seule commande de mode');
  // Copie passée en Battle par KaraFun (QueueEvent de 23:22:17).
  f.bridge.queue = [saraCopy(copy.queueId, { mod: SARA_MOD })];
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued');
  assert.equal(f.battleVote.view().phase, 'cooldown');
  assert.equal(f.battleAdds.length, 1, 'aucun second ajout');
});

test('mode Battle demandé sans réponse de KaraFun : la demande attend le bar, puis reconnaît la Battle qu’il fait dans KaraFun', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  const copy = saraCopy('copie-normale');
  f.bridge.queue = [copy];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  assert.equal(f.battleModes.length, 2);
  f.battleVote.automation.modeSentAt -= 14000;
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'sending', 'l’attente part de la commande de mode');
  f.battleVote.automation.modeSentAt -= 2000;
  f.sync();
  const view = f.battleVote.view();
  assert.equal(view.automation.status, 'failed');
  assert.equal(view.automation.failure, PLAIN_SARA);
  f.sync();
  assert.equal(f.battleModes.length, 2, 'ni nouvel ajout ni nouvelle commande de mode');
  assert.deepEqual(f.removes, []);
  // Le bar passe le titre en mode Battle dans KaraFun (comme le 10 octobre).
  f.bridge.queue = [saraCopy(copy.queueId, { mod: SARA_MOD })];
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued', 'Battle de KaraFun reconnue (mode numéro 2)');
});

test('duo déjà vu dans KaraFun ce soir : la Battle part directement avec le mode de sa voix', () => {
  const f = harness();
  const learned = new KaraFunBridge();
  learned._learnBattleMods([saraCopy('vu-plus-tot')]);
  f.bridge.battleModForSong = id => learned.battleModForSong(id);
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  assert.deepEqual(f.battleModes, [{ add: SARA.songId, mod: SARA_MOD }]);
  f.bridge.queue = [saraCopy('battle-uuid', { mod: SARA_MOD })];
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued');
});

// Réponses réelles de la recherche et des listes de KaraFun (25 décembre 2026) :
// chaque titre y porte ses modes, `songMods`. Une Battle du bar sur « Les
// démons de minuit », jamais passé par la file, arrivait en chanson normale.
const battleOf = (id, subtype, caption, isDefault = false) => ({ id, type: 'battle', subtype, isDefault, caption });
const FOUND = [
  { kind: 'une voix', raw: { songId: 114877, title: 'N\'envoie jamais', artist: 'Valérie Lemercier',
    songMods: [battleOf(1, 1, null, true)] }, mod: BATTLE_MOD },
  { kind: 'duo', raw: { songId: 18179, title: 'Sarà perché ti amo', artist: 'Ricchi e Poveri',
    songMods: [battleOf(2, 1, 'Angela Brambati'), battleOf(3, 1, 'Angelo Sotgiu'), battleOf(4, 2, 'Angela Brambati|Angelo Sotgiu', true)] },
  mod: SARA_MOD },
  { kind: 'voix nommées', raw: { songId: 8164, title: 'Les démons de minuit', artist: 'Images',
    songMods: [battleOf(2, 1, 'Images'), battleOf(4, 2, 'Images|(Adlib)', true)] },
  mod: { id: 2, caption: 'Images', data: { battle: { subtype: 1 } } } },
  { kind: 'duo numéroté depuis 1', raw: { songId: 47362, title: 'Les démons de minuit', artist: 'Collectif Métissé & Joniece Jamison',
    songMods: [battleOf(1, 1, 'Joniece Jamison'), battleOf(2, 1, 'Collectif Métissé'), battleOf(3, 2, 'Joniece Jamison|Collectif Métissé', true)] },
  mod: { id: 1, caption: 'Joniece Jamison', data: { battle: { subtype: 1 } } } },
];

test('titre jamais passé par la file : sa Battle part avec le mode que donne le catalogue, au bar comme après un vote', () => {
  const sources = { recherche: raw => normalizeResults([raw]), liste: raw => [normalizeSong(raw)] };
  for (const [source, read] of Object.entries(sources)) for (const { kind, raw, mod } of FOUND) {
    for (const voted of [false, true]) {
      const f = harness(), name = `${kind}, ${source}, ${voted ? 'vote' : 'bar'}`;
      const learned = new KaraFunBridge();
      f.bridge.battleModForSong = (...args) => learned.battleModForSong(...args);
      const shown = f.rememberBattleSongs(read(raw));
      assert.equal(Object.hasOwn(shown[0], 'battleMod'), false, `${name} : rien de plus pour les téléphones`);
      // Même titre relu dans une réponse sans modes : le mode connu reste.
      f.rememberBattleSongs([{ songId: raw.songId, title: raw.title, artist: raw.artist }]);
      if (voted) {
        f.battleVote.propose({ personId: 'client', personName: 'Client', eligiblePersonIds: ['client'],
          songs: [song(raw.songId, raw.title)], proposerChoice: raw.songId });
        if (f.battleVote.view().phase === 'voting') f.battleVote.closeNow();
        f.sync();
      } else f.handle('POST /api/staff/battle/launch', { song: { songId: raw.songId } });
      f.sync();
      assert.deepEqual(JSON.parse(JSON.stringify(f.battleModes)), [{ add: raw.songId, mod }], name);
    }
  }
});

test('mode du catalogue : une vraie Battle vue dans KaraFun l’emporte, les voix de la file non ; modes illisibles ignorés', () => {
  const duo = FOUND[3], link = new KaraFunBridge();
  const queued = options => normalizeKcsItem({ id: 'q', song: { id: { type: 1, id: duo.raw.songId }, title: duo.raw.title,
    songTracks: [{ caption: 'Joniece Jamison', type: 5 }, { caption: 'Collectif Métissé', type: 6 }], ...(options ? { options } : {}) } });
  link._learnBattleMods([queued()]);
  assert.equal(link.battleModForSong(duo.raw.songId).id, 2, 'sans catalogue : numéro déduit des voix');
  assert.deepEqual(link.battleModForSong(duo.raw.songId, duo.mod), duo.mod);
  const second = { id: 2, caption: 'Collectif Métissé', data: { battle: { subtype: 1 } } };
  link._learnBattleMods([queued({ mod: second })]);
  assert.deepEqual(link.battleModForSong(duo.raw.songId, duo.mod), second);
  for (const songMods of [undefined, null, 'x', {}, [], [null], [battleOf(4, 2, 'A|B')], [{ ...battleOf(1, 1, 'A'), type: 'solo' }],
    [battleOf('2', 1, 'A')], [battleOf(0, 1, 'A')]]) {
    const raw = { songId: 9, title: 'T', songMods };
    assert.equal(Object.hasOwn(normalizeResults([raw])[0], 'battleMod'), false, JSON.stringify(songMods));
    assert.equal(Object.hasOwn(normalizeSong(raw), 'battleMod'), false, JSON.stringify(songMods));
  }
  assert.equal(normalizeSong({ songId: 9, title: 'T', songMods: [battleOf(2, 1, 'x'.repeat(5000))] }).battleMod.caption.length, 100);
});

test('titre à une voix ajouté sans mode Battle : rien n’est retiré ni modifié, la demande attend le bar', () => {
  const f = harness();
  const solo = song(5091, 'Titre non compatible');
  f.settings.autoPlay = true;
  f.battleVote.staffLaunch({ song: solo });
  f.sync();
  // Une seule voix, sans nom : rien de mieux que le mode « Battle » déjà refusé.
  f.bridge.queue = [normalizeKcsItem({ id: 'sans-battle', song: { id: { type: 1, id: 5091 }, title: solo.title,
    songTracks: [{ type: 4 }, { type: 5 }] } })];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  const view = f.battleVote.view();
  assert.equal(view.automation.status, 'failed');
  assert.equal(view.automation.failure, PLAIN_SARA.replace('Sarà perché ti amo', solo.title));
  assert.equal(f.battleModes.length, 1, 'aucune commande de mode inutile');
  assert.deepEqual(f.removes, []);
  f.setIdleSince(Date.now() - 9_000);
  f.sync();
  assert.equal(f.plays.length, 0, 'la copie normale ne part pas en lecture automatique');
  assert.equal(f.battleAdds.length, 1);
  assert.ok(f.sched.log.some(entry => /Battle à préparer par le bar/.test(entry.msg)), 'le bar est prévenu');
});

test('mode de la voix déjà demandé et ignoré par KaraFun : pas de seconde commande identique, la demande attend le bar', () => {
  const f = harness();
  f.bridge.battleModForSong = () => SARA_MOD;
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  assert.deepEqual(f.battleModes, [{ add: SARA.songId, mod: SARA_MOD }]);
  f.bridge.queue = [saraCopy('copie-normale')];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  assert.equal(f.battleModes.length, 1, 'le même mode n’est pas redemandé');
  assert.equal(f.battleVote.view().automation.status, 'failed');
  assert.equal(f.battleVote.view().automation.failure, PLAIN_SARA);
});

test('copie normale sans voix connues (ancien protocole, pistes absentes) : échec tout de suite, sans commande', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  f.bridge.queue = [item('copie-sans-voix', SARA, '')];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  assert.doesNotThrow(() => f.sync());
  assert.equal(f.battleModes.length, 1);
  assert.equal(f.battleVote.view().automation.failure, PLAIN_SARA);
});

test('mode Battle demandé puis copie partie de KaraFun, ou lancée entre-temps : la consigne suit l’état de la copie', () => {
  const gone = harness();
  gone.battleVote.staffLaunch({ song: SARA });
  gone.sync();
  gone.bridge.queue = [saraCopy('copie-normale')];
  gone.sync();
  gone.battleVote.automation.plainSince -= 1600;
  gone.sync();
  gone.bridge.queue = [];
  gone.battleVote.automation.modeSentAt -= 16000;
  gone.sync();
  assert.match(gone.battleVote.view().automation.failure, /n’a pas confirmé l’ajout Battle/, 'copie partie : message général');
  const played = harness();
  played.battleVote.staffLaunch({ song: SARA });
  played.sync();
  const copy = saraCopy('copie-normale');
  played.bridge.queue = [copy];
  played.sync();
  played.battleVote.automation.plainSince -= 1600;
  played.sync();
  played.bridge.status = { state: 'playing', current: copy };
  played.battleVote.automation.modeSentAt -= 16000;
  played.sync();
  assert.match(played.battleVote.view().automation.failure, /^KaraFun a lancé « Sarà perché ti amo » en chanson normale.*laisse-le finir/);
});

test('refus de KaraFun au passage en mode Battle : la demande échoue tout de suite avec sa raison', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  const copy = saraCopy('copie-normale');
  f.bridge.queue = [copy];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  f.battleModeAnswer({ queueId: 'autre-titre', ok: false, message: 'Not allowed' });
  assert.equal(f.battleVote.view().automation.status, 'sending', 'réponse sur un autre titre : ignorée');
  f.battleModeAnswer({ queueId: copy.queueId, ok: true, message: null });
  assert.equal(f.battleVote.view().automation.status, 'sending', 'accepté : on attend la file de KaraFun');
  f.battleModeAnswer({ queueId: copy.queueId, ok: false, message: 'Not allowed' });
  assert.equal(f.battleVote.view().automation.failure, `${PLAIN_SARA} (KaraFun : Not allowed)`);
});

// Événements Battle notés au journal de la soirée (soirée pas encore ouverte : file d'attente du journal).
const battleJournal = f => [...(f.journal.current?.events || []), ...f.journal.early.map(([ev, fields]) => ({ ev, ...fields }))]
  .filter(event => event.ev === 'battle.automation');

test('journal : mode Battle demandé à l’envoi, puis passage d’une copie normale en mode Battle', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  const copy = saraCopy('920bd91b');
  f.bridge.queue = [copy];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  const events = JSON.parse(JSON.stringify(battleJournal(f).map(({ status, mod, queueId }) => ({ status, mod, queueId }))));
  assert.deepEqual(events.find(event => event.status === 'sending'), { status: 'sending', mod: { id: 1, caption: 'Battle' } });
  assert.deepEqual(events.find(event => event.status === 'mode'), { status: 'mode', mod: { id: 2, caption: 'Angela Brambati' }, queueId: '920bd91b' });
});

test('copie normale : un titre suivi par la file sur la même chanson n’est jamais passé en mode Battle', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  // Titre d'Alice sur la même chanson, déjà suivi par la file.
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(p, SARA);
  const sel = f.sched.select();
  f.sched.commit(sel);
  const ours = saraCopy('passage-alice');
  f.tracked().push({ queueId: ours.queueId, sel, addedAt: Date.now(), startedAt: null });
  f.bridge.queue = [ours];
  f.sync();
  f.battleVote.automation.plainSince = (f.battleVote.automation.plainSince ?? Date.now()) - 1600;
  f.sync();
  assert.equal(f.battleModes.length, 1, 'aucune commande de mode sur le titre d’Alice');
  assert.equal(f.battleVote.automation.plainId, undefined, 'titre suivi : pas attribué à la Battle');
  assert.equal(f.battleVote.view().automation.status, 'sending');
});

test('pont KaraFun relié : un refus de KaraFun au passage en mode Battle fait échouer la demande tout de suite', async () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  const copy = saraCopy('copie-normale');
  f.bridge.queue = [copy];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  const real = new KaraFunBridge();
  f.wireBridge(real);
  real.emit('battle-mode-answer', { queueId: copy.queueId, mod: { id: 2 }, ok: false, message: 'Not allowed' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.battleVote.view().automation.failure, `${PLAIN_SARA} (KaraFun : Not allowed)`);
});

test('deux copies normales du même titre pendant l’envoi : aucune n’est passée en mode Battle', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  f.bridge.queue = [saraCopy('copie-a'), saraCopy('copie-b')];
  f.sync();
  if (f.battleVote.automation.plainSince != null) f.battleVote.automation.plainSince -= 1600;
  f.sync();
  assert.equal(f.battleModes.length, 1, 'attribution ambiguë : aucune commande de mode');
  assert.equal(f.battleVote.automation.plainId, undefined);
  f.battleVote.automation.sentAt -= 16000;
  f.sync();
  assert.match(f.battleVote.view().automation.failure, /n’a pas confirmé l’ajout Battle/);
  assert.deepEqual(f.removes, []);
});

test('copie normale différente vue après les 15 s d’attente : jamais attribuée, même après une première copie notée', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  f.bridge.queue = [saraCopy('copie-a')];
  f.sync();
  assert.equal(f.battleVote.automation.plainId, 'copie-a');
  // La première copie disparaît, une autre arrive 16 s après l'ajout.
  f.bridge.queue = [];
  f.sync();
  f.battleVote.automation.sentAt -= 16000;
  f.bridge.queue = [saraCopy('copie-b')];
  f.sync();
  assert.equal(f.battleVote.automation.plainId, 'copie-a', 'copie tardive : pas notée');
  assert.equal(f.battleModes.length, 1, 'ni passée en mode Battle');
  assert.match(f.battleVote.view().automation.failure, /n’a pas confirmé l’ajout Battle/);
});

test('réponse sans verdict ou refus arrivé après la confirmation : ignorés', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  const copy = saraCopy('copie-normale');
  f.bridge.queue = [copy];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  f.battleModeAnswer({ queueId: copy.queueId, ok: null, message: null });
  assert.equal(f.battleVote.view().automation.status, 'sending', 'sans réponse : l’attente de 15 s décide');
  f.bridge.queue = [saraCopy(copy.queueId, { mod: SARA_MOD })];
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued');
  assert.doesNotThrow(() => f.battleModeAnswer({ queueId: copy.queueId, ok: false, message: 'Not allowed' }));
  assert.equal(f.battleVote.view().automation.status, 'queued', 'refus tardif : la Battle confirmée reste');
});

test('passage en mode Battle refusé par KaraFun (droit « Gérer la file d’attente ») : raison donnée au bar', () => {
  const f = harness();
  f.bridge.setBattleMode = () => { throw new Error('KaraFun ne laisse pas FileKaraoke modifier les titres de sa file.'); };
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  f.bridge.queue = [saraCopy('copie-normale')];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  assert.doesNotThrow(() => f.sync());
  assert.equal(f.battleVote.view().automation.status, 'failed');
  assert.equal(f.battleVote.view().automation.failure, `${PLAIN_SARA} (KaraFun ne laisse pas FileKaraoke modifier les titres de sa file)`);
  assert.deepEqual(f.removes, []);
});

test('trame Battle reçue d’abord sans son mode : rien n’est retiré ni modifié, la Battle est confirmée', () => {
  const f = harness();
  const choice = song(5091, 'Battle');
  f.battleVote.staffLaunch({ song: choice });
  f.sync();
  f.bridge.queue = [item('battle-uuid', choice, '')];
  f.sync();
  f.bridge.queue = [battleItem('battle-uuid', choice)];
  f.sync();
  assert.deepEqual(f.removes, []);
  assert.equal(f.battleModes.length, 1);
  assert.equal(f.battleVote.view().automation.status, 'queued');
});

test('copie normale vue après les 15 s d’attente (coupure, redémarrage) : laissée au bar, sans commande de mode', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  f.battleVote.automation.sentAt = Date.now() - 16000;
  f.bridge.queue = [saraCopy('copie-tardive')];
  f.sync();
  f.sync();
  assert.deepEqual(f.removes, [], 'rien n’est retiré du vrai KaraFun');
  assert.equal(f.battleModes.length, 1, 'copie à l’origine incertaine : pas modifiée');
  assert.equal(f.battleVote.view().automation.status, 'failed');
  assert.match(f.battleVote.view().automation.failure, /n’a pas confirmé l’ajout Battle/);
});

test('copie normale déjà lancée par KaraFun : rien n’est coupé ni modifié, le bar est prévenu', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  const copy = saraCopy('copie-sur-scene');
  f.bridge.queue = [copy];
  f.bridge.status = { state: 'playing', current: copy };
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  f.sync();
  assert.deepEqual(f.removes, [], 'le titre sur scène continue');
  assert.equal(f.battleModes.length, 1);
  assert.equal(f.battleVote.view().automation.status, 'failed');
  assert.match(f.battleVote.view().automation.failure, /^KaraFun a lancé « Sarà perché ti amo » en chanson normale/);
});

test('envoi Battle refusé par KaraFun : une seule note au journal du bar', () => {
  const f = harness();
  f.bridge.addBattle = () => { throw new Error('Permission Battle refusée.'); };
  f.battleVote.staffLaunch({ song: song(5091, 'Battle') });
  f.sync();
  const notes = f.sched.log.filter(entry => /Permission Battle refusée/.test(entry.msg));
  assert.equal(notes.length, 1, notes.map(entry => entry.msg).join(' | '));
});

test('après la Battle, un titre lancé directement dans KaraFun libère la file', () => {
  const f = harness();
  const choice = song(5091, 'Battle collective');
  f.battleVote.staffLaunch({ song: choice });
  f.sync();
  const battle = battleItem('battle-uuid', choice);
  f.bridge.queue = [battle];
  f.sync();
  f.bridge.status = { state: 'playing', current: battle };
  f.sync();
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'after');
  const next = item('lance-dans-karafun', song(7, 'Titre suivant'), 'Léa');
  f.bridge.queue = [next];
  // Transition : KaraFun dit « lecture » sans nommer de titre. Le premier de
  // la file n'est pas sur scène : la pause continue.
  f.bridge.status = { state: 'playing', current: null };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'after');
  // La Battle elle-même, revue sans son mode : ce n'est pas un titre suivant.
  const again = item('battle-uuid', choice, '');
  f.bridge.queue = [again];
  f.bridge.status = { state: 'playing', current: again };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'after');
  f.bridge.queue = [next];
  f.bridge.status = { state: 'playing', current: next };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'released');
});

test('une Battle créée directement dans KaraFun suspend aussi la lecture du titre suivant', () => {
  const f = harness();
  f.settings.auto = true;
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 0;
  f.settings.pushDelaySec = 0;
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(alice, song(99, 'Après la Battle native'));
  const native = battleItem('native-battle', song(5091, 'Battle native'));
  f.bridge.queue = [native];
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued');
  assert.equal(f.battleVote.view().phase, 'cooldown',
    'une Battle créée au bar bloque aussi les votes');
  assert.equal(f.battleVote.view().cooldownUntil, null,
    'le délai entre Battles ne part qu’à la fin de la Battle');
  assert.equal(f.adds.length, 0);
  f.setIdleSince(Date.now() - 9_000);
  f.sync();
  assert.equal(f.plays.length, 0, 'le bar laisse les participants rejoindre depuis le QR');
  f.bridge.status = { state: 'playing', current: native };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'playing');
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'after');
  assert.ok(f.battleVote.view().cooldownUntil > Date.now(), 'le délai démarre à la fin de la Battle');
  assert.equal(f.adds.length, 0, 'aucun nouveau titre envoyé avant que le bar reprenne');
  f.battleVote.updateAutomation('resuming');
  f.setEmptySince(Date.now() - 2_000);
  f.sync();
  assert.equal(f.adds.length, 1, 'la reprise manuelle envoie le titre prévu');
  const next = item('apres-native', song(99, 'Après la Battle native'), f.adds[0].singer);
  f.bridge.queue = [next];
  f.sync();
  assert.equal(f.plays.length, 1, 'la lecture ne reprend qu’après confirmation de la commande');
  f.bridge.status = { state: 'playing', current: next };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'released');
});

// Vrai KaraFun, 25 décembre 2026 : « Lecture » partie 1 ms après l'arrivée du
// titre, pendant son chargement, a été ignorée ; il est resté chargé, en pause.
test('la reprise après Battle redemande une fois « Lecture » à un titre chargé qui ne part pas', () => {
  const f = harness();
  f.battleVote.observeExternalBattle(battleItem('battle-reprise', song(5091, 'Battle')));
  f.battleVote.updateAutomation('after');
  f.battleVote.updateAutomation('resuming');
  const next = item('titre-suivant', song(99, 'Titre suivant'), 'Le bar');
  f.bridge.queue = [next];
  f.bridge.seenLoading = () => true;
  f.bridge.status = { state: 'idle', kcsState: 1, current: next };
  f.sync();
  assert.equal(f.plays.length, 1);
  const later = () => { f.battleVote.automation.resumePlaySentAt -= 2_000; f.sync(); };
  f.bridge.status = { state: 'idle', kcsState: 3, current: next };
  f.sync();
  assert.equal(f.plays.length, 1, 'KaraFun a le temps de lancer le titre');
  f.bridge.status = { state: 'loading', kcsState: 2, current: next };
  later();
  assert.equal(f.plays.length, 1, 'rien pendant le chargement');
  f.bridge.status = { state: 'idle', kcsState: 3, current: next };
  const sentAt = f.battleVote.automation.resumePlaySentAt;
  f.battleVote.automation.resumePlaySentAt = sentAt - 3_600_000;
  f.sync();
  assert.equal(f.plays.length, 1, 'geste du bar trop ancien : rien ne part');
  f.battleVote.automation.resumePlaySentAt = sentAt;
  f.sync();
  assert.equal(f.plays.length, 2, 'titre chargé et arrêté : « Lecture » repart');
  later();
  assert.equal(f.plays.length, 2, 'une seule fois');
  f.bridge.status = { state: 'playing', kcsState: 4, current: next };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'released');
});

test('une Battle native interrompt un vote en attente sans envoyer une seconde Battle', () => {
  const f = harness();
  const choice = song(5091, 'Battle votée');
  f.battleVote.propose({ personId: 'client', personName: 'Client', eligiblePersonIds: ['client'],
    songs: [choice], proposerChoice: choice.songId });
  f.bridge.queue = [battleItem('native-other', song(5092, 'Battle du bar'))];
  f.sync();
  assert.equal(f.battleVote.view().automation.queueId, 'native-other');
  assert.equal(f.battleVote.view().selectedSong.title, 'Battle du bar');
  assert.equal(f.battleAdds.length, 0, 'la Battle votée est supplantée sans doublon');
});

test('un QueueEvent arrivé avant StatusEvent ne conclut pas prématurément la Battle', () => {
  const f = harness();
  const old = item('ancien', song(88, 'Ancien titre'), 'Le bar');
  const battle = battleItem('native-transition', song(5091, 'Battle'));
  f.bridge.queue = [old, battle];
  f.bridge.status = { state: 'playing', current: old };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued');
  f.bridge.queue = [old];
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued',
    'la disparition de la file attend la mise à jour de la lecture');
  f.bridge.queue = [battle];
  f.bridge.status = { state: 'playing', current: battle };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'playing');
});

test('la reprise après Battle refuse une file vide et ne déclenche pas un futur titre ajouté plus tard', async () => {
  const f = harness();
  f.battleVote.observeExternalBattle(battleItem('native-empty', song(5091, 'Battle')));
  f.battleVote.updateAutomation('after');
  await assert.rejects(f.staffPlay(), /Aucun titre suivant/);
  assert.equal(f.battleVote.view().automation.status, 'after');
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(p, song(100, 'Nouveau titre'));
  assert.equal(f.battleVote.view().automation.status, 'after',
    'ajouter un titre après le clic refusé ne libère pas la pause');
  await f.staffPlay();
  assert.equal(f.battleVote.view().automation.status, 'resuming');
});

test('la reprise après Battle refuse un titre local si l’envoi automatique est désactivé', async () => {
  const f = harness();
  f.settings.auto = false;
  f.battleVote.observeExternalBattle(battleItem('native-disabled', song(5091, 'Battle')));
  f.battleVote.updateAutomation('after');
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(p, song(101, 'Titre local'));
  await assert.rejects(f.staffPlay(), /envoi automatique/i);
  assert.equal(f.battleVote.view().automation.status, 'after');
  f.settings.auto = true;
  await f.staffPlay();
  assert.equal(f.battleVote.view().automation.status, 'resuming');
});

test('une Battle manuelle organisée ne libère la suite qu’après les résultats', async () => {
  const f = harness();
  f.settings.auto = true;
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(p, song(101, 'Titre après Battle'));
  f.battleVote.propose({ personId: 'client', personName: 'Client', eligiblePersonIds: ['client'],
    songs: [song(5091, 'Battle')] });
  f.battleVote.updateAutomation('failed', 'Mode distant indisponible');
  f.battleVote.resolve({ outcome: 'done' });
  assert.equal(f.battleVote.view().automation.status, 'manual');
  f.sync();
  assert.equal(f.adds.length, 0, 'la chanson suivante ne part pas pendant les connexions');
  await assert.rejects(f.staffPlay(), /Battle/);
  await f.finishBattle();
  assert.equal(f.battleVote.view().automation.status, 'after');
});

test('une Battle manuelle reconnue par KaraFun revient au suivi automatique de sa fin', () => {
  const f = harness();
  const choice = song(5091, 'Battle du bar');
  f.battleVote.propose({ personId: 'client', personName: 'Client', eligiblePersonIds: ['client'],
    songs: [choice] });
  f.battleVote.updateAutomation('failed', 'Accusé absent');
  f.battleVote.resolve({ outcome: 'done' });
  const native = battleItem('manual-confirmed', choice);
  f.bridge.queue = [native];
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued');
  assert.equal(f.battleVote.view().automation.queueId, 'manual-confirmed');
  f.bridge.status = { state: 'playing', current: native };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'playing');
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'after');
});

test('la lecture automatique ne lance pas une Battle ou un titre ajouté directement dans KaraFun', () => {
  const f = harness();
  f.settings.auto = false;
  f.settings.autoPlay = true;
  f.settings.playDelaySec = 8;
  const native = item('battle-manuelle', song(88, 'Battle collective'), 'La salle');
  f.bridge.queue = [native];
  f.sync();
  assert.equal(f.publicState(null, '1').queue[0].ours, false,
    'le titre KaraFun manuel est identifiable dans la vue');
  f.setIdleSince(Date.now() - 9_000);
  f.sync();
  assert.equal(f.plays.length, 0, 'la Battle attend que le bar laisse les invités rejoindre');

  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(89, 'Titre FileKaraoke');
  f.sched.chooseSong(p, s);
  const sel = f.sched.select();
  f.sched.commit(sel);
  const ours = item('notre-titre', s, sel.label);
  f.tracked().push({ queueId: ours.queueId, sel, addedAt: Date.now(), startedAt: null });
  f.bridge.queue = [native, ours];
  f.sync();
  f.setIdleSince(Date.now() - 9_000);
  f.sync();
  assert.equal(f.plays.length, 0, 'un titre du helper derrière une Battle ne la lance pas');

  f.bridge.queue = [ours];
  f.sync();
  assert.equal(f.plays.length, 0, 'le délai redémarre quand le prochain titre change');
  f.setIdleSince(Date.now() - 9_000);
  f.sync();
  assert.equal(f.plays.length, 1, 'un titre confirmé du helper garde la lecture automatique');

  f.tracked()[0].cancelled = true;
  f.sync();
  f.setIdleSince(Date.now() - 9_000);
  f.sync();
  assert.equal(f.plays.length, 1, 'un titre en cours de retrait ne redémarre pas');
});

test('Suivant sur un titre chargé mais jamais joué ne renvoie pas ce titre', () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(101);
  f.sched.chooseSong(p, s);
  f.sync();
  assert.equal(f.adds.length, 1);
  // KaraFun confirme l’ajout, puis charge le titre sans le jouer (state 3 normalisé idle).
  f.bridge.queue = [item('uuid-1', s, f.adds[0].singer)];
  f.bridge.status = { state: 'idle', current: item('uuid-1', s, f.adds[0].singer) };
  f.sync();
  assert.equal(f.tracked().length, 1);
  // Le bouton Suivant de KaraFun enlève le titre chargé. Aucun Play n’a été observé.
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.adds.length, 1, 'le même morceau repart automatiquement après Suivant');
  assert.equal(f.tracked().length, 0);
  assert.equal(p.song, null, 'le titre sauté ne doit pas redevenir un titre prêt à jouer');
});

test('un choix reçu pendant l’accusé de réception du précédent reste en attente', () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Marine', headcount: 1 });
  const first = song(201, 'Premier titre');
  const second = song(202, 'Deuxième titre');
  f.sched.chooseSong(p, first);
  f.sync(); // ajout lancé, accusé de réception encore attendu
  f.sched.chooseSong(p, second);
  f.bridge.queue = [item('uuid-2', first, f.adds[0].singer)];
  f.sync(); // accusé de réception du premier titre
  assert.equal(p.song?.songId, second.songId, 'commit() a effacé le nouveau choix');
  assert.equal(f.sched.select()?.song.songId, second.songId);
});

test('un titre identique ajouté par une autre télécommande ne confirme pas notre envoi', () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(203, 'Même titre');
  f.sched.chooseSong(p, s);
  f.sync();
  f.bridge.queue = [item('externe', s, 'Autre personne')];
  f.sync();
  assert.equal(f.tracked().length, 0, 'la chanson externe a été attribuée à Alice');
  assert.ok(f.pending(), 'notre ajout attend encore sa confirmation');
  f.bridge.queue.push(item('notre-uuid', s, f.adds[0].singer));
  f.sync();
  assert.equal(f.tracked()[0]?.queueId, 'notre-uuid');
});

test('un ajout non confirmé n’est jamais renvoyé et une confirmation tardive le rapproche', () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(p, song(250));
  f.sync();
  assert.equal(f.adds.length, 1);
  f.pending().at = Date.now() - 16000;
  f.sync();
  assert.equal(f.settings.auto, true);
  assert.ok(f.pending(), 'la tentative reste traçable');
  f.sync();
  assert.equal(f.adds.length, 1, 'une réponse absente ne prouve pas que KaraFun a refusé la première commande');
  f.bridge.queue = [item('retardee', song(250), f.adds[0].singer)];
  f.sync();
  assert.equal(f.tracked()[0]?.queueId, 'retardee', 'une confirmation tardive est attribuée à la tentative initiale');
  assert.equal(f.pending(), null);
  assert.equal(f.settings.auto, true);
});

test('reset pendant la déconnexion conserve la piste à retirer jusqu’à la reconnexion', () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(260, 'À retirer');
  f.sched.chooseSong(p, s);
  f.sync();
  assert.equal(f.adds.length, 1);
  f.bridge.queue = [item('uuid-reset', s, f.adds[0].singer)];
  f.sync();
  assert.equal(f.tracked().length, 1);
  assert.equal(f.tracked()[0].startedAt, null, 'la piste est encore à venir');

  f.bridge.ready = false;
  f.bridge.connected = false;
  f.bridge.queue = []; // la file distante n’est plus consultable
  const reset = f.clearEvening();
  assert.equal(reset.removalPending, 1);
  assert.equal(reset.removalRequests, 0, 'aucun retrait ne peut être confirmé hors connexion');
  assert.equal(f.settings.auto, false, 'aucun nouvel envoi automatique pendant le retrait différé');
  assert.equal(f.sched.tables.size, 1, 'Le groupe En solo est prêt pour la nouvelle soirée.');
  assert.equal(f.sched.table('Comptoir', false)?.name, 'En solo');
  assert.equal(f.sched.people.size, 0);
  assert.equal(f.tracked().length, 1, 'la piste envoyée reste suivie malgré le reset');
  assert.equal(f.tracked()[0].cancelled, true);
  assert.deepEqual(f.removes, []);
  const saved = snapshotNight({ scheduler: f.sched, access: f.access,
    settings: f.settings, tracked: f.tracked() });
  const resumedSettings = { ...f.settings };
  const resumed = restoreNight(saved, { scheduler: new Scheduler(),
    access: new TableAccess(), settings: resumedSettings });
  assert.equal(resumed.tracked[0].cancelled, true,
    'le retrait différé reste suivi après restauration de la soirée');
  assert.equal(resumedSettings.auto, false);

  f.bridge.ready = true;
  f.bridge.connected = true;
  f.bridge.queue = [item('uuid-reset', s, f.adds[0].singer)];
  f.sync();
  assert.deepEqual(f.removes, ['uuid-reset'], 'le retrait est demandé à KaraFun après reconnexion');
  assert.equal(f.tracked().length, 1, 'la piste attend la confirmation de son retrait');
  f.sync();
  assert.equal(f.removes.length, 1, 'pas de commandes répétées tant que le délai de vérification court');
  f.bridge.queue = [];
  f.sync();
  assert.equal(f.tracked().length, 0, 'le suivi finit quand KaraFun confirme la disparition');
  assert.equal(f.adds.length, 1, 'aucun titre ne repart après le reset');
});

test('vider la file conserve les tables, les téléphones et l’historique mais retire listes et duos', () => {
  const f = harness();
  f.settings.auto = false;
  const a = f.sched.join({ tableId: '1', name: 'Alice', headcount: 2 });
  f.sched.table('2').headcount = 1;
  f.access.issue('2');
  const b = f.sched.join({ tableId: '2', name: 'Bob' });
  f.sched.chooseSong(a, song(401), 'append');
  f.sched.chooseSong(a, song(402), 'append');
  f.sched.inviteDuet(a, b.id, song(403));
  f.sched.chooseSong(b, song(404));
  a.sung = 2;
  a.privateNote = 't-shirt rouge';
  const token = a.token, qr = f.access.get('1');
  const result = f.clearQueue();
  assert.equal(result.removedLocalSongs, 4);
  assert.equal(f.sched.tables.size, 2);
  assert.equal(f.access.get('1'), qr);
  assert.equal(f.sched.person(token), a);
  assert.equal(a.sung, 2);
  assert.equal(a.privateNote, 't-shirt rouge');
  assert.equal(f.sched.Q.length, 0);
  assert.equal(f.sched.songsOf(a).length, 0);
  assert.equal(f.sched.songsOf(b).length, 0);
  assert.equal(b.invite, null);
  assert.equal(f.publicState(a, '1').queue.length, 0);
  f.sched.chooseSong(a, song(405));
  assert.equal(f.sched.Q[0], a.id, 'un nouveau choix repart dans une file fraîche');
});

test('vider pendant un envoi non confirmé retire son accusé tardif sans renvoyer le titre', () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Marine', headcount: 1 });
  p.sung = 1; // un vrai passage antérieur ne doit pas être débité par ce retrait
  p.lastAppearanceTurn = 1;
  f.sched.appearanceSerial = 1;
  const s = song(411);
  f.sched.chooseSong(p, s);
  f.sync();
  assert.equal(f.adds.length, 1);
  f.clearQueue();
  assert.equal(f.pending()?.cancelled, true);
  assert.equal(p.song, null);
  f.bridge.queue = [item('tardif', s, f.adds[0].singer)];
  f.sync();
  assert.equal(f.pending(), null);
  assert.deepEqual(f.removes, ['tardif']);
  assert.equal(p.sung, 1, 'un accusé annulé sans commit ne débite pas un vrai passage antérieur');
  assert.equal(p.lastAppearanceTurn, 1);
  assert.equal(f.sched.appearanceSerial, 1);
  f.bridge.queue = [];
  f.sync();
  assert.equal(f.tracked().length, 0);
  assert.equal(f.settings.queueClearPending, false);
  assert.equal(f.adds.length, 1);
});

test('un accusé tardif déjà sur scène pendant le vidage continue et compte comme un passage', () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Marine', headcount: 1 });
  const s = song(415);
  f.sched.chooseSong(p, s);
  f.sync();
  f.clearQueue();
  const stage = item('tardif-sur-scene', s, f.adds[0].singer);
  f.bridge.queue = [stage];
  f.bridge.status = { state: 'playing', current: stage };
  f.sync();
  assert.deepEqual(f.removes, [], 'La chanson déjà en lecture ne doit pas être interrompue.');
  assert.equal(f.tracked()[0].startedAt > 0, true);
  assert.equal(p.sung, 1, 'Le passage chanté doit rester dans l’historique.');
  assert.equal(f.sched.Q.length, 0, 'Le vidage ne recrée pas son ticket.');
});

test('vider conserve le titre sur scène et retire les titres KaraFun manuels suivants', () => {
  const f = harness();
  f.settings.auto = false;
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(421);
  f.sched.chooseSong(p, s);
  const sel = f.sched.select();
  f.sched.commit(sel);
  const stage = item('sur-scene', s, sel.label);
  const manual = item('manuel', song(422), 'Invité manuel');
  f.tracked().push({ queueId: stage.queueId, sel, addedAt: Date.now(), startedAt: null });
  f.bridge.queue = [stage, manual];
  f.bridge.status = { state: 'playing', current: stage };
  f.sync();
  const result = f.clearQueue();
  assert.equal(result.currentStillPlaying, true);
  assert.equal(result.otherKaraFunSongs, 1);
  assert.deepEqual(f.removes, ['manuel']);
  assert.equal(f.tracked()[0].cancelled, undefined);
  assert.equal(p.sung, 1);
  assert.equal(f.sched.Q.length, 0);
  f.bridge.queue = [stage];
  f.sync();
  assert.equal(f.settings.queueClearPending, false);
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.tracked().length, 0);
  assert.equal(p.sung, 1);
  assert.equal(f.sched.Q.length, 0);
});

test('vider hors connexion garde les retraits à faire dans la sauvegarde', () => {
  const f = harness();
  f.settings.auto = false;
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(431);
  f.sched.chooseSong(p, s);
  const sel = f.sched.select();
  f.sched.commit(sel);
  f.tracked().push({ queueId: 'attente', sel, addedAt: Date.now(), startedAt: null });
  f.bridge.ready = false;
  const result = f.clearQueue();
  assert.equal(result.awaitingKaraFun, true);
  assert.equal(f.settings.queueClearPending, true);
  assert.equal(f.tracked()[0].cancelled, true);
  assert.deepEqual(f.removes, []);
  const saved = snapshotNight({ scheduler: f.sched, access: f.access,
    settings: f.settings, tracked: f.tracked() });
  const resumedSettings = { ...f.settings };
  const resumed = restoreNight(saved, { scheduler: new Scheduler(), access: new TableAccess(),
    settings: resumedSettings });
  assert.equal(resumedSettings.queueClearPending, true);
  assert.equal(resumed.tracked[0].cancelled, true);
  f.bridge.ready = true;
  f.bridge.queue = [item('attente', s, sel.label), item('manuel-deconnecte', song(432), 'Autre téléphone')];
  f.bridge.status = { state: 'idle' };
  f.sync();
  assert.deepEqual(new Set(f.removes), new Set(['attente', 'manuel-deconnecte']));
  f.bridge.queue = [];
  f.sync();
  assert.equal(f.settings.queueClearPending, false);
});

test('vider sans KaraFun : le bar arrête l’attente, seuls nos titres annulés quittent KaraFun au retour', async () => {
  const f = harness();
  f.settings.auto = false;
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(441);
  f.sched.chooseSong(p, s);
  const sel = f.sched.select();
  f.sched.commit(sel);
  f.tracked().push({ queueId: 'deja-envoye', sel, addedAt: Date.now(), startedAt: null });
  const bridge = f.bridge;
  f.setBridge(null); // pas de code KaraFun, ou KaraFun fermé : sync() ne peut rien conclure
  const result = f.clearQueue();
  assert.equal(result.awaitingKaraFun, true);
  assert.equal(result.karafunOffline, true, 'la page du bar doit savoir que rien n’a été retiré de KaraFun');
  for (let i = 0; i < 50; i++) f.sync();
  assert.equal(f.settings.queueClearPending, true, 'sans KaraFun, le vidage attend sa reconnexion');
  const stopped = await f.handle('POST /api/staff/queue-clear-stop', {});
  assert.deepEqual({ ...stopped }, { ok: true, wasPending: true });
  assert.equal(f.settings.queueClearPending, false, 'le bar peut toujours sortir de l’attente, même sans KaraFun');
  assert.equal(f.settings.auto, false, 'arrêter le vidage ne réactive pas l’envoi automatique');
  assert.ok(f.sched.log.some(line => /arrêté le vidage de KaraFun/.test(line.msg)));
  assert.deepEqual({ ...await f.handle('POST /api/staff/queue-clear-stop', {}) }, { ok: true, wasPending: false },
    'un second clic (ou une page en retard) ne change rien');
  // KaraFun revient : notre titre annulé part toujours, le titre ajouté à la main reste.
  f.setBridge(bridge);
  bridge.queue = [item('deja-envoye', s, sel.label), item('manuel', song(442), 'Invité manuel')];
  bridge.status = { state: 'idle' };
  f.sync();
  assert.deepEqual(f.removes, ['deja-envoye']);
  bridge.queue = [item('manuel', song(442), 'Invité manuel')];
  f.sync();
  assert.equal(f.tracked().length, 0);
  assert.deepEqual(f.removes, ['deja-envoye'], 'le titre ajouté directement dans KaraFun n’est jamais retiré');
  assert.equal(f.settings.queueClearPending, false);
});

test('KaraFun garde un titre après le vidage : arrêter le vidage cesse les retraits et l’envoi reprend file vide', async () => {
  const f = harness();
  f.settings.auto = true;
  f.settings.pushDelaySec = 0;
  const manual = item('manuel-tenace', song(451), 'Invité manuel');
  f.bridge.queue = [manual];
  f.bridge.status = { state: 'idle' };
  f.sync();
  const result = f.clearQueue();
  assert.equal(result.karafunOffline, false);
  assert.deepEqual(f.removes, ['manuel-tenace']);
  f.sync(); // KaraFun ignore le retrait (droits, titre chargé…)
  assert.equal(f.settings.queueClearPending, true);
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(p, song(452));
  f.sync();
  assert.equal(f.adds.length, 0, 'rien ne part pendant le vidage');
  assert.deepEqual({ ...await f.handle('POST /api/staff/queue-clear-stop', {}) }, { ok: true, wasPending: true });
  assert.equal(f.settings.queueClearPending, false);
  assert.equal(f.settings.auto, true);
  f.sync();
  assert.deepEqual(f.removes, ['manuel-tenace'], 'le titre gardé par KaraFun n’est plus retiré');
  assert.equal(f.adds.length, 0, 'il reste devant : rien ne part tant que KaraFun le garde');
  f.bridge.queue = [];
  f.setEmptySince(Date.now() - 5000);
  f.sync();
  assert.equal(f.adds.length, 1, 'file KaraFun vide : le nouveau choix part');
  assert.equal(f.adds[0].songId, 452);
});

test('vidage arrêté sans KaraFun : la chanson déjà sur scène au retour finit normalement son passage', async () => {
  const f = harness();
  f.settings.auto = false;
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(471);
  f.sched.chooseSong(p, s);
  const sel = f.sched.select();
  f.sched.commit(sel);
  f.tracked().push({ queueId: 'scene', sel, addedAt: Date.now(), startedAt: null });
  const bridge = f.bridge;
  f.setBridge(null); // KaraFun perdu : le vidage ne voit pas la scène et annule ce titre
  f.clearQueue();
  assert.equal(f.tracked()[0].cancelled, true);
  await f.handle('POST /api/staff/queue-clear-stop', {});
  const stage = item('scene', s, sel.label);
  f.setBridge(bridge);
  bridge.queue = [stage];
  bridge.status = { state: 'playing', current: stage };
  f.sync();
  assert.deepEqual(f.removes, [], 'la chanson en lecture n’est pas interrompue');
  assert.equal(f.tracked()[0].cancelled, false, 'elle ne compte plus comme un retrait en attente');
  bridge.queue = [];
  bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.tracked().length, 0);
  assert.ok(f.sched.stageHistory.at(-1)?.endedAt, 'le passage chanté se termine dans l’historique');
  assert.ok(!f.sched.log.some(line => /Retrait KaraFun confirmé/.test(line.msg)), 'pas de faux retrait confirmé');
  assert.equal(p.sung, 1);
});

test('vidage arrêté pendant un envoi : l’accusé déjà sur scène compte sans remettre le chanteur dans la file', async () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Marine', headcount: 1 });
  const s = song(481);
  f.sched.chooseSong(p, s);
  f.sync();
  assert.equal(f.adds.length, 1);
  f.bridge.ready = false; // KaraFun perdu avant l'accusé
  f.clearQueue();
  await f.handle('POST /api/staff/queue-clear-stop', {});
  const stage = item('accuse-scene', s, f.adds[0].singer);
  f.bridge.ready = true;
  f.bridge.queue = [stage];
  f.bridge.status = { state: 'playing', current: stage };
  f.sync();
  assert.deepEqual(f.removes, [], 'la chanson en lecture n’est pas interrompue');
  assert.equal(f.tracked()[0].startedAt > 0, true);
  assert.equal(p.sung, 1);
  assert.equal(f.sched.Q.length, 0, 'le vidage ne recrée pas son ticket');
});

test('vidage arrêté pendant un envoi : un nouveau choix fait avant l’accusé garde sa place dans la file', async () => {
  const f = harness();
  f.settings.pushDelaySec = 0;
  const p = f.sched.join({ tableId: '1', name: 'Marine', headcount: 1 });
  const s = song(491);
  f.sched.chooseSong(p, s);
  f.sync();
  assert.equal(f.adds.length, 1);
  f.bridge.ready = false; // KaraFun perdu avant l'accusé
  f.clearQueue();
  await f.handle('POST /api/staff/queue-clear-stop', {});
  f.sched.chooseSong(p, song(492)); // nouveau choix avant le retour de KaraFun
  const stage = item('accuse-scene', s, f.adds[0].singer);
  f.bridge.ready = true;
  f.bridge.queue = [stage];
  f.bridge.status = { state: 'playing', current: stage };
  f.sync();
  assert.deepEqual(f.removes, []);
  assert.equal(p.song?.songId, 492);
  assert.ok(f.sched.Q.includes(p.id), 'le nouveau choix garde son ticket');
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.setEmptySince(Date.now() - 5000);
  f.sync();
  f.sync();
  assert.equal(f.adds.at(-1).songId, 492, 'le nouveau choix part une fois la scène libre');
});

test('vidage enregistré par l’ancienne version puis arrêté : la chanson sur scène reste protégée', async () => {
  const f = harness();
  f.settings.auto = false;
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(495);
  f.sched.chooseSong(p, s);
  const sel = f.sched.select();
  f.sched.commit(sel);
  // Soirée restaurée d'avant ce correctif : drapeau levé, titre annulé sans repère.
  f.settings.queueClearPending = true;
  f.tracked().push({ queueId: 'ancien', sel, addedAt: Date.now(), startedAt: null, cancelled: true, removeRequestedAt: 0 });
  const bridge = f.bridge;
  f.setBridge(null);
  await f.handle('POST /api/staff/queue-clear-stop', {});
  const stage = item('ancien', s, sel.label);
  f.setBridge(bridge);
  bridge.queue = [stage];
  bridge.status = { state: 'playing', current: stage };
  f.sync();
  assert.deepEqual(f.removes, []);
  assert.equal(f.tracked()[0].cancelled, false, 'la chanson en lecture compte comme un passage');
  bridge.queue = [];
  bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.ok(f.sched.stageHistory.at(-1)?.endedAt);
  assert.ok(!f.sched.log.some(line => /Retrait KaraFun confirmé/.test(line.msg)));
});

test('vidage arrêté pendant un envoi : l’accusé retiré mais lancé quand même dans KaraFun compte comme un passage', async () => {
  const f = harness();
  const p = f.sched.join({ tableId: '1', name: 'Marine', headcount: 1 });
  const s = song(497);
  f.sched.chooseSong(p, s);
  f.sync();
  assert.equal(f.adds.length, 1);
  f.bridge.ready = false; // KaraFun perdu avant l'accusé
  f.clearQueue();
  await f.handle('POST /api/staff/queue-clear-stop', {});
  const ack = item('accuse-attente', s, f.adds[0].singer);
  f.bridge.ready = true;
  f.bridge.queue = [ack];
  f.bridge.status = { state: 'idle' };
  f.sync();
  assert.deepEqual(f.removes, ['accuse-attente'], 'l’accusé tardif est retiré');
  assert.equal(p.sung, 0);
  f.bridge.status = { state: 'playing', current: ack }; // KaraFun le lance quand même
  f.sync();
  assert.equal(f.tracked()[0].cancelled, false, 'la chanson en lecture n’est plus un retrait');
  assert.equal(p.sung, 1, 'le passage chanté compte');
  assert.ok(!f.sched.Q.includes(p.id), 'pas de ticket vide recréé');
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.tracked().length, 0);
  assert.ok(f.sched.stageHistory.at(-1)?.endedAt, 'le passage se termine dans l’historique');
  assert.ok(!f.sched.log.some(line => /Retrait KaraFun confirmé/.test(line.msg)), 'pas de faux retrait confirmé');
  assert.equal(p.sung, 1, 'compté une seule fois');
});

test('vidage arrêté : l’accusé retiré puis lancé ne retire pas le ticket d’un nouveau choix', async () => {
  const f = harness();
  f.settings.pushDelaySec = 0;
  const p = f.sched.join({ tableId: '1', name: 'Marine', headcount: 1 });
  const s = song(499);
  f.sched.chooseSong(p, s);
  f.sync();
  f.bridge.ready = false;
  f.clearQueue();
  await f.handle('POST /api/staff/queue-clear-stop', {});
  const ack = item('accuse-nouveau', s, f.adds[0].singer);
  f.bridge.ready = true;
  f.bridge.queue = [ack];
  f.bridge.status = { state: 'idle' };
  f.sync();
  f.sched.chooseSong(p, song(500)); // nouveau choix pendant que l'accusé attend son retrait
  f.bridge.status = { state: 'playing', current: ack };
  f.sync();
  assert.equal(p.sung, 1);
  assert.ok(f.sched.Q.includes(p.id), 'le nouveau choix garde son ticket');
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.setEmptySince(Date.now() - 5000);
  f.sync();
  f.sync();
  assert.equal(f.adds.at(-1).songId, 500, 'le nouveau choix part une fois la scène libre');
});

for (const [name, onStage] of [['retiré puis lancé', false], ['arrivé sur scène', true]]) {
  test(`nouvelle soirée : l’accusé tardif d’un envoi de la soirée close (${name}) ne compte pas dans la nouvelle`, () => {
    const f = harness();
    const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
    const s = song(onStage ? 502 : 501);
    f.sched.chooseSong(p, s);
    f.sync();
    assert.equal(f.adds.length, 1);
    f.bridge.ready = false; // KaraFun perdu avant l'accusé
    f.clearQueue();
    f.clearEvening();
    const fresh = { serial: f.sched.appearanceSerial, last: f.sched.lastGroup, served: f.sched.tableServeCounts.size };
    const ack = item('accuse-ancienne-soiree', s, f.adds[0].singer);
    f.bridge.ready = true;
    f.bridge.queue = [ack];
    f.bridge.status = onStage ? { state: 'playing', current: ack } : { state: 'idle' };
    f.sync();
    if (!onStage) {
      assert.deepEqual(f.removes, ['accuse-ancienne-soiree']);
      f.bridge.status = { state: 'playing', current: ack }; // KaraFun le lance quand même
      f.sync();
    }
    assert.deepEqual(f.removes, onStage ? [] : ['accuse-ancienne-soiree'], 'la chanson en lecture continue');
    assert.equal(f.sched.appearanceSerial, fresh.serial, 'pas de passage compté pour la soirée close');
    assert.equal(f.sched.lastGroup, fresh.last);
    assert.equal(f.sched.tableServeCounts.size, fresh.served);
  });
}

test('Supprimer toutes les tables après un vidage hors connexion : la chanson sur scène au retour finit son passage', () => {
  const f = harness();
  f.settings.auto = false;
  const p = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const s = song(498);
  f.sched.chooseSong(p, s);
  const sel = f.sched.select();
  f.sched.commit(sel);
  f.tracked().push({ queueId: 'scene-soiree', sel, addedAt: Date.now(), startedAt: null });
  f.bridge.ready = false; // le vidage ne voit pas la scène
  f.clearQueue();
  f.clearEvening();
  assert.equal(f.settings.queueClearPending, false);
  const stage = item('scene-soiree', s, sel.label);
  f.bridge.ready = true;
  f.bridge.queue = [stage];
  f.bridge.status = { state: 'playing', current: stage };
  f.sync();
  assert.deepEqual(f.removes, [], 'la chanson en lecture n’est pas interrompue');
  assert.equal(f.tracked()[0].cancelled, false);
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.tracked().length, 0);
  assert.ok(!f.sched.log.some(line => /Retrait KaraFun confirmé/.test(line.msg)), 'pas de faux retrait confirmé');
});

test('Supprimer toutes les tables termine un vidage resté en attente de KaraFun', () => {
  const f = harness();
  f.settings.auto = false;
  f.bridge.ready = false;
  f.clearQueue();
  assert.equal(f.settings.queueClearPending, true);
  const reset = f.clearEvening();
  assert.equal(reset.karafunOffline, true, 'la page du bar doit dire de vérifier la file KaraFun');
  assert.equal(f.settings.queueClearPending, false, 'une nouvelle soirée ne garde pas le vidage de la précédente');
  // Le lendemain, le bar met des titres directement dans KaraFun puis connecte la file.
  f.bridge.ready = true;
  f.bridge.queue = [item('dj-1', song(461), 'DJ'), item('dj-2', song(462), 'DJ')];
  f.bridge.status = { state: 'idle' };
  f.sync();
  assert.deepEqual(f.removes, [], 'les titres de la nouvelle soirée restent dans KaraFun');
});

test('une seule personne reçoit Je suis là : la prochaine après la scène, jamais celle qui chante', () => {
  const f = harness();
  f.settings.auto = false;
  f.settings.pushDelaySec = 0;
  f.sched.table('2').headcount = 1; f.access.issue('2');
  f.sched.table('3').headcount = 1; f.access.issue('3');
  const a = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const b = f.sched.join({ tableId: '2', name: 'Sebastiano' });
  const c = f.sched.join({ tableId: '3', name: 'Chloé' });
  f.sched.chooseSong(a, song(501));
  f.sched.chooseSong(b, song(502));
  f.sched.chooseSong(c, song(503));
  const sel = f.sched.select();
  f.sched.commit(sel);
  const stage = item('scene-presence', sel.song, sel.label);
  f.tracked().push({ queueId: stage.queueId, sel, addedAt: Date.now(), startedAt: Date.now() });
  f.bridge.queue = [stage];
  f.bridge.status = { state: 'playing', current: stage };
  f.sched.opts.requirePresence = true;
  f.sched.confirm(c); // une confirmation trop tôt ne doit pas faire doubler Sebastiano
  let view = f.publicState(b, '2');
  assert.equal(view.stage.ids[0], a.id);
  assert.equal(view.tablePeople[0].needConfirm, true,
    'Sebastiano est absent de la file et ne reçoit aucune demande.');
  assert.equal(view.queue[0].ids[0], b.id, 'le titre retenu doit rester visible en premier');
  assert.equal(f.publicState(a, '1').tablePeople[0].needConfirm, false);
  assert.equal(f.publicState(c, '3').tablePeople[0].needConfirm, false,
    'ne pas demander la présence deux ou trois chansons en avance');
  f.settings.auto = true;
  f.sync();
  assert.equal(f.adds.length, 0, 'Chloé confirmée a sauté le tour de Sebastiano non confirmé.');
  f.sched.confirm(b);
  f.sync();
  assert.equal(f.adds[0]?.songId, 502, 'après confirmation, Sebastiano part bien avant Chloé');
  f.bridge.queue = [stage, item('confirme-presence', song(502), f.adds[0].singer)];
  f.sync();
  view = f.publicState(b, '2');
  assert.equal(view.tablePeople[0].needConfirm, false);
  assert.equal(f.publicState(c, '3').tablePeople[0].needConfirm, false,
    'Chloé attend que Sebastiano soit réellement sur scène.');
  c.confirmedAt = 0; // l'ancienne confirmation anticipée n'est plus valide
  f.bridge.queue = [item('confirme-presence', song(502), f.adds[0].singer)];
  f.bridge.status = { state: 'playing', current: f.bridge.queue[0] };
  f.sync();
  assert.equal(f.publicState(c, '3').tablePeople[0].needConfirm, true,
    'la notification arrive quand Chloé devient la prochaine après Sebastiano');
});

test('avant la première chanson, seule la première personne peut confirmer sa présence', () => {
  const f = harness();
  f.settings.auto = false;
  f.sched.opts.requirePresence = true;
  f.sched.table('2').headcount = 1; f.access.issue('2');
  const a = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const b = f.sched.join({ tableId: '2', name: 'Bob' });
  f.sched.chooseSong(a, song(510));
  f.sched.chooseSong(b, song(511));
  assert.equal(f.publicState(a, '1').tablePeople[0].needConfirm, true);
  assert.equal(f.publicState(b, '2').tablePeople[0].needConfirm, false);
  assert.equal(f.publicState(a, '1').queue[0].ids[0], a.id);
});

classicTest('le bar notifie Je suis là sans attendre Timefold, et son résultat ne change pas la personne notifiée', async () => {
  const f = harness();
  f.settings.auto = false;
  f.sched.opts.requirePresence = true;
  f.sched.table('2').headcount = 1; f.access.issue('2');
  const a = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const b = f.sched.join({ tableId: '2', name: 'Bob' });
  f.sched.chooseSong(a, song(520));
  f.sched.chooseSong(b, song(521));
  const original = f.sched.presenceView();
  let complete;
  f.sched.solverBridge = { available: true, lastError: null,
    solve: request => new Promise(resolve => {
      complete = () => resolve({ requestId: request.requestId,
        order: original.map(row => row.entryId).reverse() });
    }) };
  f.sync();
  const notified = f.presenceCandidate();
  assert.equal(notified.ids[0], original[0].ids[0], 'le prochain de l’ordre local est prévenu tout de suite');
  assert.equal(f.sched.reservedNext?.personId, notified.ids[0], 'et sa place est réservée');
  f.sched._planMetric = slots => slots[0]?.ids[0] === b.id ? 0 : 1000;
  complete();
  await f.sched.solverPromise;
  assert.equal(f.presenceCandidate().ids[0], notified.ids[0],
    'un meilleur ordre de Timefold ne retire pas la place annoncée');
});

classicTest('un calcul Timefold long ne retarde pas la réservation du prochain ni sa confirmation', async () => {
  const f = harness();
  f.settings.auto = false;
  f.sched.opts.requirePresence = true;
  f.sched.table('2').headcount = 1; f.access.issue('2');
  const a = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  const b = f.sched.join({ tableId: '2', name: 'Bob' });
  f.sched.chooseSong(a, song(530));
  f.sched.chooseSong(b, song(531));
  const fallback = f.sched.presenceView();
  const solves = [];
  f.sched.solverBridge = { available: true, lastError: null,
    solve: request => new Promise(resolve => {
      solves.push({ request, resolve });
    }) };
  f.sync();
  const reservedId = f.sched.reservedNext?.personId;
  assert.equal(reservedId, fallback[0].ids[0], 'le prochain est garanti même pendant le calcul profond');
  assert.equal(f.presenceCandidate().ids[0], reservedId);
  assert.equal(f.publicState(a, '1').tablePeople[0].needConfirm, reservedId === a.id);
  assert.equal(f.publicState(b, '2').tablePeople[0].needConfirm, reservedId === b.id);
  assert.equal(solves.length, 1, 'la réservation réalise le plan : pas de nouveau calcul');
  solves[0].resolve({ requestId: solves[0].request.requestId,
    order: fallback.map(row => row.entryId).reverse() });
  await f.sched.solverPromise;
  assert.equal(f.presenceCandidate().ids[0], reservedId,
    'le résultat final du solveur ne retire pas la confirmation demandée');
});

test('droits KaraFun perdus puis retrouvés : l’envoi automatique reprend seul', () => {
  const f = harness();
  f.settings.auto = true;
  f.bridge.username = 'FileKaraoke-1234';
  f.bridge.permissions = { addToQueue: false };
  f.sync();
  assert.equal(f.settings.auto, false, 'aucun envoi tant que KaraFun refuse');
  f.bridge.permissions = { addToQueue: true };
  f.sync();
  assert.equal(f.settings.auto, true, 'reprise automatique quand les droits reviennent');
  f.bridge.permissions = { addToQueue: false };
  f.sync();
  f.settings.auto = false;
  f.handle('POST /api/staff/settings', { auto: false });
  f.bridge.permissions = { addToQueue: true };
  f.sync();
  assert.equal(f.settings.auto, false, 'une coupure décidée par le bar est respectée');
});

classicTest('changer de mode de rotation au bar garde le tour des personnes en cours', async () => {
  const f = harness();
  f.settings.auto = false;
  for (const id of ['2', '3']) { f.sched.table(id).headcount = 2; f.access.issue(id); }
  f.sched.table('1').headcount = 2;
  const people = [];
  for (const [tableId, names] of [['1', ['A1', 'A2']], ['2', ['B1', 'B2']], ['3', ['C1', 'C2']]]) {
    for (const name of names) {
      const p = f.sched.join({ tableId, name });
      f.sched.chooseSong(p, song(600 + people.length));
      f.sched.chooseSong(p, song(700 + people.length), 'append');
      people.push(p);
    }
  }
  for (let i = 0; i < 3; i++) { const sel = f.sched.select(); f.sched.commit(sel); f.sched.songEnded(sel.ids); }
  const round = new Set(f.sched.roundPeople);
  assert.equal(round.size, 3);
  await f.handle('POST /api/staff/settings', { tableRotation: true, weightedTables: false });
  assert.deepEqual(new Set(f.sched.roundPeople), round, 'le tour n’est plus effacé par un changement de mode');
  const next = f.sched.readyView().slice(0, 3);
  assert.ok(next.every(item => !round.has(item.ids[0])),
    `les trois personnes pas encore passées chantent d’abord : ${next.map(item => item.name)}`);
});

test('une file composée de tickets sans chanson ne promet ni rang ni heure', () => {
  const f = harness();
  f.settings.auto = false;
  const people = ['Alice', 'Bob', 'Chloé'].map(name => f.sched.join({ tableId: '1', name, headcount: 3 }));
  people.forEach((p, i) => f.sched.chooseSong(p, song(301 + i)));
  for (let i = 0; i < people.length; i++) {
    const sel = f.sched.select();
    assert.ok(sel);
    f.sched.commit(sel);
    f.sched.songEnded(sel.ids);
  }
  assert.equal(f.sched.Q.length, 3, 'les chanteurs restent inscrits après leur passage');
  assert.ok(people.every(p => !p.song), 'aucun morceau choisi pour un nouveau passage');
  const state = f.publicState(people[2], '1');
  assert.equal(state.queue.length, 0, 'la page La file affiche des passages inexistants');
  assert.equal(state.me.pos, null, 'le client annonce un rang sans morceau prêt');
  assert.equal(state.me.eta, null);
});

// Regression: après l'heure de fermeture, la Battle et les demandes « Je suis
// là » continuaient comme si la soirée durait encore.
test('fermeture atteinte : la Battle approuvée n’est pas envoyée à KaraFun', () => {
  const f = harness();
  f.settings.auto = true;
  f.settings.closingAt = Date.now() - 60000;
  const choice = song(5091, 'Battle trop tard');
  f.battleVote.propose({ personId: 'client', personName: 'Client', eligiblePersonIds: ['client'],
    songs: [choice], proposerChoice: choice.songId });
  assert.equal(f.battleVote.view().phase, 'requested');
  f.sync(); f.sync();
  assert.deepEqual(f.battleAdds, [], 'aucune Battle ajoutée après l’heure');
  assert.equal(f.adds.length, 0);
});

test('fermeture atteinte : plus de demande « Je suis là », personne n’est sauté ni retiré', () => {
  const f = harness();
  f.settings.auto = true;
  f.settings.presenceGraceSec = 0;
  f.settings.presenceMaxSkips = 1;
  f.sched.opts.requirePresence = true;
  const a = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(a, song(520));
  f.settings.closingAt = Date.now() - 60000;
  assert.equal(f.presenceCandidate(), null);
  assert.equal(f.publicState(a, '1').tablePeople[0].needConfirm, false);
  for (let i = 0; i < 4; i++) f.sync();
  assert.equal(a.song?.songId, 520, 'son titre reste prévu');
  assert.ok(!f.sched.log.some(l => /n'a pas confirmé sa présence/.test(l.msg)));
  assert.equal(f.adds.length, 0);
});

// Relecture 2, tour 2 (tests) : rien n'essayait que la Battle attende la fin
// d'une alerte « message de KaraFun illisible » avant de partir.
test('message de KaraFun illisible : la Battle attend un message lisible', () => {
  const f = harness();
  f.bridge.unreadable = 'remote.StatusEvent';
  f.battleVote.staffLaunch({ song: song(5091, 'Battle collective') });
  f.sync();
  assert.deepEqual(f.battleAdds, []);
  f.bridge.unreadable = null;
  f.sync();
  assert.deepEqual(f.battleAdds.map(add => add.songId), [5091]);
});

// Regression: relecture 2, tour 2 (passe adverse, machines à états) — pendant
// l'alerte, la copie normale de la Battle était passée en mode Battle d'après
// la file figée (la trame illisible pouvait justement porter ce mode), et
// l'attente de 15 s concluait « n'a pas confirmé l'ajout Battle » alors que la
// file de KaraFun ne se lisait plus. Le passage en mode Battle attend la fin
// de l'alerte, et l'échec une file lisible.
test('message de KaraFun illisible : copie normale passée en mode Battle, ou Battle en échec, seulement d’après une file lisible', () => {
  const f = harness();
  f.battleVote.staffLaunch({ song: SARA });
  f.sync();
  const copy = saraCopy('copie-normale');
  f.bridge.queue = [copy];
  f.sync();
  f.battleVote.automation.plainSince -= 1600;
  Object.assign(f.bridge, { unreadable: 'remote.QueueEvent', queueUnreadable: true });
  f.sync();
  assert.equal(f.battleModes.length, 1, 'pas de passage en mode Battle pendant l’alerte');
  f.battleVote.automation.sentAt -= 16000;
  f.battleVote.automation.plainSince -= 16000;
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'sending', 'pas d’échec pendant une file illisible');
  // La trame illisible portait le mode Battle : la file lisible suivante le montre.
  Object.assign(f.bridge, { unreadable: null, queueUnreadable: false, queue: [saraCopy(copy.queueId, { mod: SARA_MOD })] });
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'queued');
  assert.equal(f.battleModes.length, 1, 'aucune commande de mode');
});

// Regression: relecture 2, tour 2 (passe adverse) — la reprise après une
// Battle lançait le titre suivant d'après une vue figée pendant l'alerte.
test('message de KaraFun illisible : la reprise après Battle ne lance rien avant un message lisible', () => {
  const f = harness();
  const choice = song(5091, 'Battle collective');
  f.battleVote.staffLaunch({ song: choice });
  f.sync();
  const battle = battleItem('battle-uuid', choice);
  f.bridge.queue = [battle];
  f.sync();
  f.bridge.status = { state: 'playing', current: battle };
  f.sync();
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'after');
  f.battleVote.updateAutomation('resuming'); // clic du bar
  f.bridge.queue = [item('suivant', song(91), 'Alice')];
  f.bridge.unreadable = 'remote.StatusEvent';
  f.sync();
  assert.deepEqual(f.plays, [], 'pas de « Lecture » d’après une vue figée');
  f.bridge.unreadable = null;
  f.sync();
  assert.equal(f.plays.length, 1, 'message lisible : la reprise lance le titre');
});

// Regression: relecture du cycle 3 — duo en cours d'envoi dont l'autrice part
// (« Parti »), accusé pendant l'alerte d'un message illisible, puis lancé par KaraFun
// avant la fin de l'alerte. Il restait annulé : à sa fin, « Retrait KaraFun confirmé »,
// sans passage compté ni clos. Il continue et compte, comme l'accusé arrivé directement
// sur scène, et son passage se clôt à sa fin.
test('duo en cours d’envoi, autrice partie, accusé pendant l’alerte puis lancé : il continue, compte et se clôt', async () => {
  const f = harness();
  f.settings.pushDelaySec = 0;
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 2 });
  const bob = f.sched.join({ tableId: '1', name: 'Bob', headcount: 2 });
  const s = song(613);
  // Même table : duo direct, sans réponse demandée.
  assert.equal(f.sched.inviteDuet(alice, bob.id, s).duet.state, 'accepted');
  f.sync();
  assert.equal(f.adds.length, 1, 'duo envoyé à KaraFun');
  await f.handle('POST /api/staff/person/leave', { personId: alice.id });
  assert.equal(f.pending()?.cancelled, true, 'envoi annulé par « Parti »');
  const ack = item('duo-alerte', s, f.adds[0].singer);
  f.bridge.unreadable = 'remote.StatusEvent';
  f.bridge.queue = [ack];
  f.sync();
  assert.equal(f.tracked()[0]?.cancelled, true, 'accusé suivi, annulé');
  assert.equal(f.tracked()[0].removeRequestedAt, 0, 'retrait retenu jusqu’à la fin de l’alerte');
  assert.deepEqual(f.removes, [], 'rien retiré pendant l’alerte');
  f.bridge.unreadable = null;
  f.bridge.status = { state: 'playing', current: ack }; // KaraFun l'a lancé pendant l'alerte
  f.sync();
  assert.deepEqual(f.removes, [], 'rien retiré : il est sur scène');
  assert.equal(f.tracked()[0].cancelled, false, 'il continue');
  assert.equal(f.tracked()[0].sel.turnCredit?.rolledBack, false, 'le passage compte');
  assert.ok(f.sched.stageHistory.at(-1)?.ids.includes(bob.id), 'l’invité resté est sur scène dans l’historique');
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.tracked().length, 0);
  assert.ok(f.sched.stageHistory.at(-1)?.endedAt, 'le passage se termine dans l’historique');
  assert.ok(!f.sched.log.some(line => /Retrait KaraFun confirmé/.test(line.msg)), 'pas de faux retrait confirmé');
});


// Regression: relecture 2, cycle 1 — même duo de la même table (Alice et Bob), autrice
// partie pendant l'envoi (« Parti »), mais accusé lisible hors scène et hors alerte : le
// retrait part aussitôt (removeRequestedAt posé). KaraFun le lance quand même. Seul un
// retrait jamais envoyé levait l'annulation d'un titre vu sur scène : le duo restait
// annulé, sans reçu, et Bob, resté dans la salle, chantait gratuitement (ni passage, ni
// tour, ni duo comptés). Le passage compte pour l'invité resté, aucun second retrait ne
// part, et le passage se clôt à sa fin.
test('duo de la même table en cours d’envoi, autrice partie, accusé hors alerte (retrait envoyé), lancé quand même : le passage compte pour l’invité resté', async () => {
  const f = harness();
  f.settings.pushDelaySec = 0;
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 2 });
  const bob = f.sched.join({ tableId: '1', name: 'Bob', headcount: 2 });
  const s = song(614);
  // Même table : duo direct, sans réponse demandée.
  assert.equal(f.sched.inviteDuet(alice, bob.id, s).duet.state, 'accepted');
  f.sync();
  assert.equal(f.adds.length, 1, 'duo envoyé à KaraFun');
  await f.handle('POST /api/staff/person/leave', { personId: alice.id });
  assert.equal(f.pending()?.cancelled, true, 'envoi annulé par « Parti »');
  const counted = () => ({ duetGuestCount: bob.duetGuestCount || 0, roundApps: f.sched.roundApps.get(bob.id) || 0,
    lastAppearanceTurn: bob.lastAppearanceTurn || 0, appearanceSerial: f.sched.appearanceSerial });
  const before = counted();
  // Accusé lisible, hors scène : la scène est libre, aucune alerte.
  const ack = item('duo-hors-alerte', s, f.adds[0].singer);
  f.bridge.queue = [ack];
  f.sync();
  const sent = f.tracked()[0];
  assert.equal(sent?.cancelled, true, 'accusé suivi, annulé');
  assert.ok(sent.removeRequestedAt > 0, 'retrait envoyé à l’accusé');
  assert.deepEqual(f.removes, ['duo-hors-alerte'], 'retrait envoyé aussitôt');
  assert.equal(sent.sel.turnCredit, undefined, 'pas compté à l’accusé');
  assert.deepEqual(counted(), before, 'Bob pas encore compté');
  // KaraFun ignore le retrait et lance le duo : Bob chante.
  f.bridge.status = { state: 'playing', current: ack };
  f.sync();
  assert.equal(sent.cancelled, false, 'il continue');
  assert.equal(sent.sel.turnCredit?.rolledBack, false, 'le passage compte : reçu posé');
  assert.deepEqual(counted(), { duetGuestCount: before.duetGuestCount + 1, roundApps: before.roundApps + 1,
    lastAppearanceTurn: before.appearanceSerial + 1, appearanceSerial: before.appearanceSerial + 1 },
  'l’apparition de Bob est comptée : duo, tour et dernier passage');
  assert.ok(f.sched.stageHistory.at(-1)?.ids.includes(bob.id), 'l’invité resté est sur scène dans l’historique');
  // Fin du duo.
  f.bridge.queue = [];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.equal(f.tracked().length, 0);
  assert.ok(f.sched.stageHistory.at(-1)?.endedAt, 'le passage se termine dans l’historique');
  assert.ok(!f.sched.log.some(line => /Retrait KaraFun confirmé/.test(line.msg)), 'pas de faux retrait confirmé');
  assert.deepEqual(f.removes, ['duo-hors-alerte'], 'aucun second retrait');
  assert.equal(bob.duetGuestCount, before.duetGuestCount + 1, 'toujours compté');
});

// Soirée jouée sur le vrai KaraFun (25 décembre 2026) : file redémarrée en
// pleine soirée, son nom encore tenu par l'ancienne connexion. KaraFun refuse
// alors toute commande ; le titre envoyé devenait « Envoi à vérifier » et la
// file attendait un clic du bar, « Lecture » et « Suivant » répondaient « ok »
// sans effet, Spotify coupé.
function awaitName(f, conflict = true) {
  const refusal = () => { throw new Error('KaraFun n’a pas encore accepté le nom'); };
  const { add, addBattle, setBattleMode, play, next, remove } = f.bridge;
  Object.assign(f.bridge, { awaitingName: true, nameConflictSince: conflict ? Date.now() : null, add: refusal, addBattle: refusal,
    setBattleMode: refusal, play: refusal, next: refusal, remove: refusal });
  return () => Object.assign(f.bridge, { awaitingName: false, nameConflictSince: null, add, addBattle, setBattleMode, play, next, remove });
}

for (const conflict of [false, true]) {
  const when = conflict ? 'refusé' : 'demandé, sans réponse encore';
  test(`nom de la file ${when} : le titre choisi attend, part une fois, sans « Envoi à vérifier »`, () => {
    const f = harness();
    const accept = awaitName(f, conflict);
    const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
    f.sched.chooseSong(alice, song(101));
    f.sync();
    f.sync();
    assert.equal(f.pending(), null, 'aucun envoi en attente d’accusé');
    assert.equal(f.settings.auto, true, 'l’envoi automatique n’est pas coupé');
    accept();
    f.sync();
    assert.deepEqual(f.adds.map(add => add.songId), [101]);
    f.bridge.queue = [item('q1', song(101), f.adds[0].singer)];
    f.sync();
    assert.equal(f.tracked().length, 1);
    assert.equal(f.adds.length, 1, 'une seule commande');
  });
}

test('nom de la file refusé : les droits d’un participant sans nom ne coupent pas l’envoi automatique', () => {
  const f = harness();
  const accept = awaitName(f);
  Object.assign(f.bridge, { permissions: { addToQueue: false }, rightsPending: true });
  const refused = () => f.sched.log.filter(line => /KaraFun refuse l’ajout de titres/.test(line.msg)).length;
  f.sync();
  assert.equal(f.settings.auto, true);
  assert.equal(refused(), 0, 'le bar n’est pas envoyé cocher une case déjà cochée');
  // Nom accepté, et ce sont bien ses droits : la consigne est la bonne.
  accept();
  f.bridge.rightsPending = false;
  f.sync();
  assert.equal(f.settings.auto, false);
  assert.equal(refused(), 1);
  // Case cochée : l'envoi reprend seul.
  f.bridge.permissions = { addToQueue: true };
  f.sync();
  assert.equal(f.settings.auto, true);
});

test('nom de la file refusé : la scène reste suivie, retraits et lecture automatique partent une fois le nom accepté', () => {
  const f = harness();
  const [alice, bob] = ['Alice', 'Bob'].map((name, i) => f.sched.join({ tableId: String(i + 1), name, headcount: 1 }));
  f.sched.chooseSong(alice, song(101));
  f.settings.pushDelaySec = 0;
  f.sync();
  const first = item('q1', song(101), f.adds[0].singer);
  f.bridge.queue = [first];
  f.sync();
  f.bridge.status = { state: 'playing', current: first };
  f.sync();
  f.sched.chooseSong(bob, song(102));
  f.sync();
  const second = item('q2', song(102), f.adds[1].singer);
  f.bridge.queue = [first, second];
  f.sync();
  assert.equal(f.tracked().length, 2);
  const accept = awaitName(f);
  // Vidage demandé pendant le conflit : le titre de Bob doit quitter KaraFun.
  f.clearQueue();
  f.sync();
  assert.deepEqual(f.removes, []);
  assert.equal(f.tracked().find(tr => tr.queueId === 'q2').removeRequestedAt, 0, 'retrait noté, pas compté comme envoyé');
  // Le titre d'Alice finit pendant ce temps : son passage se clôt à l'heure.
  f.bridge.queue = [second];
  f.bridge.status = { state: 'idle', current: null };
  f.sync();
  assert.deepEqual([...f.tracked()].map(tr => tr.queueId), ['q2']);
  accept();
  f.sync();
  assert.deepEqual(f.removes, ['q2'], 'dès que le nom est accepté, sans attendre 20 s');
});

test('nom de la file refusé : la lecture automatique attend, sans ligne d’erreur à chaque passage', () => {
  const f = harness();
  Object.assign(f.settings, { autoPlay: true, playDelaySec: 0 });
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(alice, song(101));
  f.sync();
  f.bridge.queue = [item('q1', song(101), f.adds[0].singer)];
  const accept = awaitName(f);
  let tries = 0;
  f.bridge.play = () => { tries++; throw new Error('refusé'); };
  f.sync();
  f.sync();
  assert.equal(tries, 0);
  accept();
  f.setIdleSince(1);
  f.sync();
  return new Promise(resolve => setTimeout(resolve, 20)).then(() => assert.equal(f.plays.length, 1));
});

test('nom de la file refusé : le titre d’une personne partie, ou d’un envoi annulé, est retiré dès que le nom est accepté', async () => {
  for (const acked of [true, false]) {
    const how = acked ? 'titre déjà dans KaraFun' : 'accusé reçu pendant le refus';
    const f = harness();
    f.settings.pushDelaySec = 0;
    const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
    f.sched.chooseSong(alice, song(101));
    f.sync();
    const sent = item('q1', song(101), f.adds[0].singer);
    if (acked) { f.bridge.queue = [sent]; f.sync(); }
    const accept = awaitName(f);
    await f.handle('POST /api/staff/person/leave', { personId: alice.id });
    if (!acked) { f.bridge.queue = [sent]; f.sync(); }
    f.sync();
    assert.deepEqual(f.removes, [], `${how} : rien ne part`);
    assert.equal(f.tracked()[0].cancelled, true, how);
    accept();
    f.sync();
    assert.deepEqual(f.removes, ['q1'], `${how} : retiré aussitôt, sans attendre 20 s`);
  }
});

test('nom de la file refusé : la Battle attend au lieu d’échouer', () => {
  const f = harness();
  const accept = awaitName(f);
  f.battleVote.staffLaunch({ song: song(5091, 'Battle collective') });
  f.sync();
  assert.equal(f.battleVote.view().automation.status, 'waiting');
  accept();
  f.sync();
  assert.deepEqual(f.battleAdds.map(add => add.songId), [5091]);
});

test('nom de la file refusé : gestes du bar refusés avec la raison, « Absent » non noté', async () => {
  const f = harness();
  const alice = f.sched.join({ tableId: '1', name: 'Alice', headcount: 1 });
  f.sched.chooseSong(alice, song(101));
  f.sync();
  f.bridge.queue = [item('q1', song(101), f.adds[0].singer)];
  f.sync();
  const accept = awaitName(f);
  for (const body of [{ action: 'play' }, { action: 'next' }, { action: 'absent', queueId: 'q1' }]) {
    await assert.rejects(async () => f.handle('POST /api/staff/kf', body), /n’a pas encore accepté le nom/, body.action);
  }
  assert.ok(!f.tracked()[0].absent, 'le titre n’est pas marqué absent');
  accept();
  await f.handle('POST /api/staff/kf', { action: 'play' });
  assert.equal(f.plays.length, 1);
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); console.log('PASS', t.name); }
    catch (e) { failed++; console.error('FAIL', t.name, '\n ', e.message); }
  }
  console.log(`${tests.length - failed} PASS, ${failed} FAIL`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
