'use strict';
// Mode hébergé : l'hébergeur ne permet qu'un nombre de chansons (`songAllowance`).
// Le compte (lib/song-allowance.js), chaque chemin d'envoi du serveur, la reprise,
// et rien de changé sans ce réglage.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const { createHosted, HOSTED_FILE } = require('../lib/hosted');
const { createSongAllowance } = require('../lib/song-allowance');
const { BATTLE_MOD } = require('../karafun');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

const LINK = { text: 'Continuer la soirée', url: 'https://exemple.fr/ouvrir' };
const limitOf = (max, more = {}) => ({ ref: 'd-42', max, used: 0, link: LINK, ...more });
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-limite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}
function put(dir, content) {
  fs.writeFileSync(path.join(dir, 'suivant.tmp'), JSON.stringify(content));
  fs.renameSync(path.join(dir, 'suivant.tmp'), path.join(dir, HOSTED_FILE));
}

// ---------------------------------------------------------------- réglage lu
test('réglage : lu comme les autres, abîmé il n’y a pas de limite, ignoré pendant une soirée ouverte', t => {
  const dir = folder(t), log = [], clock = { at: Date.parse('2026-12-26T20:00:00Z') };
  const hosted = createHosted({ directory: dir, disk: fs, now: () => clock.at, log: line => log.push(line) });
  const read = content => { put(dir, content); clock.at += 1000; return hosted.songAllowance(); };
  assert.equal(hosted.songAllowance(), null, 'pas de fichier');
  assert.deepEqual(read({ songAllowance: { ref: 'd-42', max: 5, used: 2, link: LINK } }), limitOf(5, { used: 2 }));
  assert.deepEqual(read({ songAllowance: { ref: 'a', max: 0 } }), { ref: 'a', max: 0, used: 0, link: null });
  for (const songAllowance of [null, 5, [], {}, { ref: 'd-42' }, { max: 5 }, { ref: 'é', max: 5 }, { ref: '', max: 5 }, { ref: 'x'.repeat(65), max: 5 },
    { ref: 'd', max: -1 }, { ref: 'd', max: 100 }, { ref: 'd', max: 1.5 }, { ref: 'd', max: '5' }]) {
    assert.equal(read({ appName: 'A', songAllowance }), null, JSON.stringify(songAllowance));
    assert.equal(hosted.view().appName, 'A', 'le reste est gardé');
  }
  for (const used of [-1, 1.5, '3']) assert.equal(read({ songAllowance: { ref: 'd', max: 5, used } }).used, 0, 'compte abîmé : écarté seul');
  assert.match(log.at(-1), /songAllowance\.used/);
  assert.equal(read({ songAllowance: { ref: 'd', max: 5, link: { text: 'x', url: 'http://exemple.fr' } } }).link, null);
  assert.equal(read({ songAllowance: limitOf(5), serviceEndsAt: '2026-12-26T23:00:00Z' }), null, 'soirée ouverte');
  clock.at = Date.parse('2026-12-26T23:00:00Z');
  assert.equal(hosted.songAllowance().max, 5, 'soirée finie');
});

// -------------------------------------------------------------------- compte
test('compte : écrit tout de suite, gardé au redémarrage, une chanson une seule fois, le plus grand des deux', t => {
  const file = path.join(folder(t), 'data', 'chansons-permises.json'), log = [];
  let limit = null;
  const make = (options = {}) => createSongAllowance({ file, disk: fs, limit: () => limit, log: line => log.push(line), ...options });
  let count = make();
  count.started('x');
  assert.deepEqual([count.room(3), count.view(), count.report(), fs.existsSync(file)], [Infinity, null, null, false], 'sans limite : rien, pas même un fichier');
  limit = limitOf(5);
  assert.deepEqual([count.room(), count.room(2), count.view(2)], [5, 3, { max: 5, left: 5, room: 3, link: LINK }]);
  count.started('a'); count.started('a'); count.started('b');
  count = make();
  count.started('b');
  assert.deepEqual([count.room(), count.report()], [3, { ref: 'd-42', used: 2 }], 'redémarrage en pleine chanson');
  limit = limitOf(5, { used: 4 });
  assert.equal(count.room(), 1, 'l’hébergeur en sait plus');
  count.started('c');
  assert.deepEqual([count.room(), count.report().used], [0, 5]);
  limit = limitOf(5, { used: 1 });
  assert.equal(make().room(), 0, 'il en sait moins : le compte d’ici reste');
  limit = null;
  assert.deepEqual([count.room(), count.report().used], [Infinity, 5], 'soirée ouverte : plus de limite, le compte est gardé');
  limit = limitOf(5, { ref: 'd-43' });
  assert.deepEqual([count.room(), count.report()], [5, { ref: 'd-43', used: 0 }], 'ref neuf : à zéro');

  for (const text of ['{', '[]', '{"version":1,"ref":"é","used":3}', '{"version":1,"ref":"d-43","used":"5"}']) {
    fs.writeFileSync(file, text);
    assert.equal(make().room(), 5, `compte abîmé : ${text}`);
  }
  const full = () => { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); };
  count = make({ disk: { ...fs, writeFileSync: full } });
  for (const key of ['a', 'b', 'c']) count.started(key);
  assert.equal(count.room(), 2, 'disque plein : le compte continue en mémoire');
  assert.equal(log.filter(line => /non enregistré/.test(line)).length, 1, 'dit une fois');
});

