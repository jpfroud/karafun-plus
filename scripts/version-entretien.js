#!/usr/bin/env node
'use strict';
// Version d'entretien (.github/RELEASE.md) : le numéro de correctif suivant, publié sans
// personne quand rien de ce qui est livré n'a changé depuis la dernière version, à part des
// mises à jour de dépendances. Lancé chaque nuit par le workflow « Version d'entretien ».
//
//   node scripts/version-entretien.js               lance les contrôles qui manquent sur ce commit,
//                                                   sinon dit quelle version comparer (GITHUB_OUTPUT)
//   node scripts/version-entretien.js --publier     revoit tout, puis lance « Release »
//   node scripts/version-entretien.js --simulation  lit et affiche, sans rien changer
//   node scripts/version-entretien.js --simulation <avant> <après>
//                                                   juge seulement ce qui a changé entre deux commits
// Codes : 0 rien à faire, à plus tard, ou prêt ; 1 une version était due et ne peut pas sortir
// seule (deux nuits de suite, scripts/entretien.js prévient) ; 2 usage.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readManifest } = require('./preparer-livrable');

const JOUR = 24 * 60 * 60 * 1000;
const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/;
// Workflows qui doivent être verts sur le commit publié.
const CONTROLES = [['ci.yml', 'Tests'], ['securite.yml', 'Sécurité'], ['codeql.yml', 'CodeQL']];
// Job de securite.yml qui analyse la version déjà publiée : rouge quand elle a une faille, ce que
// la version d'entretien vient justement corriger. Il ne juge pas le commit.
const IMAGE_PUBLIEE = 'Trivy (image publiée latest)';
const DEPENDANCES = ['package.json', 'package-lock.json', 'Dockerfile', 'deploy/compose.yaml'];
// Ce qui n'entre ni dans le kit, ni dans l'image, ni sur le serveur. Tout autre fichier hors de
// livrable.json compte comme livré : fabrication du kit, deploy/, fichier inconnu. Les workflows,
// release.yml compris, ne donnent aucun fichier au kit ni à l'image : une personne les relit
// toujours, et « Release » vérifie ce qu'il a construit.
const HORS = [/^(?:\.claude|\.codex|\.github|\.gstack|docs|solver|test)\//, /^tools\/(?!diag-karafun\.js$)/, /^scripts\/(?!preparer-livrable\.js$)/,
  /^(?:AGENTS|CLAUDE|CONTEXTE-REPRISE|CONTRIBUTING|DESIGN|README|SECURITY|TODOS)\.md$/, /^\.(?:editorconfig|gitignore|trivyignore)$/];
