'use strict';
// v4.4.0 : l'optimiseur Java des modes par tours ne démarre plus jamais, même
// avec son fichier présent, l'option --solver ou une soirée sauvegardée par une
// version qui le lançait. Le vrai serveur tourne dans une copie temporaire,
// sans code KaraFun ; chaque programme qu'il lance est noté dans un fichier.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { choosePorts } = require('./ports');
const { sandboxCopy, launch, waitLine, apresHuitHeures } = require('./server-mode-startup.test');
const { pcEnv } = require('./demo-server');
const { NightStateStore } = require('../night-state');

// Premier geste du fichier : aucune fin de soirée pendant ses copies.
before(() => apresHuitHeures());

const HOOK = `'use strict';
const cp = require('node:child_process'), fs = require('node:fs');
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const real = cp[name];
  cp[name] = function (file, args, ...rest) {
    fs.appendFileSync(process.env.PROGRAMMES, JSON.stringify([String(file), ...(Array.isArray(args) ? args : [])]) + '\\n');
    return real.call(this, file, args, ...rest);
  };
}
`;

function sandbox() {
  const dir = sandboxCopy();
  fs.writeFileSync(path.join(dir, 'solver', 'karafun-solver.jar'), 'faux fichier : sa présence suffisait à lancer Java');
  fs.writeFileSync(path.join(dir, 'programmes.js'), HOOK);
  return dir;
}

async function start(dir, args) {
  const port = await choosePorts(3250);
  const log = path.join(dir, 'programmes.txt');
  const child = launch([...args, '--no-open', '--port', String(port)], { cwd: dir,
    env: { ...pcEnv(), PROGRAMMES: log, NODE_OPTIONS: `--require ${JSON.stringify(path.join(dir, 'programmes.js'))}` } });
  await waitLine(child, 'Laisse cette fenêtre ouverte');
  const key = /Clé du bar \(autre appareil\)\s*: (\S+)/.exec(child.stdoutText)[1];
  const call = async (route, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${route}?key=${key}`, body === undefined ? {} :
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const answer = await r.json();
    assert.equal(r.status, 200, `${route} : ${JSON.stringify(answer)}`);
    return answer;
  };
  const programs = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return { child, call, programs };
}

async function singers(call) {
  await call('/api/staff/table', { id: 'essai', headcount: 4 });
  const table = (await call('/api/staff/state')).tables.find(t => t.id === 'essai');
  const access = new URL(table.url).pathname.split('/').pop();
  for (const [i, name] of ['Alice', 'Bruno', 'Chloé'].entries()) {
    const person = await call('/api/table/person', { table: table.id, access, name });
    await call('/api/table/song', { table: table.id, access, personId: person.id, token: person.token,
      song: { songId: 101 + i, title: `Titre ${i}`, artist: 'Artiste' } });
  }
}

// Plus long que l'attente d'une seconde qui précédait chaque calcul.
const settle = () => new Promise(resolve => setTimeout(resolve, 2500));

test('Java n’est jamais lancé : démo avec --solver, chanteurs, « Refaire l’ordre »', async () => {
  const s = await start(sandbox(), ['--demo', '--solver']);
  try {
    await singers(s.call);
    await s.call('/api/staff/queue-optimize', {});
    await settle();
    assert.doesNotMatch(s.programs(), /java|karafun-solver/i);
  } finally { await s.child.stop(); }
});

test('Java n’est jamais lancé : soirée sauvegardée en mode par tours, reprise avec --solver', async () => {
  const dir = sandbox();
  const first = await start(dir, []);
  try { await singers(first.call); } finally { await first.child.stop(); }
  const store = new NightStateStore(path.join(dir, 'data', 'soiree'));
  const saved = store.load();
  assert.equal(saved.scheduler.people.length, 3, 'soirée sauvegardée');
  Object.assign(saved.scheduler.opts, { solverEnabled: true, continuousSolver: true, waitLine: false, tableRotation: true });
  store.save(saved);
  const second = await start(dir, ['--solver']);
  try {
    await second.call('/api/staff/queue-optimize', {});
    await settle();
    assert.doesNotMatch(second.programs(), /java|karafun-solver/i);
    const state = await second.call('/api/staff/state');
    assert.equal(state.people.length, 3);
    assert.equal(state.settings.waitLine, true);
    assert.equal(state.turnsNotice, true);
  } finally { await second.child.stop(); }
});
