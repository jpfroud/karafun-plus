#!/usr/bin/env node
'use strict';
// Entretien du dépôt (workflow « Entretien », SECURITY.md) : relance une fois les
// contrôles en échec, et tient une seule issue de ce qui attend une personne.
//
//   node scripts/entretien.js               relance et tient l'issue à jour
//   node scripts/entretien.js --simulation  lit et affiche, sans rien changer
const MARQUE = '<!-- entretien -->';
const JOUR = 24 * 60 * 60 * 1000;
// L'alerte nomme le système : un bar sous Windows n'est pas touché par une panne sur Mac.
const liaison = (systeme, machine) => lien => `**KaraFun pour ${systeme}** : l'application n'arrive plus à s'y relier, ou à y lancer une chanson. Essai fait deux fois sur un ${machine} de GitHub, pas dans un bar : KaraFun a peut-être changé. Avant la prochaine soirée, sur un ${machine}, ouvrir KaraFun, y relier l'application et lancer une chanson. L'étape qui échoue est nommée ici : [résultat](${lien}).`;
// Workflows suivis sur main. Jamais release.yml : relancer une publication est
// l'affaire d'une personne.
const SUIVIS = [
  { fichier: 'ci.yml', nom: 'Tests', evenements: ['push'] },
  { fichier: 'securite.yml', nom: 'Sécurité', evenements: ['push', 'schedule'] },
  { fichier: 'codeql.yml', nom: 'CodeQL', evenements: ['push', 'schedule'] },
  // Chaque jour : un nouveau passage ne lève pas l'alerte du précédent avant d'avoir réussi.
  { fichier: 'essai-karafun-mac.yml', nom: 'Essai KaraFun Mac', evenements: ['schedule'], passages: 5, texte: liaison('Mac', 'Mac') },
  { fichier: 'essai-karafun-windows.yml', nom: 'Essai KaraFun Windows', evenements: ['schedule'], passages: 5, texte: liaison('Windows', 'PC Windows') },
];
const ECHECS = new Set(['failure', 'timed_out', 'startup_failure']);
const echoue = execution => execution.status === 'completed' && ECHECS.has(execution.conclusion);

// La dernière exécution de chaque workflow, dans l'ordre reçu ou non.
function dernieres(executions) {
  const parWorkflow = new Map();
  for (const execution of executions) {
    const connue = parWorkflow.get(execution.workflow_id);
    if (!connue || execution.run_number > connue.run_number) parWorkflow.set(execution.workflow_id, execution);
  }
  return [...parWorkflow.values()];
}
// Un premier échec se relance ; le second attend une personne.
function trier(executions) {
  const ratees = executions.filter(echoue);
  return { relances: ratees.filter(e => e.run_attempt === 1), definitifs: ratees.filter(e => e.run_attempt > 1) };
}

// Ce qu'une PR de Dependabot demande : { relances, alerte }.
function examinerPr(pr, executions, maintenant) {
  const siennes = dernieres(executions.filter(e => e.event === 'pull_request' && e.head_sha === pr.head.sha));
  const { relances, definitifs } = trier(siennes);
  const lien = `[PR ${pr.number}](${pr.html_url})`;
  const alerte = (genre, texte) => ({ cle: `pr${pr.number}:${genre}`, texte: `${lien}, ${texte}` });
  if (definitifs.length) return { relances, alerte: alerte('echec', `échec deux fois de suite : ${definitifs.map(e => `[${e.name}](${e.html_url})`).join(', ')}. À corriger, ou à fermer.`) };
  if (relances.length || siennes.some(e => e.status !== 'completed')) return { relances, alerte: null };
  const age = maintenant - Date.parse(pr.created_at);
  if (!pr.auto_merge) return { relances, alerte: age > JOUR ? alerte('relire', 'à relire puis à fusionner : cette mise à jour ne fusionne jamais seule.') : null };
  return { relances, alerte: age > 3 * JOUR ? alerte('attente', 'verte mais pas fusionnée depuis plus de trois jours : y commenter `@dependabot rebase`.') : null };
}
// `executions` : la plus récente d'abord. Elle seule se relance ; l'alerte suit la dernière qui a conclu.
function examinerMain({ nom, fichier, texte }, evenement, executions) {
  const { relances } = trier(executions.slice(0, 1));
  const conclue = executions.find(e => e.conclusion === 'success' || (echoue(e) && e.run_attempt > 1));
  const { definitifs } = trier(conclue ? [conclue] : []);
  const quoi = evenement === 'schedule' ? `l'analyse planifiée « ${nom} »` : `« ${nom} » sur \`main\``;
  const suite = fichier === 'securite.yml' && evenement === 'schedule' ? ' Si c\'est l\'image publiée, il faut une nouvelle version (RELEASE.md).' : '';
  return { relances, alerte: definitifs.length ? { cle: `main:${fichier}:${evenement}`, texte: texte ? texte(conclue.html_url) : `${quoi} échoue deux fois de suite : [détail](${conclue.html_url}).${suite}` } : null };
}

