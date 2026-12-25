'use strict';
// server.js en vrai processus : ce qu'il laisse au journal quand il s'arrête
// sur une erreur imprévue, ce qu'il n'y écrit jamais, et ses options.
// Copie temporaire du serveur, en démo : jamais le KaraFun du bar.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { portFree, serverEnv, sandboxCopy, launch, waitLine } = require('./server-mode-startup.test');

const START = 'setImmediate(repairClosedEvenings);';
const pcEnv = () => serverEnv({ KARAOKE_MODE: undefined, KARAOKE_PUBLIC_URL: undefined, KARAOKE_STAFF_URL: undefined, KARAOKE_STAFF_KEY_FILE: undefined });
async function freePort() {
  for (let port = 3300; port <= 3318; port += 3) {
    if (await portFree(port) && await portFree(port + 1) && await portFree(port + 1001)) return port;
  }
  throw new Error('Aucun groupe de ports libre entre 3300 et 3320.');
}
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
    const port = await freePort();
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
  const dir = sandboxCopy(), port = await freePort();
  const child = launch(['--demo', '--no-open', '--port', String(port)], { env: pcEnv(), cwd: dir });
  try {
    await waitLine(child, 'Laisse cette fenêtre ouverte');
    const key = /Clé du bar \(autre appareil\)\s*: (\S+)/.exec(child.stdoutText)?.[1];
    assert.ok(key?.length >= 16, child.stdoutText);
    assert.ok(!serverLog(dir).includes(key), 'la clé n’est nulle part dans le journal');
    assert.match(serverLog(dir), /Z Clé du bar \(autre appareil\)\s*: empreinte [0-9a-f]{8,}/);
  } finally { await child.stop(); }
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
