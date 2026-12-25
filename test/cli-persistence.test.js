'use strict';
// Petits outils en ligne de commande et cas limites de la sauvegarde :
// - stop.js (ARRETER.bat) : fichier de session absent ou abîmé, arrêt accepté
//   avec l'en-tête x-helper-stop, arrêt refusé par le serveur ;
// - start-evening.js (DEMARRER.bat) : KaraFun lancé ou non, introuvable,
//   état inconnu, file déjà ouverte, port 3000 pris par un autre programme ;
// - night-state.js : photos enregistrées à part, écritures interrompues et
//   champs abîmés d'une sauvegarde, refusés avec un message en français.
// Aucun port fixe : le faux serveur d'arrêt écoute sur un port éphémère, le
// vrai KaraFun et le vrai serveur ne sont jamais lancés.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { Scheduler, DEFER_MAX } = require('../scheduler');
const { TableAccess } = require('../table-access');
const { NightStateStore, snapshotNight, restoreNight } = require('../night-state');

const root = path.join(__dirname, '..');
// start-evening.js lit PORT (issue #26) : les tests de DEMARRER faits dans ce
// processus supposent PORT absent, comme les enfants (childEnv).
delete process.env.PORT;
const FAKE_SECRET = '123456-faux-secret';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-cli-persistance-'));
process.on('exit', () => {
  // Dossier créé exclusivement sous le répertoire temporaire du test.
  if (path.resolve(work).startsWith(path.resolve(os.tmpdir()) + path.sep)) {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
});
let serial = 0;
const freshDir = name => fs.mkdtempSync(path.join(work, `${name}-${++serial}-`));

// Environnement propre pour les processus enfants : pas de proxy, pas de
// chemins Windows hérités. NODE_V8_COVERAGE est conservé pour la couverture.
function childEnv(extra) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(https?_proxy|no_proxy|all_proxy|node_use_env_proxy)$/i.test(name) ||
      ['KARAFUN_EXE', 'ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA', 'NODE_TEST_CONTEXT', 'PORT'].includes(name)) delete env[name];
  }
  return { ...env, ...extra };
}

function runNode(args, env) {
  return new Promise(resolve => {
    childProcess.execFile(process.execPath, args, { cwd: work, env: childEnv(env), timeout: 15000 },
      (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }));
  });
}

// ---------------------------------------------------------------------------
// stop.js : le vrai fichier est exécuté (pour la couverture), mais son dossier
// data/ est redirigé vers un dossier temporaire par un module préchargé.
// ---------------------------------------------------------------------------
const stopPreload = path.join(work, 'stop-preload.js');
fs.writeFileSync(stopPreload, `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const realData = path.join(process.env.STOP_ROOT, 'data') + path.sep;
const redirect = p => typeof p === 'string' && p.startsWith(realData) ?
  path.join(process.env.STOP_DATA, p.slice(realData.length)) : p;
for (const name of ['existsSync', 'readFileSync']) {
  const original = fs[name];
  fs[name] = (file, ...rest) => original.call(fs, redirect(file), ...rest);
}
`);

function runStop(dataDir, args = [], env = {}) {
  return runNode(['--require', stopPreload, path.join(root, 'stop.js'), ...args],
    { STOP_ROOT: root, STOP_DATA: dataDir, ...env });
}

// Faux serveur de la file : n'écoute que sur 127.0.0.1, port choisi par le système.
async function shutdownServer(status) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, key: req.headers['x-helper-stop'], body });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(status === 200 ? '{"ok":true}' : '{"error":"Arrêt réservé à ce PC."}');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { requests, port: server.address().port, close: () => new Promise(r => server.close(r)) };
}

test('ARRETER : sans fichier de session, le bar est invité à fermer la fenêtre noire', async () => {
  const data = freshDir('arret-absent');
  const result = await runStop(data, ['--port', '3000']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Impossible d’arrêter la file karaoké : La file karaoké ne semble pas lancée par cette version\. Ferme sa fenêtre noire avec Ctrl\+C\./);
  assert.equal(result.stdout, '');
});

test('ARRETER : un fichier de session abîmé est refusé sans rien contacter', async () => {
  const server = await shutdownServer(200);
  try {
    for (const runtime of [{ port: String(server.port), secret: FAKE_SECRET }, { port: server.port },
      { port: server.port, secret: 123456 }, { port: 12.5, secret: FAKE_SECRET }]) {
      const data = freshDir('arret-invalide');
      fs.writeFileSync(path.join(data, 'runtime-3000.json'), JSON.stringify(runtime));
      const result = await runStop(data, ['--port', '3000']);
      assert.equal(result.code, 1, JSON.stringify(runtime));
      assert.match(result.stderr, /Impossible d’arrêter la file karaoké : Fichier de session invalide\./);
    }
    const data = freshDir('arret-json');
    fs.writeFileSync(path.join(data, 'runtime-3000.json'), '{ pas du json');
    const result = await runStop(data, ['--port', '3000']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^Impossible d’arrêter la file karaoké : /, 'JSON illisible : message lisible, pas de pile');
    assert.equal(server.requests.length, 0, 'aucune demande d’arrêt avec un fichier invalide');
  } finally { await server.close(); }
});

test('ARRETER : demande POST /internal/shutdown avec le secret de session, puis confirmation', async () => {
  const server = await shutdownServer(200);
  try {
    const data = freshDir('arret-ok');
    fs.writeFileSync(path.join(data, 'runtime-3000.json'), JSON.stringify({ port: server.port, secret: FAKE_SECRET }));
    // Sans --port, ARRETER.bat vise la file du port 3000.
    const result = await runStop(data);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /La file karaoké s’arrête\. Tu peux ensuite relancer DEMARRER\.bat\./);
    assert.equal(result.stderr, '');
    assert.equal(server.requests.length, 1);
    assert.deepEqual(server.requests[0], { method: 'POST', url: '/internal/shutdown', key: FAKE_SECRET, body: '' });
  } finally { await server.close(); }
});

test('ARRETER : --port choisit le fichier de session de cette file', async () => {
  const server = await shutdownServer(200);
  try {
    const data = freshDir('arret-port');
    fs.writeFileSync(path.join(data, 'runtime-3000.json'), JSON.stringify({ port: 1, secret: 'mauvaise-file' }));
    fs.writeFileSync(path.join(data, 'runtime-3456.json'), JSON.stringify({ port: server.port, secret: FAKE_SECRET }));
    const result = await runStop(data, ['--port', '3456']);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].key, FAKE_SECRET);
  } finally { await server.close(); }
});

test('ARRETER : un refus du serveur affiche son code HTTP', async () => {
  const server = await shutdownServer(403);
  try {
    const data = freshDir('arret-refus');
    fs.writeFileSync(path.join(data, 'runtime-3000.json'), JSON.stringify({ port: server.port, secret: FAKE_SECRET }));
    const result = await runStop(data, ['--port', '3000']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Impossible d’arrêter la file karaoké : Arrêt refusé \(HTTP 403\)\./);
    assert.doesNotMatch(result.stdout, /s’arrête/);
    assert.equal(server.requests.length, 1);
  } finally { await server.close(); }
});