// Pile du protocole KaraFun : jamais sans essai de la télécommande (dependabot-auto-merge.yml).
const PROTOCOLE = /^(?:socket\.io.*|engine\.io.*|ws|xmlhttprequest-ssl)$/;

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args[0]} : ${String(r.stderr || r.error?.message).trim().split('\n')[0]}`);
  return r.stdout;
}

const egal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const memesCles = (a, b) => egal(Object.keys(a).sort(), Object.keys(b).sort());
// Correctif ou version mineure, vers le haut seulement. En 0.x, la mineure casse aussi.
function montee(avant, apres) {
  const [a, b] = [avant, apres].map(v => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number));
  if (!a || !b || a[0] !== b[0] || (a[0] === 0 && a[1] !== b[1])) return false;
  return b[1] > a[1] || (b[1] === a[1] && b[2] > a[2]);
}

// Ce qu'un fichier de dépendances a changé : { mises, doutes }. Tout ce qui n'est pas reconnu
// est un doute.
function npm(avant, apres, verrou) {
  const [a, b] = [avant, apres].map(texte => JSON.parse(texte));
  const mises = [], doutes = [];
  const changer = (nom, de, vers) => {
    if (PROTOCOLE.test(nom)) doutes.push(`${nom} porte le protocole de KaraFun`);
    else if (!montee(de, vers)) doutes.push(`${nom} : ${de} → ${vers} n’est ni un correctif ni une version mineure`);
    else mises.push({ nom: `\`${nom}\``, avant: de, apres: vers });
  };
  // Dépendances déclarées : mêmes noms, versions seules changées ; le reste identique.
  const declarees = (x, y, quoi) => {
    const { dependencies: dx = {}, ...rx } = x, { dependencies: dy = {}, ...ry } = y;
    if (!egal(rx, ry) || !memesCles(dx, dy)) { doutes.push(`${quoi} : plus que des versions de dépendances`); return; }
    for (const nom of Object.keys(dx)) if (dx[nom] !== dy[nom]) changer(nom, dx[nom], dy[nom]);
  };
  if (!verrou) { declarees(a, b, 'package.json'); return { mises, doutes }; }
  const { packages: pa, ...ra } = a, { packages: pb, ...rb } = b;
  if (!egal(ra, rb) || !memesCles(pa, pb)) return { mises, doutes: ['package-lock.json : paquet ajouté, retiré, ou en-tête changé'] };
  declarees(pa[''], pb[''], 'package-lock.json');
  for (const cle of Object.keys(pa).filter(Boolean)) {
    const de = pa[cle], vers = pb[cle], nom = cle.slice(cle.lastIndexOf('node_modules/') + 13);
    if (egal(de, vers)) continue;
    // Même paquet, même source : le registre npm, avec son empreinte, sans script d'installation.
    const adresse = `https://registry.npmjs.org/${nom}/-/${nom.split('/').pop()}-${vers.version}.tgz`;
    if (vers.resolved !== adresse || !/^sha512-/.test(vers.integrity) || vers.hasInstallScript) doutes.push(`${nom} : source inattendue ou script d’installation`);
    else changer(nom, de.version, vers.version);
  }
  return { mises, doutes };
}
// Une image par ligne reconnue ; tout le reste du fichier doit être identique.
function images(avant, apres, forme, juger) {
  const lire = texte => {
    const trouvees = [];
    return { reste: texte.replace(forme, (_, debut, image, etiquette, empreinte, fin = '') => { trouvees.push({ image, etiquette, empreinte }); return `${debut}${image}${fin}`; }), trouvees };
  };
  const a = lire(avant), b = lire(apres);
  if (a.reste !== b.reste) return { mises: [], doutes: ['plus que des versions d’images'] };
  const paires = a.trouvees.map((de, i) => [de, b.trouvees[i]]).filter(([de, vers]) => !egal(de, vers));
  return { mises: paires.filter(paire => juger(...paire)).map(([de, vers]) => ({ nom: de.image, avant: de.etiquette, apres: vers.etiquette, empreintes: [de.empreinte, vers.empreinte] })),
    doutes: paires.filter(paire => !juger(...paire)).map(([de, vers]) => `${de.image} : ${de.etiquette} → ${vers.etiquette}, une montée`) };
}
const LIRE = {
  'package.json': (a, b) => npm(a, b, false),
  'package-lock.json': (a, b) => npm(a, b, true),
  // Même étiquette : seule l'empreinte change (règle de la dernière LTS, SECURITY.md).
  Dockerfile: (a, b) => images(a, b, /^(FROM (?:--platform=\S+ )?)([^\s:@]+):([^\s@]+)@(sha256:[0-9a-f]{64})( AS \S+)?$/gm, (de, vers) => de.etiquette === vers.etiquette),
  'deploy/compose.yaml': (a, b) => images(a, b, /^( +image: )(caddy):([^\s@]+)@(sha256:[0-9a-f]{64})$/gm, (de, vers) => de.etiquette === vers.etiquette || montee(de.etiquette, vers.etiquette)),
};

