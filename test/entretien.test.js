'use strict';
// Entretien du dépôt (scripts/entretien.js), sans réseau : GitHub est simulé.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { entretien, MARQUE, SUIVIS } = require('../scripts/entretien');

const MAINTENANT = Date.parse('2026-12-26T12:00:00Z');
const ilYA = jours => new Date(MAINTENANT - jours * 86400000).toISOString();
const pr = (number, extra = {}) => ({ number, html_url: `https://exemple.test/pr/${number}`, user: { login: 'dependabot[bot]' },
  head: { sha: `sha${number}` }, created_at: ilYA(0.1), auto_merge: { merge_method: 'merge' }, ...extra });
const execution = (id, extra = {}) => ({ id, workflow_id: 1, run_number: id, run_attempt: 1, name: 'Sécurité', event: 'pull_request',
  status: 'completed', conclusion: 'success', html_url: `https://exemple.test/run/${id}`, ...extra });

// `runs` : exécutions par sha, ou par « fichier événement » pour main.
function github({ version = 'active', prs = [], runs = {}, issues = [], pannes = 0, assignees = ['jpfroud'] } = {}) {
  const ecrits = [];
  const appel = async (url, { method, body }) => {
    const { pathname, searchParams } = new URL(url), chemin = pathname.replace('/repos/jpfroud/karafun-plus', '');
    const rendre = (json, status = 200) => ({ ok: status < 400, status, text: async () => json === null ? '' : JSON.stringify(json) });
    if (method !== 'GET') { ecrits.push([method, chemin, body && JSON.parse(body)]); return rendre(chemin === '/issues' ? { number: 7, assignees } : null); }
    if (pannes-- > 0) return rendre({}, 502);
    if (chemin === '/pulls') return rendre(prs);
    if (chemin === '/issues') return rendre(issues);
    if (chemin === '/actions/runs') return rendre({ workflow_runs: (runs[searchParams.get('head_sha')] || []).map(r => ({ head_sha: searchParams.get('head_sha'), ...r })) });
    if (chemin === '/actions/workflows/version-entretien.yml') return rendre({ state: version });
    const passage = /^\/actions\/runs\/(\d+)\/jobs$/.exec(chemin);
    if (passage) return rendre({ jobs: runs[`jobs ${passage[1]}`] || [] });
    const fichier = /^\/actions\/workflows\/(.+)\/runs$/.exec(chemin)[1];
    assert.equal(searchParams.get('branch'), 'main');
    return rendre({ workflow_runs: runs[`${fichier} ${searchParams.get('event')}`] || [] });
  };
  return { ecrits, lancer: (options = {}) => entretien({ appel, depot: 'jpfroud/karafun-plus', jeton: 'x', maintenant: MAINTENANT, journal: () => {}, attendre: async () => {}, ...options }) };
}

test('E1 rien à faire : aucune écriture, aucune issue', async () => {
  const g = github({ prs: [pr(1), pr(2, { user: { login: 'quelquun' }, created_at: ilYA(30), auto_merge: null })], runs: { sha1: [execution(1)] } });
  assert.deepEqual(await g.lancer(), { relances: [], alertes: [], action: 'rien à signaler' });
  assert.deepEqual(g.ecrits, []);
});

test('E2 un premier échec est relancé une fois, sans prévenir ; le second prévient, sans relance', async () => {
  const premier = github({ prs: [pr(101)], runs: { sha101: [execution(5, { conclusion: 'failure' }), execution(4, { workflow_id: 2 })] } });
  assert.deepEqual((await premier.lancer()).alertes, []);
  assert.deepEqual(premier.ecrits, [['POST', '/actions/runs/5/rerun-failed-jobs', undefined]]);
  const second = github({ prs: [pr(101)], runs: { sha101: [execution(5, { conclusion: 'failure', run_attempt: 2 })] } });
  assert.deepEqual((await second.lancer()).alertes.map(a => a.cle), ['pr101:echec']);
  const [[methode, chemin, corps], ...reste] = second.ecrits;
  assert.deepEqual([methode, chemin, corps.assignees, reste], ['POST', '/issues', ['jpfroud'], []]);
  assert.ok(corps.body.includes(MARQUE));
});