test('ARRETER : un port invalide est refusé avant toute lecture', async () => {
  const data = freshDir('arret-port-invalide');
  for (const port of ['0', '70000', 'abc']) {
    const result = await runStop(data, ['--port', port]);
    assert.notEqual(result.code, 0, port);
    assert.match(result.stderr, /Port invalide\./, port);
  }
});

// Issue #26 : sans --port, ARRETER suit PORT comme server.js ; --port prime ;
// lecture stricte par Number, jamais de port deviné.
test('ARRETER C1 : PORT choisit le fichier de session sans --port', async () => {
  const server = await shutdownServer(200);
  try {
    const data = freshDir('arret-env-port');
    fs.writeFileSync(path.join(data, 'runtime-3000.json'), JSON.stringify({ port: 1, secret: 'mauvaise-file' }));
    fs.writeFileSync(path.join(data, 'runtime-3456.json'), JSON.stringify({ port: server.port, secret: FAKE_SECRET }));
    const result = await runStop(data, [], { PORT: '3456' });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /La file karaoké s’arrête\./);
    assert.deepEqual(server.requests, [{ method: 'POST', url: '/internal/shutdown', key: FAKE_SECRET, body: '' }]);
  } finally { await server.close(); }
});

test('ARRETER C2 : --port prime sur PORT', async () => {
  const server = await shutdownServer(200);
  try {
    const data = freshDir('arret-port-prime');
    fs.writeFileSync(path.join(data, 'runtime-3000.json'), JSON.stringify({ port: 1, secret: 'mauvaise-file' }));
    fs.writeFileSync(path.join(data, 'runtime-3456.json'), JSON.stringify({ port: server.port, secret: FAKE_SECRET }));
    const result = await runStop(data, ['--port', '3456'], { PORT: '3000' });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].key, FAKE_SECRET);
  } finally { await server.close(); }
});

test('ARRETER C3 : PORT et --port mal formés refusés, aucune demande envoyée', async () => {
  const server = await shutdownServer(200);
  try {
    const data = freshDir('arret-port-strict');
    for (const port of [3, 3000, 3456]) {
      fs.writeFileSync(path.join(data, `runtime-${port}.json`), JSON.stringify({ port: server.port, secret: FAKE_SECRET }));
    }
    const cases = [[[], { PORT: 'abc' }], [[], { PORT: '3456abc' }], [[], { PORT: '3.5' }],
      [['--port', '3000abc'], {}], [['--port', '3.5'], {}]];
    for (const [args, env] of cases) {
      const label = JSON.stringify({ args, env });
      const result = await runStop(data, args, env);
      assert.notEqual(result.code, 0, label);
      assert.match(result.stderr, /Port invalide\./, label);
    }
    assert.equal(server.requests.length, 0, 'aucun port deviné (parseInt aurait lu 3, 3000 ou 3456)');
  } finally { await server.close(); }
});

// ---------------------------------------------------------------------------
// start-evening.js : fonctions exportées testées dans ce processus, puis
// main() exécuté dans un enfant avec un Windows simulé.
// ---------------------------------------------------------------------------
function loadStartEvening(execFileStub) {
  const original = childProcess.execFile;
  childProcess.execFile = execFileStub;
  try {
    delete require.cache[require.resolve('../start-evening')];
    return require('../start-evening');
  } finally { childProcess.execFile = original; }
}

test('DEMARRER : détection de KaraFun par Get-Process (lancé, fermé, inconnu)', async () => {
  const calls = [];
  let answer;
  const { karafunRunning } = loadStartEvening((file, args, options, callback) => {
    calls.push({ file, args, options });
    setImmediate(() => answer(callback));
  });
  answer = cb => cb(null, ' 2\r\n');
  assert.equal(await karafunRunning(), true, 'deux fenêtres KaraFun : déjà lancé');
  assert.equal(calls[0].file, 'powershell.exe');
  assert.ok(calls[0].args.includes('-NonInteractive'));
  assert.match(calls[0].args.at(-1), /Get-Process -Name KaraFun/);
  assert.equal(calls[0].options.windowsHide, true, 'aucune fenêtre PowerShell visible au bar');
  assert.equal(calls[0].options.timeout, 5000);
  answer = cb => cb(null, '0\r\n');
  assert.equal(await karafunRunning(), false, 'aucun processus : KaraFun fermé');
  answer = cb => cb(null, '');
  assert.equal(await karafunRunning(), false);
  answer = cb => cb(Object.assign(new Error('Accès refusé'), { code: 'EPERM' }), '');
  assert.equal(await karafunRunning(), null, 'PowerShell refusé : état inconnu, pas de lancement à l’aveugle');
});

test('DEMARRER : reconnaît sa propre file sur le port 3000 et refuse un autre programme', async () => {
  const { helperRunning } = loadStartEvening(() => {});
  const originalFetch = globalThis.fetch;
  const seen = [];
  let reply;
  globalThis.fetch = async (url, init) => { seen.push({ url, redirect: init.redirect }); return reply(); };
  try {
    reply = () => ({ status: 302, headers: new Headers({ location: '/staff?key=123456' }) });
    assert.equal(await helperRunning(), true);
    assert.deepEqual(seen[0], { url: 'http://localhost:3000/', redirect: 'manual' },
      'la redirection vers la page du bar n’est pas suivie');
    reply = () => ({ status: 302, headers: new Headers({ location: '/ailleurs' }) });
    await assert.rejects(helperRunning(), /Le port 3000 est utilisé par un autre programme\./);
    reply = () => ({ status: 200, headers: new Headers() });
    await assert.rejects(helperRunning(), /Le port 3000 est utilisé par un autre programme\./);
    reply = () => { throw new TypeError('fetch failed'); };
    assert.equal(await helperRunning(), false, 'rien n’écoute : la file peut démarrer');
  } finally { globalThis.fetch = originalFetch; }
});

// Plan du 8 novembre, A3 : pendant la réparation de la soirée en cours, la
// file a pris son port mais ne répond pas avant la fin de startNight(). Une
// connexion acceptée sans réponse en 2 s (TimeoutError) ne vaut « démarre
// déjà » que si le fichier d'arrêt est celui d'une file vivante de ce port, à
// starting: true ; vivante sans starting, elle tourne (passe des soirées
// closes) : page du bar ; sinon, le port est à un autre programme. Le
// fichier vient d'un dossier temporaire, jamais de data/ du dépôt.
const timeoutError = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');
// Pid d'un processus fini (process.kill(pid, 0) lève ESRCH).
const deadPid = () => childProcess.spawnSync(process.execPath, ['-e', '']).pid;

