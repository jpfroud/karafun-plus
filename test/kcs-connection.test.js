'use strict';
// Connexion à la télécommande KaraFun (v1.4) : conflit de nom qui ne boucle
// plus, relances espacées, diagnostic de découverte, état lisible pour le bar
// et lignes du journal du serveur. Tout est simulé (faux WebSocket, faux
// fetch, horloge factice) : aucun réseau, aucun vrai code de télécommande.
const assert = require('node:assert/strict');
const { test } = require('node:test');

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
  serverClose(code) { this.readyState = FakeWebSocket.CLOSED; this.dispatch('close', { code }); }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { this.closeCalls++; this.readyState = FakeWebSocket.CLOSED; }
}
FakeWebSocket.instances = [];

const KCS_URL = 'wss://kcs.exemple.invalid/remote?token=jeton-factice-000';
const CODE = '123456';
const page = (settings = { kcs_url: KCS_URL }) => `<script>var Settings = ${JSON.stringify(settings)};</script>`;
const ok = html => ({ ok: true, status: 200, text: async () => html });
const USED = { type: 'Error', payload: { type: 4, message: 'Username is already used' } };

function fakes(t, respond = () => ok(page())) {
  const saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
  FakeWebSocket.instances = [];
  const calls = [];
  globalThis.WebSocket = FakeWebSocket;
  globalThis.fetch = async (url, options) => { calls.push({ url, options }); return respond(url, options); };
  t.after(() => { globalThis.WebSocket = saved.WebSocket; globalThis.fetch = saved.fetch; });
  return { calls, sockets: FakeWebSocket.instances };
}
const mockTime = (t, now = 0) => t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
// Milieu d'heure : les relances rapides de la page tiennent dans le budget
// (à l'heure pile, une seule est prise, voir test/kcs-ratelimit.test.js).
const HALF_HOUR = 1800000;
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
const nameRequests = ws => ws.sent.filter(m => m.type === 'remote.UpdateUsernameRequest');

function bridgeFor(t, options = {}) {
  const lines = [];
  const bridge = new KaraFunBridge({ bases: ['https://kf.exemple.invalid'], log: line => lines.push(line), ...options });
  bridge.random = () => 0.5;
  t.after(() => bridge.disconnect());
  return { bridge, lines };
}

// KaraFun tient encore le nom : chaque demande reçoit « déjà utilisé », avec
// ou sans l'identifiant de la demande. Avance l'horloge seconde par seconde en
// ouvrant chaque nouveau WebSocket, comme le ferait KaraFun.
async function conflictFor(t, env, seconds, { echoId = false, from = 0 } = {}) {
  const answered = new Set();
  for (let s = 0; s < seconds; s++) {
    await flush();
    for (const ws of env.sockets) {
      if (ws.readyState === FakeWebSocket.CONNECTING) {
        ws.open();
        ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
      }
      if (ws.readyState !== FakeWebSocket.OPEN) continue;
      for (const request of nameRequests(ws)) {
        const key = `${env.sockets.indexOf(ws)}:${request.id}`;
        if (answered.has(key)) continue;
        answered.add(key);
        ws.receive(echoId ? { ...USED, id: request.id } : USED);
      }
      // KaraFun vivant : un Ping toutes les 5 s garde le chien de garde calme.
      if ((s + from) % 5 === 0) ws.receive({ id: 1000 + s, type: 'core.PingRequest', payload: {} });
    }
    t.mock.timers.tick(1000);
  }
}

test('nom occupé, Error sans identifiant : la connexion n’est pas coupée au bout de 8 s', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await conflictFor(t, env, 30);
  assert.equal(env.sockets.length, 1, 'un seul WebSocket pendant le conflit de nom');
  assert.equal(env.calls.length, 1, 'une seule découverte');
  assert.equal(bridge.events.some(e => e.name === 'connexion-perdue'), false);
  assert.ok(nameRequests(env.sockets[0]).length >= 7, 'le même nom est redemandé toutes les 4 s');
});

test('nom occupé : le changement de nom arrive vers 2 min, même si KaraFun coupe entre-temps', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  const name = bridge.username;
  bridge.connect(CODE);
  await conflictFor(t, env, 50);
  env.sockets.at(-1).serverClose(1006);
  await conflictFor(t, env, 60, { from: 50 });
  assert.equal(bridge.username, name, 'pas encore deux minutes : même nom');
  assert.equal(bridge.identityNotice, null);
  await conflictFor(t, env, 15, { from: 110 });
  assert.notEqual(bridge.username, name, 'le conflit est compté sur toute la durée, pas par WebSocket');
  assert.match(bridge.identityNotice, /s’appelle maintenant/);
  assert.ok(bridge.events.some(e => e.name === 'identity-changed'));
});

test('Reconnecter pendant le conflit ne remet pas l’horloge du changement de nom à zéro', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  const name = bridge.username;
  bridge.connect(CODE);
  await conflictFor(t, env, 60, { echoId: true });
  bridge.connect(CODE);
  await conflictFor(t, env, 65, { echoId: true, from: 60 });
  assert.notEqual(bridge.username, name, 'nom changé vers 2 min après le début du conflit, pas 3 min');
});

// ---------------------------------------------------------------------------
// Transport : réponses sans identifiant, demandes non critiques
// ---------------------------------------------------------------------------

const { KcsTransport } = require('../kcs-transport');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { maskCode, lockIdentity } = require('../karafun');

test('KcsTransport.settle : une réponse sans identifiant solde la plus ancienne demande du type', t => {
  mockTime(t);
  fakes(t);
  const transport = new KcsTransport(KCS_URL);
  t.after(() => transport.close());
  const timeouts = [];
  transport.on('request-timeout', type => timeouts.push(type));
  FakeWebSocket.instances[0].open();
  transport.send('remote.UpdateUsernameRequest', { username: 'A' });
  transport.send('remote.PlayRequest');
  transport.send('remote.UpdateUsernameRequest', { username: 'A' });
  assert.equal(transport.settle('remote.UpdateUsernameRequest'), true);
  assert.equal(transport.settle('remote.NextRequest'), false, 'aucune demande de ce type');
  t.mock.timers.tick(8000);
  assert.deepEqual(timeouts, ['remote.PlayRequest', 'remote.UpdateUsernameRequest'], 'seule la plus ancienne est soldée');
});

// Connexion complète jusqu'à « prêt ».
async function readyBridge(t, options = {}) {
  const env = fakes(t, options.respond);
  const { bridge, lines } = bridgeFor(t, options.bridge);
  bridge.connect(options.code || CODE);
  await flush();
  const ws = env.sockets.at(-1);
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive({ id: 1, type: 'remote.UpdateUsernameResponse', payload: {} });
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  return { env, bridge, lines, ws };
}

