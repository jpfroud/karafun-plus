'use strict';
// « Déconnecter KaraFun » (choix du bar, gardé après un redémarrage) et fin de
// soirée chez l'hébergeur. Le redémarrage se joue dans un bac à sable, disque en
// mémoire et faux pont ; le reste sur un vrai serveur et le faux KaraFun.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { KaraFunBridge } = require('../karafun');
const { HOSTED_FILE } = require('../lib/hosted');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));
const HOUR = 3600000;
const link = { text: 'Ouvrir la soirée', url: 'https://exemple.fr/espace' };
const evening = () => ({ serviceEndsAt: new Date(Date.now() + 3 * HOUR).toISOString(), clientAccess: { open: true } });
const closed = { serviceEndsAt: null, clientAccess: { open: false, link } };
const phoneTrial = { serviceEndsAt: null, clientAccess: { open: true } };

// ---------------------------------------------------------------- redémarrage
// Un « ordinateur » : son disque survit aux démarrages successifs du serveur.
function computer({ hosted = false } = {}) {
  const disk = new Map(), calls = [], host = { settings: closed, at: 0 };
  const codeFile = path.join(root, 'data', 'last-karafun-code.json');
  const inMemory = file => ['data', 'journal'].some(dir => String(file).startsWith(path.join(root, dir)));
  const missing = file => Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
  const state = { diskFull: false };
  const memFs = { ...fs,
    existsSync: file => inMemory(file) ? disk.has(file) : fs.existsSync(file),
    readFileSync(file, ...rest) {
      if (!inMemory(file)) return fs.readFileSync(file, ...rest);
      if (!disk.has(file)) throw missing(file);
      return disk.get(file);
    },
    openSync: file => { if (state.diskFull) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); return file; },
    writeFileSync(file, data) {
      if (state.diskFull) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      disk.set(file, String(data));
    },
    writeSync(file, data) { disk.set(file, String(data)); return String(data).length; },
    fsyncSync() {}, closeSync() {}, appendFileSync() {},
    renameSync(from, to) { if (!disk.has(from)) throw missing(from); disk.set(to, disk.get(from)); disk.delete(from); },
    unlinkSync(file) { disk.delete(file); }, mkdirSync() {}, readdirSync() { return []; } };
  class Bridge extends EventEmitter {
    constructor() { super(); this.code = null; this.ready = this.connected = false; this.phase = 'idle'; this.bases = []; }
    connect(code) { calls.push(`connect ${code}`); this.code = code; this.phase = 'opening'; return 'started'; }
    hold(code) { calls.push('hold'); this.code ??= code; }
    disconnect() { calls.push('disconnect'); this.ready = this.connected = false; this.phase = 'idle'; }
    connectionState() { return { phase: this.phase }; }
    snapshot() { return { code: this.code, ready: this.ready, connected: this.connected, connection: this.connectionState() }; }
  }
  function boot(args = []) {
    calls.length = 0;
    const real = { state: fromServer('./night-state'), scheduler: fromServer('./scheduler'), spotify: fromServer('./spotify') };
    const overrides = {
      './karafun': { ...fromServer('./karafun'), KaraFunBridge: Bridge },
      './night-state': { ...real.state, NightStateStore: class { load() { return null; } save() { return true; } } },
      './scheduler': { ...real.scheduler, Scheduler: real.scheduler.Scheduler },
      './spotify': { ...real.spotify, SpotifyLink: class extends real.spotify.SpotifyLink { constructor(o) { super({ ...o, file: null }); } } },
      ...(hosted ? { './lib/hosted': { createHosted: () => ({ enabled: true, barName: () => '', songAllowance: () => null, clientLink: () => null, oneNight: () => false, view: () => ({}),
        access: () => ({ open: host.settings.clientAccess?.open ?? null, evening: host.settings.clientAccess?.open === true && Date.parse(host.settings.serviceEndsAt) > Date.now() }) }) } } : {}),
    };
    const fixtureProcess = Object.create(process);
    fixtureProcess.argv = [process.argv[0], path.join(root, 'server.js'), ...args];
    fixtureProcess.on = () => fixtureProcess; // aucun écouteur laissé sur le vrai processus
    const context = { require: name => name === 'fs' ? memFs : overrides[name] || fromServer(name), __dirname: root, process: fixtureProcess,
      console: { ...console, log() {} }, Buffer, URL, Date, setTimeout, clearTimeout, setImmediate, AbortSignal };
    vm.runInNewContext(`${source.slice(0, source.lastIndexOf('main().catch('))}
      globalThis.fixture = { handlers, staffState, publicState, startKaraFun, readiness, sched, clearEvening, bridge: () => bridge };`, context, { filename: 'server.js' });
    const f = context.fixture;
    f.call = async (route, body = {}) => JSON.parse(JSON.stringify(await f.handlers[route]({}, {}, body)));
    f.startKaraFun();
    return f;
  }
  return { boot, calls, host, state, saved: () => JSON.parse(disk.get(codeFile)), remember: data => disk.set(codeFile, JSON.stringify(data)) };
}