test('A3 : DEMARRER, connexion acceptée sans réponse en 2 s (TimeoutError) : « démarre déjà » seulement avec le fichier d’arrêt d’une file vivante de ce port à starting ; sans starting, la file tourne ; sans fichier, illisible, d’un autre port ou d’un pid mort, port pris', async () => {
  const { helperRunning } = loadStartEvening(() => {});
  const originalFetch = globalThis.fetch;
  const dir = freshDir('demarre-deja');
  const runtimeFile = path.join(dir, 'runtime-3000.json');
  const write = runtime => fs.writeFileSync(runtimeFile, typeof runtime === 'string' ? runtime : JSON.stringify(runtime));
  const taken = /^Error: Le port 3000 est utilisé par un autre programme\.$/;
  try {
    globalThis.fetch = async () => { throw timeoutError(); };
    await assert.rejects(helperRunning(3000, { runtimeFile }), taken, 'sans fichier');
    write({ pid: process.pid, port: 3000, secret: FAKE_SECRET, starting: true });
    assert.equal(await helperRunning(3000, { runtimeFile }), 'starting', 'fichier de ce processus, starting');
    write({ pid: process.pid, port: 3000, secret: FAKE_SECRET });
    assert.equal(await helperRunning(3000, { runtimeFile }), true, 'pid vivant sans starting : la file tourne');
    write({ pid: deadPid(), port: 3000, secret: FAKE_SECRET, starting: true });
    await assert.rejects(helperRunning(3000, { runtimeFile }), taken, 'pid mort');
    write({ pid: process.pid, port: 3001, secret: FAKE_SECRET, starting: true });
    await assert.rejects(helperRunning(3000, { runtimeFile }), taken, 'fichier d’un autre port');
    write('{ pas du json');
    await assert.rejects(helperRunning(3000, { runtimeFile }), taken, 'fichier illisible');
    write({ pid: String(process.pid), port: 3000, secret: FAKE_SECRET, starting: true });
    await assert.rejects(helperRunning(3000, { runtimeFile }), taken, 'pid qui n’est pas un nombre');
    // Rien n'écoute (connexion refusée) : la file peut démarrer, sans lire le fichier.
    write({ pid: process.pid, port: 3000, secret: FAKE_SECRET, starting: true });
    globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
    assert.equal(await helperRunning(3000, { runtimeFile }), false);
  } finally { globalThis.fetch = originalFetch; }
});

// Faux serveur qui accepte la connexion sans jamais répondre, comme une file
// dont la boucle est prise par startNight() : sur 127.0.0.1 et, si la machine
// l'a, sur [::1] au même port (localhost peut s'y résoudre d'abord).
async function silentServer() {
  const sockets = new Set();
  const listen = host => new Promise((resolve, reject) => {
    const server = require('node:net').createServer(socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
    server.once('error', reject);
    server.listen(host === '127.0.0.1' ? 0 : listen.port, host, () => resolve(server));
  });
  const v4 = await listen('127.0.0.1');
  listen.port = v4.address().port;
  const servers = [v4];
  try { servers.push(await listen('::1')); } catch (_) { /* pas d'IPv6 sur cette machine */ }
  return { port: listen.port, close: async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  } };
}

const startingPreload = path.join(work, 'starting-preload.js');
fs.writeFileSync(startingPreload, `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
// Aucun programme du poste : KaraFun est dit déjà ouvert, tout lancement fait échouer l'essai.
const cp = require('node:child_process');
cp.execFile = (file, args, options, callback) => setImmediate(callback, null, '1');
cp.spawn = file => { throw new Error('programme lancé : ' + file); };
// data/ de la copie redirigé vers le dossier d'essai (comme stopPreload).
const realData = path.join(process.env.STOP_ROOT, 'data') + path.sep;
const redirect = p => typeof p === 'string' && p.startsWith(realData) ? path.join(process.env.STOP_DATA, p.slice(realData.length)) : p;
for (const name of ['existsSync', 'readFileSync']) {
  const original = fs[name];
  fs[name] = (file, ...rest) => original.call(fs, redirect(file), ...rest);
}
// Aucun second serveur : son chargement est noté, jamais fait.
const load = Module._load;
Module._load = function (request, parent) {
  if (request === './server' && parent && /start-evening\\.js$/.test(parent.filename)) {
    fs.appendFileSync(process.env.STOP_EVENTS, 'server\\n');
    return {};
  }
  return load.apply(this, arguments);
};
`);

test('A3 : DEMARRER face à une file qui a pris son port sans répondre : sans fichier d’arrêt, code 1 et port pris ; avec celui d’une file vivante à starting, « démarre déjà », code 0 ; aucun second serveur', async () => {
  const silent = await silentServer();
  try {
    const run = async runtime => {
      const data = freshDir('demarre-data');
      const events = path.join(data, 'events.txt');
      fs.writeFileSync(events, '');
      if (runtime) fs.writeFileSync(path.join(data, `runtime-${silent.port}.json`), JSON.stringify(runtime));
      const result = await runNode(['--require', startingPreload, path.join(root, 'start-evening.js'), '--port', String(silent.port)],
        { STOP_ROOT: root, STOP_DATA: data, STOP_EVENTS: events, KARAFUN_EXE: process.execPath });
      assert.doesNotMatch(result.stdout, /KaraFun démarre/, 'le KaraFun du poste n’est jamais ouvert par un essai');
      result.servers = fs.readFileSync(events, 'utf8').split('\n').filter(Boolean).length;
      return result;
    };
    // Les deux lancements en même temps : chacun attend les 2 s de helperRunning.
    const [refused, starting] = await Promise.all([run(null), run({ pid: process.pid, port: silent.port, secret: FAKE_SECRET, starting: true })]);
    let result = refused;
    assert.equal(result.code, 1, result.stderr);
    assert.equal(result.stderr, `Démarrage impossible : Le port ${silent.port} est utilisé par un autre programme.\n`);
    assert.equal(result.servers, 0, 'aucun second serveur');
    result = starting;
    assert.equal(result.code, 0, result.stderr);
    assert.ok(result.stdout.includes('La file karaoké démarre déjà : la page du bar s’ouvrira dans un instant.'), result.stdout);
    assert.doesNotMatch(result.stdout, /La file karaoké démarre\. /, 'pas de démarrage');
    assert.equal(result.servers, 0, 'aucun second serveur');
  } finally { await silent.close(); }
});

const eveningPreload = path.join(work, 'evening-preload.js');
fs.writeFileSync(eveningPreload, `'use strict';
const fs = require('node:fs');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const cp = require('node:child_process');
const scenario = JSON.parse(process.env.EVENING_SCENARIO);
// Windows may restore ProgramFiles when a child starts, even when its env
// overrides it. Reapply the empty paths inside this simulated scenario.
if (scenario.noKaraFunInstalled) {
  const empty = require('node:path').dirname(process.env.EVENING_EVENTS);
  process.env.ProgramFiles = empty;
  process.env['ProgramFiles(x86)'] = empty;
  process.env.LOCALAPPDATA = empty;
  delete process.env.KARAFUN_EXE;
}
const log = event => fs.appendFileSync(process.env.EVENING_EVENTS, JSON.stringify(event) + '\\n');
if (scenario.platform) Object.defineProperty(process, 'platform', { value: scenario.platform });
cp.execFile = (file, args, options, callback) => {
  log({ type: 'execFile', file });
  setImmediate(() => scenario.running === 'error' ? callback(new Error('refusé'), '') : callback(null, String(scenario.running)));
};
cp.spawn = (file, args, options) => {
  log({ type: 'spawn', file, args, detached: options.detached });
  const child = new EventEmitter();
  child.unref = () => { log({ type: 'unref', file }); };
  // Programme absent (scenario.spawnError) : erreur asynchrone, comme le vrai spawn.
  if (scenario.spawnError === file) {
    setImmediate(() => child.emit('error', Object.assign(new Error('spawn ' + file + ' ENOENT'), { code: 'ENOENT' })));
  }
  return child;
};
globalThis.fetch = async (url, init) => {
  log({ type: 'fetch', url, redirect: init.redirect });
  if (scenario.helper === 'absent') throw new TypeError('fetch failed');
  if (scenario.helper === 'file') return { status: 302, headers: new Headers({ location: '/staff?key=123456' }) };
  return { status: 200, headers: new Headers() };
};
const load = Module._load;
Module._load = function (request, parent) {
  if (request === './server' && parent && /start-evening\\.js$/.test(parent.filename)) {
    log({ type: 'server' });
    return {};
  }
  return load.apply(this, arguments);
};
`);

