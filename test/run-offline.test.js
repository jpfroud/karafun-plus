'use strict';
// Le lanceur de la suite hors ligne : tout est lancé, rien n'est mêlé, un échec
// ou un fichier bloqué se voit sans cacher les autres, et ce qui est ignoré est dit.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { plan, runJobs, conclusion, missingTools, OUTSIDE, LAST_LINE } = require('./run-offline');

const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'run-offline.js'), ...args], { encoding: 'utf8', timeout: 60000 });
const jobsOf = ({ chains, alone }) => [...chains.flat(), ...alone];

test('plan : chaque essai du dossier une fois, le vrai Timefold seul, les démos l’une après l’autre', () => {
  const whole = plan(), files = jobsOf(whole).filter(job => !job.classic).flatMap(job => job.files);
  const tests = fs.readdirSync(__dirname).filter(name => name.endsWith('.test.js') && !OUTSIDE.includes(name));
  assert.deepEqual(files.filter(name => name.endsWith('.test.js')).sort(), tests.sort());
  assert.deepEqual(whole.alone.flatMap(job => job.files), ['timefold-integration.test.js']);
  assert.equal(whole.chains.filter(chain => chain.some(job => job.port)).length, 1, 'une démo prend aussi le port de la suivante');
  // Un fichier joué deux fois garde ses ports : jamais deux fois en même temps.
  for (const chain of whole.chains.filter(chain => chain.some(job => job.classic))) {
    assert.deepEqual(chain.map(job => [job.files[0], !!job.classic]), [[chain[0].files[0], false], [chain[0].files[0], true]]);
  }
  const chosen = jobsOf(plan(['battle-titles', 'wait-line.test']));
  assert.deepEqual(chosen.map(job => [job.port || null, job.files]), [[3110, ['battle-titles-api.test.js']], [null, ['wait-line.test.js']]], 'un essai choisi garde sa démo');
});

test('fichiers lancés ensemble : sorties entières, échec et fichier bloqué signalés sans arrêter les autres', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), body);
  const lines = name => `let i = 0; const timer = setInterval(() => { console.log('${name} ' + ++i); if (i === 5) clearInterval(timer); }, 20);`;
  write('a.js', lines('a'));
  write('b.js', lines('b'));
  write('echec.js', "console.log('avant'); console.error('raison'); process.exitCode = 3;");
  const keep = "const dir = require('os').tmpdir(); require('fs').writeFileSync(require('path').join(dir, 'reste'), 'x'); console.log(dir);";
  write('temporaire.js', keep);
  write('bloque.js', `${keep} setInterval(() => {}, 1000);`);
  write('sans-navigateur.js', "console.log('Mesures : ignoré (Playwright ou Chromium absent)');");
  write('deux-ignores.js', "console.log('ℹ pass 4\\nℹ skipped 2');");
  // Un processus laissé derrière garde la sortie ouverte : la suite ne l'attend pas.
  write('orphelin.js', "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' }).unref(); console.log('fini');");
  const shown = [], started = performance.now();
  const chains = ['a', 'b', 'echec', 'bloque', 'sans-navigateur', 'deux-ignores', 'orphelin', 'temporaire', 'temporaire'].map(name => [{ files: [`${name}.js`] }]);
  // 5 s : une machine Windows chargée met parfois plus d'une seconde à lancer node.
  const results = await runJobs({ chains, alone: [{ files: ['a.js'] }] }, { dir, workers: 3, limitMs: 5000, show: result => shown.push(result) });
  assert.equal(results.length, 10);
  assert.deepEqual(shown, results, 'chacun affiché à sa fin');
  const of = name => results.find(result => result.label === `${name}.js`);
  assert.equal(of('a').output, 'a 1\na 2\na 3\na 4\na 5\n');
  assert.equal(of('b').output, 'b 1\nb 2\nb 3\nb 4\nb 5\n');
  assert.equal(results.at(-1).label, 'a.js', 'le fichier à lancer seul passe après les autres');
  assert.deepEqual([of('a').problem, of('echec').problem, of('orphelin').problem], [null, 'code 3', null]);
  assert.match(of('echec').output, /avant[\s\S]*raison/);
  assert.match(of('bloque').problem, /^arrêté après 5 s sans finir$/);
  assert.match(of('bloque').output, /^.*essai-\w+\n$/, 'ce qu’il a dit avant reste visible');
  // Chacun son dossier temporaire, effacé avec lui, même après un arrêt forcé.
  const temps = results.filter(result => /^(temporaire|bloque)\.js$/.test(result.label)).map(result => result.output.trim());
  assert.equal(new Set([os.tmpdir(), ...temps]).size, 4);
  assert.deepEqual(temps.filter(folder => fs.existsSync(folder)), []);
  assert.deepEqual([of('sans-navigateur').skipped, of('deux-ignores').skipped, of('a').skipped], [1, 2, 0]);
  assert.ok(performance.now() - started < 55000, 'aucune attente du processus laissé derrière');

  const bad = conclusion(results, { ms: 61000, whole: true });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /En échec : bloque\.js \(arrêté après 5 s sans finir\), echec\.js \(code 3\)\./);
  assert.ok(!bad.text.includes(LAST_LINE));
  const good = conclusion(results.filter(result => !result.problem), { ms: 61000, whole: true });
  assert.equal(good.ok, true);
  assert.equal(good.text.split('\n').at(-1), LAST_LINE);
  assert.match(good.text, /en 1 min 01 s/);
  assert.match(good.text, /Ignorés sur ce poste : deux-ignores\.js \(2\), sans-navigateur\.js\./);
  assert.notEqual(conclusion([of('a')], { ms: 10, whole: false }).text.split('\n').at(-1), LAST_LINE, 'une partie n’est pas la suite');
});