// Ce qui a changé de livré entre deux commits : autres (code, fichier inconnu), mises
// (dépendances montées), doutes (dépendances qu'une personne doit voir).
function examiner(root, avant, apres = 'HEAD') {
  git(root, 'merge-base', '--is-ancestor', avant, apres);
  const { commun, windows } = readManifest(root);
  const livre = nom => [...commun, ...windows].some(entree => nom === entree || nom.startsWith(`${entree}/`));
  const champs = git(root, 'diff', '--raw', '--no-renames', '--no-abbrev', '-z', avant, apres).split('\0');
  const autres = [], mises = new Map(), doutes = [];
  for (let i = 0; i + 1 < champs.length; i += 2) {
    const [modeAvant, modeApres, , , etat] = champs[i].slice(1).split(' '), nom = champs[i + 1];
    if (!DEPENDANCES.includes(nom)) { if (livre(nom) || !HORS.some(forme => forme.test(nom))) autres.push(nom); continue; }
    if (etat !== 'M' || modeAvant !== modeApres) { doutes.push(`${nom} : fichier ajouté, retiré ou d’une autre nature`); continue; }
    const vu = LIRE[nom](git(root, 'show', `${avant}:${nom}`), git(root, 'show', `${apres}:${nom}`));
    for (const mise of vu.mises) mises.set(JSON.stringify(mise), mise);
    doutes.push(...vu.doutes);
    if (!vu.mises.length && !vu.doutes.length) doutes.push(`${nom} : changement non reconnu`);
  }
  return { autres, mises: [...mises.values()], doutes: [...new Set(doutes)] };
}

const ligne = ({ nom, avant, apres, empreintes }) => {
  const court = empreinte => `\`${empreinte.slice(7, 19)}\``;
  if (nom === 'node') return `Node.js et le système de l’image du serveur : correctifs du jour, ${court(empreintes[0])} → ${court(empreintes[1])} (version de Node.js ci-dessus)`;
  const quoi = nom === 'caddy' ? 'Caddy, l’entrée HTTPS du serveur' : nom;
  return avant === apres ? `${quoi} ${apres} : image refaite, ${court(empreintes[0])} → ${court(empreintes[1])}` : `${quoi} : ${avant} → ${apres}`;
};

// Notes d'une version sans fichier dans docs/versions/, pour scripts/notes-version.js : refusées
// si ce n'est pas une version d'entretien. `bilan` contrôle les notes de la version d'avant et
// l'empreinte de la rotation : même code, même bilan.
function notesEntretien(root, version, bilan) {
  const [, x, y, z] = STABLE.exec(version) || [];
  if (!Number(z)) throw new Error('pas un numéro de correctif');
  const avant = `v${x}.${y}.${z - 1}`;
  const { autres, mises, doutes } = examiner(root, avant);
  if (autres.length) throw new Error(`${autres[0]} a changé depuis ${avant}`);
  if (doutes.length) throw new Error(doutes[0]);
  if (!mises.length) throw new Error(`rien de livré n’a changé depuis ${avant}`);
  let reference = z - 1;
  while (reference > 0 && !fs.existsSync(path.join(root, `docs/versions/v${x}.${y}.${reference}.md`))) reference--;
  bilan(`v${x}.${y}.${reference}`);
  return `# ${version}

Version d’entretien : des composants mis à jour, rien d’autre. Rien ne change à l’écran ni dans l’ordre de passage.

## Ce qui est mis à jour

${mises.map(mise => `- ${ligne(mise)}`).join('\n')}

## Installer

- **Sur un serveur** : « Plus » → « Mise à jour » → « Vérifier et mettre à jour », de préférence bar fermé.
- **Sur le PC du bar** : télécharge \`KIT-BAR-KARAFUN.zip\` ci-dessous et suis « Mettre à jour » du [guide du bar](https://github.com/jpfroud/karafun-plus/blob/${version}/GUIDE-BAR.md#mettre-à-jour).
- **Chez un hébergeur** : il s’en occupe, tu n’as rien à faire.

[Tous les changements](https://github.com/jpfroud/karafun-plus/compare/${avant}...${version})
`;
}

// Le commit a-t-il passé ce contrôle ? L'image déjà publiée mise à part.
async function reussi(api, fichier, execution) {
  if (execution.conclusion === 'success') return true;
  if (fichier !== 'securite.yml' || execution.conclusion !== 'failure') return false;
  const { jobs } = await api(`/actions/runs/${execution.id}/jobs?per_page=100`);
  const autres = jobs.filter(job => job.name !== IMAGE_PUBLIEE);
  return autres.some(job => job.conclusion === 'success') && autres.every(job => ['success', 'skipped'].includes(job.conclusion));
}