async function runEvening(scenario, env = {}, args = []) {
  const events = path.join(freshDir('demarrer'), 'events.jsonl');
  fs.writeFileSync(events, '');
  const result = await runNode(['--require', eveningPreload, path.join(root, 'start-evening.js'), ...args],
    { EVENING_SCENARIO: JSON.stringify(scenario), EVENING_EVENTS: events, ...env });
  result.events = fs.readFileSync(events, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  return result;
}

test('DEMARRER sous Windows : KaraFun fermé et installé est lancé, puis la file démarre', async () => {
  const result = await runEvening({ platform: 'win32', running: 0, helper: 'absent' },
    { KARAFUN_EXE: process.execPath });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /KaraFun démarre\. Active sa télécommande si elle ne l’est pas déjà\./);
  assert.match(result.stdout, /La file karaoké démarre\. Si le code KaraFun a changé, saisis-le sur la page du bar\./);
  const types = result.events.map(event => event.type);
  assert.deepEqual(types, ['execFile', 'spawn', 'unref', 'fetch', 'server']);
  assert.equal(result.events[0].file, 'powershell.exe');
  assert.deepEqual(result.events[1], { type: 'spawn', file: process.execPath, args: [], detached: true },
    'KaraFun est lancé détaché : fermer la fenêtre noire ne le ferme pas');
});

test('DEMARRER sous Windows : KaraFun introuvable, le bar est invité à l’ouvrir', async () => {
  const empty = freshDir('sans-karafun');
  const result = await runEvening({ platform: 'win32', running: 0, helper: 'absent', noKaraFunInstalled: true },
    { ProgramFiles: empty, LOCALAPPDATA: empty });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /KaraFun introuvable aux emplacements habituels : ouvre-le manuellement, puis active sa télécommande\./);
  assert.ok(!result.events.some(event => event.type === 'spawn'), 'aucun programme lancé au hasard');
  assert.ok(result.events.some(event => event.type === 'server'), 'la file démarre quand même');
});

test('DEMARRER sous Windows : état de KaraFun inconnu, aucun second KaraFun lancé', async () => {
  const result = await runEvening({ platform: 'win32', running: 'error', helper: 'absent' },
    { KARAFUN_EXE: process.execPath });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Ouvre KaraFun manuellement si sa fenêtre ne s’affiche pas\./);
  assert.ok(!result.events.some(event => event.type === 'spawn'));
});

test('DEMARRER : KaraFun et la file déjà ouverts, seule la page du bar s’ouvre', async () => {
  const result = await runEvening({ platform: 'win32', running: 1, helper: 'file' },
    { KARAFUN_EXE: process.execPath });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /La file karaoké tourne déjà : ouverture de la page du bar\./);
  assert.doesNotMatch(result.stdout, /KaraFun démarre|La file karaoké démarre/);
  const spawns = result.events.filter(event => event.type === 'spawn');
  assert.deepEqual(spawns, [{ type: 'spawn', file: 'cmd.exe', args: ['/c', 'start', '', 'http://localhost:3000/'], detached: true }]);
  assert.ok(!result.events.some(event => event.type === 'server'), 'pas de second serveur sur le même port');
});

test('DEMARRER hors Windows : pas de PowerShell ; port 3000 pris par un autre programme', async () => {
  const result = await runEvening({ platform: 'linux', helper: 'autre' });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Démarrage impossible : Le port 3000 est utilisé par un autre programme\./);
  assert.ok(!result.events.some(event => event.type === 'execFile'), 'Get-Process n’est appelé que sous Windows');
  assert.ok(!result.events.some(event => event.type === 'server'));
});

// Issue #26 : page du bar ouverte seulement sous Windows, échecs de lancement
// expliqués sans trace de pile, port suivi comme server.js.
const stackLine = /^\s+at /m;

test('DEMARRER C4 hors Windows : file déjà ouverte, l’adresse est donnée, rien n’est lancé', async () => {
  const result = await runEvening({ platform: 'linux', helper: 'file' });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes('La file karaoké tourne déjà : ouvre la page du bar à l’adresse http://localhost:3000/.'), result.stdout);
  assert.ok(!result.events.some(event => event.type === 'spawn'), 'ni cmd.exe ni autre programme');
  assert.ok(!result.events.some(event => event.type === 'server'));
});

test('DEMARRER C5 : cmd.exe absent, le bar ouvre l’adresse lui-même', async () => {
  const result = await runEvening({ platform: 'win32', running: 1, helper: 'file', spawnError: 'cmd.exe' });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, 'Ouverture de la page du bar impossible (ENOENT) : ouvre http://localhost:3000/ dans ton navigateur.\n');
  assert.doesNotMatch(result.stderr, stackLine);
  assert.match(result.stdout, /La file karaoké tourne déjà : ouverture de la page du bar\./);
});

test('DEMARRER C6 : KaraFun impossible à lancer, la file démarre quand même', async () => {
  const result = await runEvening({ platform: 'win32', running: 0, helper: 'absent', spawnError: process.execPath },
    { KARAFUN_EXE: process.execPath });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stderr.includes('KaraFun n’a pas pu être lancé (ENOENT) : ouvre-le manuellement, puis active sa télécommande.'), result.stderr);
  assert.doesNotMatch(result.stderr, stackLine);
  assert.equal(result.events.filter(event => event.type === 'server').length, 1);
});

test('DEMARRER C7 : port du bar suivi depuis PORT, --port prime', async () => {
  let result = await runEvening({ platform: 'linux', helper: 'absent' }, { PORT: '3456' });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.events.filter(event => event.type === 'fetch').map(event => event.url), ['http://localhost:3456/']);
  result = await runEvening({ platform: 'linux', helper: 'absent' }, { PORT: '3456' }, ['--port', '3457']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.events.filter(event => event.type === 'fetch').map(event => event.url), ['http://localhost:3457/']);
  result = await runEvening({ platform: 'linux', helper: 'autre' }, { PORT: '3456' });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Démarrage impossible : Le port 3456 est utilisé par un autre programme\./);
  assert.ok(!result.events.some(event => event.type === 'server'));
});