// ------------------------------------------------------- serveur en mémoire
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
function harness(limit) {
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, renameSync() {}, readdirSync() { return []; }, unlinkSync() {} };
  const fromServer = createRequire(path.join(root, 'server.js')), fixtureProcess = Object.create(process);
  fixtureProcess.argv = [...process.argv, '--demo'];
  const context = { require: name => name === 'fs' ? quietFs : fromServer(name), __dirname: root, process: fixtureProcess, Buffer, console: { ...console, log() {} }, URL, setTimeout, setImmediate, AbortSignal };
  vm.runInNewContext(`const late = Date.now; globalThis.clock = { ahead: 0 }; Date.now = () => late() + clock.ahead;\n` + source.slice(0, source.lastIndexOf('main().catch(')) + `
    globalThis.fixture = { sched, settings, handlers, sync, hosted, battleVote, publicState, staffState, analyze, sendStop, journalOutlook, karaokeOutlook, presenceCandidate,
      priorityPullCheck, getTracked: () => tracked, getPending: () => pending, setBridge: b => { bridge = b; } };
  `, context, { filename: 'server.js' });
  const f = context.fixture, kf = { queue: [], current: null, sent: [], nextId: 1, plays: 0 };
  const push = (songId, singer, options = {}) => { kf.sent.push(songId); kf.queue.push({ queueId: kf.nextId++, songId, singer, title: `Titre ${songId}`, options }); };
  f.setBridge({ ready: true, connected: true, permissions: {}, protocol: 'kcs', raw: { configuration: {} }, events: [],
    get queue() { return kf.queue; }, get status() { return kf.current == null ? { state: 'idle' } : { state: 'playing', songPlaying: { queueId: kf.current } }; },
    snapshot: () => ({ ready: true, events: [] }), battleModForSong: () => BATTLE_MOD, play() { kf.plays++; }, next() {},
    add: (songId, singer) => push(songId, singer), addBattle: songId => push(songId, '', { mod: BATTLE_MOD }),
    remove(id) { kf.queue = kf.queue.filter(item => item.queueId !== id); return Promise.resolve({ ok: true }); } });
  Object.assign(f.settings, { auto: true, autoPlay: false, pushDelaySec: 0 });
  f.limit = limit;
  f.hosted.songAllowance = () => f.limit;
  let n = 0;
  f.singers = count => Array.from({ length: count }, () => {
    const p = f.sched.join({ tableId: String(1 + n % 9), name: `S${++n}`, headcount: 9 });
    f.sched.chooseSong(p, { songId: 800 + n, title: `Titre ${800 + n}` });
    return p;
  });
  // Un titre part, arrive dans KaraFun, monte sur scène, puis finit.
  // KaraFun vide : l'envoi attend une seconde (emptySettled).
  f.load = () => { f.sync(); context.clock.ahead += 1500; f.sync(); f.sync(); };
  f.start = () => { kf.current = kf.queue[0].queueId; f.sync(); };
  f.end = () => { kf.queue = kf.queue.filter(item => item.queueId !== kf.current); kf.current = null; f.sync(); };
  f.kf = kf;
  return f;
}
const names = f => f.publicState(null, null).queue.map(item => item.name);

