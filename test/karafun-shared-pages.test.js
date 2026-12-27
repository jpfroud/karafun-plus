'use strict';
// Hébergeur : lectures de la page de KaraFun partagées entre les bars d'une même
// adresse (`karafunPages` de hebergeur.json) et lien de la session gardé sur le
// disque. Tout est simulé (faux WebSocket, faux fetch, horloge factice) : aucun
// réseau, aucun vrai code. Sans `karafunPages`, les essais de
// test/kcs-ratelimit.test.js et test/kcs-connection.test.js valent, inchangés.
process.env.TZ = 'Europe/Paris';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { KaraFunBridge } = require('../karafun');
const { createHosted, HOSTED_FILE } = require('../lib/hosted');
const { createReport } = require('../lib/report');

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  constructor(url) { this.url = url; this.readyState = 0; this.listeners = {}; this.sent = []; FakeWebSocket.instances.push(this); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) fn(event); }
  receive(message) { this.dispatch('message', { data: JSON.stringify(message) }); }
  serverClose(code) { this.readyState = 3; this.dispatch('close', { code }); }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; }
}
FakeWebSocket.instances = [];

const HOUR = 3600000, MIN = 60000, SEC = 1000;
const EIGHT = Date.parse('2026-12-27T20:00:00Z');
const CODE = '123456';
const URL_ONE = 'wss://kcs.exemple.invalid/remote?token=jeton-factice-un';
const URL_TWO = 'wss://kcs.exemple.invalid/remote?token=jeton-factice-deux';
const ok = html => ({ ok: true, status: 200, text: async () => html });
const page = url => ok(`<script>var Settings = ${JSON.stringify({ kcs_url: url })};</script>`);
const CLOSED = ok('<html>Cette session est terminée</html>');
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

// Un bar chez l'hébergeur : `host.pages` est ce que dit hebergeur.json,
// `net.page` ce que répond KaraFun, `net.socket` ce que fait son WebSocket.
function bar(t, { at = EIGHT + 10 * MIN, max = 2 } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: at });
  const saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-lectures-'));
  FakeWebSocket.instances = [];
  const reads = [], lines = [], net = { page: () => page(URL_ONE), socket: accept };
  globalThis.WebSocket = FakeWebSocket;
  globalThis.fetch = async () => { reads.push(Date.now()); return net.page(); };
  const host = { pages: { hour: EIGHT, max, until: null } };
  const files = { link: path.join(dir, 'karafun-link.json'), pages: path.join(dir, 'karafun-pages.json') };
  let bridge = null;
  t.after(() => { bridge?.disconnect(); Object.assign(globalThis, saved); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const self = { reads, lines, net, host, files, dir, sockets: FakeWebSocket.instances, get bridge() { return bridge; },
    boot(options = {}) {
      bridge?.disconnect(); // arrêt ordinaire de l'application
      bridge = new KaraFunBridge({ bases: ['https://www.kf-a.invalid', 'https://www.kf-b.invalid'], appMode: 'server', log: line => lines.push(line),
        logDir: dir, budgetFile: files.pages, linkFile: files.link, hostPages: () => host.pages, ...options });
      bridge.random = () => 0.5;
      return bridge;
    },
    // Secondes de soirée : KaraFun répond, la minuterie de 2 s du serveur passe.
    async run(seconds, step = 1) {
      for (let s = 0; s < seconds; s += step) {
        await flush();
        for (const ws of FakeWebSocket.instances) {
          if (ws.readyState === 1) ws.receive({ type: 'core.PingRequest', payload: {} });
          if (ws.readyState === 0 && !ws.seen) { ws.seen = true; net.socket(ws); }
        }
        bridge.followPages();
        t.mock.timers.tick(step * SEC);
      }
      await flush();
    },
    wants: (evening = true) => bridge.pagesReport({ evening }).wants };
  return self;
}
function accept(ws, { empty = false } = {}) {
  ws.readyState = 1; ws.dispatch('open');
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive({ id: 1, type: 'remote.UpdateUsernameResponse', payload: {} });
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  if (empty) ws.receive({ type: 'remote.AppLeftEvent', payload: {} });
}
const refuseUrl = ws => { ws.readyState = 1; ws.dispatch('open'); ws.serverClose(4403); };

test('hebergeur.json : bornes exactes, valeur abîmée prudente, clé absente sans effet', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-lectures-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  let at = EIGHT;
  const hosted = createHosted({ directory: dir, disk: fs, now: () => at });
  const read = karafunPages => { fs.writeFileSync(path.join(dir, HOSTED_FILE), JSON.stringify({ karafunPages })); at += 1000; return hosted.karafunPages(); };
  assert.equal(hosted.karafunPages(), null);
  assert.equal(read(undefined), null);
  const hour = '2026-12-27T20:00:00.000Z';
  assert.deepEqual(read({ hour, max: 3, until: null }), { hour: EIGHT, max: 3, until: null });
  assert.deepEqual(read({ hour, max: 0, until: '2026-12-27T21:00:00.000Z' }), { hour: EIGHT, max: 0, until: EIGHT + HOUR });
  assert.equal(read({ hour, max: 12 }).max, 12);
  assert.deepEqual(read({ hour, max: 4, until: 'demain' }), { hour: EIGHT, max: 4, until: null }, 'une fin de refus abîmée est écartée seule');
  for (const bad of [{ hour, max: 13 }, { hour, max: -1 }, { hour, max: 1.5 }, { hour, max: '3' }, { hour: '2026-12-27T20:30:00Z', max: 3 }, { max: 3 }, 3, []]) {
    assert.deepEqual(read(bad), { hour: 0, max: 0, until: null }, JSON.stringify(bad));
  }
});

