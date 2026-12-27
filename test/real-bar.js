'use strict';
// Vrai serveur pour les essais, dans une copie jetable et à l'heure voulue : la page
// du bar, un téléphone, et un client qui scanne, s'inscrit et choisit une chanson.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after } = require('node:test');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');

// Horloge avancée d'un nombre fixe de millisecondes, démarrage du système compris :
// « le lendemain » pour le programme, sans attendre.
const CLOCK = `const os = require('node:os'), ahead = Number(process.env.ESSAI_AVANCE || 0), Real = Date, uptime = os.uptime;
os.uptime = () => uptime() + ahead / 1000;
globalThis.Date = class extends Real { constructor(...args) { if (args.length) super(...args); else super(Real.now() + ahead); } static now() { return Real.now() + ahead; } };`;
const clockFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-horloge-')), 'horloge.js');
fs.writeFileSync(clockFile, CLOCK);
after(() => fs.rmSync(path.dirname(clockFile), { recursive: true, force: true, maxRetries: 3 }));
// Avance qui mène à cette heure locale, `days` jours plus tard.
function aheadTo(days, hour) { const at = new Date(); at.setDate(at.getDate() + days); at.setHours(hour, 0, 0, 0); return at - Date.now(); }

const partsOf = row => row.path.split('/').slice(2).map(decodeURIComponent);

async function start(t, { dir = sandboxCopy(), env = serverEnv(), args = [], ahead = 0 } = {}) {
  const port = await choosePorts(3700);
  const child = launch([...args, '--no-open', '--port', String(port), '--public-port', String(port + 1)],
    { cwd: dir, env: { ...env, ESSAI_AVANCE: String(ahead), NODE_OPTIONS: `--require "${clockFile.replace(/\\/g, '/')}"` } });
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await child.stop(); } };
  t.after(stop);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/readyz`).then(r => r.json(), () => null)) break;
    assert.ok(i < 300 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const key = env.KARAOKE_STAFF_KEY_FILE ? fs.readFileSync(env.KARAOKE_STAFF_KEY_FILE, 'utf8').trim()
    : new URL((await fetch(`${base}/`, { redirect: 'manual' })).headers.get('location'), base).searchParams.get('key');
  const ask = async (address, route, body, headers = {}) => {
    const r = await fetch(address + route, { redirect: 'manual', headers: { ...headers, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
    const text = await r.text();
    return { status: r.status, headers: r.headers, text, cookie: r.headers.getSetCookie().map(line => line.split(';')[0]).join('; '), body: /json/.test(r.headers.get('content-type')) ? JSON.parse(text) : null };
  };
  const staff = (route, body) => ask(base, route, body, { 'x-staff-key': key });
  const phone = (route, body, headers) => ask(`http://127.0.0.1:${port + 1}`, route, body, headers);
  const scan = (row, headers) => { const [table, token] = partsOf({ path: new URL(row.url).pathname }); return phone('/api/table/scan', { table, token }, headers); };
  const tables = async () => (await staff('/api/staff/state')).body.tables.filter(table => table.id !== 'Comptoir');
  // Un client : il scanne, sa table s'ouvre, il s'inscrit et choisit une chanson.
  const sing = async (row, name) => {
    const opened = await scan(row);
    assert.equal(opened.status, 200, opened.text);
    const [, , table, access] = opened.body.url.split('/').map(decodeURIComponent);
    const me = await phone('/api/table/person', { table, access, name });
    assert.equal(me.status, 200, me.text);
    const song = await phone('/api/table/song', { table, access, personId: me.body.id, token: me.body.token, song: { songId: 42, title: 'Titre', artist: 'Artiste' } }, { cookie: me.cookie });
    assert.equal(song.status, 200, song.text);
    return { ...me.body, table, access, url: opened.body.url, cookie: me.cookie };
  };
  return { dir, base, child, key, staff, phone, scan, sing, tables, stop, state: async () => (await staff('/api/staff/state')).body };
}

module.exports = { start, aheadTo, partsOf };
