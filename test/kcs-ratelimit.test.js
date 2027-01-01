'use strict';
// Limite horaire de la page de découverte KaraFun (soirée du 2 octobre) :
// KaraFun ne répond qu'aux 20 à 40 premières requêtes de chaque heure pleine
// depuis une même adresse, puis refuse tout jusqu'à l'heure pleine suivante.
// La file ne doit plus épuiser ce quota : budget horaire, relances rapides
// puis essais arrêtés quand KaraFun est fermé (le bar clique « Reconnecter »
// à l'ouverture), cadence lente pour une panne du réseau ou du site, URL KCS
// gardée en mémoire pour les reconnexions, refus compris comme une limite,
// état clair pour le bar. Tout est simulé (faux WebSocket, faux fetch,
// horloge factice) : aucun réseau, aucun vrai code.
process.env.TZ = 'Europe/Paris';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { KaraFunBridge } = require('../karafun');

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  constructor(url, protocol) {
    this.url = url; this.protocol = protocol; this.readyState = FakeWebSocket.CONNECTING;
    this.listeners = {}; this.sent = []; this.closeCalls = 0;
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) fn(event); }
  open() { this.readyState = FakeWebSocket.OPEN; this.dispatch('open'); }
  receive(message) { this.dispatch('message', { data: JSON.stringify(message) }); }
  fail() { this.dispatch('error', {}); }
  serverClose(code) { this.readyState = FakeWebSocket.CLOSED; this.dispatch('close', { code }); }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { this.closeCalls++; this.readyState = FakeWebSocket.CLOSED; }
}
FakeWebSocket.instances = [];

const HOUR = 3600000, MIN = 60000;
const CODE = '123456';
const NEW_CODE = '654321';
// Jeton factice propre à chaque code : il ne doit jamais être écrit.
const kcsUrl = code => `wss://kcs.exemple.invalid/remote?token=jeton-factice-${code}`;
const page = code => `<script>var Settings = ${JSON.stringify({ kcs_url: kcsUrl(code) })};</script>`;
const ok = html => ({ ok: true, status: 200, text: async () => html });
// KaraFun fermé : la page répond, sans paramètres de télécommande.
const CLOSED = ok('<html>Cette session est terminée</html>');
// Panne qui n'est pas KaraFun fermé : réseau coupé, site KaraFun en panne.
const OFFLINE = () => { throw new TypeError('fetch failed'); };
const SITE_DOWN = () => ({ ok: false, status: 502, text: async () => '' });
const refused = (headers = {}) => ({ ok: false, status: 429, headers: new Headers(headers), text: async () => '' });
const codeOf = url => /\/(\d+)\/$/.exec(url)[1];
const openPage = url => ok(page(codeOf(url)));

function fakes(t, respond = openPage) {
  const saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
  FakeWebSocket.instances = [];
  const calls = [];
  globalThis.WebSocket = FakeWebSocket;
  globalThis.fetch = async (url, options) => { calls.push({ url, at: Date.now(), options }); return respond(url, options); };
  t.after(() => { globalThis.WebSocket = saved.WebSocket; globalThis.fetch = saved.fetch; });
  return { calls, sockets: FakeWebSocket.instances };
}
const mockTime = (t, now) => t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
// Hasard reproductible : la gigue varie d'un essai à l'autre.
const seeded = (seed = 7) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

function bridgeFor(t, options = {}) {
  const lines = [];
  const bridge = new KaraFunBridge({ bases: ['https://www.kf-a.invalid', 'https://www.kf-b.invalid'], log: line => lines.push(line), ...options });
  bridge.random = () => 0.5;
  t.after(() => bridge.disconnect());
  return { bridge, lines };
}

// KaraFun accepte la connexion : code validé, nom accepté, file et lecture.
function accept(ws, { appLeft = false } = {}) {
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive({ id: 1, type: 'remote.UpdateUsernameResponse', payload: {} });
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  // KaraFun absent : le serveur KCS renvoie son dernier état puis AppLeftEvent.
  if (appLeft) ws.receive({ type: 'remote.AppLeftEvent', payload: {} });
}

// Avance jusqu'au prochain essai prévu (pas de WebSocket : pas d'intervalle).
async function untilNextTry(t, bridge) {
  await flush();
  const wait = bridge.retryAt - Date.now();
  assert.ok(Number.isFinite(wait) && wait >= 0, `essai prévu (${bridge.connectionState().phase})`);
  t.mock.timers.tick(wait);
  await flush();
}
// Avance d'essai en essai jusqu'à l'arrêt des essais (KaraFun fermé).
async function untilStopped(t, bridge, max = 12) {
  for (let i = 0; i < max; i++) {
    await flush();
    if (bridge.connectionState().phase === 'stopped') return;
    await untilNextTry(t, bridge);
  }
  assert.fail(`essais toujours en cours (${bridge.connectionState().phase})`);
}
const hourOf = at => Math.floor(at / HOUR);
const STOPPED = 'KaraFun fermé ou code changé : essais arrêtés';

// Avance l'horloge jusqu'au prochain essai ou jusqu'à `end`, en confiant
// chaque nouveau WebSocket à `onSocket`, et s'arrête dès que `done()` est vrai.
async function drive(t, bridge, env, { end = Infinity, onSocket = () => {}, done = () => false } = {}) {
  for (;;) {
    await flush();
    for (const ws of env.sockets) {
      if (ws.handled || ws.readyState !== FakeWebSocket.CONNECTING) continue;
      ws.handled = true;
      onSocket(ws);
      await flush();
    }
    if (done() || Date.now() >= end) return;
    const next = bridge.retryAt ?? Date.now() + 1000;
    t.mock.timers.tick(Math.max(0, Math.min(next, end) - Date.now()));
  }
}
// KaraFun fermé comme le 2 octobre : la page donne une URL KCS, puis le
// serveur KCS ferme le WebSocket (4403) avant toute authentification.
const rejectBeforeAuth = ws => { ws.open(); ws.serverClose(4403); };

// ---------------------------------------------------------------------------
// KaraFun fermé (bar fermé, PC de KaraFun éteint) : relances rapides, puis
// plus aucun essai jusqu'au clic du bar
// ---------------------------------------------------------------------------

test('KaraFun fermé toute la nuit depuis le démarrage : 1 + 5 pages en 4 min, puis essais arrêtés, plus aucune page', async t => {
  const start = Date.parse('2026-10-02T00:17:00Z');
  mockTime(t, start);
  const env = fakes(t, () => CLOSED);
  const { bridge, lines } = bridgeFor(t);
  bridge.random = seeded();
  let changes = 0;
  bridge.on('change', () => changes++);
  assert.equal(bridge.connect(CODE), 'started');
  await untilStopped(t, bridge);
  assert.equal(env.calls.length, 6, 'le démarrage et 5 relances rapides');
  assert.ok(env.calls.at(-1).at - start <= 5 * MIN, `relances rapides finies en ${(env.calls.at(-1).at - start) / 1000} s`);
  const state = bridge.connectionState();
  assert.equal(state.phase, 'stopped');
  assert.equal(state.level, 'error');
  assert.equal(state.label, STOPPED);
  assert.equal(state.retryAt, null);
  assert.equal(state.alert, null);
  assert.equal(state.attempt, 0, 'essais recomptés depuis le prochain clic');
  assert.deepEqual(state.discovery, { used: 6, limit: 12, hourEndsAt: (hourOf(start) + 1) * HOUR, limitedUntil: null });
  assert.equal(bridge.retryTimer, null);
  assert.equal(bridge.retryAt, null);
  assert.ok(changes > 0, 'le bar est prévenu');
  // Toute la nuit et la journée : plus aucune page.
  for (let i = 0; i < 24; i++) { t.mock.timers.tick(HOUR); await flush(); }
  assert.equal(env.calls.length, 6, 'plus aucune page lue');
  assert.equal(bridge.connectionState().phase, 'stopped');
  // Journal : une ligne pour la panne, une pour l'arrêt.
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[0], /\[unknown-code, HTTP 200, .*\] Page KaraFun : 1\/12 cette heure\. Nouvel essai dans 5 s \(essai 2\)\.$/);
  assert.equal(lines[1], 'KaraFun : KaraFun fermé ou code changé. Plus d’essai automatique : clique sur « Reconnecter » une fois KaraFun ouvert. Page KaraFun : 6/12 cette heure.');
  const stops = bridge.events.filter(e => e.name === 'essais-arretes');
  assert.deepEqual(stops.map(e => e.data), [{ reason: 'KaraFun fermé ou code changé', pages: { used: 6, limit: 12 } }]);
  assert.equal(bridge.events.filter(e => e.name === 'discovery-error').at(-1).data.nextAt, null, 'aucun essai prévu');
});