test('deux lectures quand l’heure n’est pas encore écrite, même après une valeur abîmée ; 12 sans la clé', async t => {
  const b = bar(t);
  const bridge = b.boot();
  for (const [pages, max] of [[{ hour: EIGHT, max: 5 }, 5], [{ hour: EIGHT, max: 0 }, 0], [{ hour: EIGHT - HOUR, max: 7 }, 2], [{ hour: 0, max: 0 }, 2], [null, 12]]) {
    b.host.pages = pages;
    assert.equal(bridge.connectionState().discovery.limit, max);
  }
});

test('le démarrage ne prend pas la lecture gardée pour un clic ; le clic la prend', async t => {
  const b = bar(t);
  b.net.page = () => CLOSED;
  b.boot().connect(CODE, { byBar: false });
  await b.run(10);
  assert.equal(b.reads.length, 1);
  // Deux relances voulues, mais l'autre lecture reste au bar.
  assert.equal(b.wants(), 'first');
  assert.equal(b.wants(false), 'retry', 'aucune soirée ouverte et personne n’a cliqué');
  await b.run(600);
  assert.equal(b.reads.length, 1);
  assert.match(b.bridge.connectionState().label, /^KaraFun n’est pas encore relié : prochain essai à 22:01 au plus tard$/);
  assert.equal(b.bridge.connect(CODE), 'started');
  await b.run(2);
  assert.equal(b.reads.length, 2);
  // Plus rien : le clic suivant dit la vérité, sans rien lire.
  const refused = b.bridge.connect(CODE);
  assert.deepEqual([refused.ok, refused.reason], [false, 'budget']);
  assert.match(refused.message, /^KaraFun n’accepte que quelques essais par heure\. Le prochain se fait tout seul, à 22:01 au plus tard\.$/);
  await b.run(5);
  assert.equal(b.reads.length, 2);
  assert.equal(b.wants(false), 'first', 'le bar vient de cliquer');
});

test('KaraFun fermé : relances à 30 s puis 2 min, puis l’arrêt ; un clic une heure plus tard en refait deux', async t => {
  const b = bar(t, { max: 12 });
  b.net.page = () => CLOSED;
  const start = Date.now();
  b.boot().connect(CODE, { byBar: false });
  await b.run(400);
  const after = b.reads.map(at => Math.round((at - start) / SEC));
  assert.equal(after.length, 3, `${after}`);
  assert.ok(Math.abs(after[1] - 30) <= 3 && Math.abs(after[2] - after[1] - 120) <= 8, `${after}`);
  assert.equal(b.bridge.connectionState().phase, 'stopped');
  assert.equal(b.wants(), null, 'elle attend le clic du bar');
  await b.run(3 * HOUR / SEC, 10);
  assert.equal(b.reads.length, 3);
  b.host.pages = { hour: EIGHT + 3 * HOUR, max: 12, until: null };
  b.bridge.connect(CODE);
  await b.run(400);
  assert.equal(b.reads.length, 6);
});