test('envoi automatique : cinq chansons sur cinq, la sixième attend, puis la file repart seule dans le même ordre', () => {
  const f = harness(limitOf(5));
  f.singers(8);
  for (let i = 0; i < 5; i++) {
    f.load();
    assert.equal(f.kf.queue.length, 1, `chanson ${i + 1} envoyée`);
    assert.equal(f.staffState(null).songAllowance.left, 5 - i, 'elle compte quand elle commence');
    f.start();
    assert.equal(f.staffState(null).songAllowance.left, 4 - i);
    if (i < 4) f.end();
  }
  f.sync();
  assert.equal(f.publicState(null, null).paused, true, 'pendant la dernière, personne n’est annoncé pour la suite');
  f.end(); f.load(); f.load();
  assert.equal(f.kf.sent.length, 5, 'la sixième ne part pas');
  assert.equal(f.sendStop(), 'allowance');
  const waiting = names(f), state = f.publicState(null, null);
  assert.equal(waiting.length, 3);
  assert.ok(state.queue.every(item => item.eta === null) && state.nextEta === null, 'aucune heure inventée');
  assert.equal(f.journalOutlook({ ...f.analyze(), awaitingPresence: false }, Date.now()), 'song-allowance');
  assert.equal(f.karaokeOutlook(), 'silent', 'la musique du bar peut reprendre');
  f.limit = null; // la soirée s'ouvre
  f.load();
  assert.equal(f.kf.sent.length, 6, 'repart sans un geste');
  assert.deepEqual(names(f), waiting);
  assert.equal(Object.hasOwn(f.publicState(null, null), 'paused'), false);
});

test('limite atteinte avec un titre déjà dans KaraFun : il y garde sa place, ne part ni seul ni par « Lecture », puis repart', async () => {
  const f = harness(null), press = body => f.handlers['POST /api/staff/kf'](null, null, body);
  const tick = async () => { f.load(); await new Promise(resolve => setImmediate(resolve)); };
  Object.assign(f.settings, { autoPlay: true, playDelaySec: 0 });
  f.singers(3);
  await tick(); f.start(); await tick();
  assert.equal(f.kf.queue.length, 2, 'le suivant est déjà dans KaraFun');
  f.limit = limitOf(0); // la soirée se ferme pendant la chanson
  f.sync();
  await press({ action: 'play' }); // chanson en cours : « Lecture » la reprend toujours
  const before = f.kf.plays;
  f.end();
  const waiting = names(f);
  await tick(); await tick(); await tick();
  assert.equal(f.kf.plays, before, 'rien ne part seul');
  await assert.rejects(press({ action: 'play' }), { message: 'La file est gardée. Elle repart dès que la soirée est ouverte.' });
  assert.equal(f.kf.plays, before);
  const state = f.publicState(null, null);
  assert.deepEqual([state.paused, f.kf.queue.length, names(f)], [true, 1, waiting]);
  assert.ok(state.queue.every(item => item.eta === null), 'aucune heure inventée');
  assert.equal(f.journalOutlook({ ...f.analyze(), awaitingPresence: false }, Date.now()), 'song-allowance');
  assert.equal(f.karaokeOutlook(), 'silent');
  f.settings.autoPlay = false;
  assert.equal(f.staffState(null).launchReminder, null, 'le bar n’est pas invité à la lancer');
  f.settings.autoPlay = true;
  f.limit = null; // la soirée rouvre
  await tick(); await tick();
  assert.ok(f.kf.plays > before, 'elle part sans un geste');
  assert.deepEqual(names(f), waiting);
});

test('une chanson retirée avant de commencer rend sa place ; vider la file ou une nouvelle soirée ne rend rien', async () => {
  const f = harness(limitOf(2));
  f.singers(3);
  f.load(); f.start(); f.end(); f.load();
  assert.equal(f.sendStop(), 'allowance', 'une passée, une chargée');
  await f.handlers['POST /api/staff/kf'](null, null, { action: 'remove', queueId: f.kf.queue[0].queueId });
  f.load();
  assert.equal(f.kf.sent.length, 3, 'la suivante prend la place rendue');
  f.load(); f.start(); f.end();
  await f.handlers['POST /api/staff/tables-clear'](null, null, { confirmation: 'SUPPRIMER TOUTES LES TABLES' });
  f.singers(1);
  f.load();
  assert.equal(f.kf.sent.length, 3);
});

