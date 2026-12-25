'use strict';
// Suite hors ligne (T1) : chaque essai de test/, sans réseau ni vrai KaraFun.
// Un nouveau « test/x.test.js » est lancé sans rien inscrire ici : seuls les cas
// particuliers sont nommés. Plusieurs fichiers tournent ensemble ; la sortie de
// chacun s'affiche d'un bloc, à sa fin, et un échec n'arrête pas les autres.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { staffRoute } = require('./staff-auth');
const { loadPlaywright } = require('./playwright-browser');

const USAGE = `Suite hors ligne de KaraFun Plus, sans réseau ni vrai KaraFun :
  node test/run-offline.js                    toute la suite, plusieurs minutes
  node test/run-offline.js duo table-move     les fichiers dont le nom contient un de ces mots
  node test/run-offline.js --verifier-poste   ce qui manque à ce poste, et comment l'installer`;
const LAST_LINE = 'T1 et recette approfondie hors ligne OK';
const LIMIT_MS = 10 * 60 * 1000; // par fichier
const root = path.join(__dirname, '..');

// ------------------------------------------------------------------ plan

// Démo à lancer avant ses fichiers : port, durée des titres en secondes. Elle prend
// aussi le port suivant (page des chanteurs) : ces démos passent l'une après l'autre.
const DEMOS = [
  [3100, 4, 'e2e-api.js'],
  [3101, 10, 'recette-profonde.js'],
  [3102, 10, 'public-port.test.js', 'sondes-demo.test.js'],
  [3104, 10, 'new-features-api.js'],
  [3105, 10, 'playlist-api.test.js'],
  [3106, 10, 'admin-identity-api.test.js'],
  [3107, 10, 'phone-ownership-api.test.js'],
  [3108, 10, 'solo-comptoir-api.test.js'],
  [3109, 20, 'presence-next-api.test.js'],
  [3110, 10, 'battle-titles-api.test.js'],
  [3111, 4, 'bar-feedback-api.test.js'],
  [3112, 10, 'transfer-link-api.test.js'],
  [3113, 30, 'bar-feedback-v04-api.test.js'],
  // Mesures de la page du bar dans un vrai navigateur, sur la même démo.
  [3114, 10, 'staff-qr-layout.test.js', 'staff-idle-layout.test.js'],
  [3115, 10, 'solo-access-api.test.js'],
  [3118, 10, 'stage-progress-api.test.js'],
  [3127, 10, 'battle-late-joiner-api.test.js'],
];
// La file d'attente est le mode par défaut (v4.0.0) : la suite s'y joue. Les modes par
// tours restent livrés : les fichiers écrits pour eux s'y épinglent eux-mêmes
// (test/rotation-classique.js), et ceux qui mêlent les deux (gestes du bar, duos,
// listes, tables) y sont rejoués en entier.
const CLASSIC_TOO = ['bar-gestures.test.js', 'sync-regressions.test.js', 'list-regressions.test.js', 'forecast-cache.test.js',
  'duo-withdraw.test.js', 'duo-open.test.js', 'table-move.test.js', 'priority-undo-api.test.js'];
const SCRIPTS = ['check-inline.js', 'sim-night.js']; // essais sans « .test.js » dans leur nom
const ALONE = ['timefold-integration.test.js']; // vrai Timefold à budget de temps : seul, après les autres
const OUTSIDE = ['gstack-gate.test.js']; // lancé à part par la CI (ci.yml, jobs linux et Windows)