test('KaraFun fermé, une lecture donnée à la fois : trois en tout, jamais une série sans fin', async t => {
  const b = bar(t);
  b.net.page = () => CLOSED;
  b.boot().connect(CODE, { byBar: false });
  for (let i = 0; i < 60; i++) { // l'agent relit le rapport toutes les 10 s
    await b.run(10);
    if (b.wants()) b.host.pages = { ...b.host.pages, max: Math.min(12, b.host.pages.max + 1) };
  }
  assert.equal(b.reads.length, 3);
  assert.equal(b.bridge.connectionState().phase, 'stopped');
  assert.ok(b.reads[1] - b.reads[0] >= 28 * SEC, 'une lecture donnée d’avance n’avance pas la relance');
});

test('une lecture donnée pendant l’attente sert tout de suite, à toutes les places où max peut monter', async t => {
  for (const [name, max, used, next] of [['0 vers 1', 0, 0, 1], ['1 vers 2', 1, 1, 2], ['2 vers 3', 2, 2, 3], ['3 vers 4', 3, 3, 4]]) {
    await t.test(name, async st => {
      const b = bar(st, { max });
      fs.writeFileSync(b.files.pages, JSON.stringify({ hour: EIGHT / HOUR, used, auto: used, limitUntil: null, limitRetryAt: null, stoppedHour: null }));
      b.boot().connect(CODE, { byBar: false });
      await b.run(20);
      assert.equal(b.reads.length, 0);
      assert.equal(b.wants(), 'first');
      b.host.pages = { hour: EIGHT, max: next, until: null };
      await b.run(3);
      assert.equal(b.reads.length, 1);
      assert.equal(b.bridge.ready, true);
      assert.deepEqual(b.bridge.pagesReport({ evening: true }), { hour: EIGHT, used: used + 1, wants: null, refusedUntil: null, browser: { read: 0, failed: 0 } });
    });
  }
});

test('heure pleine suivante : deux lectures, l’essai prévu se fait seul, un peu après l’heure', async t => {
  const b = bar(t, { max: 0, at: EIGHT + 58 * MIN });
  b.boot().connect(CODE, { byBar: false });
  await b.run(119);
  assert.equal(b.reads.length, 0);
  await b.run(70);
  assert.equal(b.reads.length, 1);
  assert.ok(b.reads[0] >= EIGHT + HOUR + 5 * SEC);
  assert.equal(b.bridge.ready, true);
});

test('refus reçu par un autre bar : aucune lecture jusqu’à son heure, puis l’essai prévu ; le bar relié garde son lien', async t => {
  const b = bar(t, { max: 12 });
  b.net.page = () => CLOSED;
  b.boot().connect(CODE);
  await b.run(5);
  b.host.pages = { hour: EIGHT, max: 12, until: EIGHT + HOUR };
  await b.run(3);
  assert.match(b.bridge.connectionState().label, /limite les essais jusqu’à 22:00/);
  assert.equal(b.bridge.connect(CODE).reason, 'limited');
  assert.deepEqual(b.bridge.pagesReport({ evening: true }), { hour: EIGHT, used: 1, wants: null, refusedUntil: EIGHT + HOUR, browser: { read: 0, failed: 0 } });
  await b.run(48 * 60, 5);
  assert.equal(b.reads.length, 1);
  b.net.page = () => page(URL_ONE);
  await b.run(180);
  assert.equal(b.reads.length, 2);
  assert.ok(b.reads[1] >= EIGHT + HOUR + 5 * SEC);
  // Relié : ni un refus d'ailleurs ni un compte à zéro ne coupent.
  b.host.pages = { hour: EIGHT + HOUR, max: 0, until: EIGHT + 2 * HOUR };
  await b.run(30);
  assert.equal(b.bridge.ready, true);
  assert.equal(b.sockets.length, 1);
});

