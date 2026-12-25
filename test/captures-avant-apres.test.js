'use strict';
// Outil de mesure de l'avant/après (tools/captures-avant-apres.js) : son aide
// et ses refus d'arguments, sans navigateur ni démo. Chaque refus sort avec
// le code 2, une ligne qui finit par ce qu'il faut faire, et n'écrit rien.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs, USAGE } = require('../tools/captures-avant-apres');

const root = path.join(__dirname, '..');
const tool = path.join(root, 'tools', 'captures-avant-apres.js');
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'captures-'));
test.after(() => fs.rmSync(outside, { recursive: true, force: true, maxRetries: 3 }));
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { cwd: root, encoding: 'utf8' });

test('aide : --help et -h, code 0, sans rien lancer', () => {
  for (const flag of ['--help', '-h']) {
    const result = run(flag);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), USAGE);
    assert.match(result.stdout, /node tools\/captures-avant-apres\.js <sources> <port> <sortie>/);
  }
});

test('arguments faux : code 2, une ligne qui dit quoi faire, rien d’écrit', () => {
  const cases = [
    [[], /trois arguments attendus, 0 reçus/],
    [['.', '3400'], /trois arguments attendus, 2 reçus/],
    [['--port', '3400'], /option inconnue --port/],
    [['.', 'abc', outside], /port abc invalide .*Choisis un autre port, puis relance\.$/],
    [['.', '80', outside], /port 80 invalide/],
    [['.', '64535', outside], /port 64535 invalide/],
    [['.', '3400', path.join(root, 'captures')], /est dans le dépôt ; rien n'est écrit\. Choisis un dossier hors du dépôt/],
    [['pas-une-revision-ni-un-dossier', '3400', outside], /ni un dossier de sources .* ni une révision git ; rien n'est écrit\. Donne « \. » pour la branche/],
  ];
  for (const [args, message] of cases) {
    const result = run(...args);
    assert.equal(result.status, 2, `${args.join(' ')} : ${result.stderr}`);
    const lines = result.stderr.trim().split('\n');
    assert.equal(lines.length, 1, `une seule ligne : ${result.stderr}`);
    assert.match(lines[0], /^captures-avant-apres : /);
    assert.match(lines[0], message);
  }
  assert.equal(fs.existsSync(path.join(root, 'captures')), false, 'rien créé dans le dépôt');
  assert.deepEqual(fs.readdirSync(outside), [], 'rien écrit dans la sortie');
});

test('sortie dans le dépôt : « ..captures » et un lien symbolique vers le dépôt sont refusés, rien d’écrit', t => {
  // parseArgs seul : ni démo ni navigateur, même si la garde laissait passer.
  assert.throws(() => parseArgs(['.', '3400', path.join(root, '..captures')], { root }), /est dans le dépôt ; rien n'est écrit/);
  assert.equal(fs.existsSync(path.join(root, '..captures')), false);
  const links = fs.mkdtempSync(path.join(os.tmpdir(), 'captures-lien-'));
  const link = path.join(links, 'depot');
  try { fs.symlinkSync(root, link, 'junction'); } catch (error) { fs.rmdirSync(links); t.skip(`lien impossible ici (${error.code})`); return; }
  try {
    assert.throws(() => parseArgs(['.', '3400', path.join(link, 'captures')], { root }), /est dans le dépôt ; rien n'est écrit/);
  } finally {
    fs.unlinkSync(link);
    fs.rmdirSync(links);
  }
});

test('sources : « . » est le dossier de la branche, une révision git est reconnue', () => {
  const branch = parseArgs(['.', '3400', outside], { root });
  assert.equal(branch.sources, root);
  assert.equal(branch.revision, null);
  assert.equal(branch.port, 3400);
  assert.equal(branch.out, outside);
  const revision = parseArgs(['HEAD', '3400', outside], { root, git: args => (args.includes('HEAD^{commit}') ? 'abc123\n' : null) });
  assert.equal(revision.sources, null);
  assert.equal(revision.revision, 'HEAD');
  assert.equal(revision.commit, 'abc123');
  // Le port le plus haut laisse de la place au faux KaraFun (<port> + 1001).
  assert.equal(parseArgs(['.', '64534', outside], { root }).port, 64534);
});