test('essais arrêtés : un clic relit la page ; toujours fermé, relances rapides puis arrêt ; KaraFun ouvert, connexion', async t => {
  const start = Date.parse('2026-10-02T00:17:00Z');
  mockTime(t, start);
  let open = false;
  const env = fakes(t, url => (open ? openPage(url) : CLOSED));
  const { bridge, lines } = bridgeFor(t);
  bridge.connect(CODE);
  await untilStopped(t, bridge);
  assert.equal(env.calls.length, 6);
  // Le matin, KaraFun toujours fermé : un clic.
  t.mock.timers.tick(10 * HOUR);
  assert.equal(bridge.connect(CODE), 'started', 'un clic relit la page tout de suite');
  await flush();
  assert.equal(env.calls.length, 7);
  assert.equal(bridge.connectionState().phase, 'retry');
  assert.equal(bridge.retryAt - Date.now(), 5000, 'relances rapides de nouveau, depuis 5 s');
  assert.match(bridge.connectionState().label, /^KaraFun fermé ou code changé : prochain essai à \d\d:\d\d$/);
  await untilStopped(t, bridge);
  assert.equal(env.calls.length, 12, 'le clic et 5 relances rapides');
  t.mock.timers.tick(5 * HOUR);
  await flush();
  assert.equal(env.calls.length, 12, 'puis plus rien');
  // Ouverture du bar : KaraFun ouvert, un clic connecte.
  open = true;
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  assert.equal(env.calls.length, 13);
  t.mock.timers.tick(1000);
  accept(env.sockets[0]);
  const state = bridge.connectionState();
  assert.equal(state.phase, 'ready');
  assert.equal(state.attempt, 1, 'essais comptés depuis le clic');
  assert.match(lines.at(-1), /^KaraFun : prêt, file et lecture reçues en 1 s \(essai 1, /, '« prêt en … » compté depuis le clic');
});

// DEMARRER.bat à 19:00, télécommande KaraFun activée seulement à 19:09:55 :
// des clics trop tôt ne doivent pas vider les pages de l'heure.
test('clics trop tôt : une seule série de relances rapides dans l’heure, le clic une fois KaraFun prêt connecte', async t => {
  const start = Date.parse('2026-10-02T17:00:00Z');
  mockTime(t, start);
  const remoteAt = start + 9 * MIN + 55000;
  const env = fakes(t, url => (Date.now() >= remoteAt ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await drive(t, bridge, env, { end: start + MIN });
  // Clic pendant la série (alerte rouge « prochain essai à … ») : il prend
  // la place de la relance prévue (1 min), la série n'avance pas.
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  assert.equal(bridge.connectionState().phase, 'retry');
  assert.equal(bridge.retryAt - Date.now(), 60000);
  await drive(t, bridge, env, { end: start + 6 * MIN });
  assert.equal(bridge.connectionState().phase, 'stopped');
  assert.equal(env.calls.length, 7, 'le démarrage, le clic et 5 relances rapides');
  // Clic après l'arrêt, KaraFun toujours fermé : sa page seulement.
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  assert.equal(bridge.connectionState().phase, 'stopped', 'pas de seconde série dans l’heure');
  assert.equal(bridge.retryAt, null);
  assert.equal(env.calls.length, 8);
  t.mock.timers.tick(start + 10 * MIN - Date.now());
  await flush();
  assert.equal(env.calls.length, 8);
  // Télécommande activée : le clic lit la page et connecte.
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  accept(env.sockets[0]);
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(bridge.connectionState().discovery.used, 9, 'des pages restent aux clics du bar');
});

test('clic pendant la dernière attente des relances rapides, KaraFun prêt 20 s après : connexion sans second clic', async t => {
  const start = Date.parse('2026-10-02T16:10:00Z');
  mockTime(t, start);
  let openAt = Infinity;
  const env = fakes(t, url => (Date.now() >= openAt ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  for (let i = 0; i < 4; i++) await untilNextTry(t, bridge);
  assert.equal(bridge.retryAt - Date.now(), 120000, 'dernière attente : 2 min');
  t.mock.timers.tick(30000);
  openAt = Date.now() + 20000;
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  assert.equal(env.calls.length, 6);
  const state = bridge.connectionState();
  assert.equal(state.phase, 'retry', 'le clic n’arrête pas les essais');
  assert.match(state.label, /^KaraFun fermé ou code changé : prochain essai à \d\d:\d\d$/);
  assert.equal(bridge.retryAt - Date.now(), 120000, 'la relance prévue est reprise');
  await untilNextTry(t, bridge);
  accept(env.sockets[0]);
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(env.calls.length, 7);
});

test('KaraFun relancé dans l’heure d’un arrêt des essais : KaraFun joint entre-temps, relances rapides de nouveau', async t => {
  const start = Date.parse('2026-10-02T17:00:00Z');
  mockTime(t, start);
  let open = false;
  const env = fakes(t, url => (open ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await untilStopped(t, bridge);
  open = true;
  t.mock.timers.tick(start + 5 * MIN - Date.now());
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  accept(env.sockets[0]);
  assert.equal(bridge.connectionState().phase, 'ready');
  // 19:20 : KaraFun redémarre ; l'URL gardée est refusée, la page dit
  // « fermé » le temps que KaraFun se relance, puis donne une URL neuve.
  t.mock.timers.tick(start + 20 * MIN - Date.now());
  open = false;
  setTimeout(() => { open = true; }, 40000);
  env.sockets[0].serverClose(1006);
  await drive(t, bridge, env, { end: start + 30 * MIN, onSocket: ws => (ws === env.sockets[1] ? rejectBeforeAuth(ws) : accept(ws)),
    done: () => ['ready', 'stopped'].includes(bridge.connectionState().phase) });
  assert.equal(bridge.connectionState().phase, 'ready', 'reconnectée sans clic');
  assert.ok(Date.now() - (start + 20 * MIN) <= 2 * MIN);
});

test('KaraFun fermé en milieu d’heure : 5 s, 15 s, 30 s, 1 min, 2 min, puis essais arrêtés', async t => {
  const start = Date.parse('2026-10-02T15:30:00Z');
  mockTime(t, start);
  const env = fakes(t, () => CLOSED);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  const delays = [];
  for (let i = 0; i < 10; i++) {
    await flush();
    if (bridge.retryAt == null) break;
    delays.push(bridge.retryAt - Date.now());
    t.mock.timers.tick(bridge.retryAt - Date.now());
  }
  assert.deepEqual(delays, [5000, 15000, 30000, 60000, 120000]);
  assert.equal(bridge.connectionState().phase, 'stopped');
  assert.equal(env.calls.length, 6);
});

test('KaraFun fermé à l’heure pile : les 5 relances rapides aussi, puis essais arrêtés', async t => {
  const start = Date.parse('2026-10-02T15:00:00Z');
  mockTime(t, start);
  const env = fakes(t, () => CLOSED);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await untilStopped(t, bridge);
  assert.deepEqual(env.calls.slice(1).map((call, i) => call.at - env.calls[i].at), [5000, 15000, 30000, 60000, 120000]);
  t.mock.timers.tick(HOUR);
  await flush();
  assert.equal(env.calls.length, 6, 'aucune page à l’heure pleine suivante');
});

test('KaraFun fermé, essais automatiques de l’heure presque épuisés : relances rapides tant qu’il en reste, puis arrêt', async t => {
  const start = Date.parse('2026-10-02T15:30:00Z');
  mockTime(t, start);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcs-arret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const budgetFile = path.join(dir, 'karafun-pages.json');
  // Programme relancé : 7 essais automatiques déjà faits cette heure.
  fs.writeFileSync(budgetFile, JSON.stringify({ hour: hourOf(start), used: 8, auto: 7 }));
  const env = fakes(t, () => CLOSED);
  const { bridge } = bridgeFor(t, { budgetFile });
  bridge.connect(CODE);
  await untilStopped(t, bridge);
  assert.equal(env.calls.length, 3, 'le démarrage et les 2 essais automatiques restants');
  assert.equal(bridge.connectionState().discovery.used, 11);
  t.mock.timers.tick(2 * HOUR);
  await flush();
  assert.equal(env.calls.length, 3, 'pas d’essai à l’heure pleine suivante');
});

// Les autres pannes (réseau coupé, site KaraFun en panne) ne sont pas
// KaraFun fermé : la file réessaie seule, sans fin, selon le budget.
test('réseau coupé 24 h : jamais arrêté, au plus 12 pages par heure pleine dont 9 automatiques, 5 min d’écart en régime établi', async t => {
  const start = Date.parse('2026-10-02T00:17:00Z');
  mockTime(t, start);
  const env = fakes(t, OFFLINE);
  const { bridge, lines } = bridgeFor(t);
  bridge.random = seeded();
  assert.equal(bridge.connect(CODE), 'started');
  while (Date.now() < start + 24 * HOUR) await untilNextTry(t, bridge);
  const perHour = new Map();
  for (const call of env.calls) perHour.set(hourOf(call.at), (perHour.get(hourOf(call.at)) || 0) + 1);
  for (const [hour, count] of perHour) {
    assert.ok(count <= 12, `heure ${hour} : ${count} pages`);
    const automatic = count - (hour === hourOf(start) ? 1 : 0);
    assert.ok(automatic <= 9, `heure ${hour} : ${automatic} pages automatiques`);
  }
  // Régime établi (à partir de la 2e heure pleine) : écarts réguliers.
  const steady = env.calls.filter(call => call.at >= (hourOf(start) + 2) * HOUR).map(call => call.at);
  const gaps = steady.slice(1).map((at, i) => at - steady[i]);
  assert.ok(Math.min(...gaps) >= 5 * MIN, `écart minimal ${Math.min(...gaps) / 1000} s`);
  assert.ok(Math.max(...gaps) <= 7.5 * MIN, `retour du réseau repéré en ${Math.max(...gaps) / 1000} s au plus`);
  assert.ok(env.calls.length >= 24 * 8, 'la file continue d’essayer toute la nuit');
  const state = bridge.connectionState();
  assert.equal(state.phase, 'retry');
  assert.equal(state.level, 'error');
  assert.match(state.label, /^Réseau coupé : prochain essai à \d\d:\d\d$/);
  assert.equal(state.discovery.limit, 12);
  assert.ok(state.discovery.used <= 12);
  assert.equal(state.discovery.hourEndsAt, (hourOf(Date.now()) + 1) * HOUR);
  assert.equal(state.discovery.limitedUntil, null);
  assert.equal(bridge.events.some(e => e.name === 'essais-arretes'), false);
  assert.ok(lines.length <= 30, `journal du serveur sobre : ${lines.length} lignes en 24 h`);
});

for (const [name, respond] of [['délai dépassé', () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }],
  ['site KaraFun en panne (HTTP 502)', SITE_DOWN], ['page inattendue', () => ok('<script>var Settings = {"kcs_url": "wss://x"')]]) {
  test(`${name} pendant 3 h : la file réessaie seule, sans s’arrêter`, async t => {
    const start = Date.parse('2026-10-02T15:30:00Z');
    mockTime(t, start);
    const env = fakes(t, respond);
    const { bridge } = bridgeFor(t);
    bridge.connect(CODE);
    while (Date.now() < start + 3 * HOUR) await untilNextTry(t, bridge);
    assert.equal(bridge.connectionState().phase, 'retry');
    assert.ok(env.calls.filter(call => hourOf(call.at) === hourOf(start) + 2).length >= 8, 'des pages toutes les heures');
  });
}

test('après un échec de découverte en milieu d’heure (site en panne) : 5 s, 15 s, 30 s, 1 min, 2 min, puis le budget réparti sur l’heure', async t => {
  const start = Date.parse('2026-10-02T15:30:00Z');
  mockTime(t, start);
  fakes(t, SITE_DOWN);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  const delays = [];
  for (let i = 0; i < 10; i++) {
    await flush();
    delays.push(bridge.retryAt - Date.now());
    t.mock.timers.tick(bridge.retryAt - Date.now());
  }
  // 5 relances rapides en 230 s (le démarrage compte comme un clic) : les 4
  // essais automatiques restants et l'heure pleine (18:00:32,5) se partagent
  // les 1602,5 s qui restent, soit 320,5 s d'écart.
  assert.deepEqual(delays, [5000, 15000, 30000, 60000, 120000, 320500, 320500, 320500, 320500, 320500]);
  assert.equal(Date.now(), Date.parse('2026-10-02T16:00:32.500Z'));
  assert.equal(bridge.connectionState().discovery.used, 1, 'nouvelle heure pleine : budget neuf');
});

test('après un échec de découverte à l’heure pile (réseau coupé) : une seule relance rapide, puis 7 min d’écart au plus', async t => {
  // 5 s, 15 s, 30 s, 1 min et 2 min videraient 5 des 9 essais de l'heure en
  // 4 min : il n'en resterait que 4 pour 56 min (14 min d'écart). Seules les
  // relances qui laissent assez d'essais pour la fin de l'heure sont prises.
  const start = Date.parse('2026-10-02T15:00:00Z');
  mockTime(t, start);
  const env = fakes(t, OFFLINE);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  const delays = [];
  while (Date.now() < start + HOUR) {
    await flush();
    delays.push(bridge.retryAt - Date.now());
    t.mock.timers.tick(bridge.retryAt - Date.now());
  }
  assert.equal(delays[0], 5000);
  assert.ok(delays.slice(1).every(delay => delay >= 5 * MIN && delay <= 7 * MIN), `écarts ${delays.map(d => d / 1000)}`);
  assert.equal(env.calls.filter(call => hourOf(call.at) === hourOf(start)).length, 10, '1 clic et 9 essais automatiques');
});

// ---------------------------------------------------------------------------
// Refus de KaraFun (401/403/429, page de défi) : une limite, pas une panne
// ---------------------------------------------------------------------------

const LIMIT_ALERT = until => `KaraFun limite les essais depuis cette connexion jusqu’à ${until} : inutile de cliquer, la file réessaiera seule. Un téléphone sur un autre réseau (4G/5G) n’est pas concerné.`;
// Heure du bar (HH:MM) à la minute suivante, comme l'annonce le pont.
const clockOf = at => new Date(Math.ceil(at / MIN) * MIN).toTimeString().slice(0, 5);

test('page refusée (429) : plus aucune page avant l’heure pleine, clic refusé sans requête, alerte du bar', async t => {
  // 19:46:10 au bar (UTC+2).
  const start = Date.parse('2026-10-02T17:46:10Z');
  mockTime(t, start);
  let answer = () => refused();
  const env = fakes(t, url => answer(url));
  const { bridge, lines } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  const state = bridge.connectionState();
  const hour = Date.parse('2026-10-02T18:00:00Z');
  assert.equal(state.phase, 'retry');
  assert.equal(state.level, 'error');
  assert.equal(state.label, 'KaraFun limite les essais jusqu’à 20:00');
  assert.equal(state.alert, LIMIT_ALERT('20:00'));
  assert.equal(state.canRename, false);
  assert.deepEqual(state.discovery, { used: 1, limit: 12, hourEndsAt: hour, limitedUntil: hour });
  assert.equal(bridge.retryAt, hour + 32500, 'heure pleine suivante + gigue de 5 à 60 s');
  // Les clics du bar ne refont pas la page.
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(bridge.connect(CODE), { ok: false, reason: 'limited', message: LIMIT_ALERT('20:00') });
  }
  assert.equal(env.calls.length, 1);
  assert.equal(bridge.retryAt, hour + 32500, 'le clic ne déplace pas l’essai prévu');
  t.mock.timers.tick(hour + 32499 - Date.now());
  await flush();
  assert.equal(env.calls.length, 1, 'aucune page avant l’heure pleine suivante');
  answer = openPage;
  t.mock.timers.tick(1);
  await flush();
  assert.equal(env.calls.length, 2);
  accept(env.sockets.at(-1));
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(bridge.connectionState().alert, null);
  assert.equal(bridge.connectionState().discovery.limitedUntil, null);
  const failure = bridge.events.find(e => e.name === 'discovery-error').data;
  assert.equal(failure.kind, 'refused');
  assert.equal(failure.status, 429);
  assert.equal(failure.host, 'www.kf-a.invalid');
  assert.deepEqual(failure.pages, { used: 1, limit: 12 });
  assert.equal(failure.nextAt, new Date(hour + 32500).toISOString());
  assert.equal(failure.limitedUntil, new Date(hour).toISOString());
  assert.ok(lines.some(line => line.includes('[refused, HTTP 429')), 'limite au journal du serveur');
});

// Mode serveur (issue #28) : même limite, sans « cette connexion » ni « autre
// réseau » : la limite vise le serveur de la file, tout téléphone y échappe.
const SERVER_LIMIT_ALERT = until => `KaraFun limite les essais depuis le serveur de la file jusqu’à ${until} : inutile de cliquer, la file réessaiera seule. Un téléphone, en Wi-Fi ou en 4G/5G, n’est pas concerné.`;

test('limite de KaraFun en mode serveur : alerte et clic refusé sans « cette connexion »', async t => {
  // 19:46:10 au bar (UTC+2), comme « page refusée (429) ».
  const start = Date.parse('2026-10-02T17:46:10Z');
  mockTime(t, start);
  const env = fakes(t, () => refused());
  const { bridge, lines } = bridgeFor(t, { appMode: 'server' });
  bridge.connect(CODE);
  await flush();
  const state = bridge.connectionState();
  const hour = Date.parse('2026-10-02T18:00:00Z');
  const alert = SERVER_LIMIT_ALERT('20:00');
  assert.equal(state.phase, 'retry');
  assert.equal(state.label, 'KaraFun limite les essais jusqu’à 20:00');
  assert.equal(state.alert, alert);
  assert.doesNotMatch(state.alert, /cette connexion|autre réseau/);
  assert.deepEqual(state.discovery, { used: 1, limit: 12, hourEndsAt: hour, limitedUntil: hour });
  assert.equal(bridge.retryAt, hour + 32500, 'même essai prévu qu’en mode PC');
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(bridge.connect(CODE), { ok: false, reason: 'limited', message: alert });
  }
  assert.equal(env.calls.length, 1, 'aucune page lue en plus');
  assert.equal(bridge.retryAt, hour + 32500, 'le clic ne déplace pas l’essai prévu');
  const refusal = 'Le site KaraFun refuse le serveur de la file (HTTP 429) : KaraFun limite les essais depuis sa connexion, la file réessaiera seule.';
  assert.ok(lines.some(line => line.includes('[refused, HTTP 429') && line.includes(refusal)), `journal du serveur :\n${lines.join('\n')}`);
});

test('KaraFun limite les essais toute la nuit (429) : un essai à chaque heure pleine, jamais arrêté', async t => {
  const start = Date.parse('2026-10-01T22:10:00Z');
  mockTime(t, start);
  const env = fakes(t, () => refused());
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  while (Date.now() < start + 6 * HOUR) await untilNextTry(t, bridge);
  assert.deepEqual(env.calls.slice(1).map(call => new Date(call.at).toISOString().slice(11, 19)),
    ['23:00:32', '00:00:32', '01:00:32', '02:00:32', '03:00:32', '04:00:32', '05:00:32'], 'une page juste après chaque heure pleine');
  assert.equal(bridge.connectionState().phase, 'retry');
  assert.match(bridge.connectionState().label, /^KaraFun limite les essais jusqu’à \d\d:00$/);
  assert.equal(bridge.events.some(e => e.name === 'essais-arretes'), false);
});

test('essais arrêtés puis limite de KaraFun : le clic ne relit pas la page, l’essai d’après la limite est prévu', async t => {
  const start = Date.parse('2026-10-02T17:20:00Z');
  mockTime(t, start);
  let answer = () => CLOSED;
  const env = fakes(t, url => answer(url));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await untilStopped(t, bridge);
  // Défense : limite de KaraFun en cours pendant que les essais sont arrêtés.
  bridge._setLimit('600', Date.now());
  const until = Date.now() + 10 * MIN;
  assert.deepEqual(bridge.connect(CODE), { ok: false, reason: 'limited', message: LIMIT_ALERT(clockOf(until)) });
  assert.equal(env.calls.length, 6, 'pas de page en pleine limite');
  const state = bridge.connectionState();
  assert.equal(state.phase, 'retry');
  assert.equal(state.retryAt, until, 'essai automatique à la fin de la limite');
  assert.equal(state.label, `KaraFun limite les essais jusqu’à ${clockOf(until)}`);
  answer = openPage;
  t.mock.timers.tick(until - Date.now());
  await flush();
  assert.equal(env.calls.length, 7);
  accept(env.sockets[0]);
  assert.equal(bridge.connectionState().phase, 'ready');
});

test('limite : un clic après l’heure pleine réessaie tout de suite ; un nouveau code aussi, avant', async t => {
  const start = Date.parse('2026-10-02T17:50:00Z');
  mockTime(t, start);
  const env = fakes(t, () => refused());
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  assert.equal(bridge.connect(NEW_CODE), 'started', 'nouveau code : essai tout de suite');
  await flush();
  assert.equal(env.calls.length, 2);
  assert.equal(codeOf(env.calls[1].url), NEW_CODE);
  t.mock.timers.tick(Date.parse('2026-10-02T18:00:05Z') - Date.now());
  assert.equal(bridge.connect(NEW_CODE), 'started', 'heure pleine passée : KaraFun a remis son compteur à zéro');
  await flush();
  assert.equal(env.calls.length, 3);
});

for (const [name, header, wait, label] of [
  ['en secondes', () => '120', 120000, '19:49'],
  ['en date HTTP', now => new Date(now + 10 * MIN).toUTCString(), 10 * MIN, '19:57'],
]) {
  test(`limite : Retry-After ${name} respecté`, async t => {
    const start = Date.parse('2026-10-02T17:47:00Z');
    mockTime(t, start);
    const env = fakes(t, () => refused({ 'Retry-After': header(start) }));
    const { bridge } = bridgeFor(t);
    bridge.connect(CODE);
    await flush();
    assert.equal(bridge.connectionState().discovery.limitedUntil, start + wait);
    assert.equal(bridge.connectionState().label, `KaraFun limite les essais jusqu’à ${label}`);
    assert.equal(bridge.retryAt, start + wait);
    assert.equal(bridge.connect(CODE).reason, 'limited');
    t.mock.timers.tick(wait - 1);
    await flush();
    assert.equal(env.calls.length, 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(env.calls.length, 2, 'nouvel essai à l’heure donnée par KaraFun');
  });
}

for (const value of ['bientôt', String(5 * 3600)]) {
  test(`limite : Retry-After « ${value} » ignoré (heure pleine suivante)`, async t => {
    mockTime(t, Date.parse('2026-10-02T17:47:00Z'));
    fakes(t, () => refused({ 'Retry-After': value }));
    const { bridge } = bridgeFor(t);
    bridge.connect(CODE);
    await flush();
    assert.equal(bridge.connectionState().discovery.limitedUntil, Date.parse('2026-10-02T18:00:00Z'));
    assert.equal(bridge.retryAt, Date.parse('2026-10-02T18:00:32.500Z'));
  });
}

for (const [name, respond] of [
  ['page de défi anti-robot', () => ok('<title>Just a moment...</title><div id="cf-chl"></div>')],
  ['HTTP 403', () => ({ ok: false, status: 403, text: async () => 'Forbidden' })],
  ['HTTP 401', () => ({ ok: false, status: 401, text: async () => '' })],
]) {
  test(`${name} : même limite que 429`, async t => {
    mockTime(t, Date.parse('2026-10-02T17:47:00Z'));
    fakes(t, respond);
    const { bridge } = bridgeFor(t);
    bridge.connect(CODE);
    await flush();
    assert.equal(bridge.connectionState().label, 'KaraFun limite les essais jusqu’à 20:00');
    assert.equal(bridge.connect(CODE).reason, 'limited');
  });
}

// ---------------------------------------------------------------------------
// KaraFun qui s'ouvre, clics du bar et budget
// ---------------------------------------------------------------------------

for (const opensAt of ['2026-10-02T17:45:00Z', '2026-10-02T17:59:30Z', '2026-10-02T18:23:41Z', '2026-10-02T19:08:12Z']) {
  test(`KaraFun ouvert à ${opensAt.slice(11, 19)} UTC après une nuit fermé : aucune page de la nuit, un clic connecte tout de suite`, async t => {
    const start = Date.parse('2026-10-01T22:03:00Z');
    mockTime(t, start);
    const open = Date.parse(opensAt);
    const env = fakes(t, url => (Date.now() >= open ? openPage(url) : CLOSED));
    const { bridge } = bridgeFor(t);
    bridge.random = seeded(open / 1000 % 97 + 1);
    bridge.connect(CODE);
    await untilStopped(t, bridge);
    t.mock.timers.tick(open - Date.now());
    await flush();
    assert.equal(env.calls.length, 6, 'rien entre la fin des relances rapides et l’ouverture');
    assert.equal(env.sockets.length, 0);
    t.mock.timers.tick(2 * MIN);
    assert.equal(bridge.connect(CODE), 'started', 'le bar clique « Reconnecter »');
    await flush();
    assert.equal(env.calls.length, 7);
    accept(env.sockets[0]);
    assert.equal(bridge.connectionState().phase, 'ready');
  });
}

test('KaraFun ouvert : un clic connecte tout de suite tant qu’il reste du budget (réserve comprise)', async t => {
  const start = Date.parse('2026-10-02T16:10:00Z');
  mockTime(t, start);
  let open = false;
  const env = fakes(t, url => (open ? openPage(url) : SITE_DOWN()));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  // Essais automatiques jusqu'à épuiser les 9 de l'heure.
  while (bridge.retryAt < Date.parse('2026-10-02T17:00:00Z')) await untilNextTry(t, bridge);
  await flush();
  assert.ok(bridge.retryAt >= Date.parse('2026-10-02T17:00:05Z'), 'budget automatique épuisé : heure pleine suivante');
  assert.equal(bridge.connectionState().discovery.used, 10, 'le démarrage (un clic) et 9 essais automatiques');
  open = true;
  assert.equal(bridge.connect(CODE), 'started', 'il reste 2 des 3 essais réservés au bar');
  await flush();
  assert.equal(env.calls.length, 11);
  accept(env.sockets[0]);
  assert.equal(bridge.connectionState().phase, 'ready');
});

test('budget total épuisé, essais arrêtés : le clic répond sans refaire la page et donne l’heure du prochain essai', async t => {
  const start = Date.parse('2026-10-02T17:20:00Z');
  mockTime(t, start);
  const env = fakes(t, () => CLOSED);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  for (let i = 0; i < 11; i++) {
    assert.equal(bridge.connect(CODE), 'started');
    await flush();
  }
  assert.equal(env.calls.length, 12);
  assert.equal(bridge.connectionState().phase, 'stopped', 'KaraFun fermé et plus d’essai permis cette heure');
  assert.equal(bridge.retryAt, null);
  const next = Date.parse('2026-10-02T18:00:32.500Z');
  const answer = bridge.connect(CODE);
  assert.deepEqual(answer, { ok: false, reason: 'budget',
    message: 'Trop d’essais auprès de KaraFun cette heure-ci : prochain essai automatique à 20:00.' });
  assert.equal(env.calls.length, 12);
  assert.equal(bridge.retryAt, next, 'le clic du bar demande l’essai de l’heure pleine');
  assert.equal(bridge.connectionState().label, 'Trop d’essais auprès de KaraFun cette heure-ci : prochain essai à 20:00');
  assert.equal(bridge.connect(CODE).reason, 'budget', 'un autre clic ne change rien');
  assert.equal(bridge.retryAt, next);
  // Nouveau code sans budget : il est pris, l'essai attend l'heure pleine.
  assert.equal(bridge.connect(NEW_CODE).reason, 'budget');
  assert.equal(bridge.code, NEW_CODE);
  assert.equal(env.calls.length, 12);
  t.mock.timers.tick(next - Date.now());
  await flush();
  assert.equal(env.calls.length, 13);
  assert.equal(codeOf(env.calls[12].url), NEW_CODE);
});

// ---------------------------------------------------------------------------
// URL KCS gardée en mémoire
// ---------------------------------------------------------------------------

test('AppLeftEvent puis reconnexions : URL gardée, aucune page, relances 3, 6, 12, 24, 30 s', async t => {
  mockTime(t, Date.parse('2026-10-02T18:00:00Z'));
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  assert.equal(bridge.connectionState().phase, 'ready');
  env.sockets[0].receive({ type: 'remote.AppLeftEvent', payload: {} });
  const delays = [];
  for (let i = 0; i < 6; i++) {
    delays.push(bridge.retryAt - Date.now());
    t.mock.timers.tick(bridge.retryAt - Date.now());
    await flush();
    const ws = env.sockets.at(-1);
    assert.equal(ws.url, kcsUrl(CODE), 'même URL KCS, sans relire la page');
    // KaraFun redémarre : le serveur KCS accepte, renvoie son état, puis AppLeftEvent.
    accept(ws, { appLeft: true });
  }
  assert.deepEqual(delays, [3000, 6000, 12000, 24000, 30000, 30000]);
  t.mock.timers.tick(bridge.retryAt - Date.now());
  await flush();
  accept(env.sockets.at(-1));
  t.mock.timers.tick(1000); // KaraFun était parti : il doit tenir une seconde
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(env.calls.length, 1, 'une seule page pour toute la coupure');
  assert.equal(bridge.connectionState().discovery.used, 1);
  // KaraFun ouvert depuis longtemps puis coupure : de nouveau 3 s.
  for (let i = 0; i < 6; i++) { env.sockets.at(-1).receive({ id: 50 + i, type: 'core.PingRequest', payload: {} }); t.mock.timers.tick(2000); }
  env.sockets.at(-1).serverClose(1006);
  assert.equal(bridge.retryAt - Date.now(), 3000);
});

// Relevé d'une vraie soirée : KaraFun absent trois minutes, sa session rejouait à chaque reconnexion
// la dernière file et le dernier état, puis AppLeftEvent 1 à 20 ms plus tard. La file se croyait
// reliée : un titre est parti dans ce vide, sans réponse, et l'envoi automatique s'est suspendu.
test('faux retour de KaraFun : aucune commande ne part avant qu’il ait tenu une seconde', async t => {
  mockTime(t, Date.parse('2026-10-02T18:00:00Z'));
  const env = fakes(t);
  const { bridge, lines } = bridgeFor(t);
  const added = () => env.sockets.flatMap(ws => ws.sent).filter(m => m.type === 'remote.AddToQueueRequest').length;
  // Comme le serveur : un titre attend, il part dès que le pont se dit prêt.
  let waiting = false;
  const push = () => { if (waiting && bridge.ready) { waiting = false; bridge.add(11628, 'Léa'); } };
  bridge.on('queue', push);
  bridge.on('status', push);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  assert.equal(bridge.ready, true, 'première connexion : prête tout de suite');
  waiting = true;
  env.sockets[0].receive({ type: 'remote.AppLeftEvent', payload: {} });
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(bridge.retryAt - Date.now());
    await flush();
    const ws = env.sockets.at(-1);
    accept(ws);
    t.mock.timers.tick(20);
    assert.equal(bridge.ready, false, `essai ${i + 1} : pas encore prêt`);
    assert.throws(() => bridge.play(), /Pas connecté à KaraFun/);
    ws.receive({ type: 'remote.AppLeftEvent', payload: {} });
  }
  assert.equal(added(), 0, 'rien n’est parti dans une session vide');
  assert.equal(lines.filter(line => /prêt, file et lecture reçues/.test(line)).length, 1, 'aucun faux « prêt » au journal');
  // Une minuterie d'une session quittée ne rend pas prête la suivante.
  t.mock.timers.tick(bridge.retryAt - Date.now());
  await flush();
  const last = env.sockets.at(-1);
  accept(last);
  t.mock.timers.tick(999);
  assert.equal(bridge.ready, false);
  t.mock.timers.tick(1);
  assert.equal(bridge.ready, true, 'KaraFun tient : prêt sans attendre un autre message');
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(added(), 1, 'le titre en attente part une fois');
  // Simple coupure du réseau ensuite : KaraFun n'est pas parti, prêt tout de suite.
  for (let i = 0; i < 6; i++) { last.receive({ id: 50 + i, type: 'core.PingRequest', payload: {} }); t.mock.timers.tick(2000); }
  last.serverClose(1006);
  t.mock.timers.tick(bridge.retryAt - Date.now());
  await flush();
  accept(env.sockets.at(-1));
  assert.equal(bridge.ready, true);
});

test('AppLeftEvent sans fin (URL peut-être périmée) : page relue une fois au bout de 20 reconnexions', async t => {
  mockTime(t, Date.parse('2026-10-02T18:00:00Z'));
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0], { appLeft: true });
  for (let i = 1; i < 20; i++) {
    t.mock.timers.tick(bridge.retryAt - Date.now());
    await flush();
    assert.equal(env.calls.length, 1, `reconnexion ${i} : URL gardée`);
    accept(env.sockets.at(-1), { appLeft: true });
  }
  assert.ok(bridge.events.some(e => e.name === 'url-kcs-oubliee' && e.data.cause === 'AppLeftEvent répétés'));
  t.mock.timers.tick(bridge.retryAt - Date.now());
  await flush();
  assert.equal(env.calls.length, 2, 'une seule page relue');
  assert.ok(Date.now() - Date.parse('2026-10-02T18:00:00Z') >= 8 * MIN, 'pas avant 8 min de KaraFun absent');
  accept(env.sockets.at(-1));
  t.mock.timers.tick(1000); // KaraFun était parti : il doit tenir une seconde
  assert.equal(bridge.connectionState().phase, 'ready');
});

test('AppLeftEvent sans fin puis page « KaraFun fermé » : relances rapides, puis essais arrêtés', async t => {
  mockTime(t, Date.parse('2026-10-02T18:00:00Z'));
  let open = true;
  const env = fakes(t, url => (open ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  // Fin de soirée : KaraFun quitté, le serveur KCS répond encore puis AppLeftEvent.
  open = false;
  accept(env.sockets[0], { appLeft: true });
  for (let i = 1; i < 20; i++) {
    t.mock.timers.tick(bridge.retryAt - Date.now());
    await flush();
    accept(env.sockets.at(-1), { appLeft: true });
  }
  assert.equal(env.calls.length, 1, '20 reconnexions par l’URL gardée, sans page');
  await untilStopped(t, bridge);
  assert.equal(env.calls.length, 7, 'une page relue, puis 5 relances rapides');
  assert.equal(bridge.connectionState().label, STOPPED);
  t.mock.timers.tick(12 * HOUR);
  await flush();
  assert.equal(env.calls.length, 7, 'plus aucune page de la nuit');
  assert.equal(env.sockets.length, 20, 'ni WebSocket');
});

test('AppLeftEvent sans fin, la page relue redonne une URL refermée aussitôt : essais arrêtés, plus rien de la nuit', async t => {
  mockTime(t, Date.parse('2026-10-02T18:00:00Z'));
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  // KaraFun quitté, sa session encore ouverte : chaque URL rend l'état puis AppLeftEvent.
  await drive(t, bridge, env, { end: Date.parse('2026-10-02T21:00:00Z'), onSocket: ws => accept(ws, { appLeft: true }),
    done: () => bridge.connectionState().phase === 'stopped' });
  assert.equal(bridge.connectionState().label, STOPPED);
  assert.equal(env.calls.length, 2, 'démarrage et une seule page relue');
  assert.equal(env.sockets.length, 21, '20 reconnexions par l’URL gardée, puis l’URL de la page relue');
  t.mock.timers.tick(12 * HOUR);
  await flush();
  assert.equal(env.calls.length, 2, 'plus aucune page de la nuit');
  assert.equal(env.sockets.length, 21, 'ni WebSocket');
  // Le clic du bar relance le cycle complet.
  bridge.connect(CODE);
  await flush();
  assert.equal(env.calls.length, 3);
  accept(env.sockets.at(-1));
  t.mock.timers.tick(1000); // KaraFun était parti : il doit tenir une seconde
  assert.equal(bridge.connectionState().phase, 'ready');
});

// Soirées des 2, 3 et 4 décembre : KaraFun a fini la session d'une connexion
// qui marchait depuis des heures (fermeture 4220, ou AppLeftEvent). L'URL
// gardée menait ensuite à une session vide (état en mémoire de KaraFun puis
// AppLeftEvent aussitôt), « Reconnecter » compris ; la page, relue seulement
// au bout de 20 reconnexions (2 à 5 min avec les clics du bar), donnait la
// session ouverte entre-temps par KaraFun.
const sessionUrl = session => `wss://kcs.exemple.invalid/remote?token=jeton-factice-${session}`;
const sessionPage = session => ok(`<script>var Settings = ${JSON.stringify({ kcs_url: sessionUrl(session) })};</script>`);
// Connexion qui tient 12 s (KaraFun envoie ses Ping) : au-delà des 10 s d'une connexion brève.
const hold = (t, ws) => { for (let i = 0; i < 6; i++) { ws.receive({ id: 900 + i, type: 'core.PingRequest', payload: {} }); t.mock.timers.tick(2000); } };

test('coupure d’une connexion qui marchait (4220), puis session vide par l’URL gardée : page relue aussitôt, reconnectée en quelques secondes', async t => {
  mockTime(t, Date.parse('2026-12-03T19:54:00Z'));
  let session = 'a';
  const env = fakes(t, () => sessionPage(session));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  // KaraFun finit la session et en ouvre une autre, que donne sa page.
  session = 'b';
  const lostAt = Date.now();
  env.sockets[0].serverClose(4220);
  await untilNextTry(t, bridge);
  assert.equal(env.sockets[1].url, sessionUrl('a'), 'premier essai par l’URL gardée, sans page');
  assert.equal(env.calls.length, 1);
  accept(env.sockets[1]);
  t.mock.timers.tick(20);
  assert.equal(bridge.ready, false, 'dernière file d’une session finie : rien ne doit partir');
  env.sockets[1].receive({ type: 'remote.AppLeftEvent', payload: {} });
  await untilNextTry(t, bridge);
  assert.equal(env.calls.length, 2, 'session vide : la page est relue aussitôt');
  assert.equal(env.sockets[2].url, sessionUrl('b'));
  accept(env.sockets[2]);
  t.mock.timers.tick(1000); // KaraFun était parti : il doit tenir une seconde
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.ok(Date.now() - lostAt < 10000, `reconnectée ${Date.now() - lostAt} ms après la coupure`);
  assert.ok(bridge.events.some(e => e.name === 'url-kcs-oubliee' && e.data.cause === 'session vide après une coupure'));
});

// Vu le 28 décembre 2026 sur un vrai KaraFun resté ouvert deux jours : à la
// première chanson reçue, il a trouvé sa session périmée, l'a rouverte et a
// coupé sa télécommande, trois secondes après la connexion de la file. La file
// a réessayé la session vide sans relire la page : « Lecture » refusée.
for (const [cut, close] of [['4220', ws => ws.serverClose(4220)], ['AppLeftEvent', ws => ws.receive({ type: 'remote.AppLeftEvent', payload: {} })]]) {
  test(`KaraFun change de session à la première chanson, 3 s après la connexion (${cut}) : page relue aussitôt, reconnectée en quelques secondes`, async t => {
    mockTime(t, Date.parse('2026-12-28T10:53:00Z'));
    let session = 'a';
    const env = fakes(t, () => sessionPage(session));
    const { bridge } = bridgeFor(t);
    bridge.connect(CODE);
    await flush();
    accept(env.sockets[0]);
    t.mock.timers.tick(3000);
    env.sockets[0].receive({ type: 'remote.QueueEvent', payload: { queue: { items: [{ id: 'q1', song: { id: { id: 7 }, title: 'Zombie' } }] } } });
    session = 'b';
    const lostAt = Date.now();
    close(env.sockets[0]);
    await drive(t, bridge, env, { end: lostAt + 20 * MIN, onSocket: ws => accept(ws, { appLeft: ws.url === sessionUrl('a') }), done: () => bridge.ready });
    assert.equal(bridge.connectionState().phase, 'ready');
    assert.ok(Date.now() - lostAt < 10000, `reconnectée ${Math.round((Date.now() - lostAt) / 1000)} s après la coupure`);
    assert.equal(env.calls.length, 2, 'une seule page de plus');
  });
}

// La boucle qu'une connexion courte ne doit pas ouvrir : KaraFun accepte,
// change sa file puis raccroche, sans fin, une fois sur deux par une session vide.
test('KaraFun qui raccroche après chaque chanson, sans fin : essais espacés jusqu’à 30 s, pages comptées dans l’heure', async t => {
  mockTime(t, Date.parse('2026-12-28T10:00:00Z'));
  const env = fakes(t, () => sessionPage('a'));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  const at = [];
  await drive(t, bridge, env, { end: Date.now() + 59 * MIN, onSocket: ws => {
    at.push(Date.now());
    if (at.length % 2 === 0) { accept(ws, { appLeft: true }); return; }
    accept(ws);
    ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [{ id: `q${at.length}`, song: { id: { id: 7 }, title: 'Zombie' } }] } } });
    ws.serverClose(4220);
  } });
  const waits = at.slice(1).map((time, i) => time - at[i]);
  assert.ok(waits[0] <= 3000, 'premier retour rapide');
  // Un essai toutes les 30 s environ, plus une connexion par page lue (9 au plus).
  assert.ok(at.filter(time => time - at[0] < 10 * MIN).length <= 35, `${at.filter(time => time - at[0] < 10 * MIN).length} essais en 10 minutes`);
  assert.ok(waits.slice(-10).every(wait => wait >= 25000), `derniers essais : ${waits.slice(-10)}`);
  assert.ok(env.calls.length <= 9, `${env.calls.length} pages dans l’heure`);
});