test('relancer depuis le début ne compte pas une chanson de plus', () => {
  const f = harness(limitOf(1));
  f.singers(2);
  f.load(); f.start();
  return f.handlers['POST /api/staff/kf'](null, null, { action: 'restart' }).then(() => {
    f.sync();
    f.kf.queue.shift(); f.kf.current = f.kf.queue[0].queueId;
    f.sync(); f.sync();
    assert.equal(f.kf.sent.length, 2, 'la copie est partie');
    assert.equal(f.staffState(null).songAllowance.left, 0);
    f.end(); f.load();
    assert.equal(f.kf.sent.length, 2);
  });
});

test('Battle : elle prend une place, et attend quand il n’y en a plus', () => {
  const song = { songId: 900, title: 'Tube collectif', artist: 'Groupe' };
  const f = harness(limitOf(1));
  f.battleVote.staffLaunch({ song });
  f.load();
  assert.deepEqual(f.kf.sent, [900]);
  assert.equal(f.staffState(null).songAllowance.room, 0, 'chargée : sa place est prise');
  f.start();
  assert.equal(f.staffState(null).songAllowance.left, 0);

  const none = harness(limitOf(1, { used: 1 }));
  none.battleVote.staffLaunch({ song });
  none.load();
  assert.deepEqual([none.kf.sent, none.battleVote.automation.status], [[], 'waiting']);
  none.limit = null;
  none.load();
  assert.deepEqual(none.kf.sent, [900]);
});

test('Battle approuvée pendant la dernière chanson permise : elle ne prend pas la place du titre qui démarre', () => {
  const f = harness(limitOf(1));
  f.singers(1);
  f.load();
  f.battleVote.staffLaunch({ song: { songId: 900, title: 'Tube collectif', artist: 'Groupe' } });
  f.start(); f.load();
  assert.deepEqual([f.kf.sent.length, f.kf.sent.includes(900), f.staffState(null).songAllowance.left], [1, false, 0]);
});

test('Battle ajoutée à la main dans KaraFun : elle n’est pas de l’application, elle ne compte pas', () => {
  const f = harness(limitOf(3));
  f.kf.queue.push({ queueId: 70, songId: 900, singer: '', title: 'x', options: { mod: BATTLE_MOD } });
  f.sync();
  f.start();
  assert.deepEqual([f.battleVote.automation.status, f.staffState(null).songAllowance.left], ['playing', 3]);
});

test('boutons du bar : titre d’essai compté puis refusé, « Lecture » sans titre donne la raison', async () => {
  const f = harness(limitOf(1)), press = body => f.handlers['POST /api/staff/kf'](null, null, body);
  await press({ action: 'test-add', songId: 702 });
  await assert.rejects(press({ action: 'test-add', songId: 703 }), /chanson d’essai/);
  f.sync(); f.start();
  assert.equal(f.staffState(null).songAllowance.left, 0);
  await press({ action: 'play' });
  f.end();
  await assert.rejects(press({ action: 'play' }), /Ta chanson d’essai est passée\. La file est gardée/);
  await assert.rejects(press({ action: 'test-add', songId: 704 }), /La file est gardée/);
  assert.deepEqual(f.kf.sent, [702]);
});

test('aucune chanson permise : le refus dit que la file repart, pas que la soirée n’a jamais ouvert', async () => {
  const f = harness(limitOf(0));
  f.singers(1);
  await assert.rejects(f.handlers['POST /api/staff/kf'](null, null, { action: 'play' }), { message: 'La file est gardée. Elle repart dès que la soirée est ouverte.' });
});

test('« Je suis là » n’est demandé à personne pendant l’attente', () => {
  const f = harness(limitOf(1, { used: 1 }));
  f.singers(2);
  f.sched.opts.requirePresence = true;
  f.settings.presenceGraceSec = 0;
  const before = names(f);
  f.load(); f.load();
  assert.equal(f.presenceCandidate(), null);
  assert.deepEqual(names(f), before, 'personne n’est sauté');
  f.limit = null;
  assert.ok(f.presenceCandidate());
});

test('« Priorité » avant le dernier titre chargé : il rend sa place, le retrait reste possible', () => {
  const f = harness(limitOf(1));
  f.singers(3);
  f.load();
  assert.equal(f.priorityPullCheck(f.kf.queue[0].queueId).refusal, null);
});