test('demande de nom restée sans réponse : simple avertissement, la connexion reste prête', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge, lines } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  const ws = env.sockets[0];
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  assert.equal(bridge.connectionState().phase, 'ready', 'données reçues : prête même avant la réponse au nom');
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  t.mock.timers.tick(8000);
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  t.mock.timers.tick(8000);
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  assert.equal(env.sockets.length, 1, 'pas de reconnexion pour une demande de nom sans réponse');
  assert.equal(bridge.ready, true);
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.ok(bridge.events.some(e => e.name === 'sans-reponse' && e.data === 'remote.UpdateUsernameRequest'));
  assert.equal(lines.filter(l => /pas de réponse à remote\.UpdateUsernameRequest/.test(l)).length, 1, 'une seule ligne au journal');
  t.mock.timers.tick(16000);
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(env.sockets.length, 2, 'un vrai silence de KaraFun relance toujours la connexion');
  assert.equal(env.calls.length, 1, 'par l’URL KCS gardée, sans relire la page');
});

test('demande de nom sans réponse avant les données : la file attend toujours son nom', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  const ws = env.sockets[0];
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  t.mock.timers.tick(8000);
  assert.equal(bridge.connectionState().phase, 'waiting-name');
  assert.equal(env.sockets.length, 1);
});

// ---------------------------------------------------------------------------
// État de la connexion pour le bar (contrat C2) et journal du serveur
// ---------------------------------------------------------------------------

test('phases de la connexion jusqu’à « prêt », avec journal du serveur et code masqué', async t => {
  mockTime(t);
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcs-connexion-'));
  t.after(() => fs.rmSync(logDir, { recursive: true, force: true, maxRetries: 3 }));
  const env = fakes(t);
  const { bridge, lines } = bridgeFor(t, { logDir });
  const seen = [];
  const look = () => { const c = bridge.connectionState(); if (seen.at(-1)?.phase !== c.phase) seen.push(c); };
  bridge.on('change', look);
  assert.equal(bridge.connectionState().label, 'KaraFun déconnecté');
  bridge.connect(CODE);
  look();
  await flush();
  const ws = env.sockets[0];
  look();
  t.mock.timers.tick(1000);
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  look();
  ws.receive({ id: 1, type: 'remote.UpdateUsernameResponse', payload: {} });
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  assert.deepEqual(seen.map(c => c.phase), ['discovering', 'opening', 'waiting-auth', 'waiting-name', 'waiting-data', 'ready']);
  assert.deepEqual(seen.map(c => c.level), ['wait', 'wait', 'wait', 'wait', 'wait', 'ok']);
  assert.equal(seen[0].label, 'Recherche de la télécommande KaraFun…');
  assert.equal(seen[1].label, 'Ouverture de la connexion à KaraFun…');
  assert.equal(seen[2].label, 'Connexion ouverte : KaraFun vérifie le code…');
  assert.equal(seen[3].label, `KaraFun reçoit le nom ${bridge.username}…`);
  assert.equal(seen[4].label, 'Connecté : réception de la file KaraFun…');
  const snap = bridge.snapshot().connection;
  assert.equal(snap.label, `KaraFun connecté (${bridge.username})`);
  assert.equal(snap.since, 1000);
  assert.equal(snap.attempt, 1);
  assert.equal(snap.protocol, 'kcs');
  assert.equal(snap.canRename, false);
  assert.equal(snap.alert, null);
  assert.equal(snap.retryAt, null);
  assert.deepEqual(lines, [
    'KaraFun : connexion ouverte (essai 1), attente de KaraFun.',
    `KaraFun : code accepté, demande du nom ${bridge.username}.`,
    `KaraFun : nom ${bridge.username} accepté.`,
    `KaraFun : prêt, file et lecture reçues en 1 s (essai 1, ${bridge.username}).`,
  ]);
  const opening = bridge.events.find(e => e.name === 'connexion');
  assert.deepEqual(opening.data, { base: 'https://kf.exemple.invalid', code: '••••56', essai: 1 });
  const found = bridge.events.find(e => e.name === 'discovery');
  assert.deepEqual(found.data, { host: 'kf.exemple.invalid', status: 200, keys: { Settings: true, kcs_url: true } },
    'présence des clés, jamais leurs valeurs');
  const journal = fs.readdirSync(logDir).map(f => fs.readFileSync(path.join(logDir, f), 'utf8')).join('');
  assert.equal(journal.includes(CODE), false, 'le code complet n’est jamais écrit');
  assert.equal(journal.includes('jeton-factice'), false);
  assert.match(journal, /"id":1,"data":\{\}/, 'identifiant des messages gardé pour le diagnostic');
  bridge.disconnect();
  assert.equal(bridge.connectionState().phase, 'idle');
});

test('socket ouvert : « injoignable » disparaît aussitôt, sans attendre la file', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  env.sockets[0].serverClose(1006);
  assert.equal(bridge.unreachable, true);
  // Coupure (1006) avant d'être acceptée : URL réessayée 3 s plus tard.
  t.mock.timers.tick(3000);
  await flush();
  env.sockets[1].open();
  assert.equal(bridge.unreachable, false);
  assert.equal(bridge.connectionState().phase, 'waiting-auth');
});

test('Ping et Timestamp de KaraFun : comptés, mais hors des 40 derniers événements', async t => {
  mockTime(t);
  const { bridge, ws } = await readyBridge(t);
  const before = bridge.events.length;
  for (let i = 0; i < 50; i++) ws.receive({ id: 100 + i, type: i % 2 ? 'core.PingRequest' : 'core.TimestampRequest', payload: {} });
  assert.equal(bridge.events.length, before, 'aucun battement dans la liste du diagnostic');
  const snap = bridge.snapshot();
  assert.equal(snap.pings, 100, 'requêtes et réponses comptées');
  assert.ok(snap.events.some(e => e.name === 'remote.StatusEvent'), 'les vrais événements restent visibles');
});

test('conflit de nom : compte à rebours, alerte et bouton pour le bar, journal de début et de fin', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge, lines } = bridgeFor(t);
  const name = bridge.username;
  bridge.connect(CODE);
  await flush();
  const ws = env.sockets[0];
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive(USED);
  // KaraFun reste vivant (Ping) mais ne répond plus aux demandes de nom.
  const alive = ms => { for (let i = 0; i < ms; i += 1000) { if (i % 5000 === 0) ws.receive({ id: 900 + i, type: 'core.PingRequest', payload: {} }); t.mock.timers.tick(1000); } };
  alive(40000);
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  const c = bridge.snapshot().connection;
  assert.equal(c.phase, 'waiting-name', 'données reçues mais nom refusé : pas encore « prêt »');
  assert.equal(c.level, 'wait');
  assert.equal(c.label, `KaraFun garde encore l’ancienne connexion de ${name} : nouvel essai, changement de nom dans 1 min 20`);
  assert.deepEqual(c.nameConflict, { holder: name, since: 0, tries: 1, switchAt: 120000 });
  assert.equal(c.canRename, true);
  assert.match(c.alert, /prendre un autre nom maintenant/);
  alive(79000);
  assert.match(bridge.connectionState().label, /changement de nom dans 1 s$/);
  alive(1000);
  assert.match(bridge.connectionState().label, /changement de nom imminent$/);
  ws.receive({ id: 7, type: 'remote.UsernameUpdateEvent', payload: { username: name } });
  assert.equal(bridge.connectionState().phase, 'ready');
  assert.equal(bridge.nameConflictSince, null);
  assert.ok(lines.includes(`KaraFun : le nom ${name} est encore pris par une ancienne connexion ; même nom redemandé toutes les 4 s, autre nom dans 2 min si besoin.`));
  assert.ok(lines.some(l => /^KaraFun : conflit de nom terminé après 2 min \(\d+ refus\)\.$/.test(l)));
  ws.receive({ type: 'remote.UsernameUpdateEvent', payload: { username: 'Quelqu’un-d’autre' } });
  assert.equal(bridge.connectionState().phase, 'ready', 'le nom d’un autre participant ne compte pas');
});