test('KaraFun absent qui répète sa dernière file : session toujours vide, la page n’est pas relue à chaque essai', async t => {
  mockTime(t, Date.parse('2026-12-28T10:53:00Z'));
  const env = fakes(t, () => sessionPage('a'));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await drive(t, bridge, env, { end: Date.now() + 5 * MIN, onSocket: ws => {
    accept(ws);
    ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
    ws.receive({ type: 'remote.AppLeftEvent', payload: {} });
  } });
  assert.ok(env.sockets.length > 5, 'l’adresse gardée est réessayée');
  assert.equal(env.calls.length, 1, 'une seule page lue');
});

// Vendredi 4 décembre vers 21 h 30 : la page relue donnait elle aussi une
// session vide ; seule la Télécommande arrêtée puis réactivée dans KaraFun a
// rétabli la connexion. KaraFun peut aussi revenir seul (PC du bar privé
// d'Internet un moment) : l'URL de la page est réessayée sans relire la page
// à chaque essai, et la file repart seule dès que KaraFun refuse l'ancienne
// URL (Télécommande relancée).
test('session vide aussi par la page relue : URL réessayée sans autre page, Télécommande relancée dans KaraFun : reconnectée seule', async t => {
  mockTime(t, Date.parse('2026-12-04T20:30:00Z'));
  let session = 'a';
  const env = fakes(t, () => sessionPage(session));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  env.sockets[0].receive({ type: 'remote.AppLeftEvent', payload: {} });
  await untilNextTry(t, bridge);
  accept(env.sockets[1], { appLeft: true });
  await untilNextTry(t, bridge);
  assert.equal(env.calls.length, 2, 'session vide : la page est relue aussitôt');
  // La page donne la même session, toujours vide.
  accept(env.sockets[2], { appLeft: true });
  for (let i = 3; i < 6; i++) {
    await untilNextTry(t, bridge);
    assert.equal(env.sockets[i].url, sessionUrl('a'), `essai ${i} : URL de la page réessayée`);
    accept(env.sockets[i], { appLeft: true });
  }
  assert.equal(env.calls.length, 2, 'pas d’autre page');
  assert.equal(bridge.connectionState().phase, 'retry', 'essais poursuivis');
  // Télécommande arrêtée puis réactivée : l'ancienne URL est refusée, la page donne la nouvelle session.
  session = 'b';
  await untilNextTry(t, bridge);
  env.sockets[6].open();
  env.sockets[6].serverClose(4210);
  await untilNextTry(t, bridge);
  assert.equal(env.calls.length, 3);
  assert.equal(env.sockets[7].url, sessionUrl('b'));
  accept(env.sockets[7]);
  t.mock.timers.tick(1000); // KaraFun était parti : il doit tenir une seconde
  assert.equal(bridge.connectionState().phase, 'ready');
});