test('DEMARRER C8 : port invalide refusé avant toute détection ni lancement', async () => {
  const result = await runEvening({ platform: 'win32', running: 0, helper: 'absent' },
    { KARAFUN_EXE: process.execPath }, ['--port', 'abc']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Démarrage impossible : Port invalide\./);
  assert.doesNotMatch(result.stderr, stackLine);
  assert.deepEqual(result.events.filter(event => ['execFile', 'fetch', 'spawn', 'server'].includes(event.type)), []);
});

const fetchOnlyPreload = path.join(work, 'fetch-only-preload.js');
fs.writeFileSync(fetchOnlyPreload, `'use strict';
globalThis.fetch = async () => ({ status: 302, headers: new Headers({ location: '/staff?key=123456' }) });
`);

test('DEMARRER C9 hors Windows : vrai spawn, file déjà ouverte, sortie propre',
  { skip: process.platform === 'win32' && 'le vrai cmd.exe ouvrirait un navigateur sur la machine de CI' }, async () => {
    const result = await runNode(['--require', fetchOnlyPreload, path.join(root, 'start-evening.js')], {});
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /La file karaoké tourne déjà : ouvre la page du bar à l’adresse http:\/\/localhost:3000\//);
  });

// Relecture de #26 : bornes de barPort, PORT mal formé, et --port sans valeur
// (ou suivi d'une autre option) refusé même quand PORT est fixé.
test('DEMARRER barPort : bornes 1 à 65535, PORT mal formé, --port sans valeur', () => {
  const { barPort, barUrl } = loadStartEvening(() => {});
  for (const [argv, env] of [[['--port', '0'], {}], [['--port', '65536'], {}], [['--port', '-1'], {}],
    [[], { PORT: 'abc' }], [[], { PORT: '0' }], [['--port'], { PORT: '3456' }], [['--port', '--demo'], { PORT: '3456' }]]) {
    assert.throws(() => barPort(argv, env), /^Error: Port invalide\.$/, JSON.stringify({ argv, env }));
  }
  assert.equal(barPort([], {}), 3000);
  assert.equal(barPort([], { PORT: '' }), 3000);
  assert.equal(barPort(['--port', '65535'], {}), 65535);
  assert.equal(barPort(['--port', '1'], { PORT: '3456' }), 1);
  assert.equal(barUrl(3457), 'http://localhost:3457/');
});

// ---------------------------------------------------------------------------
// night-state.js
// ---------------------------------------------------------------------------
const song = (songId, title) => ({ songId, title, artist: 'Artiste' });
const settings = () => ({ auto: true, autoPlay: false, pushDelaySec: 45, playDelaySec: 8 });
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

function night() {
  const sched = new Scheduler();
  const access = new TableAccess();
  sched.table('1'); sched.setHeadcount('1', 3); access.issue('1');
  const alice = sched.join({ tableId: '1', name: 'Alice', photo: { type: 'image/png', buf: PNG } });
  const bob = sched.join({ tableId: '1', name: 'Bob' });
  sched.chooseSong(alice, song(101, 'Première'), 'append');
  sched.chooseSong(bob, song(102, 'Seconde'), 'append');
  return { sched, access, alice, bob };
}

// Soirée active qui ne doit pas bouger quand une sauvegarde est refusée.
function activeNight() {
  const scheduler = new Scheduler();
  scheduler.table('safe');
  const access = new TableAccess();
  access.issue('safe');
  return { scheduler, access, secret: access.get('safe'), settings: settings() };
}

function assertRefused(snapshot, reason, options = {}) {
  const target = activeNight();
  assert.throws(() => restoreNight(snapshot, { scheduler: target.scheduler, access: target.access,
    settings: target.settings, ...options }), error =>
    error.message === `Sauvegarde de soirée invalide : ${reason}`, reason);
  assert.ok(target.scheduler.table('safe', false), `${reason} : la soirée active reste intacte`);
  assert.equal(target.access.get('safe'), target.secret);
  assert.equal(target.settings.auto, true);
}

function restore(snapshot, options = {}) {
  const scheduler = new Scheduler();
  const result = restoreNight(snapshot, { scheduler, access: new TableAccess(), settings: settings(), ...options });
  return { scheduler, result };
}

function validChange(personId, extra = {}) {
  return { id: 'abcdefabcdef', kind: 'move', personId, name: 'Bob', from: 2, to: 1, at: Date.now(),
    after: 'b'.repeat(64), native: 'a'.repeat(64),
    before: { manualOrder: [], manualOrderActive: false, reservedNext: null }, ...extra };
}

test('Sauvegarde : les photos sont écrites une seule fois à part, puis relues à la reprise', () => {
  const { sched, access, alice } = night();
  const photoDir = path.join(freshDir('photos'), 'photos');
  const expected = `${crypto.createHash('sha256').update(PNG).digest('hex')}.bin`;
  const snapshot = snapshotNight({ scheduler: sched, access, settings: settings(), photoDir });
  const saved = snapshot.scheduler.people.find(p => p.id === alice.id).photo;
  assert.deepEqual(saved, { type: 'image/png', file: expected }, 'la sauvegarde ne contient qu’une référence');
  assert.ok(!JSON.stringify(snapshot).includes(PNG.toString('base64')), 'pas d’image en base64 dans le JSON');
  assert.deepEqual(fs.readFileSync(path.join(photoDir, expected)), PNG);
  assert.deepEqual(fs.readdirSync(photoDir), [expected], 'aucun fichier temporaire laissé');
  assert.equal(snapshot.scheduler.people.find(p => p.id !== alice.id).photo, null);

  const opened = [];
  const openSync = fs.openSync;
  fs.openSync = (file, ...rest) => { opened.push(file); return openSync.call(fs, file, ...rest); };
  try {
    snapshotNight({ scheduler: sched, access, settings: settings(), photoDir });
  } finally { fs.openSync = openSync; }
  assert.deepEqual(opened, [], 'une photo déjà enregistrée n’est pas réécrite à chaque sauvegarde');

  const { scheduler } = restore(snapshot, { photoDir });
  const photo = scheduler.people.get(alice.id).photo;
  assert.equal(photo.type, 'image/png');
  assert.ok(Buffer.isBuffer(photo.buf));
  assert.deepEqual(photo.buf, PNG);
});

test('Sauvegarde : une photo abîmée ou absente est oubliée, la file est conservée', () => {
  const { sched, access, alice } = night();
  const photoDir = freshDir('photos-abimees');
  const snapshot = snapshotNight({ scheduler: sched, access, settings: settings(), photoDir });
  const file = path.join(photoDir, snapshot.scheduler.people.find(p => p.id === alice.id).photo.file);

  fs.writeFileSync(file, Buffer.from('autre image'));
  let restored = restore(snapshot, { photoDir }).scheduler;
  assert.equal(restored.people.get(alice.id).photo, null, 'empreinte différente : photo ignorée');
  assert.deepEqual(restored.Q, sched.Q, 'la file reste entière malgré la photo abîmée');

  fs.writeFileSync(file, Buffer.alloc(400 * 1024 + 1));
  restored = restore(snapshot, { photoDir }).scheduler;
  assert.equal(restored.people.get(alice.id).photo, null, 'fichier trop grand : photo ignorée');

  fs.rmSync(file);
  restored = restore(snapshot, { photoDir }).scheduler;
  assert.equal(restored.people.get(alice.id).photo, null, 'fichier disparu : photo ignorée');
  assert.equal(restored.people.get(alice.id).name, 'Alice');

  assertRefused(snapshot, 'référence photo mal formée');
  const traversal = structuredClone(snapshot);
  traversal.scheduler.people.find(p => p.id === alice.id).photo.file = '../../secret.bin';
  assertRefused(traversal, 'référence photo mal formée', { photoDir });
  const base64 = structuredClone(snapshot);
  base64.scheduler.people.find(p => p.id === alice.id).photo = { type: 'image/png', base64: 'pas du base64 !' };
  assertRefused(base64, 'photo mal formée');
});