test('E3 seule compte la dernière exécution de chaque workflow, sur le dernier commit de la PR', async () => {
  const g = github({ prs: [pr(1)], runs: { sha1: [execution(3, { conclusion: 'failure', run_attempt: 2 }), execution(9),
    execution(12, { conclusion: 'failure', event: 'push', workflow_id: 3 }), execution(11, { conclusion: 'failure', head_sha: 'ancien', workflow_id: 4 })] } });
  assert.deepEqual(await g.lancer(), { relances: [], alertes: [], action: 'rien à signaler' });
});

test('E4 une PR qui ne fusionne jamais seule prévient après un jour, une PR en retard après trois', async () => {
  const cles = async (jours, auto_merge, status = 'completed') => (await github({ prs: [pr(1, { created_at: ilYA(jours), auto_merge })], runs: { sha1: [execution(1, { status })] } }).lancer()).alertes.map(a => a.cle);
  assert.deepEqual(await cles(0.5, null), []);
  assert.deepEqual(await cles(1.5, null), ['pr1:relire']);
  assert.deepEqual(await cles(2.5, {}), []);
  assert.deepEqual(await cles(3.5, {}), ['pr1:attente']);
  assert.deepEqual(await cles(9, {}, 'in_progress'), [], 'contrôles en cours');
});

test('E5 main et l’analyse planifiée : une réussite après un envoi ne cache pas l’échec du lundi ; jamais la publication', async () => {
  const rate = { conclusion: 'failure', run_attempt: 2 };
  const g = github({ runs: { 'securite.yml push': [execution(2)], 'securite.yml schedule': [execution(1, rate)], 'ci.yml push': [execution(3, { conclusion: 'failure' })] } });
  const { alertes, relances } = await g.lancer();
  assert.deepEqual([alertes.map(a => a.cle), relances.map(r => r.id)], [['main:securite.yml:schedule'], [3]]);
  assert.match(alertes[0].texte, /nouvelle version/);
  assert.equal(SUIVIS.some(s => /release/.test(s.fichier)), false);
});

for (const [fichier, systeme] of [['essai-karafun-mac.yml', 'Mac'], ['essai-karafun-windows.yml', 'Windows']]) test(`E5b la liaison quotidienne avec KaraFun pour ${systeme} : un échec se relance sans prévenir, et l’alerte tient jusqu’à une réussite`, async () => {
  const voir = async (...passages) => {
    const { alertes, relances } = await github({ runs: { [`${fichier} schedule`]: passages.map((p, i) => execution(9 - i, p)) } }).lancer();
    return [alertes.map(a => a.cle), relances.map(r => r.id), alertes[0]?.texte];
  };
  const reussi = {}, premier = { conclusion: 'failure' }, second = { conclusion: 'failure', run_attempt: 2 }, encours = { status: 'in_progress', conclusion: null };
  const cle = [`main:${fichier}:schedule`];
  assert.deepEqual((await voir(premier, reussi)).slice(0, 2), [[], [9]]);
  const [cles, relances, texte] = await voir(second, reussi);
  assert.deepEqual([cles, relances], [cle, []]);
  assert.match(texte, new RegExp(`^\\*\\*KaraFun pour ${systeme}\\*\\* .*KaraFun a peut-être changé.*run/9`));
  // Le lendemain : même alerte, donc aucun message de plus, tant que rien n'a réussi.
  assert.deepEqual(await voir(encours, second), [cle, [], texte.replace('run/9', 'run/8')]);
  assert.deepEqual((await voir(premier, second)).slice(0, 2), [cle, [9]]);
  assert.deepEqual((await voir(reussi, second)).slice(0, 2), [[], []]);
});