test('le bouton coupe, un redémarrage ne reconnecte pas, « Reconnecter » reprend sans le code', async () => {
  const pc = computer();
  pc.remember({ code: '123456' });
  let f = pc.boot();
  assert.deepEqual(pc.calls, ['connect 123456'], 'comme avant');
  assert.equal(f.staffState().kfReleased, null);
  assert.deepEqual(await f.call('POST /api/staff/disconnect'), { ok: true });
  assert.deepEqual(pc.calls, ['connect 123456', 'disconnect']);
  f.startKaraFun(); // minuterie de 2 s
  assert.equal(pc.calls.length, 2);

  f = pc.boot();
  f.startKaraFun();
  assert.deepEqual(pc.calls, ['hold'], 'aucune connexion après le redémarrage');
  assert.deepEqual([f.staffState().kfReleased, f.staffState().karafun.released, f.staffState().code], ['bar', true, '123456']);
  assert.equal(f.readiness().karafun, 'idle');
  assert.equal((await f.call('POST /api/staff/kf', { action: 'reconnect' })).ok, true);
  assert.deepEqual(pc.calls, ['hold', 'connect 123456']);
  assert.equal(Object.hasOwn(f.staffState().karafun, 'released'), false);
  assert.equal(pc.saved().released, undefined);
  pc.boot();
  assert.deepEqual(pc.calls, ['connect 123456'], 'le démarrage suivant reconnecte');
});

test('un nouveau code, saisi ou donné au lancement, relie de nouveau ; sans code, rien à déconnecter', async () => {
  const pc = computer();
  await assert.rejects(pc.boot().call('POST /api/staff/disconnect'), /aucun code/);
  pc.remember({ code: '123456', released: 'bar' });
  const f = pc.boot();
  await f.call('POST /api/staff/connect', { code: '654321' });
  assert.deepEqual(pc.calls, ['hold', 'connect 654321']);
  assert.equal(f.staffState().kfReleased, null);
  pc.remember({ code: '123456', released: 'bar' });
  pc.boot(['--code', '777777']);
  assert.deepEqual(pc.calls, ['connect 777777']);
  pc.remember({ code: '123456', released: 'autre' });
  pc.boot();
  assert.deepEqual(pc.calls, ['connect 123456'], 'valeur inconnue : comme avant');
  pc.remember({ code: '123456', released: 'host' });
  pc.boot();
  assert.deepEqual(pc.calls, ['connect 123456'], 'plus d’hébergeur : sa fermeture ne compte plus');
});

test('disque plein : KaraFun est coupé quand même, et le bar sait que ce n’est pas retenu', async () => {
  const pc = computer();
  pc.remember({ code: '123456' });
  const f = pc.boot();
  pc.state.diskFull = true;
  assert.match((await f.call('POST /api/staff/disconnect')).message, /n’a pas pu être enregistré/);
  assert.equal(pc.calls.at(-1), 'disconnect');
  assert.equal(f.staffState().kfReleased, 'bar');
});

test('hébergeur : la soirée fermée lâche KaraFun, même application arrêtée ; rouverte, elle le reprend', () => {
  const pc = computer({ hosted: true });
  pc.remember({ code: '123456' });
  let f = pc.boot();
  assert.deepEqual(pc.calls, ['connect 123456'], 'préparation sans soirée');
  pc.host.settings = phoneTrial; f.startKaraFun();
  pc.host.settings = closed; f.startKaraFun();
  assert.equal(pc.calls.length, 1, 'essai du téléphone : KaraFun gardé');
  pc.host.settings = evening(); f.startKaraFun();
  pc.host.settings = {}; f.startKaraFun();
  assert.equal(pc.calls.length, 1, 'réglage absent : rien ne change');
  pc.host.settings = closed; f.startKaraFun(); f.startKaraFun();
  assert.deepEqual(pc.calls, ['connect 123456', 'disconnect']);
  assert.equal(f.staffState().kfReleased, 'host');
  f = pc.boot();
  assert.deepEqual(pc.calls, ['hold'], 'redémarrage, soirée fermée');
  pc.host.settings = evening(); f.startKaraFun(); f.startKaraFun();
  assert.deepEqual(pc.calls, ['hold', 'connect 123456']);
  pc.host.settings = closed; // fermée pendant l'arrêt de l'application
  f = pc.boot();
  assert.deepEqual(pc.calls, ['hold']);
  assert.equal(f.staffState().kfReleased, 'host');
  pc.host.settings = evening();
  pc.boot();
  assert.deepEqual(pc.calls, ['connect 123456'], 'rouverte pendant l’arrêt');
});