// La page lue après une session vide ne fait que vérifier l'URL gardée :
// seule l'URL qu'elle donne la remplace. Page refusée (KaraFun limite les
// essais) : l'URL gardée reste réessayée, clics compris, jusqu'au retour de
// KaraFun dans sa session, même au-delà des 20 reconnexions tant que dure la
// limite.
test('session vide après une coupure, page refusée (429) : URL gardée réessayée, clic permis, reconnectée au retour de KaraFun', async t => {
  mockTime(t, Date.parse('2026-12-04T20:30:00Z'));
  let answer = () => sessionPage('a');
  const env = fakes(t, () => answer());
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  answer = () => refused();
  const lostAt = Date.now();
  env.sockets[0].serverClose(1006);
  await untilNextTry(t, bridge);
  accept(env.sockets[1], { appLeft: true });
  await untilNextTry(t, bridge);
  assert.equal(env.calls.length, 2, 'session vide : la page est relue aussitôt');
  assert.ok(bridge.retryAt - Date.now() <= 30000, 'URL gardée réessayée sans attendre la fin de la limite');
  assert.equal(bridge.connectionState().alert, null, 'pas d’alerte de limite : le WebSocket est réessayé');
  assert.equal(bridge.connect(CODE), 'started', '« Reconnecter » réessaie l’URL gardée');
  const backAt = lostAt + 12 * MIN;
  await drive(t, bridge, env, { end: backAt + MIN, onSocket: ws => accept(ws, { appLeft: Date.now() < backAt }), done: () => bridge.ready });
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(env.calls.length, 2, 'aucune autre page pendant la limite');
  assert.ok(env.sockets.every(ws => ws.url === sessionUrl('a')));
});

