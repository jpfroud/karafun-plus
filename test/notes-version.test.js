'use strict';
// Notes et bilan exigés avant une publication (scripts/notes-version.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { empreinte, notesDe } = require('../scripts/notes-version');

const root = path.join(__dirname, '..');
const outil = path.join(root, 'scripts', 'notes-version.js');
const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8').replace(/\r\n/g, '\n');

function depot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-version-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  for (const name of ['scheduler.js', 'lib/scheduler/line.js', 'song-repeats.js', 'solver/bridge.js', 'solver/pom.xml', 'solver/src/main/A.java', 'docs/versions/x']) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), `contenu de ${name}\nsuite\n`);
  }
  const ecrire = text => fs.writeFileSync(path.join(dir, 'docs/versions/v9.1.0.md'), text);
  return { dir, ecrire };
}
const NOTES = `# v9.1.0\n\n${'Ce qui change pour le bar. '.repeat(12)}`;
const bilan = marque => `\n\n## Bilan de rotation\n\nVerdict : 0 indicateur mieux ; équilibre (Jain) 0,8 → 0,8 (=).\n\nEmpreinte de la rotation : \`${marque}\`\n`;

test('notes et bilan complets : seules les notes pour le bar sont publiées', t => {
  const { dir, ecrire } = depot(t);
  ecrire(NOTES + bilan(empreinte(dir)));
  assert.equal(notesDe(dir, 'v9.1.0'), `${NOTES.trim()}\n`);
});

test('publication refusée : notes absentes ou vides, bilan, verdict ou empreinte manquants', t => {
  const { dir, ecrire } = depot(t);
  assert.throws(() => notesDe(dir, 'v9.1.0'), /manque : écris les notes/);
  assert.throws(() => notesDe(dir, '../v9.1.0'), /doit ressembler/);
  ecrire(NOTES);
  assert.throws(() => notesDe(dir, 'v9.1.0'), /Bilan de rotation/);
  ecrire(`# v9.1.0${bilan(empreinte(dir))}`);
  assert.throws(() => notesDe(dir, 'v9.1.0'), /vides ou presque/);
  ecrire(NOTES + bilan(empreinte(dir)).replace(/Verdict.*/, ''));
  assert.throws(() => notesDe(dir, 'v9.1.0'), /Verdict/);
  ecrire(NOTES + bilan('inconnue'));
  assert.throws(() => notesDe(dir, 'v9.1.0'), /Empreinte de la rotation/);
});

test('publication refusée dès que la rotation change après le bilan ; les fins de ligne ne comptent pas', t => {
  const { dir, ecrire } = depot(t);
  ecrire(NOTES + bilan(empreinte(dir)));
  const file = path.join(dir, 'lib/scheduler/line.js');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
  notesDe(dir, 'v9.1.0');
  fs.appendFileSync(file, 'autre règle\n');
  assert.throws(() => notesDe(dir, 'v9.1.0'), /un autre code de rotation/);
});

test('outil : usage (2), refus (1), empreinte (0)', () => {
  const lancer = (...args) => spawnSync(process.execPath, [outil, ...args], { encoding: 'utf8' });
  assert.equal(lancer().status, 2);
  const refus = lancer('v0.0.1');
  assert.equal(refus.status, 1);
  assert.match(refus.stderr, /^Publication refusée\. docs\/versions\/v0\.0\.1\.md manque/);
  assert.equal(lancer('--empreinte').stdout.trim(), empreinte(root));
});

test('release.yml vérifie les notes avant tout essai et publie ce qu’elles disent', () => {
  const controle = workflow.indexOf('run: node scripts/notes-version.js "$RELEASE_VERSION"');
  assert.ok(controle > 0 && controle < workflow.indexOf('- run: npm ci --ignore-scripts'), 'contrôle avant les essais');
  assert.match(workflow, /node scripts\/notes-version\.js "\$env:RELEASE_TAG" \$notes\n\s+if \(\$LASTEXITCODE -ne 0\) \{ throw/);
  assert.match(workflow, /gh release create [^\n]* --notes-file \$notes /);
  assert.doesNotMatch(workflow, /--generate-notes/);
});
