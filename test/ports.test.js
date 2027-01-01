'use strict';
// Deux fichiers d'essai lancés ensemble ne parlent jamais au serveur l'un de l'autre.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { choosePorts, portFree } = require('./ports');

const FROM = 3450;

test('ports : réservés au processus qui les a pris, même avant que son serveur démarre', async t => {
  // Chacun rend son port sans rien lancer dessus, puis attend : c'est l'instant où les autres le croyaient libre.
  const script = `require(${JSON.stringify(path.join(__dirname, 'ports.js'))}).choosePorts(${FROM}).then(port => { console.log(port); setInterval(() => {}, 1000); })`;
  const children = Array.from({ length: 4 }, () => spawn(process.execPath, ['-e', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] }));
  t.after(() => { for (const child of children) child.kill(); });
  const ports = await Promise.all(children.map(child => new Promise((resolve, reject) => {
    child.stdout.once('data', data => resolve(Number(String(data))));
    child.once('exit', code => reject(new Error(`sorti avant sa réponse (code ${code})`)));
  })));
  assert.deepEqual([...ports].sort(), [0, 2, 4, 6].map(n => FROM + n), 'un groupe chacun, sans port commun');
  // Un processus fini rend le sien ; un autre garde le même d'un essai à l'autre.
  const last = children[ports.indexOf(FROM)];
  await new Promise(resolve => { last.once('exit', resolve); last.kill(); });
  assert.deepEqual([await choosePorts(FROM), await choosePorts(FROM)], [FROM, FROM]);
});

test('ports : groupe sauté dès qu’un de ses trois ports est pris, et le dire quand il n’y en a plus', async t => {
  const from = FROM + 20;
  const held = [];
  t.after(() => { for (const server of held) server.close(); });
  const hold = async port => { const server = net.createServer(); await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve)); held.push(server); };
  await hold(from);
  await hold(from + 3);
  await hold(from + 4 + 1001);
  assert.deepEqual([await portFree(from), await portFree(from + 1)], [false, true]);
  assert.equal(await choosePorts(from), from + 6);
  await assert.rejects(choosePorts(from, 3), { message: `Aucun groupe de ports libre entre ${from} et ${from + 5}.` });
  // Les cinq groupes pris, sans nombre imposé : un groupe libre ailleurs.
  await hold(from + 6);
  await hold(from + 8);
  // Deux groupes n'ont aucun port commun : ce tirage donnait P, puis P - 1000, avec P + 1 dans les deux.
  const draws = [0.0625, 0], random = Math.random;
  Math.random = () => draws.length ? draws.shift() : random();
  t.after(() => { Math.random = random; });
  const away = await choosePorts(from);
  await hold(away);
  const next = await choosePorts(from), ports = port => [port, port + 1, port + 1001, port + 2001];
  assert.ok([away, next].every(port => port >= 12000 && port < 25000 && port % 2 === 0 && port % 4000 < 1000), `${away} ${next}`);
  assert.equal(new Set([...ports(away), ...ports(next)]).size, 8, `${away} et ${next}`);
  await new Promise(done => held.pop().close(done));
  assert.deepEqual([await portFree(away), await portFree(away + 1), await portFree(away + 1001), await portFree(away + 2001)], [true, true, true, false]);
});