test('Sauvegarde : une écriture de photo interrompue ne laisse aucun fichier temporaire', () => {
  const { sched, access } = night();
  const photoDir = freshDir('photos-coupure');
  for (const broken of ['renameSync', 'fsyncSync']) {
    const original = fs[broken];
    const closeSync = fs.closeSync;
    let closed = 0;
    fs[broken] = () => { throw Object.assign(new Error(`disque plein (${broken})`), { code: 'ENOSPC' }); };
    fs.closeSync = fd => { closed++; return closeSync.call(fs, fd); };
    try {
      assert.throws(() => snapshotNight({ scheduler: sched, access, settings: settings(), photoDir }),
        new RegExp(`disque plein \\(${broken}\\)`));
    } finally { fs[broken] = original; fs.closeSync = closeSync; }
    assert.equal(closed, 1, `${broken} : le fichier temporaire est fermé une seule fois`);
    assert.deepEqual(fs.readdirSync(photoDir), [], `${broken} : fichier temporaire supprimé`);
  }
  const snapshot = snapshotNight({ scheduler: sched, access, settings: settings(), photoDir });
  assert.equal(fs.readdirSync(photoDir).length, 1, 'l’essai suivant réussit');
  assert.ok(snapshot.scheduler.people.some(p => p.photo?.file));
});