// Fin de la limite : la relecture des 20 connexions attend l'essai prévu
// après elle (heure pleine plus la gigue, comme les autres essais
// automatiques), et c'est la seule : pas de vérification juste avant.
test('session vide après une coupure, page refusée (429), KaraFun toujours absent : une seule relecture après la limite, pas avant son essai prévu, puis arrêt', async t => {
  mockTime(t, Date.parse('2026-12-04T20:30:00Z'));
  let answer = () => sessionPage('a');
  const env = fakes(t, () => answer());
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  answer = () => refused();
  env.sockets[0].serverClose(1006);
  const empty = ws => accept(ws, { appLeft: true });
  await drive(t, bridge, env, { end: Date.parse('2026-12-04T20:59:59Z'), onSocket: empty });
  assert.equal(env.calls.length, 2, 'aucune page pendant la limite');
  // KaraFun toujours absent ; sa page répond de nouveau (même session).
  answer = () => sessionPage('a');
  await drive(t, bridge, env, { end: Date.parse('2026-12-04T21:30:00Z'), onSocket: empty,
    done: () => bridge.connectionState().phase === 'stopped' });
  assert.equal(env.calls.length, 3, 'une seule relecture après la limite');
  assert.ok(env.calls[2].at >= Date.parse('2026-12-04T21:00:32.500Z'),
    `page relue à ${new Date(env.calls[2].at).toISOString()} : pas avant l’essai prévu après la limite`);
  assert.equal(bridge.connectionState().label, STOPPED);
});

// Vérification refusée, URL gardée réessayée ; la Télécommande relancée dans
// KaraFun lui fait refuser l'ancienne URL (4210) : la page à relire attend la
// fin de la limite, et le bar voit l'alerte de limite, pas « KaraFun fermé ».
test('session vide après une coupure, vérification refusée (429), puis ancienne URL refusée (4210) : alerte de limite jusqu’à la page relue', async t => {
  mockTime(t, Date.parse('2026-12-04T20:30:00Z'));
  let answer = () => sessionPage('a');
  const env = fakes(t, () => answer());
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  answer = () => refused();
  env.sockets[0].serverClose(1006);
  await untilNextTry(t, bridge);
  accept(env.sockets[1], { appLeft: true });
  await untilNextTry(t, bridge);
  assert.equal(env.calls.length, 2, 'vérification refusée');
  await untilNextTry(t, bridge);
  // Télécommande arrêtée puis réactivée : KaraFun refuse l'ancienne URL.
  env.sockets[2].open();
  env.sockets[2].serverClose(4210);
  const until = Date.parse('2026-12-04T21:00:00Z');
  const state = bridge.connectionState();
  assert.equal(state.label, `KaraFun limite les essais jusqu’à ${clockOf(until)}`);
  assert.equal(state.alert, LIMIT_ALERT(clockOf(until)));
  assert.equal(bridge.retryAt, until + 32500, 'page relue à l’essai prévu après la limite');
  answer = () => sessionPage('b');
  await untilNextTry(t, bridge);
  assert.equal(env.calls.length, 3);
  accept(env.sockets.at(-1));
  t.mock.timers.tick(1000); // KaraFun était parti : il doit tenir une seconde
  assert.equal(bridge.connectionState().phase, 'ready');
});

// KaraFun redémarré (mise à jour, PC relancé) pendant que sa session KCS
// traîne : sa page dit « fermé » quelques minutes. L'URL gardée reste
// réessayée comme avant, sans relances rapides ni arrêt des essais ; la page
// n'est revérifiée que deux fois, 1 min puis 2 min après la précédente.
test('session vide après une coupure, page « KaraFun fermé » pendant un redémarrage de 5 min : pas d’arrêt des essais, reconnectée seule', async t => {
  mockTime(t, Date.parse('2026-12-03T20:05:00Z'));
  let away = false;
  const env = fakes(t, () => (away ? CLOSED : sessionPage('a')));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  away = true;
  const backAt = Date.now() + 5 * MIN;
  env.sockets[0].receive({ type: 'remote.AppLeftEvent', payload: {} });
  await drive(t, bridge, env, { end: backAt + MIN, onSocket: ws => { away = Date.now() < backAt; accept(ws, { appLeft: away }); },
    done: () => bridge.ready || bridge.connectionState().phase === 'stopped' });
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(env.calls.length, 4, 'trois vérifications au plus pendant le redémarrage');
  assert.ok(env.calls[2].at - env.calls[1].at >= MIN && env.calls[3].at - env.calls[2].at >= 2 * MIN,
    'page « fermé » : vérifications espacées de 1 min, puis de 2 min');
});

// KaraFun rouvre sa session un peu plus tard (reconnexion, redémarrage) : sa
// page donne encore l'ancienne session jusque-là. Tant que la session reste
// vide, la page est revérifiée 1 min puis 2 min après la vérification
// précédente, sans attendre la relecture des 20 connexions.
test('session vide après une coupure, nouvelle session ouverte par KaraFun 2 min 30 plus tard : trouvée par la page revérifiée, sans clic', async t => {
  mockTime(t, Date.parse('2026-12-03T19:54:00Z'));
  let backAt = Infinity;
  const env = fakes(t, () => sessionPage(Date.now() >= backAt ? 'b' : 'a'));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  const lostAt = Date.now();
  backAt = lostAt + 150000;
  env.sockets[0].serverClose(4220);
  // L'ancienne session reste vide ; KaraFun est dans la nouvelle.
  await drive(t, bridge, env, { end: lostAt + 15 * MIN, onSocket: ws => accept(ws, { appLeft: ws.url === sessionUrl('a') }),
    done: () => bridge.ready || bridge.connectionState().phase === 'stopped' });
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(env.sockets.at(-1).url, sessionUrl('b'));
  assert.ok(Date.now() - lostAt < 4 * MIN, `reconnectée ${Math.round((Date.now() - lostAt) / 1000)} s après la coupure`);
  assert.equal(env.calls.length, 4, 'démarrage, puis trois vérifications');
  assert.ok(env.calls[2].at - env.calls[1].at >= MIN && env.calls[3].at - env.calls[2].at >= 2 * MIN,
    'vérifications espacées de 1 min, puis de 2 min');
});

// Vérification restée sans réponse du site de KaraFun (délai dépassé, site
// en panne, page inattendue) : la suivante 15 s après, pas 1 min.
test('session vide après une coupure, page de vérification en panne (502) : revérifiée 15 s après, nouvelle session trouvée', async t => {
  mockTime(t, Date.parse('2026-12-03T19:54:00Z'));
  let pages = 0;
  const env = fakes(t, () => (++pages === 1 ? sessionPage('a') : pages === 2 ? SITE_DOWN() : sessionPage('b')));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  const lostAt = Date.now();
  env.sockets[0].serverClose(4220);
  await drive(t, bridge, env, { end: lostAt + 15 * MIN, onSocket: ws => accept(ws, { appLeft: ws.url === sessionUrl('a') }),
    done: () => bridge.ready || bridge.connectionState().phase === 'stopped' });
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(env.sockets.at(-1).url, sessionUrl('b'));
  assert.equal(env.calls.length, 3, 'démarrage, la vérification en panne, puis la suivante');
  assert.ok(env.calls[2].at - env.calls[1].at >= 15000, 'pas avant 15 s');
  assert.ok(Date.now() - lostAt < 45000, `reconnectée ${Math.round((Date.now() - lostAt) / 1000)} s après la coupure`);
});

test('session vide après une coupure, une seule page automatique restante dans l’heure : gardée pour les autres relances', async t => {
  const start = Date.parse('2026-12-04T20:30:00Z');
  mockTime(t, start);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcs-reserve-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const budgetFile = path.join(dir, 'karafun-pages.json');
  // 8 pages déjà lues cette heure, dont 8 automatiques ; le démarrage en lit une de plus.
  fs.writeFileSync(budgetFile, JSON.stringify({ hour: hourOf(start), used: 8, auto: 8 }));
  const env = fakes(t, () => sessionPage('a'));
  const { bridge } = bridgeFor(t, { budgetFile });
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  hold(t, env.sockets[0]);
  env.sockets[0].serverClose(4220);
  await untilNextTry(t, bridge);
  accept(env.sockets[1], { appLeft: true });
  await untilNextTry(t, bridge);
  assert.equal(env.calls.length, 1, 'pas de relecture : dernière page automatique de l’heure gardée');
  assert.equal(env.sockets[2].url, sessionUrl('a'), 'URL gardée réessayée');
});