// La version d'entretien (version-entretien.yml) échoue quand elle est due et ne peut pas sortir. Jugée
// sur ses passages concluants des trois derniers jours, sans relance : il en faut deux en échec.
// Un passage qui attend, ou qui lance des contrôles, ne conclut rien : l'alerte tient jusqu'à
// « Rien à publier » ou une publication lancée. Workflow arrêté : plus d'alerte.
async function examinerVersion(api) {
  const fichier = '/actions/workflows/version-entretien.yml';
  if ((await api(fichier)).state !== 'active') return { relances: [], alerte: null };
  const { workflow_runs: passages } = await api(`${fichier}/runs?branch=main&event=schedule&status=completed&per_page=6`);
  const rates = [];
  for (const passage of liste(passages, 'versions d’entretien')) {
    if (echoue(passage)) rates.push(passage);
    else if (passage.conclusion === 'success') {
      const { jobs } = await api(`/actions/runs/${passage.id}/jobs`);
      if (jobs.some(job => job.steps.some(etape => ['Rien à publier', 'Release lancée'].includes(etape.name) && etape.conclusion === 'success'))) break;
    }
    if (rates.length === 2) break;
  }
  if (rates.length < 2) return { relances: [], alerte: null };
  return { relances: [], alerte: { cle: 'version-entretien', texte: `une version d'entretien n'a pas pu sortir seule, ou pas en entier : [raison](${rates[0].html_url}). Suite dans RELEASE.md, « Les versions d'entretien ».` } };
}

const lignes = alertes => alertes.map(a => `- ${a.texte}`).join('\n');
const titreIssue = alertes => `Entretien : ${alertes.length} point${alertes.length > 1 ? 's' : ''} à voir`;
const corpsIssue = alertes => [MARQUE, `<!-- cles: ${alertes.map(a => a.cle).join(' ')} -->`,
  'Le reste se fait seul. Ceci attend une personne :', '', lignes(alertes), '',
  'Cette issue se met à jour toutes les trois heures et se ferme seule. Les notes vont en commentaire : ce texte est réécrit. Règle : « Ce qui attend une personne » de `SECURITY.md`.'].join('\n');

// Lecture refaite deux fois : une coupure d'un instant ne prévient personne.
function client({ appel, depot, jeton, attendre }) {
  return async (chemin, { methode = 'GET', corps } = {}) => {
    const url = `https://api.github.com/repos/${depot}${chemin}`;
    for (let essai = 1; ; essai++) {
      try {
        const reponse = await appel(url, { method: methode, signal: AbortSignal.timeout(30000),
          headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'karafun-plus-entretien',
            ...(jeton ? { Authorization: `Bearer ${jeton}` } : {}), ...(corps ? { 'Content-Type': 'application/json' } : {}) },
          ...(corps ? { body: JSON.stringify(corps) } : {}) });
        if (!reponse.ok) throw new Error(`${methode} ${chemin} : HTTP ${reponse.status}`);
        const texte = await reponse.text();
        return texte ? JSON.parse(texte) : null;
      } catch (erreur) {
        if (methode !== 'GET' || essai === 3) throw erreur;
        await attendre(essai * 5000);
      }
    }
  };
}
const liste = (valeur, quoi) => {
  if (!Array.isArray(valeur)) throw new Error(`GitHub, ${quoi} : réponse inattendue`);
  return valeur;
};