test('application relancée dans la même session : reconnectée sans aucune lecture, même sans lecture permise', async t => {
  const b = bar(t);
  b.boot().connect(CODE, { byBar: false });
  await b.run(30);
  assert.equal(b.reads.length, 1);
  b.host.pages = { hour: EIGHT, max: 0, until: EIGHT + HOUR };
  b.boot().connect(CODE, { byBar: false });
  await b.run(30);
  assert.equal(b.bridge.ready, true);
  assert.equal(b.reads.length, 1);
  assert.equal(b.sockets.at(-1).url, URL_ONE);
  // Retenu sans se connecter (soirée fermée chez l'hébergeur), puis repris.
  b.boot().hold(CODE);
  b.bridge.connect(CODE, { byBar: false });
  await b.run(30);
  assert.deepEqual([b.bridge.ready, b.reads.length], [true, 1]);
  // Le lien contient un jeton : ni journal, ni état du bar, ni compte des lectures.
  const written = fs.readdirSync(b.dir).filter(name => name !== 'karafun-link.json').map(name => fs.readFileSync(path.join(b.dir, name), 'utf8'));
  const shown = JSON.stringify([b.lines, written, b.bridge.snapshot(), b.bridge.pagesReport()]);
  assert.ok(written.length >= 2);
  assert.doesNotMatch(shown, /jeton-factice|kcs\.exemple/);
});

test('lien refusé, ou session vide : effacé, page relue aussitôt', async t => {
  for (const [name, first] of [['refusé', refuseUrl], ['session vide', ws => accept(ws, { empty: true })]]) {
    await t.test(name, async st => {
      const b = bar(st, { max: 3 });
      b.boot().connect(CODE, { byBar: false });
      await b.run(30);
      b.net.page = () => page(URL_TWO);
      b.net.socket = ws => (ws.url === URL_ONE ? first(ws) : accept(ws));
      b.boot().connect(CODE, { byBar: false });
      await b.run(20);
      assert.equal(b.reads.length, 2);
      assert.equal(b.bridge.ready, true);
      assert.equal(JSON.parse(fs.readFileSync(b.files.link, 'utf8')).url, URL_TWO);
    });
  }
});

test('même code six jours plus tard : le lien encore valable sert, sans aucune lecture', async t => {
  const b = bar(t, { max: 2 });
  b.boot().connect(CODE, { byBar: false });
  await b.run(30);
  b.bridge.disconnect();
  t.mock.timers.setTime(Date.now() + 6 * 24 * HOUR);
  b.boot().connect(CODE, { byBar: false });
  await b.run(30);
  assert.deepEqual([b.bridge.ready, b.reads.length], [true, 1]);
});

test('lien injoignable : la page est relue après trois essais, pas vingt', async t => {
  const b = bar(t, { max: 4 });
  b.boot().connect(CODE, { byBar: false });
  await b.run(30);
  b.net.page = () => page(URL_TWO);
  b.net.socket = ws => (ws.url === URL_ONE ? ws.serverClose(1006) : accept(ws));
  b.boot().connect(CODE, { byBar: false });
  await b.run(40);
  assert.deepEqual([b.reads.length, b.bridge.ready], [2, true]);
});

test('lien effacé : autre code, déconnexion par le bar ; ignoré s’il est abîmé, ou pour un autre code', async t => {
  const b = bar(t, { max: 12 });
  const linked = async () => { b.boot().connect(CODE); await b.run(15); assert.ok(fs.existsSync(b.files.link)); };
  await linked();
  b.bridge.connect('654321');
  assert.equal(fs.existsSync(b.files.link), false, 'autre code');
  await linked();
  b.bridge.disconnect(); b.bridge.forgetLink();
  assert.equal(fs.existsSync(b.files.link), false, 'déconnecté par le bar');
  b.bridge.connect(CODE);
  await b.run(5);
  assert.ok(fs.existsSync(b.files.link), 'gardé de nouveau après « Reconnecter »');
  const good = JSON.parse(fs.readFileSync(b.files.link, 'utf8'));
  for (const bad of [{ ...good, code: '999999' }, { ...good, url: 'http://ailleurs.invalid/' }, { ...good, url: 5 }, null]) {
    fs.writeFileSync(b.files.link, JSON.stringify(bad));
    const before = b.reads.length;
    b.host.pages = { hour: EIGHT, max: 12, until: null };
    fs.rmSync(b.files.pages, { force: true });
    b.boot().connect(CODE);
    await b.run(3);
    assert.equal(b.reads.length, before + 1, JSON.stringify(bad)?.replace(/jeton.*/, ''));
  }
});