// Une chaîne se joue dans l'ordre, les chaînes ensemble : les plus gros fichiers
// d'abord, ils durent souvent le plus longtemps.
function plan(words = []) {
  const chosen = file => !words.length || words.some(word => file.includes(word));
  const elsewhere = new Set([...DEMOS.flatMap(([, , ...files]) => files), ...ALONE, ...OUTSIDE]);
  const size = file => fs.statSync(path.join(__dirname, file)).size;
  const files = [...SCRIPTS, ...fs.readdirSync(__dirname).filter(name => name.endsWith('.test.js') && !elsewhere.has(name))]
    .filter(chosen).sort((a, b) => size(b) - size(a));
  const demos = DEMOS.map(([port, songSeconds, ...names]) => ({ port, songSeconds, files: names.filter(chosen) })).filter(job => job.files.length);
  return {
    chains: [...(demos.length ? [demos] : []),
      ...files.map(file => [{ files: [file] }, ...(CLASSIC_TOO.includes(file) ? [{ files: [file], classic: true }] : [])])],
    alone: ALONE.filter(chosen).map(file => ({ files: [file] })),
  };
}

// ------------------------------------------------------------------ lancement

const seconds = ms => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
const duration = ms => ms < 60000 ? seconds(ms) : `${Math.floor(ms / 60000)} min ${String(Math.round(ms % 60000 / 1000)).padStart(2, '0')} s`;
const skippedIn = output => Number(/^(?:ℹ|#) skipped (\d+)/m.exec(output)?.[1] || 0) || (output.match(/ignoré \(Playwright ou Chromium absent\)/g) || []).length;

// Un dossier temporaire par fichier, effacé avec lui : rien ne reste sur le poste,
// même après un arrêt forcé, et deux fichiers lancés ensemble ne s'y croisent pas.
async function runFile(file, { env = {}, ...options } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'essai-'));
  try { return await runProcess(file, { ...options, env: { ...env, TMPDIR: temp, TEMP: temp, TMP: temp } }); } finally {
    try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); } catch (_) { /* tenu par un processus laissé derrière */ }
  }
}

function runProcess(file, { label = file, env, dir = __dirname, limitMs = LIMIT_MS }) {
  return new Promise(resolve => {
    const started = performance.now(), chunks = [];
    let problem = null;
    const child = spawn(process.execPath, [path.join(dir, file)], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    const timer = setTimeout(() => { problem = `arrêté après ${limitMs < 60000 ? `${String(limitMs / 1000).replace('.', ',')} s` : `${limitMs / 60000} min`} sans finir`; child.kill('SIGKILL'); }, limitMs);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => chunks.push(chunk));
    const finish = () => {
      child.stdout.destroy();
      child.stderr.destroy();
      const output = Buffer.concat(chunks).toString('utf8');
      resolve({ label, problem, output, skipped: skippedIn(output), ms: performance.now() - started });
    };
    child.on('error', error => { clearTimeout(timer); problem = error.message; finish(); });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) problem ||= code === null ? `signal ${signal}` : `code ${code}`;
      // Un processus laissé derrière garderait la sortie ouverte : ne pas l'attendre.
      const late = setTimeout(finish, 1000);
      child.once('close', () => { clearTimeout(late); finish(); });
    });
  });
}

