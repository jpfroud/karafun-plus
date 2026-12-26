'use strict';
// Soirée unique (start-one-night.js) : tout s'écrit dans un dossier temporaire,
// effacé à l'arrêt, ou au lancement suivant après une coupure. data/ et journal/
// du programme ne sont pas touchés. KaraFun n'est jamais lancé : son emplacement
// est retiré de l'environnement, et sans code l'application ne le joint pas.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { choosePort, eraseLeftovers, PREFIX, OWNER } = require('../start-one-night');
const { choosePorts } = require('./ports');
const { sandboxCopy, launch, waitLine } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

const root = path.join(__dirname, '..');
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-essai-unique-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}
async function hold(t, port, host) {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen({ port, host }, resolve));
  t.after(() => server.close());
}
// Poste sans KaraFun, et dossier temporaire propre à l'essai.
function pcEnv(temporary) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(KARAOKE_.*|KARAFUN_EXE|PROGRAMFILES.*|LOCALAPPDATA|PORT|PUBLIC_PORT|NODE_TEST_CONTEXT)$/i.test(name)));
  return { ...env, TEMP: temporary, TMP: temporary, TMPDIR: temporary, NODE_PATH: path.join(root, 'node_modules') };
}
const nights = temporary => fs.readdirSync(temporary).filter(name => name.startsWith(PREFIX));
// Chaque fichier sous un dossier, avec son contenu.
const contents = dir => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => path.join(e.parentPath, e.name)).sort().map(file => [path.relative(dir, file), fs.readFileSync(file, 'utf8')]));