// Ce qu'il faut faire maintenant : { etat, raison, version, reference, controles }.
// etat : rien, attendre, personne (due, mais pas seule), controles (à lancer), prete.
async function decider({ api, root, tete, maintenant = Date.now(), simulation = false }) {
  const publiee = await api('/releases/latest'), reference = publiee.tag_name;
  const [, x, y, z] = STABLE.exec(reference) || [];
  if (!x) return { etat: 'personne', raison: `dernière version illisible (${reference})` };
  const version = `v${x}.${y}.${Number(z) + 1}`;
  const { workflow_runs: publications } = await api('/actions/workflows/release.yml/runs?per_page=30');
  const { autres, mises, doutes } = examiner(root, reference, tete);
  const rendre = (etat, raison, plus = {}) => ({ etat, raison, version, reference, mises, ...plus });
  // Notes écrites seules : c'était une version d'entretien. Sortie à moitié (étiquette sans release,
  // ou release sans attestation), personne d'autre ne le verrait.
  const entretien = tag => !git(root, 'ls-tree', '--name-only', tag, `docs/versions/${tag}.md`);
  const seule = entretien(reference);
  for (const tag of git(root, 'tag', '--list', reference, version).split('\n').filter(Boolean)) {
    const commit = git(root, 'rev-parse', `${tag}^{commit}`).trim();
    const siennes = publications.filter(p => p.head_sha === commit);
    if (siennes.length && entretien(tag) && siennes.every(p => p.status === 'completed' && p.conclusion !== 'success')) return rendre('personne', `« Release » a échoué en publiant ${tag}, la relancer en entier (« Re-run all jobs ») : ${siennes[0].html_url}`);
  }
  if (autres.length) return rendre('rien', `du code livré a changé depuis ${reference} (${autres.slice(0, 3).join(', ')}${autres.length > 3 ? '…' : ''}) : une personne publie la prochaine version`);
  if (!mises.length && !doutes.length) return rendre('rien', `rien de livré n’a changé depuis ${reference}`);
  if (git(root, 'ls-tree', '--name-only', tete, `docs/versions/${version}.md`)) return rendre('rien', `une personne prépare ${version} (docs/versions/${version}.md)`);
  const des = Date.parse(publiee.published_at) + (seule ? 7 : 1) * JOUR;
  if (!(maintenant >= des)) return rendre('attendre', `pas avant le ${new Date(des).toISOString().slice(0, 16)} UTC (${reference} vient de sortir)`);
  if (publications.some(p => p.status !== 'completed')) return rendre('attendre', 'une publication est en cours');
  if (doutes.length) return rendre('personne', doutes.join(' ; '));
  const ratee = publications.find(p => p.head_sha === tete && p.conclusion !== 'success');
  if (ratee) return rendre('personne', `« Release » n’a pas abouti sur ce commit : ${ratee.html_url}`);
  const etiquettes = await api(`/git/matching-refs/tags/${version}`);
  if (etiquettes.some(e => e.ref === `refs/tags/${version}`)) return rendre('personne', `${version} a déjà servi (version retirée, ou publication inachevée)`);
  if (!simulation && (await api('/git/ref/heads/main')).object.sha !== tete) return rendre('attendre', 'main a avancé : au prochain passage');
  const { workflow_runs: executions } = await api(`/actions/runs?head_sha=${tete}&branch=main&per_page=100`);
  const manquants = [], relances = [];
  for (const [fichier, nom] of CONTROLES) {
    const derniere = executions.filter(e => e.path.startsWith(`.github/workflows/${fichier}`) && ['push', 'schedule', 'workflow_dispatch'].includes(e.event))
      .sort((a, b) => b.run_number - a.run_number)[0];
    if (!derniere || (derniere.status === 'completed' && derniere.conclusion === 'cancelled')) manquants.push(fichier);
    else if (derniere.status !== 'completed') return rendre('attendre', `« ${nom} » tourne encore sur ce commit`);
    else if (!await reussi(api, fichier, derniere)) {
      if (derniere.run_attempt > 1) return rendre('personne', `« ${nom} » échoue sur ce commit : ${derniere.html_url}`);
      relances.push(derniere.id);
    }
  }
  if (manquants.length || relances.length) return rendre('controles', 'contrôles à passer sur ce commit d’abord', { manquants, relances });
  return rendre('prete', 'tout est vert sur ce commit');
}