test('hébergeur : une soirée vient de finir, pas un essai ; douze heures, redémarrage compris', () => {
  const pc = computer({ hosted: true });
  pc.remember({ code: '123456' });
  let f = pc.boot();
  const finished = () => f.staffState().hosted.finished === true;
  assert.equal(finished(), false, 'avant la première soirée');
  pc.host.settings = phoneTrial; f.startKaraFun();
  pc.host.settings = closed; f.startKaraFun();
  assert.equal(finished(), false, 'essai du téléphone');
  pc.host.settings = evening(); f.startKaraFun();
  assert.equal(finished(), false, 'soirée ouverte');
  pc.host.settings = closed;
  assert.equal(finished(), true, 'dès la fermeture, sans attendre la minuterie');
  f.startKaraFun();
  assert.equal(finished(), true);
  f = pc.boot();
  assert.equal(finished(), true, 'redémarrage');
  const saved = pc.saved();
  pc.remember({ ...saved, hostClosedAt: saved.hostClosedAt - 12 * HOUR });
  f = pc.boot();
  assert.equal(finished(), false, 'douze heures après : la suivante n’est pas encore ouverte');
  pc.remember(saved);
  pc.host.settings = evening();
  f = pc.boot();
  pc.host.settings = phoneTrial; f.startKaraFun();
  assert.equal(finished(), false, 'accès ouvert');
});

test('hébergeur : le choix du bar l’emporte dans les deux sens', async () => {
  const pc = computer({ hosted: true });
  pc.remember({ code: '123456' });
  pc.host.settings = evening();
  const f = pc.boot();
  await f.call('POST /api/staff/disconnect');
  pc.host.settings = closed; f.startKaraFun();
  pc.host.settings = evening(); f.startKaraFun();
  assert.deepEqual(pc.calls, ['connect 123456', 'disconnect'], 'coupé par le bar : la réouverture ne reconnecte pas');
  assert.equal(f.staffState().kfReleased, 'bar');
  await f.call('POST /api/staff/kf', { action: 'reconnect' });
  pc.host.settings = closed; f.startKaraFun();
  assert.equal(f.staffState().kfReleased, 'host');
  await f.call('POST /api/staff/kf', { action: 'reconnect' });
  f.startKaraFun();
  assert.deepEqual([pc.calls.at(-1), f.staffState().kfReleased], ['connect 123456', null], 'repris par le bar, soirée fermée : gardé');
});

// Essai du 26 décembre 2026 : KaraFun fermé, la chanson qui y attendait
// disparaissait de la page du bar et des téléphones.
test('lien coupé : la dernière file de KaraFun reste à l’écran, et KaraFun a raison dès son retour', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const pc = computer();
  pc.remember({ code: '123456' });
  const f = pc.boot(), b = f.bridge();
  const see = (queue, status = { state: 'paused', current: queue[0] }) => { Object.assign(b, { ready: true, connected: true, queue, status }); b.emit('change'); };
  const cut = () => { Object.assign(b, { ready: false, connected: false, queue: [], status: null }); b.emit('change'); };
  const songs = [{ queueId: 'q1', songId: 1, title: 'En scène', singer: 'S01' }, { queueId: 'q2', songId: 2, title: 'Ensuite', singer: 'S02' }];
  const seen = () => { const bar = f.staffState(), phone = f.publicState(null, '1'); assert.deepEqual([bar.stage?.title, bar.queue.map(x => x.title)], [phone.stage?.title, phone.queue.map(x => x.title)]); return [bar.stage?.title ?? null, bar.queue.map(x => x.title), bar.karafun.ready]; };
  see(songs); cut();
  assert.deepEqual(seen(), ['En scène', ['Ensuite'], false], 'gardée, et le lien reste dit coupé');
  f.startKaraFun();
  assert.deepEqual(seen(), ['En scène', ['Ensuite'], false], 'gardée pendant les nouveaux essais');
  // KaraFun fermé : chaque essai de connexion rend une session vide, close aussitôt.
  for (let i = 0; i < 2; i++) { see([], { state: 'infoscreen' }); cut(); }
  assert.deepEqual(seen(), ['En scène', ['Ensuite'], false], 'gardée malgré une session vide close aussitôt');
  see([songs[1]], { state: 'infoscreen' });
  assert.deepEqual(seen(), [null, ['Ensuite'], true]);
  see([], { state: 'infoscreen' }); t.mock.timers.tick(10000); cut();
  assert.deepEqual(seen(), [null, [], false], 'vidée dans KaraFun : rien d’ancien ne revient');

  see(songs);
  await f.call('POST /api/staff/disconnect');
  assert.deepEqual(seen(), [null, [], false], 'déconnecté exprès');
  await f.call('POST /api/staff/kf', { action: 'reconnect' });
  assert.deepEqual(seen(), [null, [], false], 'le bar a pu s’en servir : on attend KaraFun');
  see(songs); cut();
  await f.call('POST /api/staff/connect', { code: '654321' });
  assert.deepEqual(seen(), [null, [], false], 'un autre KaraFun');
  see(songs); cut();
  f.clearEvening();
  assert.deepEqual(seen(), [null, [], false], 'nouvelle soirée');
});