test('changement de nom automatique : journal et conflit oublié', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge, lines } = bridgeFor(t);
  const name = bridge.username;
  bridge.connect(CODE);
  await conflictFor(t, env, 125);
  assert.notEqual(bridge.username, name);
  assert.ok(lines.some(l => l.startsWith(`KaraFun : nom changé ${name} → ${bridge.username} (nom encore pris après 2 min`)));
});

test('« Prendre un autre nom maintenant » : nouveau nom demandé tout de suite ; refusé si le nom marche', async t => {
  mockTime(t);
  const { bridge, ws, lines } = await readyBridge(t);
  assert.throws(() => bridge.forceNewName(), /fonctionne : rien à changer/);
  const name = bridge.username;
  ws.receive(USED);
  bridge.forceNewName();
  assert.notEqual(bridge.username, name);
  assert.deepEqual(ws.sent.at(-1).payload, { username: bridge.username });
  assert.match(bridge.identityNotice, /À ta demande, la file s’appelle maintenant/);
  assert.equal(bridge.nameConflictSince, null);
  assert.ok(bridge.events.some(e => e.name === 'identity-changed' && e.data.byBar));
  assert.ok(lines.includes(`KaraFun : nom changé ${name} → ${bridge.username} (demande du bar).`));
  t.mock.timers.tick(4000);
  assert.equal(ws.sent.filter(m => m.type === 'remote.UpdateUsernameRequest').length, 2, 'l’ancienne relance est annulée');
});

test('« Prendre un autre nom » avant authentification : le nouveau nom servira à la prochaine demande', async t => {
  mockTime(t);
  const env = fakes(t);
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  const ws = env.sockets[0];
  ws.open();
  bridge.forceNewName();
  assert.equal(ws.sent.length, 0);
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  assert.equal(ws.sent.at(-1).payload.username, bridge.username);
});

// ---------------------------------------------------------------------------
// Connecter / Reconnecter et relances
// ---------------------------------------------------------------------------

test('Reconnecter : connexion prête gardée ; en cours depuis peu gardée ; bloquée relancée', async t => {
  mockTime(t);
  const { bridge, env, lines } = await readyBridge(t);
  assert.equal(bridge.connect(CODE), 'kept');
  assert.equal(env.sockets.length, 1, 'connexion prête : rien n’est coupé');
  assert.equal(env.sockets[0].closeCalls, 0);
  env.sockets[0].serverClose(1006);
  t.mock.timers.tick(3000);
  await flush();
  env.sockets[1].open();
  assert.equal(bridge.connect(CODE), 'kept', 'connexion qui démarre : gardée');
  t.mock.timers.tick(8000);
  env.sockets[1].receive({ id: 1, type: 'core.PingRequest', payload: {} });
  t.mock.timers.tick(8000);
  env.sockets[1].receive({ id: 2, type: 'core.PingRequest', payload: {} });
  assert.equal(bridge.connect(CODE), 'started', 'bloquée depuis plus de 15 s : nouvelle connexion');
  assert.equal(env.sockets[1].closeCalls, 1);
  assert.ok(lines.some(l => l.startsWith('KaraFun : Télécommande KaraFun déconnectée (code 1006).')));
});

test('Reconnecter pendant une attente de relance : nouvel essai immédiat', async t => {
  mockTime(t);
  const env = fakes(t, () => { throw new TypeError('fetch failed'); });
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  assert.equal(bridge.connectionState().phase, 'retry');
  assert.equal(bridge.connectionState().label, 'Réseau coupé : nouvel essai dans 5 s');
  assert.equal(bridge.connect(CODE), 'started');
  await flush();
  assert.equal(env.calls.length, 2);
  assert.equal(bridge.connectionState().label, 'Réseau coupé : nouvel essai dans 15 s (essai 3)', 'les échecs comptent toujours');
});

// La page de découverte est limitée par KaraFun (quota par heure pleine) :
// ses relances suivent la cadence lente de test/kcs-ratelimit.test.js ; les
// reconnexions par l'URL KCS gardée gardent 3, 6, 12, 24 puis 30 s.
test('relances de la page : 5 s, 15 s, 30 s, 1 min, 2 min puis réparties ; 3 s après « prêt »', async t => {
  mockTime(t, HALF_HOUR);
  let failing = true;
  const env = fakes(t, () => { if (failing) throw new TypeError('fetch failed'); return ok(page()); });
  const { bridge, lines } = bridgeFor(t);
  bridge.connect(CODE);
  const delays = [];
  for (let i = 0; i < 6; i++) {
    await flush();
    const wait = bridge.retryAt - Date.now();
    delays.push(wait);
    if (i === 5) failing = false;
    t.mock.timers.tick(wait);
  }
  // 5 relances rapides en 230 s : les 4 essais automatiques restants et
  // l'heure pleine suivante (plus la gigue de 32,5 s) se partagent le reste.
  assert.deepEqual(delays, [5000, 15000, 30000, 60000, 120000, Math.round((HALF_HOUR + 32500 - 230000) / 5)]);
  assert.equal(lines.filter(l => l.startsWith('KaraFun : Réseau coupé')).length, 1, 'une même panne : une seule ligne');
  await flush();
  const ws = env.sockets.at(-1);
  ws.open();
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  assert.equal(bridge.connectionState().attempt, 7);
  ws.serverClose(1006);
  assert.equal(bridge.retryAt - Date.now(), 3000, 'après « prêt » : de nouveau 3 s');
  assert.equal(bridge.connectionState().label, 'KaraFun a fermé la connexion (code 1006) : nouvel essai dans 3 s',
    'les essais se recomptent depuis le dernier « prêt »');
  assert.ok(lines.at(-1).endsWith('Nouvel essai dans 3 s (essai 1).'));
  t.mock.timers.tick(3000);
  assert.equal(bridge.connectionState().attempt, 1);
  assert.equal(env.calls.length, 7, 'reconnexion par l’URL KCS gardée');
});