test('sans karafunPages : rien n’est gardé ni repris, cinq relances comme avant', async t => {
  const b = bar(t);
  b.boot().connect(CODE, { byBar: false });
  await b.run(15);
  assert.ok(fs.existsSync(b.files.link));
  b.host.pages = null;
  const before = b.reads.length;
  b.boot().connect(CODE, { byBar: false });
  await b.run(15);
  assert.equal(b.reads.length, before + 1, 'page lue comme avant');
  b.net.page = () => CLOSED;
  fs.rmSync(b.files.pages);
  const closed = b.reads.length;
  b.boot({ linkFile: null }).connect(CODE);
  await b.run(400);
  assert.equal(b.reads.length - closed, 6);
});

test('KaraFun relancé en pleine soirée avec une autre session : le bar demande une lecture, puis la lit aussitôt', async t => {
  const b = bar(t);
  b.boot().connect(CODE, { byBar: false });
  await b.run(60);
  b.host.pages = { hour: EIGHT, max: 1, until: null }; // relié : une seule
  b.net.page = () => page(URL_TWO);
  b.net.socket = ws => (ws.url === URL_ONE ? accept(ws, { empty: true }) : accept(ws));
  b.sockets.at(-1).receive({ type: 'remote.AppLeftEvent', payload: {} });
  await b.run(20);
  assert.equal(b.wants(), 'retry');
  assert.equal(b.reads.length, 1);
  b.host.pages = { hour: EIGHT, max: 2, until: null };
  await b.run(6);
  assert.deepEqual([b.reads.length, b.bridge.ready, b.sockets.at(-1).url], [2, true, URL_TWO]);
  assert.equal(b.wants(), null);
});

test('refus reçu ailleurs pendant une coupure : la page attend, la connexion gardée est toujours réessayée', async t => {
  const b = bar(t, { max: 12 });
  b.boot().connect(CODE, { byBar: false });
  await b.run(60);
  b.net.socket = ws => accept(ws, { empty: true });
  b.host.pages = { hour: EIGHT, max: 12, until: EIGHT + HOUR };
  b.sockets.at(-1).receive({ type: 'remote.AppLeftEvent', payload: {} });
  await b.run(120);
  assert.equal(b.reads.length, 1);
  assert.ok(b.sockets.length > 4, `${b.sockets.length} connexions`);
  b.net.socket = accept;
  await b.run(35);
  assert.deepEqual([b.bridge.ready, b.reads.length], [true, 1]);
  // Le refus arrive juste après la décision de vérifier la page.
  b.host.pages = { hour: EIGHT, max: 12, until: null };
  b.bridge._limit = null;
  b.net.socket = ws => { b.host.pages = { hour: EIGHT, max: 12, until: EIGHT + HOUR }; accept(ws, { empty: true }); };
  b.sockets.at(-1).receive({ type: 'remote.AppLeftEvent', payload: {} });
  await b.run(20);
  b.net.socket = accept;
  await b.run(35);
  assert.deepEqual([b.bridge.ready, b.reads.length], [true, 1]);
});

test('soirée rouverte le lendemain sur une session vide : la page est relue tout de suite, pas après dix minutes', async t => {
  const b = bar(t, { max: 4 });
  b.boot().connect(CODE, { byBar: false });
  await b.run(60);
  b.bridge.disconnect(); // soirée fermée chez l'hébergeur
  b.net.page = () => page(URL_TWO);
  b.net.socket = ws => (ws.url === URL_ONE ? accept(ws, { empty: true }) : accept(ws));
  b.bridge.connect(CODE, { byBar: false });
  await b.run(10);
  assert.deepEqual([b.reads.length, b.bridge.ready], [2, true]);
});

