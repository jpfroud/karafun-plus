'use strict';
// Version d'entretien (scripts/version-entretien.js), sur de vrais petits dépôts git partis des
// fichiers de dépendances de celui-ci ; GitHub est simulé.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { examiner, versionEntretien, HORS, IMAGE_PUBLIEE } = require('../scripts/version-entretien');
const { readManifest } = require('../scripts/preparer-livrable');
const { empreinte, notesDe } = require('../scripts/notes-version');

const root = path.join(__dirname, '..');
const lire = nom => fs.readFileSync(path.join(root, nom), 'utf8').replace(/\r\n/g, '\n');
// Un hook git en cours détournerait les dépôts d'essai.
for (const nom of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete process.env[nom];
const skip = spawnSync('git', ['--version']).status === 0 ? false : 'git absent';

const LIVRABLE = JSON.stringify({ commun: ['package.json', 'package-lock.json', 'server.js', 'public'], windows: ['GUIDE-BAR.md'] });
const DEPART = { 'livrable.json': LIVRABLE, 'server.js': 'code\n', 'public/page.html': 'page\n', 'GUIDE-BAR.md': 'guide\n', 'README.md': 'x\n', 'test/a.js': 'x\n',
  'scheduler.js': 'ordre\n', 'lib/scheduler/line.js': 'ordre\n', 'song-repeats.js': 'ordre\n',
  ...Object.fromEntries(['package.json', 'package-lock.json', 'Dockerfile', 'deploy/compose.yaml'].map(nom => [nom, lire(nom)])) };

function depot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'version-entretien-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const g = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=essai', '-c', 'user.email=essai@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  // Valeur null : fichier retiré.
  const enregistrer = fichiers => {
    for (const [nom, texte] of Object.entries(fichiers)) {
      const fichier = path.join(dir, nom);
      if (texte === null) { fs.rmSync(fichier); continue; }
      fs.mkdirSync(path.dirname(fichier), { recursive: true });
      fs.writeFileSync(fichier, texte);
    }
    g('add', '-A'); g('commit', '-qm', 'x');
    return g('rev-parse', 'HEAD');
  };
  g('init', '-q');
  enregistrer(DEPART);
  const notes = `# v9.1.0\n\n${'Ce qui change pour le bar. '.repeat(12)}\n\n## Bilan de rotation\n\nVerdict : équilibre (Jain) 0,8.\n\nEmpreinte de la rotation : \`${empreinte(dir)}\`\n`;
  enregistrer({ 'docs/versions/v9.1.0.md': notes });
  g('tag', 'v9.1.0');
  return { dir, g, enregistrer };
}

const autreEmpreinte = `sha256:${'ab'.repeat(32)}`;
const NODE = { Dockerfile: DEPART.Dockerfile.replace(/sha256:[0-9a-f]{64}/g, autreEmpreinte) };
const verrou = JSON.parse(DEPART['package-lock.json']);
// Le verrou avec un paquet changé ; `declaree` : aussi dans package.json.
function paquet(nom, version, { declaree = false, ...plus } = {}) {
  const copie = structuredClone(verrou), entree = copie.packages[`node_modules/${nom}`];
  Object.assign(entree, { version, resolved: `https://registry.npmjs.org/${nom}/-/${nom}-${version}.tgz`, integrity: 'sha512-neuf==' }, plus);
  const fichiers = {};
  if (declaree) {
    copie.packages[''].dependencies[nom] = version;
    const declare = JSON.parse(DEPART['package.json']);
    declare.dependencies[nom] = version;
    fichiers['package.json'] = `${JSON.stringify(declare, null, 2)}\n`;
  }
  return { ...fichiers, 'package-lock.json': `${JSON.stringify(copie, null, 2)}\n` };
}
const plusUn = nom => verrou.packages[`node_modules/${nom}`].version.replace(/\d+$/, n => Number(n) + 1);
const caddy = version => ({ 'deploy/compose.yaml': DEPART['deploy/compose.yaml'].replace(/caddy:[\d.]+@sha256:[0-9a-f]{64}/, `caddy:${version}@${autreEmpreinte}`) });
const CADDY = /caddy:([\d.]+)@/.exec(DEPART['deploy/compose.yaml'])[1];
const caddyPlus = CADDY.replace(/\d+$/, n => Number(n) + 1);