test('une même panne réécrit une ligne toutes les 10 relances', async t => {
  mockTime(t);
  fakes(t, () => { throw new TypeError('fetch failed'); });
  const { bridge, lines } = bridgeFor(t);
  bridge.connect(CODE);
  for (let i = 0; i < 10; i++) {
    await flush();
    t.mock.timers.tick(bridge.retryAt - Date.now());
  }
  await flush();
  assert.equal(lines.length, 2);
});

test('relances dispersées : le hasard décale chaque délai de ±15 % au plus (20 s au plus pour la page)', async t => {
  mockTime(t, HALF_HOUR);
  let failing = true;
  const env = fakes(t, () => { if (failing) throw new TypeError('fetch failed'); return ok(page()); });
  const { bridge } = bridgeFor(t);
  bridge.random = () => 0;
  bridge.connect(CODE);
  await flush();
  assert.equal(bridge.retryAt - Date.now(), 5000, 'premier essai exact');
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(bridge.retryAt - Date.now(), 12750);
  bridge.random = () => 1;
  t.mock.timers.tick(12750);
  await flush();
  assert.equal(bridge.retryAt - Date.now(), 34500);
  // URL KCS gardée : 3 s exactes, puis 6 s ± 15 %.
  failing = false;
  t.mock.timers.tick(34500);
  await flush();
  const accepted = ws => { ws.open(); ws.receive({ type: 'core.AuthenticatedEvent', payload: {} }); ws.serverClose(1006); };
  accepted(env.sockets.at(-1));
  assert.equal(bridge.retryAt - Date.now(), 3000);
  bridge.random = () => 0;
  t.mock.timers.tick(3000);
  accepted(env.sockets.at(-1));
  assert.equal(bridge.retryAt - Date.now(), 5100);
  assert.equal(env.calls.length, 4);
});

test('nouveau code : conflit de nom et compteur d’essais oubliés', async t => {
  mockTime(t);
  const { bridge, ws } = await readyBridge(t);
  ws.receive(USED);
  assert.notEqual(bridge.nameConflictSince, null);
  assert.equal(bridge.connect('654321'), 'started');
  assert.equal(bridge.nameConflictSince, null);
  assert.equal(bridge.connectionState().attempt, 1);
});

// ---------------------------------------------------------------------------
// Diagnostic de la découverte
// ---------------------------------------------------------------------------

// Refus (401/403/429, défi) : KaraFun limite les essais jusqu'à l'heure
// pleine suivante (horloge à 0 : 01:00 + 32,5 s de gigue).
for (const [name, respond, kind, pattern, minDelay] of [
  ['HTTP 403', () => ({ ok: false, status: 403, text: async () => 'Forbidden' }), 'refused',
    /^Le site KaraFun refuse ce PC \(HTTP 403\)/, 3632500],
  ['HTTP 429', () => ({ ok: false, status: 429, text: async () => '' }), 'refused', /HTTP 429/, 3632500],
  ['page de vérification anti-robot', () => ok('<title>Just a moment...</title><div id="cf-chl"></div>'), 'refused', /HTTP 200/, 3632500],
  ['HTTP 502', () => ({ ok: false, status: 502, text: async () => '' }), 'http', /^Le site KaraFun répond mal \(HTTP 502\)/, 5000],
  ['délai dépassé', () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }, 'timeout', /ne répond pas à temps/, 5000],
  ['adresse KCS illisible', () => ok(page({ kcs_url: 'pas une adresse' })), 'bad-page', /inattendue/, 5000],
]) {
  test(`découverte : ${name} → message distinct`, async t => {
    mockTime(t);
    fakes(t, respond);
    const { bridge, lines } = bridgeFor(t);
    bridge.connect(CODE);
    await flush();
    assert.match(bridge.lastError, pattern);
    const failure = bridge.events.find(e => e.name === 'discovery-error');
    assert.equal(failure.data.kind, kind);
    assert.equal(bridge.retryAt - Date.now(), minDelay);
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(`[${kind}`), 'nature de l’échec au journal du serveur');
    assert.equal(lines.join('').includes(CODE), false);
  });
}

test('découverte : en-têtes de navigateur, hôte final et clés notés sans leurs valeurs', async t => {
  mockTime(t);
  const env = fakes(t, () => ({ ok: true, status: 200, url: 'https://www.ailleurs.invalid/accueil', text: async () => '<html>Accueil</html>' }));
  const { bridge, lines } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  assert.equal(env.calls[0].options.headers.Accept.startsWith('text/html'), true);
  assert.match(env.calls[0].options.headers['Accept-Language'], /^fr-FR/);
  const failure = bridge.events.find(e => e.name === 'discovery-error').data;
  assert.equal(failure.kind, 'unknown-code');
  assert.equal(failure.finalHost, 'www.ailleurs.invalid', 'redirection visible');
  assert.deepEqual(failure.keys, { Settings: false, kcs_url: false });
  assert.match(lines[0], /\[unknown-code, HTTP 200, kf\.exemple\.invalid, → www\.ailleurs\.invalid, Settings absent, kcs_url absent\]/);
});

test('découverte : WebSocket indisponible sur ce PC', async t => {
  mockTime(t);
  fakes(t);
  globalThis.WebSocket = undefined;
  const { bridge } = bridgeFor(t);
  bridge.connect(CODE);
  await flush();
  assert.equal(bridge.lastError, 'WebSocket indisponible sur ce PC : le kit doit utiliser Node 26.');
  assert.equal(bridge.connectionState().label, 'WebSocket indisponible : nouvel essai dans 5 s');
  assert.equal(bridge.protocol, null);
});

// Mode serveur (issue #28) : la file tourne sur un serveur, pas sur « ce PC ».
// Seul le message change ; motif court, délai, libellé et nature de l'échec
// restent ceux du mode PC.
const SERVER_DISCOVERY_TEXTS = {
  refused: 'Le site KaraFun refuse le serveur de la file (HTTP 403) : KaraFun limite les essais depuis sa connexion, la file réessaiera seule.',
  network: 'Réseau coupé ou site KaraFun injoignable depuis le serveur de la file : vérifie sa connexion Internet.',
  'no-websocket': 'WebSocket indisponible sur le serveur de la file : il faut Node 26.',
};
const PC_DISCOVERY_TEXTS = {
  refused: 'Le site KaraFun refuse ce PC (HTTP 403) : KaraFun limite les essais depuis cette connexion, la file réessaiera seule.',
  network: 'Réseau coupé ou site KaraFun injoignable depuis ce PC : vérifie la connexion Internet.',
  'no-websocket': 'WebSocket indisponible sur ce PC : le kit doit utiliser Node 26.',
};
// Échec de chaque nature : [réponse de la page, WebSocket absent, délai, libellé].
const DISCOVERY_FAILURES = {
  refused: [() => ({ ok: false, status: 403, text: async () => 'Forbidden' }), false, 3632500, null],
  network: [() => { throw new TypeError('fetch failed'); }, false, 5000, 'Réseau coupé : nouvel essai dans 5 s'],
  'no-websocket': [() => ok(page()), true, 5000, 'WebSocket indisponible : nouvel essai dans 5 s'],
};