test('autre code essayé sans lecture permise : la connexion reste, la demande part une minute', async t => {
  const b = bar(t, { max: 1 });
  b.boot().connect(CODE);
  await b.run(20);
  const answer = b.bridge.connect('654321');
  assert.match(answer.message, /la connexion actuelle est gardée\. Réessaie l’autre code dans une minute, sinon à partir de 22:00\.$/);
  assert.equal(b.wants(false), 'first');
  assert.equal(b.bridge.ready, true);
  await b.run(61);
  assert.equal(b.wants(), null);
});

test('rapport : la clé existe toujours chez un hébergeur, avec des zéros au départ, jamais ailleurs', t => {
  t.mock.timers.enable({ apis: ['Date'], now: EIGHT + 5 * MIN });
  const report = createReport({ file: 'x', disk: fs, persistent: false });
  const facts = { assist: true, options: [], alerts: [], live: {}, tonight: {}, firstSteps: {}, startedAt: EIGHT, version: 'x', mode: 'server' };
  const hour = '2026-12-27T20:00:00.000Z';
  assert.deepEqual(report.build(facts).karafunPages, { hour, used: 0, wants: null, refusedUntil: null, browser: { read: 0, failed: 0 } });
  assert.deepEqual(report.build({ ...facts, karafunPages: { hour: EIGHT, used: 2, wants: 'first', refusedUntil: EIGHT + HOUR, browser: { read: 3, failed: 1 } } }).karafunPages,
    { hour, used: 2, wants: 'first', refusedUntil: '2026-12-27T21:00:00.000Z', browser: { read: 3, failed: 1 } });
  assert.equal(report.build({ ...facts, karafunPages: { hour: EIGHT, used: 2, wants: '123456' } }).karafunPages.wants, null);
  assert.equal(Object.hasOwn(report.build({ ...facts, assist: false }), 'karafunPages'), false);
});

// server.js en bac à sable (disque en mémoire, faux pont de karafun-release.test.js) :
// qui demande la connexion, et quand le lien gardé est effacé.
test('serveur : le démarrage n’est pas un clic, seul le bar efface le lien ; listes gardées plus longtemps', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const cut = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
  const vm = require('node:vm');
  const calls = [];
  const context = { calls, CODE: CODE, DEMO: true, karafunReleased: null, alertReconnect: false, seenQueueIds: null, codeAnswered: true, pages: null,
    bridge: { code: CODE, connect: (code, options) => { calls.push(['connect', options.byBar]); return 'started'; }, disconnect: () => calls.push(['disconnect']), forgetLink: () => calls.push(['forgetLink']) },
    karafunBridge() {}, restoreKaraFunDefaults() {}, rememberCode() {}, appLog() {}, maskCode: () => '', forgetSeenKaraFun() {}, journalEvent() {}, sched: { note() {} } };
  context.hosted = { karafunPages: () => context.pages };
  vm.runInNewContext(`${cut('function releaseKaraFun(by)', '// Mode hébergé : la soirée qui se ferme')}
    ${cut('function connectKaraFun(', '// Réponse de « Connecter »')}
    ${cut('const LIST_SHARED_MS', 'async function readCatalog')}
    globalThis.f = { releaseKaraFun, connectKaraFun, catalogTtl };`, context);
  context.f.connectKaraFun();
  context.f.connectKaraFun(CODE, { byBar: true });
  context.f.releaseKaraFun('host');
  context.f.releaseKaraFun('bar');
  assert.deepEqual(calls, [['connect', false], ['connect', true], ['disconnect'], ['disconnect'], ['forgetLink']]);
  assert.equal(context.f.catalogTtl(15000, 600000), 15000, 'sans la clé, comme avant');
  context.pages = { hour: EIGHT, max: 2, until: null };
  assert.equal(context.f.catalogTtl(15000, 600000), 600000);
  // Les deux gestes du bar passent bien pour des clics.
  assert.equal(source.match(/connectionAnswer\(connectKaraFun\((?:code|CODE), \{ byBar: true \}\)\)/g).length, 2);
});