test('V1 dépendances seules : ce qui est monté, de … à …', { skip }, t => {
  const { dir, g, enregistrer } = depot(t);
  for (const [cas, fichiers, attendu] of [
    ['images de base', NODE, [['node', undefined]]],
    ['Caddy', caddy(caddyPlus), [['caddy', caddyPlus]]],
    ['Caddy, image refaite', caddy(CADDY), [['caddy', CADDY]]],
    ['paquet déclaré', paquet('qrcode', plusUn('qrcode'), { declaree: true }), [['`qrcode`', plusUn('qrcode')]]],
    ['paquet indirect, avec un document et un essai', { ...paquet('yargs', '15.5.0'), 'README.md': 'y\n', 'test/b.js': 'z\n' }, [['`yargs`', '15.5.0']]],
  ]) {
    g('reset', '-q', '--hard', 'v9.1.0');
    enregistrer(fichiers);
    const { autres, mises, doutes } = examiner(dir, 'v9.1.0');
    assert.deepEqual([autres, doutes], [[], []], cas);
    assert.deepEqual(mises.map(m => [m.nom, m.nom === 'node' ? undefined : m.apres]), attendu, cas);
  }
  g('reset', '-q', '--hard', 'v9.1.0');
  enregistrer({ 'README.md': 'seul\n', 'docs/x.md': 'x\n', '.github/workflows/x.yml': 'x\n' });
  assert.deepEqual(examiner(dir, 'v9.1.0'), { autres: [], mises: [], doutes: [] }, 'rien de livré');
});

test('V2 un autre fichier livré, ou un fichier inconnu, laisse la version à une personne', { skip }, t => {
  const { dir, g, enregistrer } = depot(t);
  for (const [nom, texte] of [['server.js', 'autre\n'], ['public/neuf.html', 'x\n'], ['GUIDE-BAR.md', 'x\n'], ['livrable.json', `${LIVRABLE}\n`], ['server.js', null],
    ['deploy/Caddyfile', 'x\n'], ['PREPARER-KIT-BAR.ps1', 'x\n'], ['launcher/x.cs', 'x\n'], ['scripts/preparer-livrable.js', 'x\n'], ['.dockerignore', 'x\n'], ['inconnu', 'x\n']]) {
    g('reset', '-q', '--hard', 'v9.1.0');
    enregistrer({ ...NODE, [nom]: texte });
    assert.deepEqual(examiner(dir, 'v9.1.0').autres, [nom]);
  }
  // Renommer un fichier livré se voit des deux côtés.
  g('reset', '-q', '--hard', 'v9.1.0');
  enregistrer({ 'server.js': null, 'test/server.js': 'code\n' });
  assert.deepEqual(examiner(dir, 'v9.1.0').autres, ['server.js']);
  g('checkout', '-q', '--orphan', 'ailleurs'); g('commit', '-qm', 'x');
  assert.throws(() => examiner(dir, 'v9.1.0'), /merge-base/, 'version hors de l’historique');
});