async function tenirIssue(api, depot, alertes) {
  const ouvertes = liste(await api(`/issues?state=open&creator=${encodeURIComponent('github-actions[bot]')}&per_page=100`), 'issues ouvertes');
  const issue = ouvertes.find(i => !i.pull_request && String(i.body).includes(MARQUE));
  if (!alertes.length) {
    if (!issue) return 'rien à signaler';
    await api(`/issues/${issue.number}`, { methode: 'PATCH', corps: { state: 'closed', state_reason: 'completed' } });
    return `issue ${issue.number} fermée`;
  }
  const corps = corpsIssue(alertes);
  if (!issue) {
    const creee = await api('/issues', { methode: 'POST', corps: { title: titreIssue(alertes), body: corps, assignees: [depot.split('/')[0]] } });
    // GitHub écarte sans rien dire un assigné refusé : l'échec est alors le seul avertissement.
    if (!creee.assignees?.length) throw new Error(`issue ${creee.number} ouverte sans assigné : GitHub ne préviendra personne`);
    return `issue ${creee.number} ouverte`;
  }
  if (issue.body === corps) return `issue ${issue.number} inchangée`;
  // Le message d'abord : s'il échoue, le corps garde ses clés et le passage suivant le renvoie.
  const connues = new Set((/<!-- cles: (.*?) -->/.exec(issue.body)?.[1] || '').split(' '));
  const nouvelles = alertes.filter(a => !connues.has(a.cle));
  if (nouvelles.length) await api(`/issues/${issue.number}/comments`, { methode: 'POST', corps: { body: `Nouveau :\n\n${lignes(nouvelles)}` } });
  await api(`/issues/${issue.number}`, { methode: 'PATCH', corps: { title: titreIssue(alertes), body: corps } });
  return `issue ${issue.number} mise à jour`;
}

async function entretien({ appel = fetch, depot, jeton, maintenant = Date.now(), simulation = false, journal = console.log,
  attendre = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const api = client({ appel, depot, jeton, attendre });
  const resultats = [];
  const prs = liste(await api('/pulls?state=open&per_page=100'), 'PR ouvertes').filter(pr => pr.user?.login === 'dependabot[bot]');
  for (const pr of prs) {
    const { workflow_runs: executions } = await api(`/actions/runs?head_sha=${pr.head.sha}&per_page=100`);
    resultats.push(examinerPr(pr, liste(executions, `exécutions de la PR ${pr.number}`), maintenant));
  }
  for (const suivi of SUIVIS) for (const evenement of suivi.evenements) {
    const { workflow_runs: executions } = await api(`/actions/workflows/${suivi.fichier}/runs?branch=main&event=${evenement}&per_page=${suivi.passages || 1}`);
    resultats.push(examinerMain(suivi, evenement, liste(executions, `exécutions de ${suivi.fichier}`)));
  }
  resultats.push(await examinerVersion(api));
  const relances = resultats.flatMap(r => r.relances), alertes = resultats.map(r => r.alerte).filter(Boolean);
  for (const execution of relances) {
    journal(`Relance : ${execution.name} (${execution.html_url})`);
    if (!simulation) await api(`/actions/runs/${execution.id}/rerun-failed-jobs`, { methode: 'POST' });
  }
  journal(alertes.length ? lignes(alertes) : 'Rien n’attend une personne.');
  const action = simulation ? 'simulation' : await tenirIssue(api, depot, alertes);
  journal(`Entretien : ${action}.`);
  return { relances, alertes, action };
}

if (require.main === module) {
  const simulation = process.argv.includes('--simulation');
  const depot = process.env.GITHUB_REPOSITORY, jeton = process.env.GITHUB_TOKEN;
  if (!depot || !(jeton || simulation)) {
    console.error('GITHUB_REPOSITORY et GITHUB_TOKEN sont requis (GITHUB_REPOSITORY seul avec --simulation).');
    process.exit(2);
  }
  entretien({ depot, jeton, simulation }).catch(erreur => {
    console.error(`::error::Entretien impossible : ${erreur.message}`);
    process.exitCode = 1;
  });
}

module.exports = { client, dernieres, examinerPr, examinerMain, entretien, MARQUE, SUIVIS };