test('Sauvegarde : une écriture interrompue garde le compteur et se réessaie', () => {
  const { sched, access } = night();
  const dir = freshDir('store-coupure');
  const store = new NightStateStore(path.join(dir, 'soiree'));
  const snapshot = snapshotNight({ scheduler: sched, access, settings: settings() });
  // Un dossier à la place de la génération visée fait échouer le renommage.
  fs.mkdirSync(store.slot(1));
  assert.throws(() => store.save(snapshot), error => ['EISDIR', 'EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code));
  assert.equal(store.sequence, 0, 'la génération n’avance pas après un échec');
  assert.equal(store.lastDigest, null);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['soiree-b.json'], 'aucun fichier temporaire laissé');
  fs.rmdirSync(store.slot(1));
  assert.equal(store.save(snapshot), true, 'le même état est réécrit au prochain essai');
  assert.equal(new NightStateStore(path.join(dir, 'soiree')).load().scheduler.people.length, 2);
  assert.throws(() => new NightStateStore(''), /Chemin de sauvegarde manquant\./);
});

// Regression: relecture finale fraîche (équipe rouge) — un compteur dérivé en
// désaccord (dernier passage d'une personne au-delà du compteur des passages,
// personne du tour inconnue), que l'application en marche tolère et
// sauvegarde toutes les deux secondes, faisait refuser toute la soirée : elle
// ne redémarrait plus. Il est réparé à la reprise, avec un avertissement ; une
// valeur qui n'est pas un entier positif reste refusée.
test('Reprise : passages physiques et compteur abîmés refusés ; compteurs dérivés en désaccord réparés et signalés', () => {
  const { sched, access, alice, bob } = night();
  const base = snapshotNight({ scheduler: sched, access, settings: settings() });
  for (const value of [-1, 2.5, '3']) {
    const snapshot = structuredClone(base);
    snapshot.scheduler.people.find(p => p.id === alice.id).lastAppearanceTurn = value;
    assertRefused(snapshot, 'passage physique mal formé');
  }
  const behind = structuredClone(base);
  behind.scheduler.people.find(p => p.id === alice.id).lastAppearanceTurn = 5;
  behind.scheduler.appearanceSerial = 2;
  behind.scheduler.roundPeople = [bob.id, 'a1b2c3d4e5f6'];
  const { scheduler, result } = restore(behind);
  assert.equal(scheduler.people.get(alice.id).lastAppearanceTurn, 2, 'dernier passage ramené au compteur');
  assert.equal(scheduler.appearanceSerial, 2, 'le compteur ne bouge pas');
  assert.deepEqual([...scheduler.roundPeople], [bob.id], 'personne du tour inconnue oubliée');
  assert.deepEqual(result.warnings, [
    `dernier passage 5 de la personne ${alice.id} au-delà du compteur des passages 2 : ramené à 2`,
    '1 personne du tour inconnue oubliée']);
  const strangers = structuredClone(base);
  strangers.scheduler.roundPeople = ['a1b2c3d4e5f6', bob.id, 'b1b2c3d4e5f6'];
  const twice = restore(strangers);
  assert.deepEqual([...twice.scheduler.roundPeople], [bob.id]);
  assert.deepEqual(twice.result.warnings, ['2 personnes du tour inconnues oubliées']);
  assert.deepEqual(restore(structuredClone(base)).result.warnings, [], 'sauvegarde juste : aucun avertissement');
  for (const serial of [-1, 2.5, '2']) {
    const broken = structuredClone(base);
    broken.scheduler.appearanceSerial = serial;
    assertRefused(broken, 'compteur des passages physiques mal formé');
  }

  // Ancienne sauvegarde sans compteur : il repart du dernier passage connu.
  const legacy = structuredClone(base);
  legacy.scheduler.people.find(p => p.id === alice.id).lastAppearanceTurn = 4;
  delete legacy.scheduler.appearanceSerial;
  assert.equal(restore(legacy).scheduler.appearanceSerial, 4);

  const physical = structuredClone(base);
  physical.scheduler.roundPeoplePhysical = 'oui';
  assertRefused(physical, 'version du tour physique mal formée');
});

// Regression: relecture Codex de la PR #15 — avant la v0.5, un prénom n'était
// unique que dans son groupe : une soirée sauvegardée pouvait compter deux
// « Léa » dans deux groupes individuels. Le nom d'un soliste n'affichant plus
// son groupe, les deux devenaient indiscernables (KaraFun, file, bar). À la
// reprise, le second prend un numéro libre, avec un avertissement.
test('Reprise : deux solistes du même prénom dans deux groupes individuels, le second est numéroté', () => {
  const sched = new Scheduler();
  const access = new TableAccess();
  for (const id of ['Comptoir', 'Comptoir-2', 'Comptoir-3']) { sched.table(id); access.issue(id); }
  const lea = sched.join({ tableId: 'Comptoir', name: 'Léa' });
  const lea2 = sched.join({ tableId: 'Comptoir-3', name: 'Léa 2' });
  const twin = sched.join({ tableId: 'Comptoir-2', name: 'Zoé' });
  const long = sched.join({ tableId: 'Comptoir-2', name: 'Maximilienne-Alexandrine' });
  const longTwin = sched.join({ tableId: 'Comptoir-3', name: 'Paul' });
  sched.table('4'); sched.setHeadcount('4', 2); access.issue('4');
  const atTable = sched.join({ tableId: '4', name: 'Bruno' });
  const snapshot = snapshotNight({ scheduler: sched, access, settings: settings() });
  const row = id => snapshot.scheduler.people.find(p => p.id === id);
  row(twin.id).name = 'LÉA';
  row(longTwin.id).name = 'maximilienne-alexandrine';
  row(atTable.id).name = 'Léa';
  const { scheduler, result } = restore(snapshot);
  const name = id => scheduler.people.get(id).name;
  assert.equal(name(lea.id), 'Léa', 'le premier garde son prénom');
  assert.equal(name(lea2.id), 'Léa 2');
  assert.equal(name(twin.id), 'LÉA 3', 'numéro libre suivant');
  assert.equal(name(long.id), 'Maximilienne-Alexandrine');
  assert.equal(name(longTwin.id), 'maximilienne-alexandri 2', '24 caractères au plus');
  assert.equal(name(atTable.id), 'Léa', 'une personne de table garde son prénom (son nom porte sa table)');
  assert.deepEqual(result.warnings, [
    'soliste « LÉA » renommé « LÉA 3 » : même prénom qu’un autre soliste',
    'soliste « maximilienne-alexandrine » renommé « maximilienne-alexandri 2 » : même prénom qu’un autre soliste']);
  assert.notEqual(scheduler.passageLabel([lea.id]), scheduler.passageLabel([twin.id]));
  assert.ok(scheduler.log.some(e => e.msg === 'LÉA s’appelle maintenant LÉA 3 (même prénom qu’un autre soliste)'),
    'le bar voit le renommage dans son journal');
});

// Regression: seconde passe de la relecture du correctif CI Windows — le
// soliste encore présent garde son prénom avant un homonyme déjà parti, et un
// prénom tronqué ne coupe pas un emoji en deux (demi-caractère illisible).
test('Reprise : le soliste présent garde son prénom avant un homonyme parti ; troncature sans emoji coupé', () => {
  const sched = new Scheduler();
  const access = new TableAccess();
  for (const id of ['Comptoir', 'Comptoir-2']) { sched.table(id); access.issue(id); }
  const gone = sched.join({ tableId: 'Comptoir', name: 'Léa' });
  const here = sched.join({ tableId: 'Comptoir-2', name: 'Zoé' });
  const emoji = `${'x'.repeat(21)}😀y`;
  const first = sched.join({ tableId: 'Comptoir', name: emoji });
  const second = sched.join({ tableId: 'Comptoir-2', name: 'Paul' });
  sched.leave(gone);
  const snapshot = snapshotNight({ scheduler: sched, access, settings: settings() });
  snapshot.scheduler.people.find(p => p.id === here.id).name = 'Léa';
  snapshot.scheduler.people.find(p => p.id === second.id).name = emoji;
  const { scheduler } = restore(snapshot);
  assert.equal(scheduler.people.get(here.id).name, 'Léa', 'la personne présente garde son prénom');
  assert.equal(scheduler.people.get(gone.id).name, 'Léa 2', 'l’homonyme parti est numéroté');
  assert.equal(scheduler.people.get(first.id).name, emoji);
  assert.equal(scheduler.people.get(second.id).name, `${'x'.repeat(21)} 2`, 'emoji retiré entier, 24 caractères au plus');
});

test('Reprise : changements manuels du bar abîmés', () => {
  const { sched, access, bob, alice } = night();
  const base = snapshotNight({ scheduler: sched, access, settings: settings() });
  const ok = structuredClone(base);
  ok.scheduler.manualChanges = [validChange(bob.id)];
  assert.equal(restore(ok).scheduler.manualChanges.length, 1, 'un changement valide est restauré');

  const broken = [
    { kind: 'swap' }, { id: 'XYZ' }, { personId: 'inconnu' }, { name: '' }, { from: 0 }, { to: 1.5 },
    { at: 'hier' }, { after: 'court' }, { native: null },
    { before: { manualOrder: [], manualOrderActive: 'non', reservedNext: null } },
    { before: { manualOrder: [], manualOrderActive: false, reservedNext: { personId: bob.id } } },
    { before: { manualOrder: [], manualOrderActive: false } },
  ];
  for (const change of broken) {
    const snapshot = structuredClone(base);
    snapshot.scheduler.manualChanges = [validChange(bob.id, change)];
    assertRefused(snapshot, 'changement manuel mal formé');
  }

  // Personne supprimée depuis le geste (table partie) encore nommée dans
  // l'état d'avant d'un autre geste (sauvegarde d'une version qui ne l'y
  // effaçait pas) : oubliée avec un avertissement, la soirée reprend au lieu
  // d'être refusée au démarrage.
  for (const before of [
    { manualOrder: ['inconnu', bob.id], manualOrderActive: true, reservedNext: null },
    { manualOrder: [], manualOrderActive: false, reservedNext: { personId: 'inconnu', reservedAt: 1 } },
  ]) {
    const snapshot = structuredClone(base);
    snapshot.scheduler.manualChanges = [validChange(bob.id, { before })];
    const { scheduler, result } = restore(snapshot);
    const kept = scheduler.manualChanges[0].before;
    assert.deepEqual(kept.manualOrder, before.manualOrder.filter(pid => pid !== 'inconnu'));
    assert.equal(kept.reservedNext, null);
    assert.deepEqual(result.warnings, ['1 mention d’une personne supprimée oubliée dans les changements manuels du bar']);
  }

  // Reports « Pas prêt » mémorisés dans l'annulation : abîmés, ils sont oubliés.
  const deferral = { entryId: 'e1', remaining: 1, total: 1, until: Date.now() + 60000, ids: [alice.id] };
  assert.ok(DEFER_MAX >= 1);
  const kept = structuredClone(base);
  kept.scheduler.manualChanges = [validChange(bob.id, { before: { manualOrder: [], manualOrderActive: false,
    reservedNext: null, deferrals: [[alice.id, deferral]] } })];
  assert.deepEqual(restore(kept).scheduler.manualChanges[0].before.deferrals, [[alice.id, deferral]]);
  for (const deferrals of ['abîmé', [[alice.id, { ...deferral, total: DEFER_MAX + 1 }]], [[alice.id]]]) {
    const snapshot = structuredClone(base);
    snapshot.scheduler.manualChanges = [validChange(bob.id, { before: { manualOrder: [], manualOrderActive: false,
      reservedNext: null, deferrals } })];
    const { scheduler } = restore(snapshot);
    assert.equal(scheduler.manualChanges.length, 1, 'l’annulation reste possible');
    assert.ok(!('deferrals' in scheduler.manualChanges[0].before), 'reports abîmés oubliés');
  }
});

test('Reprise : bonus des tables, crédits de tour, historique de scène et liens de transfert', () => {
  const { sched, access, alice, bob } = night();
  const base = snapshotNight({ scheduler: sched, access, settings: settings() });

  const bonus = structuredClone(base);
  bonus.scheduler.tables[0].bonus = -2;
  assert.equal(restore(bonus).scheduler.tables.get('1').bonus, -2);
  for (const value of [4, -4, 1.5, 'plus']) {
    const snapshot = structuredClone(base);
    snapshot.scheduler.tables[0].bonus = value;
    assertRefused(snapshot, 'bonus de table mal formé');
  }

  const rows = structuredClone(base);
  rows.scheduler.roundUse = [[alice.id, 1.5], ['inconnu', 1], [bob.id, 11], [bob.id, -1], 'abîmé'];
  rows.scheduler.stageHistory = [
    ...Array.from({ length: 70 }, (_, i) => ({ ids: [alice.id], at: i })),
    { ids: 'abîmé', at: 1 }, null, { ids: [bob.id] }, { ids: [bob.id], at: 999 },
  ];
  const restored = restore(rows).scheduler;
  assert.deepEqual([...restored.roundUse], [[alice.id, 1.5]], 'seuls les crédits plausibles sont gardés');
  assert.equal(restored.stageHistory.length, 60, 'historique de scène limité aux 60 derniers passages');
  assert.deepEqual(restored.stageHistory.at(-1), { ids: [bob.id], at: 999 });
  assert.ok(restored.stageHistory.every(item => Array.isArray(item.ids) && Number.isFinite(item.at)));

  const hash = 'c'.repeat(64);
  const valid = { personId: alice.id, hash, linkHash: null, expiresAt: Date.now() + 60000,
    linkExpiresAt: Date.now() - 1000, attempts: 0 };
  const transfers = structuredClone(base);
  transfers.transfers = [
    valid,
    { ...valid, personId: bob.id, linkHash: 'd'.repeat(64), expiresAt: Date.now() - 1000, linkExpiresAt: Date.now() + 60000, attempts: 5 },
    { ...valid, expiresAt: Date.now() - 2000, linkExpiresAt: Date.now() - 1000 },
    { ...valid, personId: 'inconnu' },
    { ...valid, hash: 'C'.repeat(64) },
    { ...valid, linkHash: 'court' },
    { ...valid, attempts: 6 },
    { ...valid, attempts: -1 },
    { ...valid, expiresAt: 'demain' },
    null, 'abîmé',
  ];
  const { result } = restore(transfers);
  assert.deepEqual(result.transfers.map(row => row.personId), [alice.id, bob.id],
    'seuls les liens encore valables et bien formés survivent au redémarrage');

  // Regression: vérification de la quatrième relecture finale — un départ
  // annule les transferts en attente ; une sauvegarde d'avant cette règle qui
  // en garde un pour une personne partie l'oublie (« Réactiver » le ranimait).
  const left = night();
  left.sched.leave(left.bob);
  const gone = snapshotNight({ scheduler: left.sched, access: left.access, settings: settings() });
  gone.transfers = [{ ...valid, personId: left.alice.id }, { ...valid, personId: left.bob.id }];
  assert.deepEqual(restore(gone).result.transfers.map(row => row.personId), [left.alice.id],
    'transfert d’une personne partie oublié');
});

test('Reprise : prochain passage garanti, réglages, envoi en cours et titres KaraFun abîmés', () => {
  const { sched, access, alice, bob } = night();
  const base = snapshotNight({ scheduler: sched, access, settings: settings() });

  const reserved = structuredClone(base);
  reserved.scheduler.reservedNext = { personId: bob.id, reservedAt: 1234 };
  assert.deepEqual(restore(reserved).scheduler.reservedNext, { personId: bob.id, reservedAt: 1234 });
  for (const value of [{ personId: 'inconnu', reservedAt: 1 }, { personId: bob.id }, 'Bob']) {
    const snapshot = structuredClone(base);
    snapshot.scheduler.reservedNext = value;
    assertRefused(snapshot, typeof value === 'string' ? 'prochain passage garanti' : 'prochain passage garanti mal formé');
  }
  const undoReserved = structuredClone(base);
  undoReserved.scheduler.manualChanges = [validChange(bob.id, { before: { manualOrder: [bob.id],
    manualOrderActive: true, reservedNext: { personId: alice.id, reservedAt: 99 } } })];
  assert.deepEqual(restore(undoReserved).scheduler.manualChanges[0].before.reservedNext,
    { personId: alice.id, reservedAt: 99 }, 'l’annulation rendra aussi le passage garanti');

  for (const [field, value] of [['auto', 'oui'], ['pushDelaySec', 181], ['playDelaySec', -1],
    ['repeatWarnMin', 241], ['presenceGraceSec', 9], ['presenceMaxSkips', 11],
    ['closingAt', 'minuit'], ['autoPlayHeld', 1]]) {
    const snapshot = structuredClone(base);
    snapshot.settings[field] = value;
    assertRefused(snapshot, 'réglages mal formés');
  }
  const closing = structuredClone(base);
  Object.assign(closing.settings, { repeatWarnMin: 30, presenceGraceSec: 60, presenceMaxSkips: 2,
    closingAt: Date.UTC(2026, 9, 3, 1, 0), autoPlayHeld: true });
  const restoredSettings = settings();
  restoreNight(closing, { scheduler: new Scheduler(), access: new TableAccess(), settings: restoredSettings });
  assert.equal(restoredSettings.closingAt, Date.UTC(2026, 9, 3, 1, 0), 'l’heure de fermeture survit au redémarrage');
  assert.equal(restoredSettings.autoPlayHeld, true);

  const sel = { ids: [alice.id], song: { entryId: 'e1', songId: 101, title: 'Première' }, label: 'Alice' };
  for (const pending of [{ sel, before: [], at: 1, attempts: 0 }, { sel, before: 'abîmé', at: 1, attempts: 1 },
    { sel: { ...sel, song: null }, before: [], at: 1, attempts: 1 }, { sel, before: [], at: 'hier', attempts: 1 }]) {
    const snapshot = structuredClone(base);
    snapshot.pending = pending;
    assertRefused(snapshot, 'envoi en cours mal formé');
  }
  for (const tracked of [[{ sel }], [null], [{ queueId: 4, sel: { ...sel, ids: [] } }]]) {
    const snapshot = structuredClone(base);
    snapshot.tracked = tracked;
    assertRefused(snapshot, 'titre KaraFun mal formé');
  }

  const rows = structuredClone(base);
  rows.scheduler.roundApps = [[alice.id, 2], [bob.id, 0], [bob.id, 21], ['inconnu', 1], [alice.id, 1.5]];
  rows.scheduler.playedSongs = [{ at: 1, title: 'Première' }, { at: 'hier', title: 'X' }, { at: 2, title: '' }, null];
  const restored = restore(rows).scheduler;
  assert.deepEqual([...restored.roundApps], [[alice.id, 2]]);
  assert.deepEqual(restored.playedSongs, [{ at: 1, title: 'Première' }],
    'seuls les titres chantés bien formés servent à l’alerte de répétition');
});