test('V3 une dépendance montée autrement que par un correctif connu demande une personne', { skip }, t => {
  const { dir, g, enregistrer } = depot(t);
  const json = (nom, changer) => { const x = JSON.parse(DEPART[nom]); changer(x); return { [nom]: `${JSON.stringify(x, null, 2)}\n` }; };
  for (const [cas, fichiers, motif] of [
    ['version majeure', paquet('qrcode', '2.0.0', { declaree: true }), /ni un correctif/],
    ['mineure en 0.x', paquet('qr', '0.99.0', { declaree: true }), /ni un correctif/],
    ['retour en arrière', paquet('yargs', '15.0.0'), /ni un correctif/],
    ['préversion', paquet('yargs', '15.9.0-rc.1'), /ni un correctif/],
    ['protocole KaraFun', paquet('ws', plusUn('ws')), /protocole/],
    ['protocole KaraFun, déclaré', paquet('socket.io-client', plusUn('socket.io-client'), { declaree: true }), /protocole/],
    ['autre source', paquet('yargs', '15.5.0', { resolved: 'https://exemple.test/yargs.tgz' }), /source inattendue/],
    ['script d’installation', paquet('yargs', '15.5.0', { hasInstallScript: true }), /script d’installation/],
    ['même version, autre empreinte', paquet('yargs', verrou.packages['node_modules/yargs'].version), /ni un correctif/],
    ['paquet ajouté', json('package-lock.json', x => { x.packages['node_modules/neuf'] = {}; }), /ajouté/],
    ['script de package.json', json('package.json', x => { x.scripts.start = 'autre'; }), /plus que des versions/],
    ['dépendance ajoutée', json('package.json', x => { x.dependencies.neuf = '1.0.0'; }), /plus que des versions/],
    ['autre étiquette de Node', { Dockerfile: NODE.Dockerfile.replaceAll('node:26-', 'node:28-') }, /une montée/],
    ['Dockerfile, autre ligne', { Dockerfile: `${NODE.Dockerfile}RUN true\n` }, /plus que des versions/],
    ['Caddy majeur', caddy('3.0.0'), /une montée/],
    ['compose, autre ligne', { 'deploy/compose.yaml': `${caddy(caddyPlus)['deploy/compose.yaml']}# x\n` }, /plus que des versions/],
    ['fichier retiré', { Dockerfile: null }, /retiré/],
  ]) {
    g('reset', '-q', '--hard', 'v9.1.0');
    enregistrer(fichiers);
    const { autres, doutes } = examiner(dir, 'v9.1.0');
    assert.deepEqual(autres, [], cas);
    assert.match(doutes.join(' ; '), motif, cas);
  }
});