// La coupure d'une connexion qui marchait remet la série d'AppLeftEvent à 1 :
// des sessions vides d'avant ne raccourcissent pas les essais suivants.
test('session vide après une coupure qui suit des sessions vides : la série repart de 1, 20 connexions avant l’arrêt', async t => {
  mockTime(t, Date.parse('2026-12-04T20:05:00Z'));
  const env = fakes(t, () => sessionPage('a'));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0], { appLeft: true });
  for (let i = 1; i < 15; i++) { await untilNextTry(t, bridge); accept(env.sockets.at(-1), { appLeft: true }); }
  await untilNextTry(t, bridge);
  const ws = env.sockets.at(-1);
  accept(ws);
  hold(t, ws);
  const before = env.sockets.length;
  ws.serverClose(4220);
  await drive(t, bridge, env, { onSocket: s => accept(s, { appLeft: true }), done: () => bridge.connectionState().phase === 'stopped' });
  assert.equal(env.sockets.length - before, 20, '20 connexions après la coupure, comme une série neuve');
  assert.equal(bridge.connectionState().label, STOPPED);
});

test('URL gardée refusée avant authentification (4403) : une seule nouvelle découverte', async t => {
  mockTime(t, Date.parse('2026-10-02T18:00:00Z'));
  const env = fakes(t);
  const { bridge, lines } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  env.sockets[0].receive({ type: 'remote.AppLeftEvent', payload: {} });
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(env.calls.length, 1);
  env.sockets[1].open();
  env.sockets[1].serverClose(4403);
  await flush();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(env.calls.length, 2, 'URL oubliée : la page est relue une fois');
  accept(env.sockets[2]);
  t.mock.timers.tick(1000); // KaraFun était parti : il doit tenir une seconde
  assert.equal(bridge.connectionState().phase, 'ready');
  for (let i = 0; i < 30; i++) { env.sockets[2].receive({ id: 700 + i, type: 'core.PingRequest', payload: {} }); t.mock.timers.tick(2000); }
  await flush();
  assert.equal(env.calls.length, 2, 'pas d’autre page');
  assert.ok(bridge.events.some(e => e.name === 'url-kcs-oubliee' && e.data.code === 4403));
  assert.equal(lines.join('\n').includes('jeton-factice'), false);
});