test('découverte en mode serveur : messages sans « ce PC », mêmes délais et mêmes motifs', async t => {
  for (const kind of Object.keys(DISCOVERY_FAILURES)) {
    const [respond, noSocket, delay, label] = DISCOVERY_FAILURES[kind];
    await t.test(kind, async st => {
      // Horloge arrêtée à 0 et faux réseau communs : chaque pont essaie une
      // fois, dans les mêmes conditions.
      mockTime(st);
      const env = fakes(st, respond);
      if (noSocket) globalThis.WebSocket = undefined;
      // Un échec avec ces options du pont : ce que voient le bar et le journal.
      const failWith = async options => {
        const { bridge, lines } = bridgeFor(st, options);
        const before = env.calls.length;
        bridge.connect(CODE);
        await flush();
        const state = bridge.connectionState();
        const failure = bridge.events.find(e => e.name === 'discovery-error').data;
        return { lastError: bridge.lastError, lines, failure, delay: bridge.retryAt - Date.now(), calls: env.calls.length - before,
          phase: state.phase, level: state.level, label: state.label };
      };
      const server = await failWith({ appMode: 'server' });
      const text = SERVER_DISCOVERY_TEXTS[kind];
      assert.equal(server.lastError, text);
      assert.doesNotMatch(server.lastError, /ce PC|le kit/);
      assert.equal(server.lines.length, 1);
      assert.ok(server.lines[0].startsWith(`KaraFun : ${text} [${kind}`), `journal du serveur : ${server.lines[0]}`);
      assert.doesNotMatch(server.lines[0], /ce PC|le kit/);
      assert.equal(server.failure.kind, kind);
      assert.equal(server.failure.message, text, 'événement discovery-error avec le texte du serveur');
      assert.equal(server.delay, delay);
      assert.equal(server.calls, 1, 'une seule page lue');
      if (label) assert.equal(server.label, label);
      // Mode PC, mode inconnu et pont sans option : textes du mode PC, mêmes motifs.
      for (const [name, options] of [['pc', { appMode: 'pc' }], ['autre', { appMode: 'autre' }], ['sans option', {}]]) {
        const pc = await failWith(options);
        assert.equal(pc.lastError, PC_DISCOVERY_TEXTS[kind], name);
        assert.ok(pc.lines[0].startsWith(`KaraFun : ${PC_DISCOVERY_TEXTS[kind]} [${kind}`), name);
        assert.deepEqual({ ...pc, lastError: null, lines: null, failure: { ...pc.failure, message: null } },
          { ...server, lastError: null, lines: null, failure: { ...server.failure, message: null } }, `${name} : seul le message change`);
      }
    });
  }
  // Échec qui ne parle pas du PC : même texte dans les deux modes.
  await t.test('http', async st => {
    mockTime(st);
    fakes(st, () => ({ ok: false, status: 502, text: async () => '' }));
    const { bridge } = bridgeFor(st, { appMode: 'server' });
    bridge.connect(CODE);
    await flush();
    assert.equal(bridge.lastError, 'Le site KaraFun répond mal (HTTP 502) : nouvel essai automatique.');
  });
});

test('maskCode : seuls les deux derniers chiffres restent', () => {
  assert.equal(maskCode('123456'), '••••56');
  assert.equal(maskCode('12 34 35'), '••••35');
  assert.equal(maskCode('12'), '••••');
  assert.equal(maskCode(null), '••••');
});

// ---------------------------------------------------------------------------
// Même appareil pour KaraFun d'un démarrage à l'autre (25 décembre 2026)
// ---------------------------------------------------------------------------

// Relevé sur le vrai KaraFun : la page donne au navigateur un cookie durable,
// `remote_uid`. Sans lui, chaque page fait de la file un nouvel appareil, et
// KaraFun, qui garde l'ancienne connexion plus de 15 min, refuse son nom puis
// toutes ses commandes. Rendu à la page suivante, le nom est accepté aussitôt.
const COOKIES = value => [`remote_uid=${value}; expires=Fri, 25 Dec 2027 19:00:00 GMT; Max-Age=31536000; path=/; HttpOnly`,
  'karafun=autre-cookie; path=/', 'flashmessage=; path=/'];
const withCookies = (cookies, html = page()) => ({ ok: true, status: 200, text: async () => html,
  headers: { get: () => null, getSetCookie: () => cookies } });
const cookieSent = call => call.options.headers.Cookie ?? null;
function tmpFile(t, name = 'karafun-login.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karafun-appareil-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return path.join(dir, name);
}

test('redémarrage : la file rend à KaraFun le cookie de son appareil, gardé avec son nom', async t => {
  mockTime(t);
  const file = tmpFile(t);
  const env = fakes(t, () => withCookies(COOKIES('5f0c1b2a3d4e5.12345678')));
  const first = bridgeFor(t, { identityFile: file });
  first.bridge.connect(CODE);
  await flush();
  assert.equal(cookieSent(env.calls[0]), null, 'premier démarrage : rien à rendre');
  const name = first.bridge.username;
  first.bridge.disconnect();
  const second = bridgeFor(t, { identityFile: file });
  second.bridge.connect(CODE);
  await flush();
  assert.equal(second.bridge.username, name);
  assert.equal(cookieSent(env.calls[1]), 'remote_uid=5f0c1b2a3d4e5.12345678', 'le même appareil, et lui seul');
  // Ce cookie désigne l'appareil auprès de KaraFun : ni journal, ni page du bar.
  const seen = JSON.stringify([first.lines, second.lines, first.bridge.events, second.bridge.events, second.bridge.snapshot()]);
  assert.doesNotMatch(seen, /5f0c1b2a3d4e5/);
});

