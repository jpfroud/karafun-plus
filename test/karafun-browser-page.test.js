'use strict';
// Serveur sans lecture permise, ou refusé par KaraFun : une page du bar ouverte lit
// la page de KaraFun à sa place. Le pont est joué avec une horloge et un réseau
// factices ; les accès sur un vrai serveur ; la lecture dans un vrai navigateur, le
// site de KaraFun étant une fausse page d'une autre origine.
process.env.TZ = 'Europe/Paris';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { KaraFunBridge, browserLink } = require('../karafun');
const { createStaticFiles, pagePolicy } = require('../lib/static-files');
const { HOSTED_FILE } = require('../lib/hosted');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, EIGHT = Date.parse('2026-12-27T20:00:00Z');
const CODE = '314159', TOKEN = 'jeton-factice', LINK = `wss://fra1.do.kcs.recis.io/ws?t=${TOKEN}`;
const pageOf = url => `<script>var Settings = ${JSON.stringify({ kcs_url: url })};</script>`;
const GOOD = { host: 'www.karafun.com', status: 200, html: pageOf(LINK) };
const CLOSED = { ...GOOD, html: '<html>Cette session est terminée</html>' };
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) { this.url = url; this.readyState = 0; this.listeners = {}; FakeWebSocket.all.push(this); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) fn(event); }
  receive(message) { this.dispatch('message', { data: JSON.stringify(message) }); }
  send() {}
  close() { this.readyState = 3; }
}
function accept(ws, empty = false) {
  ws.readyState = 1; ws.dispatch('open');
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive({ id: 1, type: 'remote.UpdateUsernameResponse', payload: {} });
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  if (empty) ws.receive({ type: 'remote.AppLeftEvent', payload: {} });
}