function oneNight(t, cwd, temporary, args = []) {
  const child = spawn(process.execPath, ['start-one-night.js', '--no-open', ...args], { cwd, env: pcEnv(temporary), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.text = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { child.text += chunk; });
  child.exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  t.after(async () => { child.kill('SIGKILL'); await child.exited; });
  return child;
}
// Prête quand son fichier d'arrêt ne dit plus « starting ».
async function ready(child, temporary) {
  for (let i = 0; i < 400; i++) {
    assert.equal(child.exitCode, null, child.text);
    for (const name of nights(temporary)) {
      const data = path.join(temporary, name, 'data');
      try {
        if (JSON.parse(fs.readFileSync(path.join(temporary, name, OWNER), 'utf8')).pid !== child.pid) continue;
        const file = fs.readdirSync(data).find(entry => entry.startsWith('runtime-'));
        const runtime = JSON.parse(fs.readFileSync(path.join(data, file), 'utf8'));
        if (!runtime.starting) return { ...runtime, folder: path.join(temporary, name), base: `http://127.0.0.1:${runtime.port}` };
      } catch (_) { /* pas encore écrit */ }
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(`jamais prête : ${child.text}`);
}
const staff = async (night, route, body) => {
  const entry = await fetch(`${night.base}/`, { redirect: 'manual' });
  const key = new URL(entry.headers.get('location'), night.base).searchParams.get('key');
  const r = await fetch(night.base + route, { headers: { 'x-staff-key': key, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  return { key, status: r.status, body: await r.json() };
};

test('ports : la première paire libre, même quand un autre programme n’occupe que localhost ou l’adresse des clients', async t => {
  const first = await choosePorts(3620);
  assert.equal(await choosePort(first), first);
  await hold(t, first, '127.0.0.1');
  await hold(t, first + 3, '0.0.0.0');
  assert.equal(await choosePort(first), first + 4);
});

test('restes d’une coupure : effacés ; une soirée encore ouverte et les autres dossiers restent', async t => {
  const dir = folder(t), port = await choosePorts(3640), old = new Date(Date.now() - 10 * 60000);
  const night = (name, owner, date) => {
    const target = path.join(dir, name);
    fs.mkdirSync(path.join(target, 'data'), { recursive: true });
    fs.writeFileSync(path.join(target, 'data', 'tables.json'), '{}');
    if (owner) fs.writeFileSync(path.join(target, OWNER), JSON.stringify(owner));
    if (date) for (const file of [...(owner ? [path.join(target, OWNER)] : []), target]) fs.utimesSync(file, date, date);
  };
  await hold(t, port, '0.0.0.0');
  const dead = 2 ** 30;
  night(`${PREFIX}coupee`, { pid: dead, port });
  night(`${PREFIX}numero-repris`, { pid: process.pid, port: port + 1 }, old);
  night(`${PREFIX}sans-proprietaire`, null, old);
  night(`${PREFIX}ouverte`, { pid: process.pid, port }, old);
  night(`${PREFIX}demarre`, { pid: process.pid, port: port + 1 });
  night(`${PREFIX}a-l-instant`, null);
  night('autre-dossier', { pid: dead, port }, old);
  assert.equal(await eraseLeftovers(dir), 3);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['autre-dossier', `${PREFIX}a-l-instant`, `${PREFIX}demarre`, `${PREFIX}ouverte`]);
});

test('vraie application : rien dans data/ ni journal/, tout est effacé à l’arrêt, et après une coupure au lancement suivant', async t => {
  const cwd = sandboxCopy(), temporary = folder(t);
  for (const [file, text] of [['data/tables.json', '{"temoin":1}'], ['data/last-karafun-code.json', '{"code":"999999"}'], ['journal/serveur.log', 'témoin']]) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  }
  const usual = () => ({ data: contents(path.join(cwd, 'data')), journal: contents(path.join(cwd, 'journal')) });
  const before = usual();

  const cut = oneNight(t, cwd, temporary);
  const first = await ready(cut, temporary);
  assert.equal((await staff(first, '/api/staff/table', { id: '27', headcount: 2 })).status, 200);
  const { body: seen } = await staff(first, '/api/staff/state');
  assert.deepEqual([seen.oneNight, seen.kf?.code || null], [true, null], 'le code habituel n’est pas lu');
  const written = Object.keys(contents(first.folder)).map(file => file.split(path.sep).slice(0, 2).join('/'));
  for (const file of ['data/tables.json', 'data/soiree-a.json', 'data/soirees']) assert.ok(written.includes(file), `${file} : ${written}`);
  assert.ok(written.some(file => file.startsWith('journal/serveur-')));

  // Une seconde en même temps : autres ports, la première garde son dossier.
  const both = oneNight(t, cwd, temporary);
  const second = await ready(both, temporary);
  assert.notEqual(second.port, first.port);
  assert.equal(nights(temporary).length, 2);
  const tables = async night => (await staff(night, '/api/staff/state')).body.tables.filter(table => table.id === '27').length;
  assert.deepEqual([await tables(first), await tables(second)], [1, 0]);

  cut.kill('SIGKILL');
  await cut.exited;
  assert.ok(fs.existsSync(first.folder), 'coupure nette : le dossier est encore là');
  const stop = async (child, night) => {
    const r = await fetch(`${night.base}/internal/shutdown`, { method: 'POST', headers: { 'x-helper-stop': night.secret } });
    assert.equal(r.status, 200);
    assert.equal((await child.exited).code, 0, child.text);
    assert.match(child.text, /Soirée unique terminée : tout est effacé\./);
  };
  await stop(both, second);
  assert.deepEqual(nights(temporary), [path.basename(first.folder)]);
  const last = oneNight(t, cwd, temporary);
  const third = await ready(last, temporary);
  assert.match(last.text, /Reste d’une soirée unique interrompue : effacé\./);
  assert.deepEqual(nights(temporary), [path.basename(third.folder)]);
  await stop(last, third);
  assert.deepEqual(nights(temporary), []);
  assert.deepEqual(usual(), before, 'données habituelles inchangées');
});

test('options refusées, sans rien créer', async t => {
  const cwd = sandboxCopy(), temporary = folder(t);
  for (const option of ['--one-night', '--server', '--port', '--public-port']) {
    const child = oneNight(t, cwd, temporary, [option, '3000']);
    assert.equal((await child.exited).code, 1);
    assert.match(child.text, new RegExp(`Soirée unique impossible : ${option} ne se choisit pas ici`));
  }
  const unknown = oneNight(t, cwd, temporary, ['--dmeo']);
  assert.equal((await unknown.exited).code, 2);
  assert.match(unknown.text, /Voulais-tu dire --demo/);
  for (const [args, env] of [[['--one-night'], pcEnv(temporary)], [['--one-night', temporary]]]) {
    const child = launch([...args, '--no-open'], { cwd, env });
    t.after(() => child.stop());
    assert.equal((await child.exited).code, 1);
    assert.match(child.stderrText, /^Impossible de démarrer : --one-night attend un dossier, et ne va pas avec le mode serveur\./);
  }
  assert.deepEqual(fs.readdirSync(temporary), []);
  assert.equal(fs.existsSync(path.join(cwd, 'journal')), false);
});

test('page du bar : une ligne discrète en soirée unique, absente le reste du temps', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Soirée unique en navigateur');
  const cwd = sandboxCopy(), temporary = folder(t);
  const night = await ready(oneNight(t, cwd, temporary, ['--demo']), temporary);
  const port = await choosePorts(3660);
  const usual = launch(['--demo', '--no-open', '--port', String(port)], { cwd, env: pcEnv(temporary) });
  t.after(() => usual.stop());
  await waitLine(usual, 'Laisse cette fenêtre ouverte');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  for (const [base, shown] of [[night.base, true], [`http://127.0.0.1:${port}`, false]]) {
    await page.goto(base);
    await page.waitForFunction(() => document.getElementById('kfPill').textContent !== '…');
    assert.equal(await page.locator('#oneNight').isVisible(), shown);
    assert.equal(await page.textContent('#oneNight'), 'Soirée unique : rien ne sera gardé.');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
});