// ---------------------------------------------------------------- vrai serveur, faux KaraFun
async function start(t, settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-lacher-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const put = content => {
    fs.writeFileSync(path.join(dir, 'suivant.tmp'), JSON.stringify(content));
    fs.renameSync(path.join(dir, 'suivant.tmp'), path.join(dir, HOSTED_FILE));
  };
  if (settings) put(settings);
  const port = await choosePorts(3420), env = serverEnv(settings ? { KARAOKE_HOST_DIR: dir } : {});
  const child = launch(['--demo', '--no-open', '--port', String(port)], { env, cwd: sandboxCopy() });
  t.after(() => child.stop());
  const base = `http://127.0.0.1:${port}`, phones = `http://127.0.0.1:${port + 1}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/healthz`).then(r => r.ok, () => false)) break;
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const key = fs.readFileSync(env.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
  const staff = async (route, body) => {
    const r = await fetch(base + route, { headers: { 'x-staff-key': key, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  const state = async () => (await staff('/api/staff/state')).body;
  const until = async (wanted, what) => {
    for (let i = 0; i < 150; i++) { const s = await state(); if (wanted(s)) return s; await new Promise(resolve => setTimeout(resolve, 100)); }
    assert.fail(`${what} : jamais arrivé`);
  };
  return { port, base, phones, key, put, staff, state, until };
}
async function sing(app, table, name, songId) {
  const [, , id, access] = new URL((await app.state()).tables.find(x => String(x.id) === table).url).pathname.split('/');
  const post = async (route, body) => {
    const r = await fetch(app.phones + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ table: id, access, ...body }) });
    const out = await r.json();
    assert.equal(r.status, 200, out.error);
    return out;
  };
  const me = await post('/api/table/person', { name });
  await post('/api/table/song', { personId: me.id, token: me.token, song: { songId, title: `Titre ${songId}`, artist: 'Artiste' } });
  return `${app.phones}/t/${id}/${access}`;
}

test('vrai serveur : le bouton garde la file et plus rien ne part, puis « Reconnecter » reprend l’envoi', async t => {
  const app = await start(t);
  await app.until(s => s.kf?.ready, 'connexion');
  await app.staff('/api/staff/table', { id: '1', headcount: 4 });
  assert.equal((await app.staff('/api/staff/disconnect', {})).status, 200);
  await sing(app, '1', 'S01', 11);
  await new Promise(resolve => setTimeout(resolve, 5000));
  const off = await app.state();
  assert.deepEqual([off.kfReleased, off.kf.ready, off.kf.connection.phase, off.kf.queue.length], ['bar', false, 'idle', 0]);
  assert.deepEqual(off.queue.map(q => [q.source, q.eta]), [['helper', null]], 'la chanson attend dans la file, sans heure promise');
  assert.deepEqual([off.stage, off.nextEta], [null, null], 'bar, téléphones et écran de salle : personne sur scène');
  assert.equal((await app.staff('/api/staff/kf', { action: 'reconnect' })).status, 200);
  await app.until(s => s.kf.ready && s.kf.queue.some(item => Number(item.songId) === 11), 'envoi après « Reconnecter »');

  // Le bar se sert de KaraFun sans la file : ses titres ne sont pas ceux d'un invité.
  await app.staff('/api/staff/disconnect', {});
  const other = new KaraFunBridge({ bases: [`http://127.0.0.1:${app.port + 1001}`] });
  t.after(() => other.disconnect());
  other.connect('123456');
  const has77 = queue => queue.some(item => Number(item.songId) === 77);
  for (let i = 0; i < 100 && (!other.ready || other.awaitingName); i++) await new Promise(resolve => setTimeout(resolve, 50));
  other.add(77, 'Le bar');
  for (let i = 0; i < 100 && !has77(other.queue); i++) await new Promise(resolve => setTimeout(resolve, 50));
  await app.staff('/api/staff/kf', { action: 'reconnect' });
  await app.until(s => s.kf.ready && has77(s.kf.queue), 'titre du bar vu au retour');
  await new Promise(resolve => setTimeout(resolve, 2500)); // une passe de la minuterie
  assert.deepEqual((await app.state()).foreignSongs, [], 'aucune fausse alerte « invités »');
});

test('vrai serveur hébergé : fermer la soirée lâche KaraFun, la rouvrir le reprend', async t => {
  const app = await start(t, { ...evening() });
  await app.until(s => s.kf?.ready, 'connexion');
  app.put({ ...closed, closeEveningLink: { text: 'Fermer la soirée', url: 'https://exemple.fr/fermer' } });
  const off = await app.until(s => s.kfReleased === 'host', 'fermeture');
  assert.deepEqual([off.kf.ready, off.kf.connection.phase], [false, 'idle']);
  assert.equal(off.hosted.closeEveningLink.url, 'https://exemple.fr/fermer');
  const pages = (await app.staff('/api/staff/report')).body.karafunPages;
  assert.deepEqual([pages.used, pages.wants, pages.refusedUntil], [0, null, null], 'l’hébergeur sait que cette version suit ses lectures');
  app.put(evening());
  await app.until(s => s.kfReleased === null && s.kf.ready, 'réouverture');
});

test('en navigateur : demande, état calme, téléphone prévenu, lien « Fermer la soirée » seulement s’il est donné', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Déconnecter KaraFun en navigateur');
  const app = await start(t, evening());
  await app.until(s => s.kf?.ready, 'connexion');
  await app.staff('/api/staff/table', { id: '1', headcount: 4 });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } }), problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${app.base}/staff?key=${app.key}`);
  await page.locator('#kfPill.ok').click();
  const off = page.locator('#disconnectBtn');
  await off.waitFor();
  let asked = '';
  page.once('dialog', dialog => { asked = dialog.message(); dialog.dismiss(); });
  await off.click();
  assert.match(asked, /La file est gardée.*Ce qui est déjà dans KaraFun y reste/);
  assert.equal((await app.state()).kfReleased, null, '« Annuler » ne coupe rien');
  page.once('dialog', dialog => dialog.accept());
  await off.click();
  await page.locator('#kfReleased').waitFor();
  await page.waitForFunction(() => document.getElementById('stage').textContent === 'Le karaoké est en pause');
  assert.equal(await page.textContent('#kfPill'), 'KaraFun déconnecté par toi');
  assert.deepEqual([await page.getAttribute('#kfPill', 'class'), await off.isVisible(), await page.locator('.kf-alert').count()], ['pill ', false, 0]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'rien ne dépasse à 375 px');
  if (process.env.CAPTURES) await page.screenshot({ path: path.join(process.env.CAPTURES, 'bar.png') });

  const phone = await browser.newPage({ locale: 'fr-FR', viewport: { width: 375, height: 812 } });
  phone.on('pageerror', error => problems.push(error.message));
  await phone.goto(await sing(app, '1', 'S01', 11));
  await phone.locator('#pausedBox').waitFor();
  assert.match(await phone.textContent('#pausedBox'), /en pause.*gardées/s);
  assert.equal(await phone.textContent('#stageWhat'), 'Le karaoké est en pause', 'pas de « bientôt »');
  assert.deepEqual([await phone.textContent('#nextTxt'), await phone.textContent('#nextEta')].map(text => text.includes(':') || !text), [false, true], 'le suivant, sans heure promise');
  if (process.env.CAPTURES) await phone.screenshot({ path: path.join(process.env.CAPTURES, 'telephone.png') });
  await page.locator('#reconnectBtn').click();
  await page.locator('#kfPill.ok').waitFor();
  await phone.locator('#pausedBox').waitFor({ state: 'hidden' });

  assert.equal(await page.locator('#closeEveningLink').isVisible(), false);
  app.put({ ...evening(), closeEveningLink: { text: 'Fermer la soirée', url: 'https://exemple.fr/fermer' } });
  const close = page.locator('#closeEveningLink');
  await close.waitFor();
  assert.deepEqual([await close.textContent(), await close.getAttribute('href')], ['Fermer la soirée', 'https://exemple.fr/fermer']);
  if (process.env.CAPTURES) { await close.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(process.env.CAPTURES, 'fermer.png') }); }
  assert.deepEqual(problems, []);
});