test('cookie de l’appareil : le même pour les deux adresses, remplacé par celui que KaraFun redonne, jamais une valeur étrange', async t => {
  mockTime(t, HALF_HOUR);
  const file = tmpFile(t);
  const answers = [withCookies(COOKIES('appareil-1')), withCookies(COOKIES('appareil-1')), withCookies(COOKIES('appareil-2')),
    withCookies(['remote_uid=a b\r\nX: 1; path=/', 'remote_uid=; path=/']), withCookies([])];
  // Page sans télécommande : la file essaie l'autre adresse 5 s, 15 s, 30 s puis 1 min après.
  const env = fakes(t, () => ({ ...answers.shift(), text: async () => '<html></html>' }));
  const { bridge } = bridgeFor(t, { identityFile: file, bases: ['https://kf.exemple.invalid', 'https://kf2.exemple.invalid'] });
  bridge.connect(CODE);
  for (const wait of [5000, 15000, 30000, 60000]) { await flush(); t.mock.timers.tick(wait); }
  await flush();
  assert.deepEqual(env.calls.map(call => [new URL(call.url).hostname, cookieSent(call)]), [
    ['kf.exemple.invalid', null], ['kf2.exemple.invalid', 'remote_uid=appareil-1'],
    ['kf.exemple.invalid', 'remote_uid=appareil-1'], ['kf2.exemple.invalid', 'remote_uid=appareil-2'],
    ['kf.exemple.invalid', 'remote_uid=appareil-2'],
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { suffix: Number(bridge.username.slice(-4)), device: 'appareil-2' });
});

// CodeQL (js/request-forgery) : ces deux adresses dépendent du code tapé au bar. La file n'en
// garde que les chiffres ; encodé en plus, il en reste un seul morceau, quoi qu'il contienne.
test('code de la télécommande : un seul morceau de l’adresse, pour la page comme pour la recherche', async t => {
  const env = fakes(t, () => ok('[]'));
  const { bridge } = bridgeFor(t);
  bridge.code = '12/../x?y#z';
  await bridge._discover('https://kf.exemple.invalid');
  await bridge.search('abba');
  assert.deepEqual(env.calls.map(call => String(call.url).split('?')[0]),
    ['https://kf.exemple.invalid/12%2F..%2Fx%3Fy%23z/', 'https://kf.exemple.invalid/12%2F..%2Fx%3Fy%23z/']);
});

// Relecture : KaraFun ouvert après la file, elle le trouve une fois sur deux par sa
// seconde adresse (karafun.fr), mais redémarre toujours par la première. Un cookie par
// adresse y faisait d'elle un autre appareil : nom refusé, commandes aussi. Mesuré sur le
// vrai KaraFun : le même cookie vaut pour les deux adresses.
test('connectée par la seconde adresse de KaraFun : au redémarrage, la première reçoit le même appareil', async t => {
  mockTime(t, HALF_HOUR);
  const file = tmpFile(t), bases = ['https://kf.exemple.invalid', 'https://kf2.exemple.invalid'];
  const answers = [withCookies([], '<html></html>'), withCookies(COOKIES('appareil-1')), withCookies(COOKIES('appareil-1'))];
  const env = fakes(t, () => answers.shift());
  const first = bridgeFor(t, { identityFile: file, bases });
  first.bridge.connect(CODE);
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(env.sockets.length, 1, 'connectée par la seconde');
  first.bridge.disconnect();
  bridgeFor(t, { identityFile: file, bases }).bridge.connect(CODE);
  await flush();
  assert.deepEqual(env.calls.map(call => [new URL(call.url).hostname, cookieSent(call)]),
    [['kf.exemple.invalid', null], ['kf2.exemple.invalid', null], ['kf.exemple.invalid', 'remote_uid=appareil-1']]);
});

test('fichier d’avant cette version, abîmé, ou réponse sans cookie : la file démarre avec son nom', async t => {
  mockTime(t);
  const file = tmpFile(t);
  fs.writeFileSync(file, '{"suffix":4321}');
  const env = fakes(t);
  const { bridge } = bridgeFor(t, { identityFile: file });
  bridge.connect(CODE);
  await flush();
  assert.equal(bridge.username, 'FileKaraoke-4321');
  assert.equal(cookieSent(env.calls[0]), null);
  assert.equal(env.sockets.length, 1);
  for (const device of ['a\nb', '', 5, ['y'], { x: 'y' }, 'x'.repeat(201), null]) {
    fs.writeFileSync(file, JSON.stringify({ suffix: 4321, device }));
    const next = bridgeFor(t, { identityFile: file });
    next.bridge.connect(CODE);
    await flush();
    assert.equal(next.bridge.username, 'FileKaraoke-4321');
    assert.equal(cookieSent(env.calls.at(-1)), null, JSON.stringify(device));
  }
});

test('nom changé par la file ou par le bar : l’appareil reste le même', async t => {
  mockTime(t);
  const file = tmpFile(t);
  const env = fakes(t, () => withCookies(COOKIES('appareil-1')));
  const { bridge } = bridgeFor(t, { identityFile: file });
  bridge.connect(CODE);
  await flush();
  const ws = env.sockets[0];
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive(USED);
  bridge.forceNewName();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { suffix: Number(bridge.username.slice(-4)), device: 'appareil-1' });
});

// Relevé sur le vrai KaraFun : deux connexions du même appareil, la plus
// ancienne est fermée avec le code 4090. Dossier data/ copié (autre PC, kit
// d'essai) : les deux files se couperaient l'une l'autre sans fin. Celle qui
// tournait garde son nom et ses droits, la nouvelle venue en prend un autre.
const stay = (t, ws, seconds) => {
  for (let i = 0; i < seconds; i++) { ws.receive({ id: 5000 + i, type: 'core.PingRequest', payload: {} }); t.mock.timers.tick(1000); }
};
test('même appareil connecté ailleurs (4090) : la file qui tournait depuis un moment revient sous son nom', async t => {
  mockTime(t, HALF_HOUR);
  const env = fakes(t, () => withCookies(COOKIES('appareil-1')));
  const { bridge } = bridgeFor(t, { identityFile: tmpFile(t) });
  bridge.connect(CODE);
  await flush();
  const name = bridge.username, [ws] = env.sockets;
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive({ type: 'remote.UsernameUpdateEvent', payload: { username: name } });
  stay(t, ws, 60);
  ws.serverClose(4090);
  assert.equal(bridge.identityNotice, null);
  t.mock.timers.tick(3000);
  await flush();
  assert.deepEqual([bridge.username, env.calls.length, env.sockets.length], [name, 1, 2], 'même nom, par l’URL gardée');
});

test('même appareil connecté ailleurs (4090) : la file à peine connectée prend un nom et un appareil à elle, une fois', async t => {
  mockTime(t, HALF_HOUR);
  const file = tmpFile(t);
  let n = 0;
  const env = fakes(t, () => withCookies(COOKIES(`appareil-${++n}`)));
  const { bridge, lines } = bridgeFor(t, { identityFile: file });
  bridge.connect(CODE);
  await flush();
  const name = bridge.username;
  const ready = ws => {
    ws.open();
    ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
    ws.receive({ type: 'remote.UsernameUpdateEvent', payload: { username: bridge.username } });
    ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
    ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  };
  ready(env.sockets[0]);
  stay(t, env.sockets[0], 20); // réseau lent : l'autre file a pu mettre du temps à revenir
  env.sockets[0].serverClose(4090);
  assert.notEqual(bridge.username, name);
  assert.match(bridge.identityNotice, new RegExp(`Une autre File karaoké est connectée à KaraFun avec le même nom ${name}.*celle-ci s’appelle maintenant ${bridge.username}`));
  assert.ok(lines.some(line => line.startsWith(`KaraFun : nom changé ${name} → ${bridge.username} (`)));
  t.mock.timers.tick(0);
  await flush();
  assert.equal(env.calls.length, 2, 'la page est relue');
  assert.equal(cookieSent(env.calls[1]), null, 'sans l’appareil de l’autre file');
  assert.equal(env.sockets.length, 2);
  // L'identité est neuve : une seconde fermeture 4090 est une coupure ordinaire.
  const own = bridge.username;
  ready(env.sockets[1]);
  env.sockets[1].serverClose(4090);
  assert.equal(bridge.username, own, 'un seul changement de nom');
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(env.calls.length, 2, 'reconnexion par l’URL gardée');
  assert.equal(env.sockets.length, 3);
});