// Serveur à 21 h 10. `pages` : ce que permet l'hébergeur (null : serveur seul).
function bar(t, { pages = { hour: EIGHT, max: 0, until: null }, ...options } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: EIGHT + 10 * MIN });
  const saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch }, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-navigateur-'));
  FakeWebSocket.all = [];
  const self = { reads: 0, lines: [], dir, pages, socket: ws => accept(ws), answer: async () => ({ status: 429, ok: false, text: async () => '' }) };
  globalThis.WebSocket = FakeWebSocket;
  globalThis.fetch = async () => { self.reads++; return self.answer(); };
  const bridge = self.bridge = new KaraFunBridge({ bases: ['https://www.kf-a.invalid'], appMode: 'server', browserPages: true, logDir: dir, log: line => self.lines.push(line),
    budgetFile: path.join(dir, 'karafun-pages.json'), linkFile: path.join(dir, 'karafun-link.json'), hostPages: () => self.pages, ...options });
  bridge.random = () => 0.5;
  t.after(() => { bridge.disconnect(); Object.assign(globalThis, saved); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  self.run = async seconds => {
    for (let s = 0; s < seconds; s++) {
      await flush();
      for (const ws of FakeWebSocket.all) {
        if (ws.readyState === 1) ws.receive({ type: 'core.PingRequest', payload: {} });
        if (ws.readyState === 0 && !ws.seen) { ws.seen = true; self.socket(ws); }
      }
      bridge.followPages();
      t.mock.timers.tick(SEC);
    }
    await flush();
  };
  // Une page du bar voit la demande, la prend et rend ce qu'elle a lu.
  self.reply = answer => { const asked = bridge.pageRequest(); assert.ok(asked, 'une lecture est demandée'); assert.equal(bridge.takePage(asked.id), true); return bridge.pageAnswer({ id: asked.id, ...answer }); };
  self.counts = () => bridge.pagesReport().browser;
  return self;
}

test('lectures épuisées, page du bar ouverte : relié sans attendre l’heure pleine', async t => {
  const b = bar(t);
  assert.equal(b.bridge.connect(CODE), 'started', 'aucun message d’attente au bar');
  assert.deepEqual(Object.keys(b.bridge.pageRequest()), ['id', 'code']);
  assert.equal(b.bridge.connectionState().level, 'wait', 'une connexion en cours, pas une panne');
  assert.equal(b.reply(GOOD), true);
  await b.run(5);
  assert.deepEqual([b.bridge.ready, b.reads, FakeWebSocket.all.at(-1).url], [true, 0, LINK]);
  assert.deepEqual([b.bridge.pageRequest(), b.counts(), b.bridge.pagesReport().used], [null, { read: 1, failed: 0 }, 0]);
  // Ni le lien ni le code dans un journal, le rapport ou l'état de la connexion.
  const written = fs.readdirSync(b.dir).filter(name => name !== 'karafun-link.json').map(name => fs.readFileSync(path.join(b.dir, name), 'utf8'));
  const shown = JSON.stringify([b.lines, written, b.bridge.pagesReport(), b.bridge.connectionState()]);
  assert.ok(!shown.includes(TOKEN) && !shown.includes(CODE), 'lien ou code écrit');
  assert.equal(JSON.parse(fs.readFileSync(path.join(b.dir, 'karafun-link.json'), 'utf8')).url, LINK, 'gardé pour un redémarrage');
});

test('KaraFun refuse le serveur : la page du bar lit, sans hébergeur aussi', async t => {
  for (const pages of [null, { hour: EIGHT, max: 5, until: null }]) await t.test(pages ? 'hébergeur' : 'serveur seul', async st => {
    const b = bar(st, { pages });
    b.bridge.connect(CODE);
    await b.run(1);
    assert.equal(b.reads, 1, 'le serveur lit d’abord');
    b.reply(GOOD);
    await b.run(5);
    assert.deepEqual([b.bridge.ready, b.reads], [true, 1]);
  });
});

test('le serveur a encore le droit de lire : rien n’est demandé', async t => {
  const b = bar(t, { pages: { hour: EIGHT, max: 5, until: null } });
  b.answer = async () => ({ status: 200, ok: true, text: async () => GOOD.html });
  b.bridge.connect(CODE);
  assert.equal(b.bridge.pageRequest(), null);
  await b.run(5);
  assert.deepEqual([b.bridge.ready, b.reads, b.bridge.pageRequest()], [true, 1, null]);
});

test('le lien d’un navigateur n’envoie le serveur que chez KaraFun', async t => {
  for (const good of [LINK, 'wss://kcs.karafun.com/a?t=1', 'wss://kcs.karafun.fr/a', 'wss://fra1.recis.io:443/ws']) assert.ok(browserLink(good), good);
  const bad = ['wss://recis.io.exemple.test/ws', 'wss://xrecis.io/ws', 'wss://127.0.0.1/ws', 'wss://[::1]/ws', 'ws://a.recis.io/ws', 'https://a.recis.io/ws',
    'wss://a.recis.io:8443/ws', 'wss://moi@a.recis.io/ws', 'wss://moi:mot@a.recis.io/ws', 'wss://a.recis.io/ws#x', 'wss://a.recis.io/ws#', 'wss://exemple.test/.recis.io',
    'wss://exemple.test\\.recis.io/ws', `wss://a.recis.io/${'x'.repeat(2048)}`, 'recis.io', '', null, 5, {}];
  for (const url of bad) assert.equal(browserLink(url), null, String(url).slice(0, 60));
  const b = bar(t);
  b.bridge.connect(CODE);
  b.reply({ ...GOOD, html: pageOf('wss://recis.io.exemple.test/ws') });
  await b.run(30);
  assert.deepEqual([FakeWebSocket.all.length, b.bridge.pageRequest(), b.counts()], [0, null, { read: 0, failed: 1 }]);
});

test('deux pages ouvertes : une seule lit ; une réponse tardive ou inventée ne fait rien', async t => {
  const b = bar(t);
  b.bridge.connect(CODE);
  const { id } = b.bridge.pageRequest();
  assert.equal(b.bridge.pageAnswer({ id, ...GOOD }), false, 'pas prise');
  assert.deepEqual([b.bridge.takePage(id), b.bridge.takePage(id), b.bridge.pageRequest()], [true, false, null]);
  assert.equal(b.bridge.pageAnswer({ id: id + 1, ...GOOD }), false);
  await b.run(11);
  assert.equal(b.bridge.pageAnswer({ id, ...GOOD }), false, 'trop tard');
  // Muette : la suivante essaie, puis la file attend comme avant.
  const next = b.bridge.pageRequest();
  assert.notEqual(next.id, id);
  assert.equal(b.bridge.takePage(next.id), true);
  await b.run(11);
  assert.deepEqual([b.bridge.pageRequest(), b.counts()], [null, { read: 0, failed: 2 }]);
  assert.match(b.bridge.connectionState().label, /^KaraFun n’est pas encore relié : prochain essai à 22:01 au plus tard$/);
  b.pages = { hour: EIGHT + HOUR, max: 3, until: null };
  b.answer = async () => ({ status: 200, ok: true, text: async () => GOOD.html });
  await b.run(52 * 60);
  assert.deepEqual([b.bridge.ready, b.reads], [true, 1], 'heure pleine : le serveur lit');
});

test('lecture ratée : une seule, l’attente d’avant, et un clic du bar redemande', async t => {
  for (const [name, answer] of [['réseau', {}], ['page de contrôle', { ...GOOD, html: '<title>Client Challenge</title>' }], ['refus', { ...GOOD, status: 429 }],
    ['autre site', { ...GOOD, host: 'exemple.test' }], ['sans lien', { ...GOOD, html: '<script>var Settings = {"a":1};</script>' }]]) await t.test(name, async st => {
    const b = bar(st);
    b.bridge.connect(CODE, { byBar: false });
    b.reply(answer);
    await b.run(20 * 60);
    assert.deepEqual([b.bridge.pageRequest(), b.reads, FakeWebSocket.all.length, b.counts()], [null, 0, 0, { read: 0, failed: 1 }]);
    assert.equal(b.bridge.pagesReport({ evening: true }).refusedUntil, null, 'l’adresse du serveur n’est pas en cause');
    assert.equal(b.bridge.connect(CODE), 'started');
    b.reply(GOOD);
    await b.run(3);
    assert.equal(b.bridge.ready, true);
  });
});

test('KaraFun fermé vu par le navigateur : message habituel, deux relances, puis arrêt', async t => {
  for (const until of [null, EIGHT + HOUR]) await t.test(until ? 'serveur refusé' : 'lectures épuisées', async st => {
    const b = bar(st, { pages: { hour: EIGHT, max: 0, until } });
    b.bridge.connect(CODE);
    b.reply(CLOSED);
    const state = b.bridge.connectionState();
    assert.match(state.label, /^KaraFun fermé ou code changé : prochain essai à 21:1[01]$/);
    assert.equal(state.remoteOff, true);
    await b.run(20);
    assert.equal(b.bridge.pageRequest(), null, 'pas en boucle');
    await b.run(15);
    b.reply(CLOSED);
    await b.run(100);
    assert.equal(b.bridge.pageRequest(), null);
    await b.run(30);
    b.reply(CLOSED);
    await b.run(5);
    assert.deepEqual([b.bridge.connectionState().phase, b.bridge.pageRequest(), b.reads, b.counts()], ['stopped', null, 0, { read: 3, failed: 0 }]);
    b.bridge.connect(CODE);
    b.reply(GOOD);
    await b.run(3);
    assert.equal(b.bridge.ready, true, '« Reconnecter » relit');
  });
});

test('KaraFun relancé en pleine soirée : la page du bar donne la nouvelle session', async t => {
  const b = bar(t);
  b.bridge.connect(CODE);
  b.reply(GOOD);
  await b.run(5 * 60);
  const other = LINK.replace('fra1', 'fra2');
  b.socket = ws => accept(ws, ws.url === LINK);
  FakeWebSocket.all.at(-1).receive({ type: 'remote.AppLeftEvent', payload: {} });
  await b.run(10);
  b.reply({ ...GOOD, html: pageOf(other) });
  await b.run(5);
  assert.deepEqual([b.bridge.ready, FakeWebSocket.all.at(-1).url, b.reads], [true, other, 0]);
});

test('session toujours vide : jamais plus de douze lectures dans l’heure', async t => {
  const b = bar(t);
  b.socket = ws => accept(ws, true);
  b.bridge.connect(CODE);
  for (let s = 0; s < 45 * 60; s += 2) { if (b.bridge.pageRequest()) b.reply(GOOD); await b.run(2); }
  assert.ok(b.counts().read <= 12, `${b.counts().read} lectures`);
});

test('PC du bar et démonstration : rien n’est demandé', async t => {
  const b = bar(t, { browserPages: false });
  assert.equal(b.bridge.connect(CODE).ok, false);
  assert.equal(b.bridge.pageRequest(), null);
  assert.equal(b.bridge.takePage(1), false);
});

test('politique de contenu : seul le cadre de lecture atteint KaraFun', () => {
  const prepare = createStaticFiles(), html = Buffer.from('<script>1</script>');
  const policy = prepare('karafun-reader.html', html).policy;
  assert.match(policy, /^default-src 'none'; script-src 'sha256-[^']+'; connect-src https:\/\/www\.karafun\.com https:\/\/www\.karafun\.fr; /);
  assert.match(policy, /; frame-ancestors 'self'; .*sandbox allow-scripts$/);
  assert.doesNotMatch(policy, /allow-same-origin/);
  for (const name of ['staff.html', 'client.html', 'ecran.html', 'view-staff.html', 'act-staff.html']) assert.equal(prepare(name, html).policy, pagePolicy(html), name);
  assert.doesNotMatch(pagePolicy(html), /connect-src|karafun/);
});

// ------------------------------------------------------------- vrai serveur
// Le vrai serveur, sans lecture permise ; son WebSocket va au faux KaraFun.
async function start(t, args = [], env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-navigateur-')), cwd = sandboxCopy();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const port = await choosePorts(3480);
  fs.writeFileSync(path.join(dir, HOSTED_FILE), JSON.stringify({ serviceEndsAt: new Date(Date.now() + 3 * HOUR).toISOString(), clientAccess: { open: true },
    karafunPages: { hour: new Date(Math.floor(Date.now() / HOUR) * HOUR).toISOString(), max: 0, until: new Date(Date.now() + HOUR).toISOString() } }));
  const hook = path.join(dir, 'reseau.js');
  fs.writeFileSync(hook, `const Real = globalThis.WebSocket; globalThis.fetch = async url => { throw new Error('réseau coupé'); };
    globalThis.WebSocket = class extends Real { constructor(url, ...rest) { super(String(url).replace(/^wss:..[^/]+\\/ws.*/, 'ws://127.0.0.1:' + process.env.FAUX + '/kcs/${CODE}'), ...rest); } };`);
  const settings = serverEnv({ KARAOKE_HOST_DIR: dir, KARAOKE_TRUSTED_PROXIES: '127.0.0.0/8', NODE_OPTIONS: `--require "${hook.replace(/\\/g, '/')}"`, ...env });
  const child = launch([...args, '--no-open', '--port', String(port)], { env: settings, cwd });
  t.after(() => child.stop());
  for (let i = 0; !await fetch(`http://127.0.0.1:${port}/healthz`).then(r => r.ok, () => false); i++) {
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const key = fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
  const ask = (route, { body, headers = {}, on = port } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: on, path: route, method: body ? 'POST' : 'GET', agent: false,
      headers: { Host: 'bar.exemple.fr', Origin: 'https://bar.exemple.fr', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk)).on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* pas du JSON */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  const staff = (route, body) => ask(route, { body, headers: { 'X-Staff-Key': key } });
  return { port, key, child, cwd, ask, staff, state: async () => (await staff('/api/staff/state')).json };
}

test('accès : la page du bar seulement ; ni clients, ni écran, ni assistance ; rien dans la démonstration', async t => {
  const { startFakeKaraFun } = require('../fake-karafun');
  const fake = await startFakeKaraFun({ port: await choosePorts(4480), code: CODE }), app = await start(t, [], { FAUX: String(new URL(fake.base).port) }), ROUTE = '/api/staff/karafun-page';
  t.after(() => fake.close());
  assert.equal((await app.staff('/api/staff/connect', { code: CODE })).json.ok, true);
  const { id, code } = (await app.state()).karafunPage;
  assert.equal(code, CODE);
  const body = { id, take: true };
  for (const [name, options] of [['sans clé', {}], ['port des clients', { on: app.port + 1, headers: { 'X-Staff-Key': app.key } }],
    ['assistance', { headers: { 'X-Karaoke-Assist': 'act' } }], ['assistance, regarder', { headers: { 'X-Karaoke-Assist': 'view' } }]]) {
    assert.notEqual((await app.ask(ROUTE, { body, ...options })).status, 200, name);
  }
  for (const mode of ['view', 'act']) assert.equal((await app.ask('/api/staff/state', { headers: { 'X-Karaoke-Assist': mode } })).json.karafunPage, undefined);
  const READER = '/karafun-reader.html', reader = await app.ask(READER);
  assert.deepEqual([reader.status, reader.headers['x-frame-options']], [200, 'SAMEORIGIN']);
  assert.match(reader.headers['content-security-policy'], /frame-ancestors 'self'/);
  const staffPage = await app.staff(`/staff?key=${app.key}`);
  assert.equal(staffPage.headers['x-frame-options'], 'DENY');
  assert.doesNotMatch(staffPage.headers['content-security-policy'], /karafun/);
  assert.equal((await app.ask(READER, { on: app.port + 1 })).status, 404, 'pas chez les clients');
  assert.notEqual((await app.ask(READER, { headers: { 'X-Karaoke-Assist': 'act' } })).status, 200, 'pas en assistance');
  const before = (await app.staff('/api/staff/report')).json.activity;
  assert.equal((await app.staff(ROUTE, body)).status, 200);
  assert.equal((await app.staff(ROUTE, body)).status, 409, 'déjà prise');
  assert.equal((await app.staff(ROUTE, { id, ...GOOD })).status, 200);
  for (let i = 0; !(await app.state()).karafun.ready; i++) { assert.ok(i < 100, 'jamais relié'); await new Promise(resolve => setTimeout(resolve, 50)); }
  const report = (await app.staff('/api/staff/report')).json;
  assert.deepEqual([report.karafunPages.browser, report.karafunPages.used, report.activity.lastAt], [{ read: 1, failed: 0 }, 0, before.lastAt]);
  await app.staff('/api/staff/table', { id: '7', headcount: 2 });
  const table = new URL((await app.state()).tables.find(row => row.id === '7').url).pathname.split('/');
  const client = await app.ask(`/api/state?table=${table[2]}&access=${table[3]}`, { on: app.port + 1, headers: { Host: 'clients.exemple.fr' } });
  assert.equal(client.status, 200);
  const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const logs = files(path.join(app.cwd, 'journal')).map(file => fs.readFileSync(file, 'utf8'));
  const shown = [client.text, JSON.stringify(report), app.child.stdoutText, app.child.stderrText, ...logs].join('\n');
  assert.ok(!shown.includes(TOKEN) && !shown.includes(CODE), 'lien ou code montré');
  assert.ok(!(await app.staff('/api/staff/state')).text.includes(TOKEN));

  const demo = await start(t, ['--demo']);
  assert.equal((await demo.state()).karafunPage, null);
  assert.equal((await demo.ask('/karafun-reader.html')).status, 404);
});

test('vrai navigateur : la page du bar lit KaraFun et relie la file', { timeout: 120000 }, async t => {
  if (!loadPlaywright()) return skipped('Lecture de KaraFun par la page du bar');
  const { startFakeKaraFun } = require('../fake-karafun');
  let playwright;
  try { playwright = require('playwright'); } catch { return skipped('Lecture de KaraFun par la page du bar'); }
  // `old` : navigateur d'avant Chrome 103 ou Safari 16, sans AbortSignal.timeout.
  for (const [engine, old] of [['chromium', false], ['chromium', true], ['webkit', false]]) await t.test(`${engine}${old ? ' ancien' : ''}`, async st => {
    if (!fs.existsSync(playwright[engine].executablePath())) return skipped(`Lecture de KaraFun par ${engine}`);
    const fake = await startFakeKaraFun({ port: await choosePorts(4480), code: CODE }), app = await start(st, [], { FAUX: String(new URL(fake.base).port) });
    st.after(() => fake.close());
    const browser = await playwright[engine].launch();
    st.after(() => browser.close());
    const context = await browser.newContext({ extraHTTPHeaders: {} }), reads = [], errors = [];
    if (old) await context.addInitScript(() => { delete AbortSignal.timeout; });
    await context.route(/^https:\/\/www\.karafun\.(com|fr)\//, async route => {
      const request = route.request(), headers = await request.allHeaders();
      reads.push([request.url(), headers.origin ?? null, headers.cookie ?? null, headers.referer ?? null]);
      if (request.url().includes('.com')) return route.abort('internetdisconnected');
      return route.fulfill({ status: 200, contentType: 'text/html', headers: { 'Access-Control-Allow-Origin': '*' }, body: GOOD.html });
    });
    const pages = [await context.newPage(), await context.newPage()];
    for (const page of pages) { page.on('console', m => { if (/Content.Security/i.test(m.text())) errors.push(m.text()); }); await page.goto(`http://127.0.0.1:${app.port}/staff?key=${app.key}`); }
    assert.equal((await app.staff('/api/staff/connect', { code: CODE })).json.ok, true);
    for (let i = 0; !(await app.state()).karafun.ready; i++) { assert.ok(i < 100, `jamais relié : ${JSON.stringify(reads)} ${errors}`); await new Promise(resolve => setTimeout(resolve, 100)); }
    assert.deepEqual(reads, ['com', 'fr'].map(end => [`https://www.karafun.${end}/${CODE}/`, 'null', null, null]), 'deux pages, une seule lecture ; ni adresse du bar, ni témoin, ni référent');
    assert.deepEqual(errors, []);
    assert.equal(await pages[0].locator('iframe').count() + await pages[1].locator('iframe').count(), 0, 'cadre retiré');
    assert.equal(await pages[0].evaluate(() => fetch('https://www.karafun.fr/1/').then(() => 'lu', () => 'refusé')), 'refusé');
    assert.equal(reads.length, 2, 'la page du bar ne peut pas lire elle-même');
  });
});

test('cadre bloqué par un relais : la demande n’est pas prise, rien ne se fige', { timeout: 120000 }, async t => {
  if (!loadPlaywright()) return skipped('Cadre de lecture bloqué');
  let playwright;
  try { playwright = require('playwright'); } catch { return skipped('Cadre de lecture bloqué'); }
  for (const engine of ['chromium', 'webkit']) await t.test(engine, async st => {
    if (!fs.existsSync(playwright[engine].executablePath())) return skipped(`Cadre de lecture bloqué, ${engine}`);
    const app = await start(st), browser = await playwright[engine].launch(), reads = [];
    st.after(() => browser.close());
    const page = await browser.newPage();
    let frames = 0;
    await page.route(/^https:\/\/www\.karafun\./, route => { reads.push(1); return route.abort(); });
    await page.route('**/karafun-reader.html', async route => {
      frames++;
      const response = await route.fetch();
      return route.fulfill({ response, headers: { ...response.headers(), 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" } });
    });
    await page.goto(`http://127.0.0.1:${app.port}/staff?key=${app.key}`);
    assert.equal((await app.staff('/api/staff/connect', { code: CODE })).json.ok, true);
    await page.waitForTimeout(8000);
    const { karafunPage } = await app.state();
    assert.equal(karafunPage?.code, CODE, 'la demande reste pour une autre page');
    assert.deepEqual([frames, reads.length, await page.locator('iframe').count()], [1, 0, 0], 'un essai par minute, cadre retiré');
    assert.equal(await page.evaluate(() => fetch('/api/staff/state', { method: 'HEAD' }).then(() => 1 + 1)), 2, 'page vivante');
  });
});