async function versionEntretien({ publier = false, simulation = false, sortie, journal = console.log, ...options }) {
  const { api, tete } = options;
  const vu = await decider({ ...options, simulation });
  if (vu.mises?.length) journal(`${vu.version}, depuis ${vu.reference} :\n${vu.mises.map(mise => `- ${ligne(mise)}`).join('\n')}`);
  journal(`${{ rien: 'Rien à publier', attendre: 'Plus tard', personne: 'Une personne est nécessaire', controles: 'Pas encore', prete: 'Prête' }[vu.etat]} : ${vu.raison}.`);
  if (simulation) return vu;
  if (sortie) fs.appendFileSync(sortie, `etat=${vu.etat}\n`);
  if (vu.etat === 'controles') {
    // Une fusion automatique ne lance rien sur main (SECURITY.md) : ces contrôles se demandent ici.
    for (const fichier of vu.manquants) await api(`/actions/workflows/${fichier}/dispatches`, { methode: 'POST', corps: { ref: 'main' } });
    for (const id of vu.relances) await api(`/actions/runs/${id}/rerun-failed-jobs`, { methode: 'POST' });
  }
  if (vu.etat === 'prete' && publier) {
    // « Release » refuse un autre commit que celui-ci, si main avance entre-temps.
    await api('/actions/workflows/release.yml/dispatches', { methode: 'POST', corps: { ref: 'main', inputs: { version: vu.version, commit: tete } } });
    journal(`« Release » lancée pour ${vu.version}.`);
  } else if (vu.etat === 'prete' && sortie) fs.appendFileSync(sortie, `version=${vu.version}\nreference=${vu.reference}\n`);
  return vu;
}

async function main(argv) {
  const root = path.join(__dirname, '..');
  const simulation = argv[0] === '--simulation', publier = argv[0] === '--publier';
  const depot = process.env.GITHUB_REPOSITORY || (simulation ? 'jpfroud/karafun-plus' : ''), jeton = process.env.GITHUB_TOKEN;
  if (![0, 1, 3].includes(argv.length) || (argv.length && !simulation && !publier) || (publier && argv.length > 1)) {
    console.error('Usage : node scripts/version-entretien.js [--publier | --simulation [<avant> <après>]]');
    return 2;
  }
  if (argv.length === 3) {
    const { autres, mises, doutes } = examiner(root, argv[1], argv[2]);
    for (const mise of mises) console.log(`- ${ligne(mise)}`);
    console.log(autres.length ? `Une personne publie : ${autres.length} fichier(s) livré(s) changé(s), dont ${autres[0]}.`
      : doutes.length ? `Une personne est nécessaire : ${doutes.join(' ; ')}.` : mises.length ? 'Version d’entretien.' : 'Rien à publier.');
    return 0;
  }
  if (!depot || !(jeton || simulation)) {
    console.error('GITHUB_REPOSITORY et GITHUB_TOKEN sont requis (rien avec --simulation).');
    return 2;
  }
  const { client } = require('./entretien');
  const api = client({ appel: fetch, depot, jeton, attendre: ms => new Promise(resolve => setTimeout(resolve, ms)) });
  const { etat, raison, version } = await versionEntretien({ api, root, tete: git(root, 'rev-parse', 'HEAD').trim(), publier, simulation, sortie: process.env.GITHUB_OUTPUT });
  if (etat !== 'personne' || simulation) return 0;
  console.error(`::error::Version d’entretien ${version || ''} due, mais une personne est nécessaire : ${raison}.`);
  return 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, erreur => {
    console.error(`::error::Version d’entretien impossible : ${erreur.message}`);
    process.exitCode = 1;
  });
}

module.exports = { examiner, notesEntretien, versionEntretien, HORS, IMAGE_PUBLIEE };