test('E6 une seule issue : un message pour une nouveauté seulement, fermée seule', async () => {
  const situation = { prs: [pr(1, { created_at: ilYA(5) })], runs: { sha1: [execution(1)] } };
  const neuve = github(situation);
  await neuve.lancer();
  const body = neuve.ecrits[0][2].body;
  const pareille = github({ ...situation, issues: [{ number: 7, body }] });
  assert.equal((await pareille.lancer()).action, 'issue 7 inchangée');
  assert.deepEqual(pareille.ecrits, []);
  const autre = github({ ...situation, issues: [{ number: 7, body: `${MARQUE}\n<!-- cles: pr8:echec -->` }] });
  await autre.lancer();
  assert.deepEqual(autre.ecrits.map(e => e.slice(0, 2)), [['POST', '/issues/7/comments'], ['PATCH', '/issues/7']]);
  const finie = github({ issues: [{ number: 3, body: '<!-- veille-versions -->' }, { number: 7, body }] });
  assert.equal((await finie.lancer()).action, 'issue 7 fermée');
  assert.deepEqual(finie.ecrits, [['PATCH', '/issues/7', { state: 'closed', state_reason: 'completed' }]]);
});

test('E7 une coupure passagère est relue ; une vraie panne, un assigné refusé ou une réponse illisible échouent', async () => {
  assert.equal((await github({ pannes: 2 }).lancer()).action, 'rien à signaler');
  await assert.rejects(github({ pannes: 3 }).lancer(), /HTTP 502/);
  await assert.rejects(github({ prs: { message: 'non' } }).lancer(), /réponse inattendue/);
  await assert.rejects(github({ prs: [pr(1, { created_at: ilYA(5) })], assignees: [] }).lancer(), /sans assigné/);
});

test('E9 une version d’entretien due qui ne sort pas : une alerte après deux passages finis, sans relance, tue si le workflow est arrêté', async () => {
  const passages = (...conclusions) => ({ 'version-entretien.yml schedule': conclusions.map((conclusion, i) => execution(9 - i, { conclusion })) });
  const cles = async (runs, version) => { const { alertes, relances } = await github({ runs, version }).lancer(); assert.deepEqual(relances, []); return alertes.map(a => a.cle); };
  assert.deepEqual(await cles(passages('failure', 'failure')), ['version-entretien']);
  // Un passage qui n'a fait qu'attendre ne lève pas l'alerte ; « Rien à publier » ou une publication, si.
  const attente = [{ name: 'Une version est-elle due ?', conclusion: 'success', steps: [{ name: 'Rien à publier', conclusion: 'skipped' }] }, { name: 'Lancer Release', conclusion: 'success', steps: [{ name: 'Release lancée', conclusion: 'skipped' }] }];
  const rien = [{ ...attente[0], steps: [{ name: 'Rien à publier', conclusion: 'success' }] }], sortie = [attente[0], { ...attente[1], steps: [{ name: 'Release lancée', conclusion: 'success' }] }];
  const situation = passages('success', 'failure', 'success', 'failure');
  assert.deepEqual(await cles({ ...situation, 'jobs 9': attente, 'jobs 7': attente }), ['version-entretien']);
  for (const conclu of [rien, sortie]) {
    assert.deepEqual(await cles({ ...situation, 'jobs 9': conclu, 'jobs 7': attente }), []);
    assert.deepEqual(await cles({ ...situation, 'jobs 9': attente, 'jobs 7': conclu }), []);
  }
  assert.deepEqual(await cles(passages('failure')), []);
  assert.deepEqual(await cles(passages('failure', 'failure'), 'disabled_manually'), []);
});

test('E8 la simulation lit sans rien écrire ; sans dépôt, le script le dit', async () => {
  const g = github({ prs: [pr(1, { created_at: ilYA(5) })], runs: { 'ci.yml push': [execution(3, { conclusion: 'failure' })] } });
  const { alertes, relances, action } = await g.lancer({ simulation: true });
  assert.deepEqual([alertes.length, relances.length, action, g.ecrits], [1, 1, 'simulation', []]);
  const run = spawnSync(process.execPath, [require.resolve('../scripts/entretien')], { encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: '', GITHUB_TOKEN: '' } });
  assert.equal(run.status, 2);
});