test('V4 notes écrites seules, avec le bilan de la version d’avant ; refusées pour tout le reste', { skip }, t => {
  const { dir, g, enregistrer } = depot(t);
  assert.throws(() => notesDe(dir, 'v9.1.1'), /manque : écris les notes.*rien de livré/);
  enregistrer({ ...NODE, ...paquet('yargs', '15.5.0') });
  const notes = notesDe(dir, 'v9.1.1');
  assert.match(notes, /^# v9\.1\.1\n/);
  assert.match(notes, /Rien ne change à l’écran ni dans l’ordre de passage/);
  assert.match(notes, /- `yargs` : 15\.4\.1 → 15\.5\.0\n/);
  assert.match(notes, /compare\/v9\.1\.0\.\.\.v9\.1\.1/);
  assert.doesNotMatch(notes, /undefined|Bilan/);
  for (const version of ['v9.1.2', 'v9.2.0', 'v9.1.1-rc.1']) assert.throws(() => notesDe(dir, version), /manque/, version);
  // La suivante s'appuie sur le même bilan, à travers une version sans fichier.
  g('tag', 'v9.1.1');
  enregistrer(caddy(caddyPlus));
  assert.match(notesDe(dir, 'v9.1.2'), new RegExp(`Caddy, l’entrée HTTPS du serveur : ${CADDY.replaceAll('.', '\\.')} → `));
  // Bilan d'un autre code de rotation : refusé, même si rien d'autre ne l'a vu.
  fs.appendFileSync(path.join(dir, 'scheduler.js'), 'autre\n');
  assert.throws(() => notesDe(dir, 'v9.1.2'), /autre code de rotation/);
  g('checkout', '-q', 'scheduler.js');
  enregistrer({ 'server.js': 'autre\n' });
  assert.throws(() => notesDe(dir, 'v9.1.2'), /server\.js a changé depuis v9\.1\.1/);
});

const MAINTENANT = Date.parse('2026-12-27T01:23:00Z');
const ilYA = jours => new Date(MAINTENANT - jours * 86400000).toISOString();
// GitHub simulé pour un commit `tete` dont tout est vert ; `vert: false`, aucun contrôle dessus.
function github(tete, { reference = 'v9.1.0', jours = 10, publications = [], etiquettes = [], main = tete, vert = true, runs = {}, jobs = [] } = {}) {
  const ecrits = [];
  const execution = (fichier, extra) => ({ id: fichier, path: `.github/workflows/${fichier}`, event: 'push', status: 'completed', conclusion: 'success', run_number: 5, run_attempt: 1, html_url: `https://exemple.test/${fichier}`, ...extra });
  const api = async (chemin, { methode, corps } = {}) => {
    if (methode) { ecrits.push([chemin, corps]); return null; }
    if (chemin === '/releases/latest') return { tag_name: reference, published_at: ilYA(jours) };
    if (chemin.startsWith('/actions/workflows/release.yml/runs')) return { workflow_runs: publications };
    if (chemin.startsWith('/git/matching-refs/tags/')) return etiquettes.map(nom => ({ ref: `refs/tags/${nom}` }));
    if (chemin === '/actions/runs/securite.yml/jobs?per_page=100') return { jobs };
    if (chemin === '/git/ref/heads/main') return { object: { sha: main } };
    assert.ok(chemin.startsWith(`/actions/runs?head_sha=${tete}&branch=main`), chemin);
    return { workflow_runs: ['ci.yml', 'securite.yml', 'codeql.yml'].filter(f => vert || runs[f]).flatMap(f => (runs[f] || [{}]).map(extra => execution(f, extra))) };
  };
  return { api, ecrits };
}

test('V5 une version due sort une fois, sur ce commit exact, et seulement avec --publier', { skip }, async t => {
  const { dir, enregistrer } = depot(t);
  const tete = enregistrer(NODE), sortie = path.join(dir, 'sortie');
  const lancer = async (situation, options = {}) => {
    const g = github(tete, situation);
    const { etat, raison } = await versionEntretien({ api: g.api, root: dir, tete, maintenant: MAINTENANT, journal: () => {}, ...options });
    return { etat, raison, ecrits: g.ecrits };
  };
  assert.deepEqual((await lancer({}, { publier: true })).ecrits, [['/actions/workflows/release.yml/dispatches', { ref: 'main', inputs: { version: 'v9.1.1', commit: tete } }]]);
  const examen = await lancer({}, { sortie });
  assert.deepEqual([examen.etat, examen.ecrits, fs.readFileSync(sortie, 'utf8')], ['prete', [], 'etat=prete\nversion=v9.1.1\nreference=v9.1.0\n']);
  assert.deepEqual((await lancer({}, { publier: true, simulation: true })).ecrits, []);
  const echec = extra => ({ status: 'completed', conclusion: 'failure', head_sha: tete, html_url: 'x', ...extra });
  const rouge = [{ conclusion: 'failure', run_attempt: 2 }], job = (name, conclusion) => ({ name, conclusion });
  for (const [cas, situation, etat, motif] of [
    ['version de moins d’un jour', { jours: 0.9 }, 'attendre', /pas avant/],
    ['publication en cours', { publications: [{ status: 'in_progress', head_sha: 'autre' }] }, 'attendre', /en cours/],
    ['main a avancé', { main: 'autre' }, 'attendre', /avancé/],
    ['contrôle en cours', { runs: { 'ci.yml': [{ status: 'queued', conclusion: null }] } }, 'attendre', /Tests/],
    ['publication ratée sur ce commit', { publications: [echec()] }, 'personne', /Release/],
    ['publication annulée sur ce commit', { publications: [echec({ conclusion: 'cancelled' })] }, 'personne', /Release/],
    ['publication ratée sur un autre commit', { publications: [echec({ head_sha: 'autre' })] }, 'prete', /vert/],
    ['numéro déjà servi', { etiquettes: ['v9.1.1'] }, 'personne', /déjà servi/],
    ['numéro qui commence pareil', { etiquettes: ['v9.1.10'] }, 'prete', /vert/],
    ['contrôle rouge deux fois', { runs: { 'codeql.yml': [{ conclusion: 'failure', run_attempt: 2 }] } }, 'personne', /CodeQL/],
    ['le dernier passage compte', { runs: { 'securite.yml': [{ run_number: 4 }, { run_number: 9, conclusion: 'failure', run_attempt: 2 }] } }, 'personne', /Sécurité/],
    // La faille de l'image déjà publiée ne retient pas la version qui la corrige ; toute autre, si.
    ['image publiée vulnérable', { runs: { 'securite.yml': rouge }, jobs: [job(IMAGE_PUBLIEE, 'failure'), job('Trivy (image construite)', 'success'), job('Revue', 'skipped')] }, 'prete', /vert/],
    ['image publiée et commit vulnérables', { runs: { 'securite.yml': rouge }, jobs: [job(IMAGE_PUBLIEE, 'failure'), job('Trivy (image construite)', 'failure')] }, 'personne', /Sécurité/],
    ['jobs illisibles', { runs: { 'securite.yml': rouge } }, 'personne', /Sécurité/],
    ['une PR ne compte pas', { runs: { 'ci.yml': [{ event: 'pull_request' }] } }, 'controles', /contrôles/],
    ['version illisible', { reference: 'v9.1.0-rc.1' }, 'personne', /illisible/],
  ]) {
    const vu = await lancer(situation, { publier: true });
    assert.equal(vu.etat, etat, `${cas} : ${vu.raison}`);
    assert.match(vu.raison, motif, cas);
    assert.equal(vu.ecrits.some(([chemin]) => /release/.test(chemin)), etat === 'prete', cas);
  }
});

test('V6 les contrôles absents de main sont lancés, un premier échec relancé', { skip }, async t => {
  const { dir, enregistrer } = depot(t);
  const tete = enregistrer(NODE);
  const lancer = async situation => {
    const g = github(tete, situation);
    await versionEntretien({ api: g.api, root: dir, tete, maintenant: MAINTENANT, journal: () => {}, publier: true });
    return g.ecrits;
  };
  assert.deepEqual(await lancer({ vert: false }), ['ci.yml', 'securite.yml', 'codeql.yml'].map(f => [`/actions/workflows/${f}/dispatches`, { ref: 'main' }]));
  assert.deepEqual(await lancer({ runs: { 'ci.yml': [{ conclusion: 'failure' }], 'codeql.yml': [{ conclusion: 'cancelled' }] } }),
    [['/actions/workflows/codeql.yml/dispatches', { ref: 'main' }], ['/actions/runs/ci.yml/rerun-failed-jobs', undefined]]);
});

test('V7 une version d’entretien par semaine ; du code changé reste silencieux, un doute prévient', { skip }, async t => {
  const { dir, g, enregistrer } = depot(t);
  enregistrer(NODE); g('tag', 'v9.1.1');
  const etat = async (tete, situation) => (await versionEntretien({ api: github(tete, { reference: 'v9.1.1', ...situation }).api, root: dir, tete, maintenant: MAINTENANT, journal: () => {} })).etat;
  const caddyMonte = enregistrer(caddy(caddyPlus));
  assert.equal(await etat(caddyMonte, { jours: 6.9 }), 'attendre');
  assert.equal(await etat(caddyMonte, { jours: 7.1 }), 'prete');
  assert.equal(await etat(enregistrer({ 'docs/versions/v9.1.2.md': 'en préparation\n' })), 'rien', 'une personne la prépare');
  g('reset', '-q', '--hard', 'v9.1.1');
  const sortie = g('rev-parse', 'HEAD');
  assert.equal(await etat(sortie), 'rien');
  // Sortie, mais « Release » a échoué après : personne d'autre ne le verrait.
  const publication = conclusion => ({ publications: [{ status: 'completed', conclusion, head_sha: sortie, html_url: 'x' }] });
  assert.equal(await etat(sortie, publication('failure')), 'personne');
  assert.equal(await etat(sortie, publication('success')), 'rien');
  // Une autre publication ratée sur le même commit ne dit rien de celle qui a réussi.
  assert.equal(await etat(sortie, { publications: [...publication('failure').publications, ...publication('success').publications] }), 'rien');
  // Étiquette posée, puis échec avant la release : signalé même si du code est fusionné ensuite.
  const inachevee = enregistrer(caddy(caddyPlus)); g('tag', 'v9.1.2');
  const ratee = { publications: [{ status: 'completed', conclusion: 'failure', head_sha: inachevee, html_url: 'x' }] }, code = enregistrer({ 'server.js': 'autre\n' });
  assert.equal(await etat(code, ratee), 'personne');
  assert.equal(await etat(code), 'rien', 'version retirée');
  g('tag', '-d', 'v9.1.2'); g('reset', '-q', '--hard', 'v9.1.1');
  assert.equal(await etat(enregistrer(paquet('ws', plusUn('ws')))), 'personne');
  assert.equal(await etat(enregistrer({ 'server.js': 'autre\n' })), 'rien');
});

test('V8 la liste des fichiers non livrés ne recouvre ni le kit, ni l’image, ni le serveur', () => {
  const { commun, windows } = readManifest(root);
  for (const nom of [...commun, ...windows, 'livrable.json', '.dockerignore', 'PREPARER-KIT-BAR.ps1', 'CREER-LANCEUR.ps1', 'launcher/x', 'scripts/preparer-livrable.js', 'Dockerfile',
    ...fs.readdirSync(path.join(root, 'deploy')).map(f => `deploy/${f}`)]) {
    assert.ok(!HORS.some(forme => forme.test(nom)), nom);
  }
  // Outils de la CI : leur montée ne retient pas une version d'entretien, et n'en déclenche aucune.
  for (const nom of ['tools/navigateur/package.json', 'tools/navigateur/package-lock.json', 'tools/images/compose.yaml', 'tools/zizmor/requirements.txt', 'tools/lint/package.json']) {
    assert.ok(HORS.some(forme => forme.test(nom)), nom);
  }
});

test('V9 le workflow : les images tournent sans droit d’écriture, Release vérifie le commit et l’historique', () => {
  const texte = lire('.github/workflows/version-entretien.yml');
  const comparer = texte.slice(texte.indexOf('\n  comparer:'), texte.indexOf('\n  publier:'));
  assert.doesNotMatch(comparer, /write|github\.token|secrets/);
  assert.match(comparer, /comparer-images\.js "\$REFERENCE" --seul/);
  assert.match(texte.slice(texte.indexOf('\n  publier:')), /needs: comparer\n/);
  assert.equal(texte.match(/if: github\.ref == 'refs\/heads\/main'/g).length, 1);
  // Noms lus par les deux scripts.
  assert.ok(lire('.github/workflows/securite.yml').includes(`    name: ${IMAGE_PUBLIEE}\n`));
  assert.match(texte, /- name: Release lancée\n\s+if: steps\.lancer\.outputs\.etat == 'prete'/);
  assert.match(texte, /- name: Rien à publier\n\s+if: steps\.examiner\.outputs\.etat == 'rien'/);
  const release = lire('.github/workflows/release.yml');
  assert.match(release, /COMMIT_EXIGE: \$\{\{ inputs\.commit \}\}/);
  assert.match(release, /\[ "\$COMMIT_EXIGE" != "\$GITHUB_SHA" \]; then\n[^\n]+\n\s+exit 1/);
  assert.equal(release.match(/fetch-depth: 0/g).length, 2, 'les deux jobs qui lisent les notes');
});

test('V10 outil : usage (2), simulation entre deux commits sans réseau', { skip }, () => {
  const lancer = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts/version-entretien.js'), ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: '', GITHUB_REPOSITORY: '' } });
  for (const args of [[], ['--publier'], ['--autre'], ['--publier', 'x', 'y'], ['--simulation', 'x']]) assert.equal(lancer(...args).status, 2, args.join(' '));
});