// ---------------------------------------------------------------------------
// Aucune commande avant que KaraFun ait accepté le nom (25 décembre 2026)
// ---------------------------------------------------------------------------

// Relevé sur le vrai KaraFun : sa file et la lecture arrivent avant sa réponse
// au nom, et tant que le nom est refusé il répond à chaque commande « You need
// to set your username to perform this action ». La file ne le voyait pas :
// « Lecture » et « Suivant » restaient sans effet, et le titre envoyé pendant
// ce temps devenait « Envoi à vérifier ».
async function namedLate(t, options) {
  const env = fakes(t);
  const { bridge, lines } = bridgeFor(t, options);
  bridge.connect(CODE);
  await flush();
  const ws = env.sockets[0];
  ws.open();
  ws.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  ws.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  ws.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  const commands = () => ws.sent.filter(m => /^remote\./.test(m.type) && m.type !== 'remote.UpdateUsernameRequest').map(m => m.type);
  // KaraFun vivant : un Ping par seconde garde le chien de garde calme.
  const alive = ms => { for (let i = 0; i < ms; i += 1000) { ws.receive({ id: 5000 + i, type: 'core.PingRequest', payload: {} }); t.mock.timers.tick(1000); } };
  return { env, bridge, lines, ws, commands, alive };
}

test('commandes retenues avec une raison claire jusqu’à ce que KaraFun accepte le nom, puis envoyées', async t => {
  mockTime(t);
  const { bridge, ws, commands } = await namedLate(t);
  assert.equal(bridge.ready, true, 'la file et la lecture sont suivies');
  assert.equal(bridge.awaitingName, true);
  const each = [() => bridge.add(77, 'Léa'), () => bridge.play(), () => bridge.next(), () => bridge.remove('q1'), () => bridge.setPitch(2),
    () => bridge.setTrackVolume(4, 50)];
  for (const command of each) assert.throws(command, new RegExp(`n’a pas encore accepté le nom ${bridge.username}.*fais-le dans KaraFun`));
  ws.receive({ ...USED, id: 1 });
  assert.equal(bridge.awaitingName, true, 'nom refusé');
  assert.match(bridge.connectionState().alert, /D’ici là, KaraFun refuse les commandes de la file : elle garde les titres et les enverra ensuite\. Lance ou passe un titre dans KaraFun\./);
  for (const command of each) assert.throws(command, /n’a pas encore accepté le nom/);
  assert.deepEqual(commands(), [], 'rien n’est parti');
  assert.equal(bridge._backingChanged, false, 'ni noté comme réglé');
  let changes = 0;
  bridge.on('change', () => changes++);
  ws.receive({ type: 'remote.UsernameUpdateEvent', payload: { username: bridge.username } });
  assert.equal(bridge.awaitingName, false);
  assert.ok(changes > 0, 'la file du serveur l’apprend tout de suite');
  for (const command of each) command();
  assert.equal(commands().length, each.length);
});

test('réglages de KaraFun : rien de conclu des droits reçus avant que KaraFun ait accepté le nom', async t => {
  mockTime(t);
  const { bridge, ws, alive } = await namedLate(t);
  const rights = on => ws.receive({ type: 'remote.PermissionsUpdateEvent', payload: { permissions: { viewQueue: true, addToQueue: on,
    manageQueue: on, managePlayback: on, manageVolumes: on, sendPhotos: on } } });
  rights(false); // ceux d'un participant sans nom
  ws.receive({ type: 'remote.PreferencesUpdateEvent', payload: { preferences: { askOptions: true, singerRotation: false } } });
  ws.receive({ ...USED, id: 1 });
  alive(30000);
  assert.equal(bridge.settingsIssues(), null, 'nom refusé : la file n’est pas accusée de ne pas être administrateur');
  assert.equal(bridge.rightsPending, true);
  assert.equal(bridge.queueRefusal(), null, 'ni ses retraits donnés pour refusés faute d’administrateur');
  assert.deepEqual(bridge.songSettingsState().permissions, { manageVolumes: null, manageQueue: null }, 'ni ses réglages de titre');
  assert.throws(() => bridge.setQueueItemOptions('q1', { singer: 'Léa' }), /n’a pas encore accepté le nom/);
  ws.receive({ type: 'remote.UsernameUpdateEvent', payload: { username: bridge.username } });
  assert.equal(bridge.settingsIssues(), null, 'nom accepté : ses propres droits vont arriver');
  t.mock.timers.tick(10);
  rights(true);
  assert.equal(bridge.rightsPending, false);
  assert.deepEqual(bridge.settingsIssues(), []);
  assert.deepEqual(bridge.songSettingsState().permissions, { manageVolumes: true, manageQueue: true });
  assert.equal(bridge.guestRights, null, 'et rien n’est retenu sur les invités');
});

test('réglages de KaraFun : nom accepté sans nouveaux droits, la file n’est pas administrateur', async t => {
  mockTime(t);
  const { bridge, ws, alive } = await namedLate(t);
  ws.receive({ type: 'remote.PermissionsUpdateEvent', payload: { permissions: { viewQueue: true, addToQueue: false,
    manageQueue: false, managePlayback: false, manageVolumes: false, sendPhotos: false } } });
  ws.receive({ type: 'remote.PreferencesUpdateEvent', payload: { preferences: { askOptions: true, singerRotation: false } } });
  ws.receive({ ...USED, id: 1 });
  alive(30000);
  ws.receive({ type: 'remote.UsernameUpdateEvent', payload: { username: bridge.username } });
  alive(3000);
  assert.deepEqual(bridge.settingsIssues().map(issue => issue.key), ['admin']);
  assert.match(bridge.queueRefusal().why, /n’est pas administrateur$/);
  assert.deepEqual(bridge.songSettingsState().permissions, { manageVolumes: false, manageQueue: false });
});

test('réponse au nom d’un autre participant : les commandes attendent toujours', async t => {
  mockTime(t);
  const { bridge, ws } = await namedLate(t);
  ws.receive({ type: 'remote.UsernameUpdateEvent', payload: { username: 'Quelqu’un-d’autre' } });
  assert.equal(bridge.awaitingName, true);
  ws.receive({ id: 1, type: 'remote.UpdateUsernameResponse', payload: {} });
  assert.equal(bridge.awaitingName, false);
});