test('« Priorité » quand la limite est déjà atteinte : le titre chargé reste, rien ne pourrait le remplacer', () => {
  const f = harness(null);
  f.singers(3);
  f.load();
  f.limit = limitOf(1, { used: 1 });
  assert.match(f.priorityPullCheck(f.kf.queue[0].queueId).refusal, /attend l’ouverture de la soirée/);
});

test('heures : seulement pour les chansons qui peuvent encore passer', () => {
  const f = harness(limitOf(2));
  f.singers(4);
  assert.deepEqual(f.publicState(null, null).queue.map(item => item.eta !== null), [true, true, false, false]);
  f.limit = null;
  assert.ok(f.publicState(null, null).queue.every(item => item.eta > 0), 'sans limite : comme avant');
  assert.equal(f.staffState(null).songAllowance, undefined, 'aucun champ de plus');
});

// ------------------------------------------------------------- vrai serveur
async function start(t, dir, { songSeconds = 4, paused = false } = {}) {
  const port = await choosePorts(3420), settings = serverEnv({ KARAOKE_HOST_DIR: dir }), cwd = sandboxCopy();
  if (paused) { // le KaraFun d'un bar : il attend « Lecture » entre deux chansons
    const file = path.join(cwd, 'fake-karafun.js'), code = fs.readFileSync(file, 'utf8');
    assert.match(code, /autoplay = true/);
    fs.writeFileSync(file, code.replace('autoplay = true', 'autoplay = false'));
  }
  const child = launch(['--demo', '--song-seconds', String(songSeconds), '--no-open', '--port', String(port)], { env: settings, cwd });
  t.after(() => child.stop());
  const base = `http://127.0.0.1:${port}`, phones = `http://127.0.0.1:${port + 1}`;
  for (let i = 0; !await fetch(`${base}/healthz`).then(r => r.ok, () => false); i++) {
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const key = fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
  const staff = async (route, body) => {
    const r = await fetch(base + route, { headers: { 'x-staff-key': key, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    assert.equal(r.status, 200, `${route} : ${await r.clone().text()}`);
    return r.json();
  };
  return { base, phones, key, staff, state: () => staff('/api/staff/state') };
}
async function until(read, wanted, what) {
  for (let i = 0; i < 300; i++) { const seen = await read(); if (wanted(seen)) return seen; await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.fail(`jamais arrivé : ${what}`);
}

// Nora chante, Karim attend dans KaraFun : lecture automatique, sans délai.
async function noraThenKarim(t, dir, songSeconds) {
  put(dir, {});
  const server = await start(t, dir, { songSeconds, paused: true }), { phones, staff, state } = server;
  await staff('/api/staff/settings', { auto: true, autoPlay: true, pushDelaySec: 0, playDelaySec: 0, requirePresence: false });
  for (const [id, name, songId] of [['1', 'Nora', 1], ['2', 'Karim', 2]]) {
    await staff('/api/staff/table', { id, headcount: 4 });
    const [, , table, access] = new URL((await state()).tables.find(x => String(x.id) === id).url).pathname.split('/');
    const phone = async (route, body) => (await fetch(phones + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ table, access, ...body }) })).json();
    const me = await phone('/api/table/person', { name });
    await phone('/api/table/song', { personId: me.id, token: me.token, song: { songId, title: `Titre ${songId}`, artist: 'Artiste' } });
  }
  await until(state, s => onStage(s) === 'Nora' && s.queue.some(q => q.name === 'Karim' && q.source === 'karafun'), 'Nora chante, Karim est dans KaraFun');
  return server;
}
const onStage = s => s.stage?.singers[0]?.name || null;

for (const [how, songSeconds] of [['« Passer »', 120], ['fin de la chanson', 8]]) {
  test(`vrai serveur, limite atteinte puis ${how} : la suivante, annoncée un instant en lecture, ne compte pas et ne part pas`, async t => {
    const dir = folder(t), { staff, state } = await noraThenKarim(t, dir, songSeconds);
    const solos = s => s.people.find(p => p.name === 'Karim').stages?.solo || 0;
    put(dir, { songAllowance: { ref: 'd-9', max: 1, used: 1, link: LINK } });
    await until(state, s => s.songAllowance?.left === 0, 'la limite');
    if (songSeconds === 120) await staff('/api/staff/kf', { action: 'next' });
    await until(state, s => onStage(s) !== 'Nora', 'Nora a fini');
    // Assez longtemps pour que l'application ait le temps de relancer.
    const seen = new Set();
    for (let i = 0; i < 80; i++) { seen.add(onStage(await state())); await new Promise(resolve => setTimeout(resolve, 100)); }
    assert.deepEqual([...seen], [null], 'personne ne monte sur scène');
    const held = await state();
    assert.deepEqual([held.queue.map(q => [q.name, q.source]), solos(held), (await staff('/api/staff/report')).songAllowance.used], [[['Karim', 'karafun']], 0, 1]);
    put(dir, {});
    // La scène se montre dès le message de KaraFun ; le passage se compte au tour de boucle suivant.
    await until(state, s => onStage(s) === 'Karim', 'Karim à la réouverture');
    assert.equal(solos(await until(state, s => solos(s) > 0, 'son passage compté')), 1, 'un seul passage');
  });
}

test('vrai serveur, trois largeurs : la ligne, le bloc et son bouton, la pause des clients, le rapport, puis la reprise', async t => {
  const dir = folder(t);
  put(dir, { songAllowance: { ref: 'd-1', max: 2, used: 1, link: LINK } });
  const { base, phones, key, staff, state } = await start(t, dir);
  assert.deepEqual((await staff('/api/staff/report')).songAllowance, { ref: 'd-1', used: 1 });
  await staff('/api/staff/table', { id: '1', headcount: 4 });
  const [, , table, access] = new URL((await state()).tables[0].url).pathname.split('/');
  const phone = async (route, body) => { const r = await fetch(phones + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ table, access, ...body }) }); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
  const chromium = loadPlaywright();
  const browser = chromium ? await chromium.launch() : (skipped('Chansons permises en navigateur'), null);
  if (browser) t.after(() => browser.close());
  const problems = [], open = async (url, width) => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, locale: 'fr-FR' });
    page.on('pageerror', error => problems.push(error.message));
    await page.goto(url);
    return page;
  };
  const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const widths = [320, 390, 1366], shots = process.env.KARAOKE_CAPTURES;
  const bars = browser ? await Promise.all(widths.map(width => open(`${base}/staff?key=${key}`, width))) : [];
  for (const page of bars) {
    await page.waitForFunction(() => document.getElementById('eveningLine')?.textContent.startsWith('Encore 1 chanson pour tes essais.'));
    assert.equal(await page.getAttribute('#eveningLine a', 'href'), LINK.url);
    assert.equal(await page.locator('[data-alert="allowance"]').count(), 0);
    if (shots) await page.screenshot({ path: path.join(shots, `reste-${page.viewportSize().width}.png`) });
  }
  for (const name of ['S01', 'S02']) {
    const { id, token } = await phone('/api/join', { name });
    await phone('/api/song', { id, token, song: { songId: name === 'S01' ? 70001 : 70002, title: 'Titre', artist: 'Artiste' } });
  }
  await staff('/api/staff/settings', { auto: true, autoPlay: true, pushDelaySec: 0, playDelaySec: 0 });
  await until(state, s => s.songAllowance.left === 0 && !s.stage, 'la seule chanson permise est passée');
  assert.deepEqual((await staff('/api/staff/report')).songAllowance, { ref: 'd-1', used: 2 });
  const seen = await fetch(`${phones}/api/state?table=${table}&access=${access}`).then(r => r.json());
  assert.equal(seen.paused, true);
  assert.ok(!/songAllowance|exemple\.fr\/ouvrir|essai/i.test(JSON.stringify(seen)), 'les clients n’en savent rien');
  for (const [i, page] of bars.entries()) {
    const block = page.locator('[data-alert="allowance"]');
    await block.waitFor();
    assert.match(await block.locator('span').first().textContent(), /^Tes 2 chansons d’essai sont passées\. La file est gardée, elle reprend dès que la soirée est ouverte\.$/);
    assert.deepEqual([await block.locator('a.primary').getAttribute('href'), await block.locator('.alert-close').count()], [LINK.url, 0]);
    assert.deepEqual([await page.locator('#eveningLine').isVisible(), await fits(page)], [false, true], `${widths[i]} px`);
    if (shots) await page.screenshot({ path: path.join(shots, `bar-${widths[i]}.png`) });
  }
  const clients = browser ? await Promise.all(widths.map(width => open(`${phones}/t/${table}/${access}`, width))) : [];
  for (const [i, page] of clients.entries()) {
    await page.locator('#breakBox').waitFor();
    assert.match(await page.textContent('#breakBox'), /Petite pause\.?\s*La file est gardée, elle reprend bientôt\./);
    assert.equal(await page.textContent('#stageWhat'), '', '« Petite pause. » une seule fois');
    assert.equal(await fits(page), true, `${widths[i]} px`);
    if (shots) await page.screenshot({ path: path.join(shots, `client-${widths[i]}.png`) });
  }
  if (browser) {
    const guide = bars[1];
    await staff('/api/staff/first-steps', { action: 'step', step: 'try' });
    await guide.goto(`${base}/staff?key=${key}#premiers-pas`);
    await guide.waitForFunction(() => /chansons d’essai sont passées/.test(document.querySelector('dialog[open]')?.textContent || ''));
    assert.equal(await guide.locator('dialog[open] a.primary').getAttribute('href'), LINK.url);
    if (shots) await guide.screenshot({ path: path.join(shots, 'guide-390.png') });
    await staff('/api/staff/first-steps', { action: 'step', step: 'launch' });
    await guide.waitForFunction(() => /Lancer la soirée/.test(document.querySelector('dialog[open] h2')?.textContent) && /chansons d’essai sont passées/.test(document.querySelector('dialog[open]').textContent));
  }
  put(dir, { serviceEndsAt: new Date(Date.now() + 3600000).toISOString() });
  await until(state, s => s.stage && !s.songAllowance, 'la file repart seule');
  for (const page of clients) await page.locator('#breakBox').waitFor({ state: 'hidden' });
  for (const page of bars.slice(0, 1)) await page.locator('[data-alert="allowance"]').waitFor({ state: 'detached' });
  assert.deepEqual((await staff('/api/staff/report')).songAllowance, { ref: 'd-1', used: 2 }, 'soirée ouverte : le compte ne bouge plus');
  assert.deepEqual(problems, []);
});

