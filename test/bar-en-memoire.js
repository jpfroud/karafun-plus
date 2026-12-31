'use strict';
// Le vrai server.js, chargé dans ce processus : les gestes de evening-bar.js sans lancer un
// bar, et un disque qui peut refuser. data/ et journal/ sont dans un dossier temporaire ;
// rien n'écoute sur le réseau, aucun KaraFun. Module d'aide, sans essai à lui.
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { addClients } = require('./evening-bar');
const { CATALOG } = require('../fake-karafun');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));

// Les fichiers de la soirée, ailleurs que dans le dépôt. `disk.refuse` : dit quel
// chemin (relatif, avec des « / ») ne se laisse plus écrire.
function awayDisk(dir) {
  const disk = { refuse: null };
  const moved = file => {
    if (typeof file !== 'string') return file;
    const rel = path.relative(root, file);
    return /^(data|journal)([\\/]|$)/.test(rel) ? path.join(dir, rel) : file;
  };
  const writes = new Set(['writeFileSync', 'renameSync', 'appendFileSync']);
  const wrap = target => new Proxy(target, { get(all, name) {
    if (name === 'promises') return wrap(all.promises);
    const act = all[name];
    if (typeof act !== 'function' || /^[A-Z]/.test(String(name))) return act;
    return (...args) => {
      const rel = typeof args[0] === 'string' ? path.relative(root, args[0]).split(path.sep).join('/') : '';
      if (writes.has(name) && disk.refuse?.(rel)) throw Object.assign(new Error(`ENOSPC: ${rel}`), { code: 'ENOSPC' });
      return act.apply(all, args.map((arg, i) => i < 2 ? moved(arg) : arg));
    };
  } });
  return { disk, awayFs: wrap(fs) };
}

function startMemoryBar(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bar-memoire-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const { disk, awayFs } = awayDisk(dir), entry = source.lastIndexOf('main().catch(');
  // Ces deux modules ont leur propre accès au disque.
  const nights = fromServer('./night-state'), music = fromServer('./spotify');
  const overrides = { fs: awayFs,
    './night-state': { ...nights, NightStateStore: class extends nights.NightStateStore {
      constructor(prefix) { super(path.join(dir, path.relative(root, prefix))); fs.mkdirSync(path.join(dir, 'data'), { recursive: true }); }
      save(...args) { if (disk.refuse?.('data/soiree')) throw Object.assign(new Error('ENOSPC: data/soiree'), { code: 'ENOSPC' }); return super.save(...args); }
    } },
    './spotify': { ...music, SpotifyLink: class extends music.SpotifyLink { constructor(options) { super({ ...options, file: null }); } } } };
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [process.argv[0], path.join(root, 'server.js')];
  fixtureProcess.on = () => fixtureProcess; // ses gardes sont pour un vrai bar, pas pour l'essai
  const context = { require: name => overrides[name] || fromServer(name), __dirname: root, process: fixtureProcess,
    console: { ...console, log() {}, error() {}, warn() {} }, Buffer, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, AbortSignal };
  vm.runInNewContext(`${source.slice(0, entry)}
    globalThis.fixture = { sched, settings, sungSongs, settleSame, loadTables, ensureSoloGroup, STAFF_KEY, PORT, handle: server.listeners('request')[0], setTracked: list => { tracked = list; } };`, context, { filename: 'server.js' });
  const f = context.fixture;
  f.settings.auto = f.settings.autoPlay = false;
  f.loadTables();
  f.ensureSoloGroup();
  const bar = { f, dir, disk, key: f.STAFF_KEY, songs: CATALOG };
  addClients(bar);
  bar.http = (route, { method = 'GET', body, headers = {} } = {}) => new Promise(resolve => {
    const req = new EventEmitter(), out = { status: null, headers: {} };
    Object.assign(req, { method: body === undefined ? method : 'POST', url: route, headers, socket: { remoteAddress: '127.0.0.1', localPort: f.PORT }, destroy() {} });
    const set = (name, value) => { out.headers[name.toLowerCase()] = value; };
    f.handle(req, { setHeader: set, getHeader: name => out.headers[name.toLowerCase()], hasHeader: name => name.toLowerCase() in out.headers,
      removeHeader(name) { delete out.headers[name.toLowerCase()]; },
      writeHead(status, more = {}) { out.status = status; for (const [name, value] of Object.entries(more)) set(name, value); },
      end(data = '') {
        const text = String(data);
        let value = text;
        try { value = JSON.parse(text); } catch (_) { /* une page */ }
        resolve({ status: out.status, body: value, cookies: [out.headers['set-cookie'] || []].flat() });
      } });
    setImmediate(() => { if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
  });
  return bar;
}

module.exports = { startMemoryBar };