// La démo, ses fichiers, puis son arrêt : rend un problème de la démo elle-même.
async function withDemo({ port, songSeconds }, work) {
  const base = `http://127.0.0.1:${port}`;
  try { await fetch(base); return `le port ${port} est déjà occupé`; } catch (_) { /* libre */ }
  const demo = spawn(process.execPath, ['server.js', '--demo', '--song-seconds', String(songSeconds), '--port', String(port), '--no-open'],
    { cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '', ready = null;
  demo.stderr.on('data', chunk => { errors += chunk; });
  try {
    for (let i = 0; i < 100 && !ready && demo.exitCode === null; i++) {
      try { const { kf } = await (await fetch(base + await staffRoute(base, '/api/staff/state'))).json(); if (kf?.ready) ready = kf; } catch (_) { /* pas encore */ }
      if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!ready) return `pas prête\n${errors}`;
    // Le faux KaraFun parle KCS (issue #59) : la démo passe par le WebSocket de Node, comme au bar.
    if (ready.protocol !== 'kcs') return `prête en ${ready.protocol}, attendu kcs`;
    await work(base);
  } finally {
    const alone = demo.exitCode !== null;
    const stopped = alone ? { code: demo.exitCode } : await new Promise(resolve => {
      demo.once('exit', (code, signal) => resolve({ code, signal }));
      demo.kill();
    });
    // D1 (issue #26) : hors Windows (où demo.kill() coupe le processus sans
    // routine d'arrêt), SIGTERM passe par la routine d'arrêt : code 0, aucun
    // signal, fichier d'arrêt retiré.
    const left = fs.existsSync(path.join(root, 'data', `runtime-${port}.json`));
    if (alone) errors = `arrêtée toute seule (code ${stopped.code})\n${errors}`;
    else if (process.platform !== 'win32' && (stopped.code !== 0 || stopped.signal !== null || left)) {
      errors = `arrêt par SIGTERM incorrect (code ${stopped.code}, signal ${stopped.signal}, fichier runtime ${left ? 'présent' : 'absent'})\n${errors}`;
    } else errors = '';
  }
  return errors || null;
}

async function runJob(job, report, options) {
  const note = job.classic ? ', modes par tours' : job.port ? `, démo du port ${job.port}` : '';
  const files = async env => { for (const file of job.files) report(await runFile(file, { ...options, env, label: file + note })); };
  if (!job.port) return files(job.classic ? { ROTATION_CLASSIQUE: '1' } : {});
  const started = performance.now();
  const problem = await withDemo(job, base => files({ BASE: base }));
  if (problem) report({ label: `démo du port ${job.port}`, problem: problem.split('\n')[0], output: problem, skipped: 0, ms: performance.now() - started });
}

async function runJobs({ chains, alone }, { workers = Math.max(1, Math.min(5, os.availableParallelism() - 1)), show = display, ...options } = {}) {
  const results = [], waiting = [...chains];
  const report = result => { results.push(result); show(result); };
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let chain; (chain = waiting.shift());) for (const job of chain) await runJob(job, report, options);
  }));
  for (const job of alone) await runJob(job, report, options);
  return results;
}

// ------------------------------------------------------------------ affichage

function display({ label, problem, output, ms }) {
  // GitHub replie chaque fichier réussi ; un échec reste ouvert.
  const fold = process.env.GITHUB_ACTIONS && !problem;
  console.log(`${fold ? '::group::' : '── '}${label} (${seconds(ms)})${problem ? ` : ÉCHEC, ${problem}` : ''}`);
  process.stdout.write(!output || output.endsWith('\n') ? output : `${output}\n`);
  if (fold) console.log('::endgroup::');
}

function conclusion(results, { ms, whole }) {
  // Par nom : les fichiers finissent dans un ordre qui change d'une fois à l'autre.
  const byName = [...results].sort((a, b) => a.label.localeCompare(b.label));
  const failed = byName.filter(result => result.problem), skipped = byName.filter(result => result.skipped);
  const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 5).map(({ label, ms: one }) => `${label} ${seconds(one)}`);
  const lines = [`${results.length} fichiers en ${duration(ms)} (l’un après l’autre : ${duration(results.reduce((sum, result) => sum + result.ms, 0))}). Les plus longs : ${slowest.join(', ')}.`];
  if (skipped.length) lines.push(`Ignorés sur ce poste : ${skipped.map(({ label, skipped: count }) => count > 1 ? `${label} (${count})` : label).join(', ')}.`);
  if (failed.length) lines.push(`En échec : ${failed.map(({ label, problem }) => `${label} (${problem})`).join(', ')}.`);
  else lines.push(whole ? LAST_LINE : 'Essais choisis OK. La suite entière : node test/run-offline.js');
  return { ok: !failed.length, text: lines.join('\n') };
}

// ------------------------------------------------------------------ poste

// Versions attendues : lues là où le dépôt les fixe.
const pinned = (file, pattern) => pattern.exec(fs.readFileSync(path.join(root, ...file.split('/')), 'utf8'))[1];