test('URL gardée refusée (4403) en pleine soirée, KaraFun toujours fermé : une page, relances rapides, puis essais arrêtés', async t => {
  mockTime(t, Date.parse('2026-10-02T18:10:00Z'));
  let open = true;
  const env = fakes(t, url => (open ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  // KaraFun quitté : coupure, puis l'URL gardée est refusée avant authentification.
  open = false;
  env.sockets[0].serverClose(1006);
  t.mock.timers.tick(3000);
  await flush();
  rejectBeforeAuth(env.sockets[1]);
  assert.match(bridge.connectionState().label, /^KaraFun fermé ou code changé : prochain essai à \d\d:\d\d$/);
  t.mock.timers.tick(0);
  await flush();
  assert.equal(env.calls.length, 2, 'URL oubliée : la page est relue une fois, tout de suite');
  await untilStopped(t, bridge);
  assert.equal(env.calls.length, 7, 'puis les 5 relances rapides seulement');
  assert.equal(bridge.connectionState().label, STOPPED);
  t.mock.timers.tick(6 * HOUR);
  await flush();
  assert.equal(env.calls.length, 7);
  assert.equal(env.sockets.length, 2);
});

// Erreur, coupure 1006 ou délai dépassé avant l'authentification : le réseau
// plutôt que l'URL (Wi-Fi qui saute). L'URL reste gardée, sans page ; seule
// une fermeture 44xx de KaraFun la fait oublier (voir aussi les 20 échecs).
test('URL gardée injoignable (erreur puis 1006) ou délai dépassé : gardée, réessayée sans page', async t => {
  mockTime(t, Date.parse('2026-10-02T18:00:00Z'));
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  const alive = (ws, ms) => { for (let i = 0; i < ms; i += 2000) { ws.receive({ id: 900 + i, type: 'core.PingRequest', payload: {} }); t.mock.timers.tick(2000); } };
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  env.sockets[0].serverClose(1006);
  t.mock.timers.tick(3000);
  await flush();
  env.sockets[1].fail();
  env.sockets[1].serverClose(1006);
  assert.equal(bridge.retryAt - Date.now(), 6000, 'erreur avant authentification : URL réessayée après 6 s');
  t.mock.timers.tick(6000);
  await flush();
  assert.equal(env.sockets[2].url, kcsUrl(CODE));
  assert.equal(env.calls.length, 1, 'pas de page');
  // Cette fois le WebSocket ne s'ouvre jamais : le chien de garde coupe à 15 s.
  for (let i = 0; i < 8; i++) t.mock.timers.tick(2000);
  await flush();
  assert.equal(bridge.connectionState().phase, 'retry');
  assert.equal(bridge.retryAt - Date.now(), 12000, 'délai dépassé : URL réessayée après 12 s');
  t.mock.timers.tick(12000);
  await flush();
  assert.equal(env.calls.length, 1, 'toujours pas de page');
  // KaraFun parle 12 s puis coupe : nouvel essai 3 s après.
  accept(env.sockets[3]);
  alive(env.sockets[3], 12000);
  env.sockets[3].serverClose(1006);
  assert.equal(bridge.retryAt - Date.now(), 3000);
  assert.equal(bridge.events.some(e => e.name === 'url-kcs-oubliee'), false);
});

test('essais arrêtés pendant un conflit de nom : pas d’alerte de conflit, KaraFun est absent', async t => {
  mockTime(t, Date.parse('2026-10-02T18:10:00Z'));
  let open = true;
  const env = fakes(t, url => (open ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  env.sockets[0].open();
  env.sockets[0].receive({ type: 'core.AuthenticatedEvent', payload: {} });
  env.sockets[0].receive({ type: 'Error', payload: { type: 4, message: 'Username is already used' } });
  assert.match(bridge.connectionState().alert, /garde encore l’ancien nom de la file/);
  open = false;
  env.sockets[0].serverClose(1006);
  t.mock.timers.tick(3000);
  await flush();
  rejectBeforeAuth(env.sockets[1]);
  await untilStopped(t, bridge);
  const state = bridge.connectionState();
  assert.equal(state.label, STOPPED);
  assert.notEqual(state.nameConflict, null);
  assert.equal(state.alert, null);
});

test('URL toute neuve refusée avant authentification : relances rapides de la page, puis essais arrêtés, jamais en boucle', async t => {
  const start = Date.parse('2026-10-02T18:30:00Z');
  mockTime(t, start);
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  const at = [];
  await drive(t, bridge, env, { end: start + HOUR, onSocket: ws => { at.push(Date.now()); rejectBeforeAuth(ws); },
    done: () => bridge.connectionState().phase === 'stopped' });
  assert.deepEqual(at.slice(1).map((time, i) => time - at[i]), [5000, 15000, 30000, 60000, 120000]);
  assert.equal(env.calls.length, 6, 'le clic et 5 relances rapides');
  const state = bridge.connectionState();
  assert.equal(state.phase, 'stopped');
  assert.equal(state.label, STOPPED);
  assert.equal(bridge.retryAt, null);
  t.mock.timers.tick(12 * HOUR);
  await flush();
  assert.equal(env.calls.length, 6, 'plus aucune page');
  assert.equal(env.sockets.length, 6, 'ni WebSocket');
});

test('URL gardée mais WebSocket indisponible : URL oubliée, panne signalée, page relue 5 s plus tard', async t => {
  mockTime(t, Date.parse('2026-10-02T18:00:00Z'));
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  globalThis.WebSocket = undefined;
  env.sockets[0].receive({ type: 'remote.AppLeftEvent', payload: {} });
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(bridge.lastError, 'WebSocket indisponible sur ce PC : le kit doit utiliser Node 26.');
  assert.ok(bridge.events.some(e => e.name === 'url-kcs-oubliee'));
  assert.equal(bridge.retryAt - Date.now(), 5000);
  assert.equal(env.calls.length, 1);
});

test('nouveau code : URL oubliée, budget de l’heure conservé', async t => {
  mockTime(t, Date.parse('2026-10-02T18:10:00Z'));
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  assert.equal(bridge.connect(NEW_CODE), 'started');
  await flush();
  assert.equal(env.calls.length, 2, 'nouveau code : nouvelle page');
  assert.equal(codeOf(env.calls[1].url), NEW_CODE);
  assert.equal(env.sockets[1].url, kcsUrl(NEW_CODE));
  assert.equal(bridge.connectionState().discovery.used, 2, 'le compteur de l’heure n’est pas remis à zéro');
  accept(env.sockets[1]);
  env.sockets[1].receive({ type: 'remote.AppLeftEvent', payload: {} });
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(env.sockets[2].url, kcsUrl(NEW_CODE), 'l’URL de l’ancien code n’est plus utilisée');
  assert.equal(env.calls.length, 2);
});

test('Reconnecter sans connexion prête : essaie d’abord l’URL gardée, sans page ni budget', async t => {
  mockTime(t, Date.parse('2026-10-02T18:10:00Z'));
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  accept(env.sockets[0]);
  assert.equal(bridge.connect(CODE), 'kept', 'connexion prête gardée');
  env.sockets[0].serverClose(1006);
  assert.equal(bridge.connectionState().phase, 'retry');
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  assert.equal(env.sockets.length, 2);
  assert.equal(env.sockets[1].url, kcsUrl(CODE));
  assert.equal(env.calls.length, 1);
});

// ---------------------------------------------------------------------------
// Journal : jamais le code ni l'URL KCS
// ---------------------------------------------------------------------------

test('journal et état : jamais le code ni l’URL KCS, une ligne par panne identique', async t => {
  const start = Date.parse('2026-10-02T17:30:00Z');
  mockTime(t, start);
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcs-limite-'));
  t.after(() => fs.rmSync(logDir, { recursive: true, force: true, maxRetries: 3 }));
  let answer = () => CLOSED;
  const env = fakes(t, url => answer(url));
  const { bridge, lines } = bridgeFor(t, { logDir });
  bridge.connect(CODE);
  await untilStopped(t, bridge);
  const closedLines = lines.filter(line => line.includes('[unknown-code'));
  assert.equal(closedLines.length, 1, 'KaraFun fermé : une seule ligne, quel que soit le site essayé');
  assert.match(closedLines[0], /Page KaraFun : 1\/12 cette heure\. Nouvel essai dans 5 s/);
  assert.equal(lines.filter(line => line.includes('Plus d’essai automatique')).length, 1, 'une ligne pour l’arrêt des essais');
  answer = () => refused();
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  answer = openPage;
  await untilNextTry(t, bridge);
  accept(env.sockets.at(-1));
  env.sockets.at(-1).receive({ type: 'remote.AppLeftEvent', payload: {} });
  t.mock.timers.tick(3000);
  await flush();
  env.sockets.at(-1).open();
  env.sockets.at(-1).serverClose(4403);
  t.mock.timers.tick(0);
  await flush();
  accept(env.sockets.at(-1));
  bridge.connect(NEW_CODE);
  await flush();
  accept(env.sockets.at(-1));
  const errors = bridge.events.filter(e => e.name === 'discovery-error');
  assert.ok(errors.length >= 7);
  assert.ok(bridge.events.some(e => e.name === 'essais-arretes'));
  for (const { data } of errors) {
    for (const key of ['kind', 'status', 'host', 'pages', 'nextAt']) assert.ok(key in data, `discovery-error.${key}`);
  }
  const journal = fs.readdirSync(logDir).map(f => fs.readFileSync(path.join(logDir, f), 'utf8')).join('');
  for (const text of [journal, lines.join('\n'), JSON.stringify(bridge.events)]) {
    for (const secret of [CODE, NEW_CODE, 'jeton-factice', 'kcs.exemple']) {
      assert.equal(text.includes(secret), false, `${secret} ne doit jamais être écrit`);
    }
  }
  // L'état du bar garde le code (champ de saisie), jamais l'URL KCS.
  const state = JSON.stringify(bridge.snapshot());
  assert.equal(state.includes('jeton-factice') || state.includes('kcs.exemple'), false);
});

// ---------------------------------------------------------------------------
// Constats de relecture : démarrage, coupure réseau, redémarrage du programme,
// bascule d'heure, Retry-After aberrant, WebSocket impossible, faute de frappe
// ---------------------------------------------------------------------------

// DEMARRER.bat lance KaraFun et la file ensemble : la première page est lue
// avant que KaraFun soit prêt. Les relances rapides (environ 4 min) suffisent,
// sans clic, à toute heure.
for (const [startMin, afterSec] of [[0, 3], [0, 40], [2, 100], [10, 180], [45, 40], [55, 180], [59.5, 60]]) {
  test(`démarrage à H+${startMin} min, KaraFun prêt ${afterSec} s après : connexion automatique pendant les relances rapides`, async t => {
    const start = Date.parse('2026-10-02T16:00:00Z') + startMin * MIN;
    mockTime(t, start);
    const open = start + afterSec * 1000;
    const env = fakes(t, url => (Date.now() >= open ? openPage(url) : CLOSED));
    const { bridge } = bridgeFor(t);
    bridge.random = seeded(startMin * 31 + afterSec * 7 + 3);
    bridge.connect(CODE);
    await drive(t, bridge, env, { end: start + HOUR, onSocket: accept,
      done: () => ['ready', 'stopped'].includes(bridge.connectionState().phase) });
    assert.equal(bridge.connectionState().phase, 'ready', 'connectée sans clic');
    const took = env.calls.at(-1).at - open;
    assert.ok(took >= 0 && took <= 2.5 * MIN, `connexion ${took / 1000} s après l’ouverture`);
    assert.ok(env.calls.length <= 6);
  });
}

test('démarrage sans Internet pendant 2 min 30 (box qui redémarre), puis KaraFun prêt 40 s après : la série repart de 5 s, connexion sans clic', async t => {
  const start = Date.parse('2026-10-02T17:20:00Z');
  mockTime(t, start);
  const online = start + 150000;
  let closedAt = null;
  const env = fakes(t, url => {
    if (Date.now() < online) return OFFLINE();
    closedAt ??= Date.now();
    return Date.now() >= closedAt + 40000 ? openPage(url) : CLOSED;
  });
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await drive(t, bridge, env, { end: start + HOUR, onSocket: accept,
    done: () => ['ready', 'stopped'].includes(bridge.connectionState().phase) });
  assert.equal(bridge.connectionState().phase, 'ready', 'connectée sans clic');
  assert.equal(env.calls.filter(call => call.at >= closedAt).length, 4, '« fermé », puis 5 s, 15 s, 30 s');
});

test('nouveau code saisi pendant que KaraFun est fermé : relances rapides pour ce code, connexion sans clic à l’ouverture', async t => {
  // 18:40 au bar : la file tourne avec l'ancien code, KaraFun fermé.
  const start = Date.parse('2026-10-02T16:40:00Z');
  mockTime(t, start);
  const open = Date.parse('2026-10-02T17:22:00Z');
  const env = fakes(t, url => (Date.now() >= open && codeOf(url) === NEW_CODE ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await drive(t, bridge, env, { end: Date.parse('2026-10-02T17:20:00Z') });
  assert.equal(bridge.connectionState().phase, 'stopped', 'ancien code : essais arrêtés');
  assert.equal(env.calls.length, 6);
  assert.equal(bridge.connect(NEW_CODE), 'started', 'un nouveau code relit la page tout de suite');
  await drive(t, bridge, env, { end: Date.parse('2026-10-02T17:40:00Z'), done: () => env.sockets.length > 0 });
  assert.equal(env.sockets.length, 1, 'KaraFun ouvert 2 min après : connexion pendant les relances rapides');
  const took = Date.now() - open;
  assert.ok(took >= 0 && took <= 2.5 * MIN, `connexion ${took / 1000} s après l’ouverture`);
  assert.ok(env.calls.slice(6).every(call => codeOf(call.url) === NEW_CODE));
});

test('nouveau code saisi dans l’heure d’un arrêt des essais : relances rapides pour ce code', async t => {
  const start = Date.parse('2026-10-02T17:00:00Z');
  mockTime(t, start);
  let readyAt = Infinity;
  const env = fakes(t, url => (Date.now() >= readyAt && codeOf(url) === NEW_CODE ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await untilStopped(t, bridge);
  t.mock.timers.tick(start + 10 * MIN - Date.now());
  // Le bar suit l'alerte : « Saisir le code », KaraFun prêt 20 s après.
  readyAt = Date.now() + 20000;
  assert.equal(bridge.connect(NEW_CODE), 'started');
  await flush();
  assert.equal(bridge.connectionState().phase, 'retry', 'nouveau code : relances rapides, pas d’arrêt aussitôt');
  await drive(t, bridge, env, { end: start + 20 * MIN, onSocket: accept,
    done: () => ['ready', 'stopped'].includes(bridge.connectionState().phase) });
  assert.equal(bridge.connectionState().phase, 'ready');
});

test('démarrage sans réseau, puis URL refusée (4403) après une coupure : la série « KaraFun fermé » repart de 5 s', async t => {
  const start = Date.parse('2026-10-02T17:00:00Z');
  mockTime(t, start);
  // Box qui redémarre : 5 pages sans réseau, puis une URL, puis KaraFun fermé.
  let reads = 0;
  const env = fakes(t, url => (++reads <= 5 ? OFFLINE() : reads === 6 ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  let sockets = 0;
  bridge.connect(CODE);
  // URL toute neuve coupée (1006), réessayée telle quelle, puis refusée (4403).
  await drive(t, bridge, env, { end: start + HOUR,
    onSocket: ws => { if (++sockets === 1) { ws.open(); ws.serverClose(1006); } else rejectBeforeAuth(ws); },
    done: () => env.calls.length >= 7 && bridge.connectionState().phase !== 'discovering' });
  assert.equal(sockets, 2);
  assert.equal(bridge.connectionState().phase, 'retry', 'page « KaraFun fermé » : relances rapides, pas d’arrêt aussitôt');
  assert.equal(bridge.retryAt - Date.now(), 5000);
});

test('KaraFun fermé comme le 2 octobre (URL KCS puis fermeture 4403) : essais arrêtés pour la nuit, un clic à l’ouverture connecte', async t => {
  const start = Date.parse('2026-10-01T22:00:01Z');
  mockTime(t, start);
  const open = Date.parse('2026-10-02T17:47:13Z');
  const env = fakes(t);
  const { bridge, lines } = bridgeFor(t);
  bridge.random = seeded(11);
  bridge.connect(CODE);
  await drive(t, bridge, env, { end: start + HOUR, onSocket: rejectBeforeAuth,
    done: () => bridge.connectionState().phase === 'stopped' });
  const state = bridge.connectionState();
  assert.equal(state.phase, 'stopped');
  assert.equal(state.level, 'error');
  assert.equal(state.label, STOPPED);
  assert.equal(state.alert, null);
  assert.equal(env.calls.length, 6);
  t.mock.timers.tick(open + 3 * MIN - Date.now());
  await flush();
  assert.equal(env.calls.length, 6, 'plus aucune page de la nuit');
  assert.equal(bridge.connect(CODE), 'started', 'le bar clique « Reconnecter » à l’ouverture');
  await drive(t, bridge, env, { end: Date.now() + MIN, onSocket: accept, done: () => bridge.connectionState().phase === 'ready' });
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(env.calls.length, 7);
  // La panne, l'arrêt des essais, puis la connexion du clic.
  assert.ok(lines.length <= 8, `journal du serveur sobre : ${lines.length} lignes en ${Math.round((Date.now() - start) / HOUR)} h`);
});

test('coupure du Wi-Fi de 90 s, 5 min puis 25 min : URL gardée, prête moins de 30 s après le retour du réseau', async t => {
  const start = Date.parse('2026-10-02T17:20:00Z');
  mockTime(t, start);
  let online = true;
  const env = fakes(t, url => { if (!online) throw new TypeError('fetch failed'); return openPage(url); });
  const { bridge } = bridgeFor(t);
  const onSocket = ws => { if (online) accept(ws); else { ws.fail(); ws.serverClose(1006); } };
  bridge.connect(CODE);
  await drive(t, bridge, env, { onSocket, done: () => bridge.connectionState().phase === 'ready' });
  for (const outage of [90000, 5 * MIN]) {
    online = false;
    env.sockets.at(-1).fail();
    env.sockets.at(-1).serverClose(1006);
    await drive(t, bridge, env, { onSocket, end: Date.now() + outage });
    online = true;
    const back = Date.now();
    await drive(t, bridge, env, { onSocket, done: () => bridge.connectionState().phase === 'ready' });
    assert.ok(Date.now() - back <= 30000, `coupure de ${outage / 1000} s : prête ${(Date.now() - back) / 1000} s après le retour du réseau`);
    assert.equal(env.calls.length, 1, 'aucune page pendant ni après la coupure');
  }
  // Longue coupure : après 20 échecs (environ 9 min), la page est lue pour
  // vérifier l'URL ; sans réponse (réseau coupé), l'URL reste gardée.
  online = false;
  env.sockets.at(-1).fail();
  env.sockets.at(-1).serverClose(1006);
  await drive(t, bridge, env, { onSocket, end: Date.now() + 25 * MIN });
  assert.equal(env.calls.length, 3, 'une vérification par la page toutes les 9 à 10 min');
  assert.ok(bridge.retryAt - Date.now() <= 30000, 'le WebSocket reste réessayé toutes les 30 s au plus');
  online = true;
  const back = Date.now();
  await drive(t, bridge, env, { onSocket, done: () => bridge.connectionState().phase === 'ready' });
  assert.ok(Date.now() - back <= 30000, `longue coupure : prête ${(Date.now() - back) / 1000} s après le retour du réseau`);
  assert.equal(env.sockets.at(-1).url, kcsUrl(CODE));
  assert.equal(bridge.events.some(e => e.name === 'url-kcs-oubliee'), false, 'URL jamais oubliée pendant la coupure');
});

test('URL gardée en échec 20 fois de suite sans refus de KaraFun : page relue une seule fois', async t => {
  mockTime(t, Date.parse('2026-10-02T17:20:00Z'));
  let failing = false;
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await drive(t, bridge, env, { onSocket: accept, done: () => bridge.connectionState().phase === 'ready' });
  failing = true;
  env.sockets.at(-1).serverClose(1006);
  let pagesSeen = [];
  await drive(t, bridge, env, {
    onSocket: ws => { pagesSeen.push(env.calls.length); if (failing && env.calls.length < 2) { ws.fail(); ws.serverClose(1006); } else accept(ws); },
    done: () => bridge.connectionState().phase === 'ready',
  });
  assert.equal(pagesSeen.filter(count => count === 1).length, 20, '20 essais par l’URL gardée, sans page');
  assert.equal(env.calls.length, 2, 'une seule page relue ensuite');
  assert.ok(bridge.events.some(e => e.name === 'url-kcs-oubliee' && e.data.cause === 'échecs répétés'));
});

// Code inconnu de la page après 20 échecs du réseau (KaraFun fermé) : l'URL
// est oubliée, relances rapides de « KaraFun fermé », puis essais arrêtés.
test('URL gardée en échec 20 fois de suite, page « KaraFun fermé » : URL oubliée, relances rapides, puis essais arrêtés', async t => {
  mockTime(t, Date.parse('2026-10-02T17:20:00Z'));
  let closed = false;
  const env = fakes(t, url => (closed ? CLOSED : openPage(url)));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await drive(t, bridge, env, { onSocket: accept, done: () => bridge.connectionState().phase === 'ready' });
  closed = true;
  env.sockets.at(-1).serverClose(1006);
  await drive(t, bridge, env, { end: Date.now() + HOUR, onSocket: ws => { ws.fail(); ws.serverClose(1006); },
    done: () => bridge.connectionState().phase === 'stopped' });
  assert.equal(bridge.connectionState().label, STOPPED);
  assert.equal(env.calls.length, 7, 'démarrage, la vérification, puis 5 relances rapides');
  assert.ok(bridge.events.some(e => e.name === 'url-kcs-oubliee' && e.data.cause === 'échecs répétés'));
});

// Un refus de la page ne dit rien de l'URL : elle reste gardée et réessayée,
// sans autre page tant que dure la limite de KaraFun.
test('URL gardée en échec 20 fois de suite, page de vérification refusée (429) : URL gardée, WebSocket réessayé pendant la limite', async t => {
  mockTime(t, Date.parse('2026-10-02T17:20:00Z'));
  let failing = false;
  const env = fakes(t, url => (failing ? refused() : openPage(url)));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await drive(t, bridge, env, { onSocket: accept, done: () => bridge.connectionState().phase === 'ready' });
  failing = true;
  env.sockets.at(-1).serverClose(1006);
  const fail = ws => { ws.fail(); ws.serverClose(1006); };
  await drive(t, bridge, env, { onSocket: fail, done: () => env.calls.length === 2 });
  assert.ok(bridge.retryAt - Date.now() <= 30000, 'URL gardée réessayée sans attendre la fin de la limite');
  const sockets = env.sockets.length;
  await drive(t, bridge, env, { end: Date.now() + 15 * MIN, onSocket: fail });
  assert.equal(env.calls.length, 2, 'pas d’autre page pendant la limite');
  assert.ok(env.sockets.length >= sockets + 25, `WebSocket réessayé pendant la limite (${env.sockets.length - sockets} essais)`);
  assert.equal(bridge.events.some(e => e.name === 'url-kcs-oubliee'), false);
});

test('relancer la file dans la même heure ne remet pas le budget à zéro : 12 pages au plus', async t => {
  const hour = Date.parse('2026-10-02T17:00:00Z');
  mockTime(t, hour + 40 * MIN);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcs-budget-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const budgetFile = path.join(dir, 'karafun-pages.json');
  const env = fakes(t, () => CLOSED);
  for (const stopAt of [45, 50, 55]) {
    const { bridge } = bridgeFor(t, { budgetFile });
    bridge.connect(CODE);
    await drive(t, bridge, env, { end: hour + (stopAt - 1) * MIN });
    for (let i = 0; i < 3; i++) { bridge.connect(CODE); await flush(); }
    await drive(t, bridge, env, { end: hour + stopAt * MIN });
    bridge.disconnect();
  }
  const { bridge } = bridgeFor(t, { budgetFile });
  bridge.connect(CODE);
  await drive(t, bridge, env, { end: hour + HOUR - 1 });
  const inHour = env.calls.filter(call => hourOf(call.at) === hourOf(hour)).length;
  assert.ok(inHour <= 12, `${inHour} pages entre 19:00 et 20:00 depuis ce PC`);
  assert.equal(bridge.connectionState().discovery.used, inHour, 'compteur repris du fichier');
  const saved = fs.readFileSync(budgetFile, 'utf8');
  assert.equal(saved.includes(CODE) || saved.includes('jeton'), false, 'ni code ni URL dans le fichier');
});

test('redémarrages dans l’heure d’un arrêt des essais : une page chacun, pas de nouvelle série, le clic du bar reste possible', async t => {
  const hour = Date.parse('2026-10-02T17:00:00Z');
  mockTime(t, hour + 10 * MIN);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcs-arret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const budgetFile = path.join(dir, 'karafun-pages.json');
  let answer = () => CLOSED;
  const env = fakes(t, url => answer(url));
  const first = bridgeFor(t, { budgetFile }).bridge;
  first.connect(CODE);
  await untilStopped(t, first);
  assert.equal(env.calls.length, 6, 'démarrage et 5 relances rapides');
  first.disconnect();
  // La file relancée trois fois dans la même heure, KaraFun toujours fermé.
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(5 * MIN);
    const { bridge } = bridgeFor(t, { budgetFile });
    bridge.connect(CODE);
    await flush();
    assert.equal(bridge.connectionState().phase, 'stopped', `redémarrage ${i + 1} : essais arrêtés aussitôt`);
    assert.equal(bridge.retryAt, null);
    bridge.disconnect();
  }
  assert.equal(env.calls.length, 9, 'une seule page par redémarrage');
  // KaraFun ouvert : le clic du bar a encore des pages et connecte.
  answer = openPage;
  t.mock.timers.tick(5 * MIN);
  const { bridge } = bridgeFor(t, { budgetFile });
  bridge.connect(CODE);
  await flush();
  accept(env.sockets.at(-1));
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(JSON.parse(fs.readFileSync(budgetFile, 'utf8')).stoppedHour, null, 'KaraFun joint : arrêt oublié dans le fichier');
  bridge.disconnect();
  // Arrêt à l'heure d'avant : l'heure suivante, la série complète revient.
  answer = () => CLOSED;
  const stopped = bridgeFor(t, { budgetFile }).bridge;
  stopped.connect(CODE);
  await untilStopped(t, stopped);
  stopped.disconnect();
  t.mock.timers.tick(HOUR);
  const before = env.calls.length;
  const later = bridgeFor(t, { budgetFile }).bridge;
  later.connect(CODE);
  await untilStopped(t, later);
  assert.equal(env.calls.length - before, 6, 'heure suivante : démarrage et 5 relances rapides de nouveau');
  const saved = fs.readFileSync(budgetFile, 'utf8');
  assert.equal(saved.includes(CODE) || saved.includes('jeton'), false, 'ni code ni URL dans le fichier');
});

test('limite de KaraFun : gardée après un redémarrage du programme', async t => {
  const start = Date.parse('2026-10-02T17:47:00Z');
  mockTime(t, start);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcs-limite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const budgetFile = path.join(dir, 'karafun-pages.json');
  let answer = () => refused();
  const env = fakes(t, url => answer(url));
  const first = bridgeFor(t, { budgetFile }).bridge;
  first.connect(CODE);
  await flush();
  first.disconnect();
  t.mock.timers.tick(2 * MIN);
  const { bridge } = bridgeFor(t, { budgetFile });
  assert.deepEqual(bridge.connect(CODE), { ok: false, reason: 'limited', message: LIMIT_ALERT('20:00') });
  assert.equal(env.calls.length, 1, 'pas de page en pleine limite au redémarrage');
  const state = bridge.connectionState();
  assert.equal(state.label, 'KaraFun limite les essais jusqu’à 20:00');
  assert.equal(state.alert, LIMIT_ALERT('20:00'));
  assert.equal(bridge.retryAt, Date.parse('2026-10-02T18:00:32.500Z'));
  answer = openPage;
  t.mock.timers.tick(bridge.retryAt - Date.now());
  await flush();
  assert.equal(env.calls.length, 2);
  accept(env.sockets.at(-1));
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(JSON.parse(fs.readFileSync(budgetFile, 'utf8')).limitUntil ?? null, null, 'limite levée dans le fichier');
});

test('429 reçu juste après l’heure pleine pour une requête partie avant : la limite ne dure pas une heure de plus', async t => {
  // Requête partie à 19:59:59,8 (bar), refus reçu à 20:00:00,1.
  const hour = Date.parse('2026-10-02T18:00:00Z');
  mockTime(t, hour - 200);
  let answer = () => refused();
  const env = fakes(t, url => new Promise(resolve => setTimeout(() => resolve(answer(url)), 300)));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  t.mock.timers.tick(300);
  await flush();
  const state = bridge.connectionState();
  assert.notEqual(state.label, 'KaraFun limite les essais jusqu’à 21:00');
  assert.ok(bridge.retryAt < hour + 2 * MIN, `prochain essai ${new Date(bridge.retryAt).toISOString()}`);
  answer = openPage;
  assert.equal(bridge.connect(CODE), 'started', 'KaraFun a remis son compteur à zéro : le clic essaie');
  t.mock.timers.tick(300);
  await flush();
  assert.equal(env.calls.length, 2);
});

for (const [value, header] of [
  ['-5', () => '-5'], ['1.5', () => '1.5'], ['0', () => '0'],
  ['date passée', now => new Date(now - 2 * MIN).toUTCString()], ['1er janvier 1970', () => 'Thu, 01 Jan 1970 00:00:00 GMT'],
]) {
  test(`limite : Retry-After « ${value} » ignoré, la limite dure jusqu’à l’heure pleine`, async t => {
    const start = Date.parse('2026-10-02T17:47:00Z');
    mockTime(t, start);
    const env = fakes(t, () => refused({ 'Retry-After': header(start) }));
    const { bridge } = bridgeFor(t);
    bridge.connect(CODE);
    await flush();
    assert.equal(bridge.connectionState().discovery.limitedUntil, Date.parse('2026-10-02T18:00:00Z'));
    assert.equal(bridge.retryAt, Date.parse('2026-10-02T18:00:32.500Z'));
    assert.equal(bridge.connectionState().alert, LIMIT_ALERT('20:00'));
    assert.equal(bridge.connect(CODE).reason, 'limited');
    assert.equal(env.calls.length, 1);
  });
}

test('page lue mais WebSocket impossible à créer : la relance suit la cadence, pas 5 s à chaque fois', async t => {
  mockTime(t, Date.parse('2026-10-02T18:30:00Z'));
  const env = fakes(t);
  globalThis.WebSocket = undefined;
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  const delays = [];
  for (let i = 0; i < 3; i++) {
    await flush();
    delays.push(bridge.retryAt - Date.now());
    t.mock.timers.tick(bridge.retryAt - Date.now());
  }
  assert.deepEqual(delays, [5000, 15000, 30000]);
  assert.equal(env.calls.length, 4);
});

test('URL KCS avec fragment (#) : page inattendue, sans accuser la version de Node', async t => {
  mockTime(t, Date.parse('2026-10-02T18:30:00Z'));
  const env = fakes(t, () => ok(`<script>var Settings = ${JSON.stringify({ kcs_url: `${kcsUrl(CODE)}#f` })};</script>`));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  assert.equal(env.sockets.length, 0);
  assert.equal(bridge.events.find(e => e.name === 'discovery-error').data.kind, 'bad-page');
  assert.doesNotMatch(bridge.lastError, /Node/);
});

test('budget de l’heure épuisé : un autre code (faute de frappe) ne coupe pas la connexion prête', async t => {
  mockTime(t, Date.parse('2026-10-02T17:20:00Z'));
  let open = false;
  const env = fakes(t, url => (open && codeOf(url) === CODE ? openPage(url) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  for (let i = 0; i < 10; i++) { bridge.connect(CODE); await flush(); }
  open = true;
  assert.equal(bridge.connect(CODE), 'started', '12e page : le dernier clic permis');
  await flush();
  accept(env.sockets[0]);
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(bridge.connectionState().discovery.used, 12);
  const answer = bridge.connect(NEW_CODE);
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, 'budget');
  assert.match(answer.message, /connexion actuelle est gardée/);
  assert.equal(bridge.code, CODE, 'le code qui marche reste en place');
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(env.sockets[0].closeCalls, 0, 'connexion prête jamais coupée');
  assert.equal(bridge.connect(CODE), 'kept', 'le bon code retapé : connexion gardée');
  assert.equal(env.calls.length, 12);
});

test('fichier du budget illisible, d’une autre heure ou à la limite démesurée : ignoré', async t => {
  const start = Date.parse('2026-10-02T17:30:00Z');
  mockTime(t, start);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcs-fichier-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const budgetFile = path.join(dir, 'karafun-pages.json');
  const env = fakes(t, () => CLOSED);
  for (const content of ['pas du JSON', JSON.stringify({ hour: hourOf(start) - 1, used: 12, auto: 9, stoppedHour: hourOf(start) - 1 }),
    JSON.stringify({ hour: hourOf(start), used: -3, auto: 'beaucoup', limitUntil: start + 5 * HOUR, limitRetryAt: start + 5 * HOUR, stoppedHour: 'tout à l’heure' })]) {
    fs.writeFileSync(budgetFile, content);
    const { bridge, lines } = bridgeFor(t, { budgetFile });
    assert.equal(bridge.connectionState().discovery.used, 0);
    assert.equal(bridge.connectionState().discovery.limitedUntil, null);
    assert.deepEqual(lines, [], 'rien de repris, rien à signaler');
    bridge.connect(CODE);
    await flush();
    assert.equal(bridge.connectionState().discovery.used, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(budgetFile, 'utf8')),
      { hour: hourOf(start), used: 1, auto: 0, limitUntil: null, limitRetryAt: null, stoppedHour: null });
    bridge.disconnect();
  }
  // Programme relancé : le compte repris est annoncé au journal du serveur.
  const { bridge, lines } = bridgeFor(t, { budgetFile });
  assert.deepEqual(lines, ['KaraFun : page déjà lue 1/12 fois cette heure avant le redémarrage.']);
  assert.ok(bridge.events.some(e => e.name === 'budget-repris'));
  assert.equal(env.calls.length, 3);
});

test('budget épuisé pendant la simple recherche d’un code mal tapé : le code corrigé est pris, sans promettre de connexion gardée', async t => {
  mockTime(t, Date.parse('2026-10-02T17:20:00Z'));
  const env = fakes(t, url => (codeOf(url) === NEW_CODE ? new Promise(resolve => setTimeout(() => resolve(CLOSED), 1000)) : CLOSED));
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  for (let i = 0; i < 10; i++) { bridge.connect(CODE); await flush(); }
  assert.equal(bridge.connect(NEW_CODE), 'started', '12e page : le code mal tapé est cherché');
  await flush();
  assert.equal(bridge.connectionState().phase, 'discovering');
  const answer = bridge.connect(CODE);
  assert.equal(answer.reason, 'budget');
  assert.doesNotMatch(answer.message, /connexion actuelle est gardée/);
  assert.equal(bridge.code, CODE, 'le code corrigé est pris pour l’heure pleine');
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(bridge.code, CODE, 'la réponse de l’ancienne recherche est ignorée');
  assert.equal(env.calls.length, 12);
});
