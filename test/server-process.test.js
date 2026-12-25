'use strict';
// server.js en vrai processus : ce qu'il laisse au journal quand il s'arrête
// sur une erreur imprévue, ce qu'il n'y écrit jamais, et ses options.
// Copie temporaire du serveur, en démo : jamais le KaraFun du bar.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { sandboxCopy, launch } = require('./server-mode-startup.test');
const { startDemo, pcEnv } = require('./demo-server');
const { choosePorts } = require('./ports');

const START = 'setImmediate(repairClosedEvenings);';
// Sortie attendue : un serveur resté en marche fait échouer l'essai, sans le bloquer.
async function ended(child, ms = 20000) {
  let timer;
  const late = new Promise((_, refuse) => { timer = setTimeout(() => refuse(new Error(`toujours en marche après ${ms} ms`)), ms); });
  try { return await Promise.race([child.exited, late]); } finally { clearTimeout(timer); await child.stop(); }
}
const serverLog = dir => fs.readdirSync(path.join(dir, 'journal')).filter(name => name.startsWith('serveur-'))
  .map(name => fs.readFileSync(path.join(dir, 'journal', name), 'utf8')).join('');

// Avant : aucune trace. Lancée par KaraFun Plus.exe, sans fenêtre, la file
// disparaissait et le bar ne voyait que « Connexion perdue ».
for (const [what, fault] of [
  ['exception dans une minuterie', 'throw Object.assign(new TypeError("titre de Prénom-Secret illisible"), { code: "ESSAI" });'],
  ['promesse rejetée sans suite', 'Promise.reject(Object.assign(new TypeError("titre de Prénom-Secret illisible"), { code: "ESSAI" }));'],
]) {
  test(`arrêt imprévu (${what}) : la ligne et sa pile au journal, sans le message, code 1`, async () => {
    const dir = sandboxCopy(), file = path.join(dir, 'server.js'), source = fs.readFileSync(file, 'utf8');
    assert.equal(source.split(START).length, 2, 'repère de la retouche');
    fs.writeFileSync(file, source.replace(START, `${START} setTimeout(function pannePrevue() { ${fault} }, 200);`));
    const port = await choosePorts(3300);
    const child = launch(['--demo', '--no-open', '--port', String(port)], { env: pcEnv(), cwd: dir });
    assert.deepEqual(await ended(child), { code: 1, signal: null }, child.stderrText);
    const line = serverLog(dir).trim().split('\n').at(-1);
    assert.match(line, /^\S+Z Arrêt imprévu : TypeError, code ESSAI\. Pile : at .*pannePrevue\b.* \(server\.js:\d+:\d+\)/);
    assert.doesNotMatch(serverLog(dir) + child.stdoutText + child.stderrText, /Prénom-Secret/, 'jamais le message : il peut citer un prénom');
    assert.equal(fs.existsSync(path.join(dir, 'data', `runtime-${port}.json`)), false, 'fichier d’arrêt retiré');
  });
}

// Avant : la clé était écrite en clair dans le fichier que le guide propose
// d'envoyer pour un dépannage.
test('clé du bar, mode PC : entière à l’écran, son empreinte seulement dans le journal', async () => {
  const { child, dir, key } = await startDemo(3300);
  try {
    assert.ok(key.length >= 16, child.stdoutText);
    assert.ok(!serverLog(dir).includes(key), 'la clé n’est nulle part dans le journal');
    assert.match(serverLog(dir), /Z Clé du bar \(autre appareil\)\s*: empreinte [0-9a-f]{8,}/);
  } finally { await child.stop(); }
});

// Avant : toujours celle de package.json, jamais relevée ; la démo et ses
// captures disaient « v3.2.0 » quand la v4.0.0 était publiée.
test('version affichée depuis les sources : la dernière publiée avant ce commit, sinon celle de package.json', async () => {
  const dir = sandboxCopy();
  const git = (...args) => execFileSync('git', ['-c', 'user.name=essai', '-c', 'user.email=essai@exemple.fr', '-c', 'core.hooksPath=', ...args],
    { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  const shown = async () => {
    const demo = await startDemo(3300, dir);
    try { return (await demo.staff('/api/staff/state')).body.app; } finally { await demo.stop(); }
  };
  fs.writeFileSync(path.join(dir, 'package.json'), '{"version":"1.2.3"}');
  git('init', '--quiet');
  git('commit', '--quiet', '--allow-empty', '-m', 'un');
  const { version, commit } = await shown();
  assert.deepEqual([version, commit], ['v1.2.3', git('rev-parse', 'HEAD').slice(0, 7)], 'aucune version publiée dans cette copie');
  git('tag', 'v9.8.7');
  git('tag', 'essai');
  git('commit', '--quiet', '--allow-empty', '-m', 'deux');
  const later = await shown();
  assert.deepEqual([later.version, later.commit], ['v9.8.7', git('rev-parse', 'HEAD').slice(0, 7)]);
  // Le kit publié et l'image disent leur propre version.
  fs.writeFileSync(path.join(dir, 'build-info.json'), '{"version":"v9.9.9","commit":"0123456789"}');
  const kit = await shown();
  assert.deepEqual([kit.version, kit.commit], ['v9.9.9', '0123456']);
});

test('options : --help les liste, une option inconnue refuse le démarrage, sans rien écrire', async () => {
  const dir = sandboxCopy();
  const run = async args => {
    const child = launch(args, { env: pcEnv(), cwd: dir });
    return { code: (await ended(child)).code, out: child.stdoutText, err: child.stderrText };
  };
  const help = await run(['--help']);
  assert.equal(help.code, 0, help.err);
  for (const name of ['--code', '--demo', '--port', '--public-port', '--no-open', '--solver', '--server', '--print-staff-url', '--rotate-staff-key']) {
    assert.match(help.out, new RegExp(`^  ${name}\\b`, 'm'), name);
  }
  assert.deepEqual(await run(['-h']), help);
  // Faute de frappe : avant, « --dmeo » démarrait la vraie file du bar.
  const typo = await run(['--dmeo', '--no-open']);
  assert.deepEqual([typo.code, typo.out], [2, '']);
  assert.equal(typo.err, 'Option inconnue : --dmeo. Voulais-tu dire --demo ? Toutes les options : node server.js --help\n');
  assert.equal((await run(['--port', '3300', '--n-importe-quoi'])).err, 'Option inconnue : --n-importe-quoi. Toutes les options : node server.js --help\n');
  assert.deepEqual(['data', 'journal'].filter(name => fs.existsSync(path.join(dir, name))), [], 'aucun fichier créé');
});