test('poste : chaque manque avec sa commande, rien à dire quand tout y est', () => {
  const ready = { node: '26.1.0', dependencies: true, java: 25, jar: true, browser: true, jq: true };
  assert.deepEqual(missingTools(ready), []);
  const playwright = /playwright@(\d+\.\d+\.\d+)/.exec(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8'))[1];
  const missing = change => missingTools({ ...ready, ...change });
  assert.deepEqual(missing({ node: '22.4.0' }), [{ blocking: true, text: 'Node 22.4.0 : il faut Node 26 ou plus récent (https://nodejs.org).' }]);
  assert.deepEqual(missing({ dependencies: false }), [{ blocking: true, text: 'Dépendances absentes : npm ci --ignore-scripts' }]);
  assert.equal(missing({ java: 21 })[0].text, 'Java 21 : il faut Java 25 pour l’optimiseur (https://adoptium.net).');
  assert.equal(missing({ java: null })[0].text, 'Java absent : il faut Java 25 pour l’optimiseur (https://adoptium.net).');
  assert.equal(missing({ jar: false })[0].text, 'Optimiseur pas encore construit : mvn -B -f solver/pom.xml verify');
  assert.equal(missing({ browser: false })[0].text, `Playwright ou Chromium absent : npm install --global playwright@${playwright}, puis playwright install chromium`);
  assert.match(missing({ jq: false })[0].text, /^jq absent/);
  assert.ok([{ java: null }, { jar: false }, { browser: false }, { jq: false }].every(change => !missing(change)[0].blocking), 'la suite tourne quand même, en le disant');
});

test('ligne de commande : option inconnue ou nom sans essai refusés, une partie de la suite le dit', () => {
  const unknown = cli('--tout');
  assert.deepEqual([unknown.status, unknown.stdout], [2, '']);
  assert.match(unknown.stderr, /^Option inconnue : --tout\.\n[\s\S]*--verifier-poste/);
  const nothing = cli('nexiste-pas');
  assert.equal(nothing.status, 2);
  assert.match(nothing.stderr, /^Aucun essai ne contient « nexiste-pas » dans son nom\./);
  const some = cli('lire-plan');
  assert.equal(some.status, 0, some.stderr);
  assert.match(some.stdout, /lire-plan\.test\.js \(\d+,\d s\)/);
  assert.match(some.stdout.trimEnd().split('\n').at(-1), /^Essais choisis OK\. La suite entière : node test\/run-offline\.js$/);
});