test('KaraFun muet sur le nom : commandes permises après 8 s, comme avant', async t => {
  mockTime(t);
  const { bridge, commands, alive } = await namedLate(t);
  alive(7000);
  assert.throws(() => bridge.play(), /n’a pas encore accepté le nom/);
  let changes = 0;
  bridge.on('change', () => changes++);
  alive(1000);
  assert.equal(bridge.awaitingName, false);
  assert.ok(changes > 0);
  bridge.play();
  assert.deepEqual(commands(), ['remote.PlayRequest']);
});

test('nom refusé pour une autre raison : les commandes ne sont pas retenues sans fin', async t => {
  mockTime(t);
  const { bridge, ws } = await namedLate(t);
  ws.receive({ id: 1, type: 'Error', payload: { type: 1, message: 'Invalid username' } });
  assert.equal(bridge.awaitingName, false);
  assert.match(bridge.lastError, /Invalid username/);
});

test('conflit de nom puis KaraFun muet : le nom est redemandé, et change vers 2 min', async t => {
  mockTime(t);
  const { bridge, ws, alive } = await namedLate(t);
  const name = bridge.username;
  ws.receive({ ...USED, id: 1 });
  alive(60000);
  assert.ok(nameRequests(ws).length >= 5, 'le même nom est redemandé malgré le silence');
  assert.equal(bridge.username, name);
  assert.equal(bridge.connectionState().nameConflict.tries, 1, 'un silence n’est pas un refus');
  alive(70000);
  assert.notEqual(bridge.username, name, 'jamais une file retenue sans fin');
  assert.deepEqual(nameRequests(ws).at(-1).payload, { username: bridge.username });
});

test('reconnexion : le nom est de nouveau attendu avant toute commande', async t => {
  mockTime(t);
  const { env, bridge, ws } = await namedLate(t);
  ws.receive({ type: 'remote.UsernameUpdateEvent', payload: { username: bridge.username } });
  assert.equal(bridge.awaitingName, false);
  ws.serverClose(1006);
  assert.throws(() => bridge.play(), /Pas connecté/);
  t.mock.timers.tick(3000);
  await flush();
  const again = env.sockets[1];
  again.open();
  again.receive({ type: 'core.AuthenticatedEvent', payload: {} });
  again.receive({ type: 'remote.StatusEvent', payload: { status: { state: 1 } } });
  again.receive({ type: 'remote.QueueEvent', payload: { queue: { items: [] } } });
  assert.throws(() => bridge.play(), /n’a pas encore accepté le nom/);
});

// ---------------------------------------------------------------------------
// Un seul programme par dossier data/
// ---------------------------------------------------------------------------

test('verrou du dossier data/ : un second programme prend un nom provisoire', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karafun-verrou-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const file = path.join(dir, 'data', 'karafun-login.json');
  const lines = [];
  const first = new KaraFunBridge({ identityFile: file, lockOwner: { port: 3000 }, log: l => lines.push(l) });
  assert.equal(first.identityLock.ok, true);
  const name = first.username;
  const second = new KaraFunBridge({ identityFile: file, log: l => lines.push(l),
    lockOwner: { pid: process.pid + 1, port: 3010, alive: () => true } });
  assert.equal(second.identityLock.ok, false);
  assert.deepEqual(second.identityLock.holder, { pid: process.pid, port: 3000 });
  assert.match(second.identityNotice, /Une autre File karaoké tourne déjà depuis ce dossier \(port 3000\)/);
  assert.equal(second.identityFile, null, 'le nom provisoire n’est pas gardé');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).suffix, Number(name.slice(-4)), 'le nom du premier reste intact');
  assert.equal(lines.length, 1);
  second.releaseIdentity();
  assert.ok(fs.existsSync(`${file}.lock`), 'le second ne libère pas le verrou du premier');
  first.releaseIdentity();
  assert.equal(fs.existsSync(`${file}.lock`), false);
  first.releaseIdentity();
});

test('verrou abandonné, illisible ou dossier impossible : la file démarre quand même', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karafun-verrou-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const file = path.join(dir, 'karafun-login.json');
  const now = () => new Date().toISOString();
  fs.writeFileSync(`${file}.lock`, JSON.stringify({ pid: 999999, port: 3000, at: now() }));
  const stale = lockIdentity(file, { pid: 42, alive: () => false });
  assert.equal(stale.ok, true, 'programme arrêté brutalement : verrou repris');
  assert.equal(JSON.parse(fs.readFileSync(`${file}.lock`, 'utf8')).pid, 42);
  assert.equal(lockIdentity(file, { pid: 42 }).ok, true, 'même processus : verrou à lui');
  fs.writeFileSync(`${file}.lock`, 'pas du json');
  assert.equal(lockIdentity(file, { pid: 43 }).ok, true, 'verrou illisible : repris');
  fs.writeFileSync(`${file}.lock`, JSON.stringify({ pid: 2 ** 22 + 12345, at: now() }));
  const owner = lockIdentity(file, { pid: 44 });
  assert.equal(owner.ok, true, 'processus inexistant : verrou repris');
  owner.release();
  fs.writeFileSync(`${file}.lock`, JSON.stringify({ pid: 7, at: new Date(Date.now() - 91000).toISOString() }));
  assert.equal(lockIdentity(file, { pid: 46, alive: () => true }).ok, true,
    'verrou plus rafraîchi depuis 90 s : repris, même si le numéro de processus sert ailleurs');
  const blocker = path.join(dir, 'fichier');
  fs.writeFileSync(blocker, 'x');
  const free = lockIdentity(path.join(blocker, 'sous', 'karafun-login.json'), { pid: 45 });
  assert.equal(free.ok, true, 'dossier impossible à écrire : pas de garde');
  free.release();
});

test('verrou rafraîchi toutes les 30 s tant que la file tourne', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-10-03T20:00:00Z') });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karafun-verrou-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const file = path.join(dir, 'karafun-login.json');
  const lock = lockIdentity(file, { pid: 50, port: 3000 });
  t.mock.timers.tick(30000);
  assert.equal(JSON.parse(fs.readFileSync(`${file}.lock`, 'utf8')).at, '2026-10-03T20:00:30.000Z');
  assert.equal(lockIdentity(file, { pid: 51, alive: () => true }).ok, false, 'verrou frais d’un programme vivant : respecté');
  fs.writeFileSync(`${file}.lock`, JSON.stringify({ pid: 52, at: '2026-10-03T20:00:30.000Z' }));
  t.mock.timers.tick(30000);
  assert.equal(JSON.parse(fs.readFileSync(`${file}.lock`, 'utf8')).pid, 52, 'le verrou d’un autre n’est pas écrasé');
  lock.release();
  assert.ok(fs.existsSync(`${file}.lock`), 'ni supprimé');
});