function workstation() {
  const { BUNDLED_JAVA } = require('../solver/bridge');
  const java = spawnSync(fs.existsSync(BUNDLED_JAVA) ? BUNDLED_JAVA : 'java', ['-version'], { encoding: 'utf8', windowsHide: true });
  return { node: process.versions.node, dependencies: fs.existsSync(path.join(root, 'node_modules', 'qrcode')),
    java: Number(/version "(\d+)/.exec(java.stderr || '')?.[1]) || null,
    jar: fs.existsSync(path.join(root, 'solver', 'target', 'karafun-solver.jar')), browser: !!loadPlaywright(),
    // Sous Windows, les essais qui l'emploient (scripts du VPS) ne tournent pas.
    jq: process.platform === 'win32' || spawnSync('jq', ['--version']).status === 0 };
}

// Ce qui manque pour que rien ne soit ignoré ; `blocking` : la suite ne peut pas tourner.
function missingTools(found) {
  const node = pinned('package.json', /"node": ">=(\d+)"/), java = pinned('solver/pom.xml', /<maven\.compiler\.release>(\d+)</);
  const missing = [];
  if (parseInt(found.node, 10) < Number(node)) missing.push({ blocking: true, text: `Node ${found.node} : il faut Node ${node} ou plus récent (https://nodejs.org).` });
  if (!found.dependencies) missing.push({ blocking: true, text: 'Dépendances absentes : npm ci --ignore-scripts' });
  if (!(found.java >= Number(java))) missing.push({ text: `Java ${found.java || 'absent'} : il faut Java ${java} pour l’optimiseur (https://adoptium.net).` });
  if (!found.jar) missing.push({ text: 'Optimiseur pas encore construit : mvn -B -f solver/pom.xml verify' });
  if (!found.browser) missing.push({ text: `Playwright ou Chromium absent : npm install --global playwright@${pinned('.github/workflows/ci.yml', /playwright@(\d+\.\d+\.\d+)/)}, puis playwright install chromium` });
  if (!found.jq) missing.push({ text: 'jq absent : à installer avec les paquets du système (apt install jq, brew install jq)' });
  return missing;
}

// ------------------------------------------------------------------ commande

async function main(args) {
  const checkOnly = args.includes('--verifier-poste'), words = args.filter(arg => arg !== '--verifier-poste');
  const unknown = words.find(word => word.startsWith('-'));
  if (unknown) { console.error(`Option inconnue : ${unknown}.\n${USAGE}`); return 2; }
  const jobs = plan(words);
  const useless = words.find(word => { const only = plan([word]); return !only.chains.length && !only.alone.length; });
  if (useless) { console.error(`Aucun essai ne contient « ${useless} » dans son nom.\n${USAGE}`); return 2; }

  const missing = missingTools(workstation());
  for (const { text } of missing) console.log(`Poste : ${text}`);
  if (checkOnly) { if (!missing.length) console.log('Poste complet : aucun essai ne sera ignoré faute d’outil.'); return missing.length ? 1 : 0; }
  if (missing.some(one => one.blocking)) return 1;

  // Suite du mode PC : un réglage du mode serveur laissé dans l'environnement
  // (KARAOKE_MODE, KARAOKE_PUBLIC_URL…) ne doit atteindre aucun serveur ni
  // aucun bac à sable lancé par les tests.
  for (const name of Object.keys(process.env)) if (name.toUpperCase().startsWith('KARAOKE_')) delete process.env[name];
  const started = performance.now();
  const { ok, text } = conclusion(await runJobs(jobs), { ms: performance.now() - started, whole: !words.length });
  console.log(text);
  return ok ? 0 : 1;
}

module.exports = { plan, runJobs, conclusion, missingTools, OUTSIDE, LAST_LINE };
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error(error); process.exitCode = 1; });