// Accès arrêté par l'hébergeur (`max` à 0), avant une soirée comme après.
test('en navigateur, accès fini : le texte de l’hébergeur dans le bloc, un seul bouton ; sans message, une phrase vraie', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Accès fini en navigateur');
  const dir = folder(t), kept = 'La file est gardée. Elle repart dès que la soirée est ouverte.';
  const access = { open: false, link: { text: 'Ouvrir la soirée', url: 'https://exemple.fr/soiree' } };
  const message = { level: 'info', text: 'Ton accès est terminé. La file est <b>gardée</b>.', link: { text: 'Voir', url: 'https://exemple.fr/voir' } };
  const none = { ref: 'd-2', max: 0, link: LINK };
  put(dir, { clientAccess: access, songAllowance: none, message });
  const { base, key, staff } = await start(t, dir);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'fr-FR' }), problems = [], shots = process.env.KARAOKE_CAPTURES;
  page.on('pageerror', error => problems.push(error.message));
  // Ce que le bar lit et peut toucher : [bloc, boutons d'adresse, message à part, ligne sous le titre].
  const seen = () => page.evaluate(() => {
    const block = document.querySelector('[data-alert="allowance"]'), line = document.getElementById('eveningLine');
    return [block?.querySelector('span').textContent, [...document.querySelectorAll('[data-alert="allowance"] a, [data-alert="host"] a, #eveningLine:not([hidden]) a')].map(a => a.href),
      document.querySelectorAll('[data-alert="host"]').length, line.hidden ? '' : line.textContent];
  });
  const shows = async (content, wanted, why) => {
    put(dir, content);
    for (let i = 0; i < 80 && JSON.stringify(await seen()) !== JSON.stringify(wanted); i++) await page.waitForTimeout(100);
    assert.deepEqual(await seen(), wanted, why);
  };
  await page.goto(`${base}/staff?key=${key}`);
  await shows({ clientAccess: access, songAllowance: none, message }, [message.text, [LINK.url], 0, ''], 'une fois son texte, une fois son bouton');
  assert.equal(await page.locator('[data-alert="allowance"] .alert-close').count(), 0, 'le bloc ne se ferme pas');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (shots) await page.screenshot({ path: path.join(shots, 'acces-fini.png') });
  await shows({ clientAccess: access, songAllowance: { ...none, link: undefined }, message }, [message.text, [message.link.url], 0, ''], 'à défaut, le lien du message');
  await shows({ clientAccess: access, songAllowance: none }, [kept, [LINK.url], 0, ''], 'sans message');
  await shows({ clientAccess: access, songAllowance: { ...none, link: undefined } }, [kept, [access.link.url], 0, 'Soirée pas encore ouverte. Ouvrir la soirée'], 'bloc sans bouton : la ligne garde le sien');
  await shows({ clientAccess: access, message }, [undefined, [access.link.url, message.link.url], 1, 'Soirée pas encore ouverte. Ouvrir la soirée'], 'sans limite : comme avant');
  await shows({ songAllowance: { ref: 'd-3', max: 1, used: 1, link: LINK }, message },
    ['Ta chanson d’essai est passée. La file est gardée, elle reprend dès que la soirée est ouverte.', [LINK.url, message.link.url], 1, ''], 'chansons d’essai passées : comme avant');

  // Avant la soirée, des essais restent : une ligne, un lien.
  await shows({ clientAccess: access, songAllowance: { ref: 'd-4', max: 5, link: LINK } },
    [undefined, [access.link.url], 0, 'Soirée pas encore ouverte. Encore 5 chansons pour tes essais. Ouvrir la soirée'], 'des essais restent');
  assert.equal(await page.locator('.one-night a:visible').count(), 1);
  // Fin de la soirée : elle n'est pas « pas encore ouverte », même un instant, tant
  // que le fichier n'est pas réécrit, puis juste après.
  await page.evaluate(() => { window.said = []; const line = document.getElementById('eveningLine');
    new MutationObserver(() => window.said.push(line.textContent)).observe(line, { childList: true, characterData: true, subtree: true }); });
  put(dir, { clientAccess: { ...access, open: true }, serviceEndsAt: new Date(Date.now() + 8000).toISOString() });
  await page.waitForFunction(() => /^Soirée ouverte/.test(document.getElementById('eveningLine').textContent));
  await page.waitForFunction(() => document.getElementById('eveningLine').hidden);
  await page.locator('[data-alert="service"]').waitFor();
  await shows({ clientAccess: access, songAllowance: { ref: 'd-5', max: 5, link: LINK } },
    [undefined, [access.link.url], 0, 'Soirée finie. Encore 5 chansons pour tes essais. Ouvrir la soirée'], 'soirée fermée');
  await page.waitForTimeout(2500);
  put(dir, { clientAccess: access, songAllowance: none });
  await page.locator('[data-alert="allowance"]').waitFor();
  assert.ok(!(await page.evaluate(() => window.said)).some(text => /pas encore/.test(text)), 'la ligne n’a pas clignoté');

  // Le guide, ouvert par-dessus, dit la même chose.
  put(dir, { songAllowance: none, message });
  await staff('/api/staff/first-steps', { action: 'step', step: 'launch' });
  await page.goto('about:blank');
  await page.goto(`${base}/staff?key=${key}#premiers-pas`);
  const guideSays = text => page.waitForFunction(wanted => document.querySelector('dialog[open] .fs-note')?.textContent === wanted, text);
  await guideSays(message.text);
  put(dir, { songAllowance: none });
  await guideSays(kept);

  // Fin proche : l'hébergeur prévient, l'application ne le répète pas.
  await page.goto('about:blank');
  const end = new Date(Date.now() + 10 * 60000);
  put(dir, { clientAccess: { ...access, open: true }, serviceEndsAt: end.toISOString(), message: { ...message, text: 'Ton accès finit dans 10 minutes. La file sera gardée.' } });
  await staff('/api/staff/first-steps', { action: 'finish' });
  await page.goto(`${base}/staff?key=${key}`);
  await page.locator('[data-alert="host"]').waitFor();
  assert.equal(await page.locator('[data-alert="service"]').count(), 0);
  assert.match(await page.textContent('#eveningLine'), /^Soirée ouverte jusqu’à /);
  if (shots) await page.screenshot({ path: path.join(shots, 'fin-proche.png') });
  assert.deepEqual(problems, []);
});
