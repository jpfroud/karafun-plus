'use strict';
// Porte gstack (.claude/hooks/gstack-gate.js et son hook git pre-push) :
// modification refusée sans compétence gstack lancée dans la session ; envoi
// refusé par git tant que le dernier commit envoyé sur chaque branche n'a pas
// exactement le contenu d'une relecture /review terminée et convergée ;
// écriture par l'API GitHub refusée dans ce dépôt. Un faux gstack et un faux
// journal de relecture remplacent les vrais ; les dépôts de test ignorent la
// configuration git de la machine.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOKS = path.join(__dirname, '..', '.claude', 'hooks');
const GATE = path.join(HOOKS, 'gstack-gate.js');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'porte-gstack-'));
const home = path.join(work, 'home');
const empty = path.join(work, 'vide');
const project = path.join(work, 'projet avec espace');
const reviews = path.join(work, 'journal.txt');
const gitConfig = path.join(work, 'gitconfig');
fs.writeFileSync(gitConfig, '');
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: gitEnv });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')} : ${r.stderr}`);
  return r.stdout.trim();
}

// Faux gstack : quelques compétences et un gstack-review-read qui rend le journal préparé.
const gstack = path.join(home, '.claude', 'skills', 'gstack');
fs.mkdirSync(path.join(gstack, 'bin'), { recursive: true });
fs.writeFileSync(path.join(gstack, 'SKILL.md'), '---\nname: gstack\n---\n');
for (const skill of ['build-check', 'review', 'qa', 'retro', 'learn', 'gstack-upgrade']) {
  fs.mkdirSync(path.join(gstack, skill), { recursive: true });
  fs.writeFileSync(path.join(gstack, skill, 'SKILL.md'), `---\nname: ${skill}\n---\n`);
}
// Faux registre : ce gstack retire cso (comme gstack 1.104), tout en gardant
// son dossier dans les sources (cas de plan-eng-review en 1.98, revenu en
// 1.99.5) ; seule la liste GSTACK_RETIRED_SKILLS de gstack la dit retirée.
fs.mkdirSync(path.join(gstack, 'cso'), { recursive: true });
fs.writeFileSync(path.join(gstack, 'cso', 'SKILL.md'), '---\nname: cso\n---\n');
fs.writeFileSync(path.join(gstack, 'bin', 'gstack-install-registry.sh'), '#!/usr/bin/env bash\nGSTACK_RETIRED_SKILLS="investigate cso"\n');
fs.writeFileSync(path.join(gstack, 'bin', 'gstack-review-read'),
  '#!/usr/bin/env bash\ncat "$FAUX_JOURNAL"\nexit "${FAUX_JOURNAL_CODE:-0}"\n');
fs.mkdirSync(empty, { recursive: true });

// Dépôt du projet (chemin avec espace) avec la porte, un dépôt distant nu et un worktree lié.
fs.mkdirSync(path.join(project, '.claude', 'hooks'), { recursive: true });
fs.copyFileSync(GATE, path.join(project, '.claude', 'hooks', 'gstack-gate.js'));
git(work, 'init', '-q', project);
fs.writeFileSync(path.join(project, 'server.js'), '// app\n');
git(project, 'add', '-A');
git(project, 'commit', '-qm', 'depart');
const remote = path.join(work, 'distant.git');
git(work, 'init', '-q', '--bare', remote);
git(project, 'remote', 'add', 'origin', 'git@github.com:Exemple/Projet.git');
git(project, 'remote', 'add', 'essai', remote);
const hooksDir = path.join(project, '.git', 'hooks');
fs.mkdirSync(hooksDir, { recursive: true });
// Regression: CI Windows de la PR #15 — sans extension .sh, le hook pre-push
// était extrait en CRLF sous Windows : bash le refuse (« exit 0\r ») et, sous
// Linux, git ne peut pas l'exécuter et git push reste bloqué. Vérifié avant
// les vrais envois de la section 4, pour échouer ici avec ce message.
assert.ok(!fs.readFileSync(path.join(HOOKS, 'pre-push'), 'utf8').includes('\r'),
  'hook pre-push en fins de ligne LF (copie extraite avant la règle eol=lf : supprimer .claude/hooks/pre-push puis git checkout -- .claude/hooks/pre-push)');
assert.match(spawnSync('git', ['-C', path.join(__dirname, '..'), 'check-attr', 'eol', '--', '.claude/hooks/pre-push'],
  { encoding: 'utf8' }).stdout, /: eol: lf\s*$/, '.gitattributes : hook pre-push extrait en LF sous Windows');
fs.copyFileSync(path.join(HOOKS, 'pre-push'), path.join(hooksDir, 'pre-push'));
fs.chmodSync(path.join(hooksDir, 'pre-push'), 0o755);
const linked = path.join(work, 'worktree lié');
git(project, 'worktree', 'add', '-q', linked, '-b', 'liee');

const baseEnv = { HOME: home, USERPROFILE: home, FAUX_JOURNAL: reviews, GSTACK_ROOT: '', CLAUDE_CONFIG_DIR: '', GSTACK_GATE: '' };
function gate(mode, event, env = {}) {
  const r = spawnSync(process.execPath, [GATE, mode], {
    input: typeof event === 'string' ? event : JSON.stringify({ cwd: project, ...event }),
    encoding: 'utf8',
    env: { ...gitEnv, ...baseEnv, CLAUDE_PROJECT_DIR: project, ...env },
  });
  assert.strictEqual(r.status, 0, `la porte ne doit jamais échouer (${mode}) : ${r.stderr}`);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
const decision = reply => reply && reply.hookSpecificOutput && reply.hookSpecificOutput.permissionDecision;
const reason = reply => (reply && reply.hookSpecificOutput && reply.hookSpecificOutput.permissionDecisionReason) || '';
const edit = (session, file, env) => gate('edit', { session_id: session, tool_name: 'Edit', tool_input: { file_path: file } }, env);
const skill = (session, name) => gate('skill', { session_id: session, tool_name: 'Skill', tool_input: { skill: name, args: 'x' } });

// 1. Modification refusée tant qu'aucune compétence gstack n'a été lancée.
let reply = edit('s1', path.join(project, 'server.js'));
assert.strictEqual(decision(reply), 'deny', 'modification sans compétence gstack');
assert.match(reason(reply), /server\.js/);
assert.match(reason(reply), /défaut signalé → build-check/);
// Regression: gstack 1.98 (GST-1717) a retiré investigate : la porte ne doit plus l'annoncer.
assert.doesNotMatch(reason(reply), /investigate/);
// Regression: gstack 1.103 (#4593) a renommé verify en build-check : la porte ne l'annonce plus.
assert.doesNotMatch(reason(reply), /\bverify\b/);
// Regression: gstack 1.99.5 a rendu plan-eng-review (GST-2726), retiré en 1.98
// (GST-1698) : la porte l'annonce de nouveau pour un plan à challenger.
assert.match(reason(reply), /plan à challenger → plan-eng-review/);
assert.match(reason(reply), /outil Skill/);
// Copie d'un autre agent seule : Claude Code n'a aucune compétence à lancer, le refus nomme l'installateur.
assert.match(reason(reply), /Si Claude Code ne trouve aucune compétence gstack : lancer bash \.claude\/hooks\/install-gstack\.sh claude/);
reply = gate('edit', { session_id: 's1', tool_name: 'Write', tool_input: { file_path: 'public/nouveau.html' } });
assert.strictEqual(decision(reply), 'deny', 'chemin relatif dans le dépôt, fichier pas encore créé');
reply = gate('edit', { session_id: 's1', tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(project, 'a.ipynb') } });
assert.strictEqual(decision(reply), 'deny', 'carnet du dépôt');
assert.strictEqual(decision(edit('s1', path.join(project, '..config.js'))), 'deny', 'un nom commençant par « .. » reste dans le dépôt');

// Hors dépôt, rapport local, données et traces gstack : jamais bloqués.
for (const file of [path.join(work, 'brouillon.js'), path.join(project, 'RAPPORT-TEST.md'),
  path.join(project, '.gstack', 'qa-reports', 'r.md'), path.join(project, 'data', 'soiree.json')]) {
  assert.strictEqual(edit('s1', file), null, `${file} ne doit pas être bloqué`);
}
// L'état de la porte ne se déverrouille pas en l'écrivant soi-même.
reply = gate('edit', { session_id: 's1', tool_name: 'Write', tool_input: { file_path: path.join(project, '.gstack', 'porte', 's1.json') } });
assert.strictEqual(decision(reply), 'deny', 'état de la porte protégé');
fs.mkdirSync(path.join(project, '.gstack', 'porte'), { recursive: true });
fs.writeFileSync(path.join(project, '.gstack', 'porte', 'forge.json'), JSON.stringify({ skills: [{}, { skill: 'simplify' }, { skill: 42 }] }));
assert.strictEqual(decision(edit('forge', path.join(project, 'server.js'))), 'deny', 'des entrées forgées ne comptent pas');

// Compétences étrangères à gstack ou d'administration (sous tous leurs noms) : ne comptent pas.
for (const name of ['simplify', 'retro', 'gstack:learn', 'gstack-upgrade', 'gstack:gstack-upgrade', '../../etc']) skill('s1', name);
gate('prompt', { session_id: 's1', prompt: '/learn quelque chose' });
assert.strictEqual(decision(edit('s1', path.join(project, 'server.js'))), 'deny', 'compétence hors parcours acceptée');

// Regression: gstack 1.98 (GST-1717) — une compétence retirée de gstack
// (investigate, encore listée par une session ouverte avant la mise à jour
// automatique) n'ouvre pas la porte.
skill('s1', 'investigate');
assert.strictEqual(decision(edit('s1', path.join(project, 'server.js'))), 'deny', 'compétence absente de gstack acceptée');
// Regression: gstack 1.103 (#4593) — verify, renommé build-check, n'ouvre plus
// la porte, ni lancé par l'outil Skill ni tapé : /verify est désormais la
// commande propre à Claude Code, pas une compétence gstack.
skill('s1', 'verify');
gate('prompt', { session_id: 's1', prompt: '/verify la file se bloque' });
assert.strictEqual(decision(edit('s1', path.join(project, 'server.js'))), 'deny', 'verify (renommé build-check) accepté');
// Regression: gstack 1.98 (GST-1698) — une compétence de la table que la liste
// GSTACK_RETIRED_SKILLS dit retirée garde son dossier dans les sources, mais
// n'ouvre pas la porte (ici cso, retiré par le faux registre).
skill('s1', 'cso');
gate('prompt', { session_id: 's1', prompt: '/cso audit' });
assert.strictEqual(decision(edit('s1', path.join(project, 'server.js'))), 'deny', 'compétence retirée par gstack acceptée');

// 2. Une compétence gstack lancée : la session (sous-agents compris) peut modifier.
skill('s1', 'build-check');
assert.strictEqual(edit('s1', path.join(project, 'server.js')), null, 'modification après build-check');
assert.strictEqual(gate('edit', { session_id: 's1', agent_id: 'sous-agent', tool_name: 'MultiEdit',
  tool_input: { file_path: path.join(project, 'scheduler.js') } }), null, 'sous-agent de la même session');
const state = JSON.parse(fs.readFileSync(path.join(project, '.gstack', 'porte', 's1.json'), 'utf8'));
assert.deepStrictEqual(state.skills.map(s => s.skill), ['build-check'], 'seule la compétence gstack est notée');
assert.strictEqual(decision(edit('s2', path.join(project, 'server.js'))), 'deny', 'une autre session repart de zéro');
skill('s2', 'gstack:qa');
assert.strictEqual(edit('s2', path.join(project, 'server.js')), null, 'nom préfixé gstack:');
skill('s4', 'gstack');
assert.strictEqual(edit('s4', path.join(project, 'server.js')), null, 'routeur gstack (SKILL.md à la racine)');

// Commande tapée par l'utilisateur (/qa, /review…) : compte aussi.
gate('prompt', { session_id: 's3', prompt: 'bonjour, corrige le bug' });
assert.strictEqual(decision(edit('s3', path.join(project, 'server.js'))), 'deny', 'une demande ordinaire ne compte pas');
gate('prompt', { session_id: 's3', prompt: '/build-check la file se bloque' });
assert.strictEqual(edit('s3', path.join(project, 'server.js')), null, 'commande /build-check');

// Trace impossible à écrire : l'agent en est averti au lieu de tourner en rond.
const blocked = path.join(work, 'bloque');
fs.mkdirSync(blocked);
fs.writeFileSync(path.join(blocked, '.gstack'), 'un fichier, pas un dossier');
reply = gate('skill', { session_id: 'x', tool_name: 'Skill', tool_input: { skill: 'review' } }, { CLAUDE_PROJECT_DIR: blocked });
assert.strictEqual(reply.hookSpecificOutput.hookEventName, 'PostToolUse');
assert.match(reply.hookSpecificOutput.additionalContext, /impossible de noter la compétence review/);

// gstack absent : refus avec l'installateur du projet ; GSTACK_ROOT relatif lu depuis le dossier courant.
reply = edit('s1', path.join(project, 'server.js'), { HOME: empty, USERPROFILE: empty });
assert.strictEqual(decision(reply), 'deny');
assert.match(reason(reply), /install-gstack\.sh claude/);
const relRoot = spawnSync(process.execPath, [GATE, 'edit'], { cwd: path.dirname(gstack), encoding: 'utf8',
  input: JSON.stringify({ session_id: 's1', cwd: project, tool_name: 'Edit', tool_input: { file_path: path.join(project, 'server.js') } }),
  env: { ...gitEnv, ...baseEnv, HOME: empty, USERPROFILE: empty, GSTACK_ROOT: 'gstack', CLAUDE_PROJECT_DIR: project } });
assert.strictEqual(relRoot.stdout.trim(), '', 'GSTACK_ROOT relatif résolu depuis le dossier courant');
// Seule copie de gstack dans CLAUDE_CONFIG_DIR : compétence notée et modification permise.
const seulConfig = { HOME: empty, USERPROFILE: empty, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
gate('skill', { session_id: 's-config', tool_name: 'Skill', tool_input: { skill: 'review', args: 'x' } }, seulConfig);
assert.strictEqual(edit('s-config', path.join(project, 'server.js'), seulConfig), null, 'gstack de CLAUDE_CONFIG_DIR reconnu par la porte');

// 3. Écriture par l'API GitHub : refusée pour le dépôt d'origin, libre ailleurs.
for (const tool of ['mcp__github__push_files', 'mcp__github__create_or_update_file', 'mcp__github__delete_file']) {
  reply = gate('github', { session_id: 's', tool_name: tool, tool_input: { owner: 'exemple', repo: 'PROJET', branch: 'x' } });
  assert.strictEqual(decision(reply), 'deny', `${tool} vers ce dépôt`);
  assert.match(reason(reply), /git push/);
  assert.strictEqual(gate('github', { session_id: 's', tool_name: tool, tool_input: { owner: 'autre', repo: 'depot' } }), null, `${tool} vers un autre dépôt`);
}
assert.strictEqual(gate('github', { session_id: 's', tool_name: 'mcp__github__create_pull_request', tool_input: { owner: 'exemple', repo: 'projet' } }), null,
  'une PR reprend une branche déjà envoyée, donc déjà contrôlée');

// 4. Envoi (hook git pre-push) : seul l'arbre exact d'une relecture terminée et convergée passe.
const headTree = git(project, 'rev-parse', 'HEAD^{tree}');
const row = (extra = {}) => JSON.stringify({ skill: 'review', status: 'clean', issues_found: 0, completed: true, converged: true,
  wtree: headTree, review_binding: { state: 'verified', start_wtree: headTree, end_wtree: headTree },
  review_freshness: { status: 'CURRENT' }, ...extra });
const journal = (...rows) => fs.writeFileSync(reviews, `${rows.join('\n') || 'NO_REVIEWS'}\n---CONFIG---\nfalse\n---HEAD---\nabc\n---WTREE---\nW\n---TREE---\nT\n---DIRTY---\nfalse\n`);
const head = git(project, 'rev-parse', 'HEAD');
const zeros = '0'.repeat(40);
function prePush(lines, env = {}, cwd = project) {
  return spawnSync(process.execPath, [GATE, 'pre-push', 'essai', remote], { cwd, input: lines, encoding: 'utf8',
    env: { ...gitEnv, ...baseEnv, CLAUDECODE: '1', ...env } });
}
const pushLine = `refs/heads/master ${head} refs/heads/master ${zeros}\n`;

journal();
let r = prePush(pushLine);
assert.strictEqual(r.status, 1, 'aucune relecture : refus');
assert.match(r.stderr, /aucune relecture gstack/);
assert.strictEqual(prePush(pushLine, { CLAUDECODE: '' }).status, 0, 'envoi tapé par l\'utilisateur : pas concerné');
assert.strictEqual(prePush(`(delete) ${zeros} refs/heads/vieille ${head}\n`).status, 0, 'suppression de branche');
assert.strictEqual(prePush('').status, 0, 'rien à envoyer');

journal(row());
assert.strictEqual(prePush(pushLine).status, 0, 'relecture terminée sur l\'arbre exact');
for (const [extra, why] of [
  [{ converged: false }, 'non convergée'],
  [{ completed: false }, 'inachevée'],
  [{ review_binding: { state: 'changed', start_wtree: 'W0', end_wtree: headTree } }, 'contenu modifié pendant la relecture'],
  [{ review_binding: { state: 'uncaptured', start_wtree: headTree, end_wtree: headTree } }, 'sans capture de départ'],
  [{ wtree: 'f'.repeat(40), review_binding: { state: 'verified', start_wtree: 'f'.repeat(40), end_wtree: 'f'.repeat(40) } }, 'autre contenu'],
  [{ skill: 'ship' }, '/ship ne remplace pas /review'],
  [{ skill: 'adversarial-review' }, 'une passe adverse seule ne suffit pas'],
]) {
  journal(row(extra));
  r = prePush(pushLine);
  assert.strictEqual(r.status, 1, `refus attendu : ${why}`);
  assert.match(r.stderr, /envoi refusé/);
}
// gstack 1.116 n'écrit plus « converged » : sa relecture terminée suffit, sauf
// si elle laisse ouvert un constat bloquant ou n'en donne pas le nombre.
const sansConverged = { converged: undefined, critical: 0 };
journal(row(sansConverged));
assert.strictEqual(prePush(pushLine).status, 0, 'relecture terminée au format de gstack 1.116');
journal(row({ ...sansConverged, status: 'issues_found', issues_found: 1, review_freshness: { status: 'UNVERIFIED' } }));
r = prePush(pushLine);
assert.strictEqual(r.status, 0, 'format 1.116, simple remarque ouverte : envoi accepté');
assert.match(r.stderr, /remarques non résolues/);
for (const [extra, why] of [
  [{ critical: 1, status: 'issues_found', issues_found: 1 }, 'constat bloquant ouvert'],
  [{ critical: undefined }, 'nombre de constats bloquants absent'],
  [{ converged: null }, 'convergence illisible'],
  [{ completed: false }, 'inachevée'],
  [{ completed: undefined }, 'fin non déclarée'],
  [{ review_binding: { state: 'changed', start_wtree: 'W0', end_wtree: headTree } }, 'contenu modifié pendant la relecture'],
  [{ review_binding: undefined }, 'sans lien avec un contenu'],
]) {
  journal(row({ ...sansConverged, ...extra }));
  assert.strictEqual(prePush(pushLine).status, 1, `format 1.116, refus attendu : ${why}`);
}
journal(row({ status: 'issues_found', issues_found: 2, review_freshness: { status: 'UNVERIFIED' } }));
r = prePush(pushLine);
assert.strictEqual(r.status, 0, 'relecture terminée avec remarques : envoi accepté');
assert.match(r.stderr, /remarques non résolues/);
journal(row());
r = prePush(pushLine, { FAUX_JOURNAL_CODE: '1' });
assert.strictEqual(r.status, 1, 'journal illisible : refus');
assert.match(r.stderr, /journal de relecture gstack est illisible/);
assert.strictEqual(prePush(pushLine, { HOME: empty, USERPROFILE: empty }).status, 1, 'gstack absent : refus');
assert.strictEqual(prePush(pushLine, { GSTACK_GATE: 'off' }).status, 0, 'GSTACK_GATE=off');

// Vrai git push : quelle que soit l'écriture de la commande, c'est git qui appelle la porte.
// Ces cas couvrent un envoi non relu fait par mégarde par Claude Code, pas un
// contournement voulu : git push --no-verify, une référence refs/remotes locale
// forgée, CLAUDECODE absent, GSTACK_GATE=off ou la porte modifiée dans la copie
// de travail passent. La vraie barrière est la protection de branche de GitHub.
// Délai : un hook illisible (fins de ligne CRLF) bloquait git push. Un délai
// dépassé échoue ici au lieu de passer pour un refus (statut null).
function runPush(args, cwd, env = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000,
    env: { ...gitEnv, ...baseEnv, CLAUDECODE: '1', ...env } });
  assert.ifError(r.error);
  assert.strictEqual(r.signal, null, `git ${args.join(' ')} interrompu`);
  return r;
}
const push = (args, env = {}, cwd = project) => runPush(['-C', cwd, ...args], undefined, env);
journal();
r = push(['push', 'essai', 'HEAD:refs/heads/a']);
assert.notStrictEqual(r.status, 0, 'git -C "<chemin avec espace>" push sans relecture');
assert.match(r.stderr, /Porte gstack : envoi refusé/);
assert.notStrictEqual(runPush(['push', 'essai', 'HEAD:refs/heads/b'], project).status, 0, 'git push depuis le dossier');
git(project, 'config', 'alias.envoi', 'push');
assert.notStrictEqual(push(['envoi', 'essai', 'HEAD:refs/heads/c']).status, 0, 'alias git');
fs.writeFileSync(path.join(linked, 'nouveau.js'), '1\n');
git(linked, 'add', '-A');
git(linked, 'commit', '-qm', 'travail lié');
assert.notStrictEqual(push(['push', 'essai', 'liee'], {}, linked).status, 0, 'worktree lié');
assert.strictEqual(push(['push', 'essai', 'HEAD:refs/heads/d'], { CLAUDECODE: '' }).status, 0, 'envoi de l\'utilisateur');
journal(row());
assert.strictEqual(push(['push', 'essai', 'HEAD:refs/heads/e']).status, 0, 'envoi après relecture du contenu exact');
git(project, 'fetch', '-q', 'essai');
git(project, 'tag', 'v9.9.9');
journal();
assert.strictEqual(push(['push', 'essai', 'v9.9.9']).status, 0, 'étiquette d\'un commit déjà sur le serveur');
fs.writeFileSync(path.join(project, 'server.js'), '// app modifiée après relecture\n');
git(project, 'commit', '-qam', 'après relecture');
journal(row());
r = push(['push', 'essai', 'HEAD:refs/heads/e']);
assert.notStrictEqual(r.status, 0, 'commit postérieur à la relecture');
// Regression: G1 (quatrième relecture finale, décision D3 du gérant) — le
// refus nomme ce qui est comparé : le dernier commit envoyé, pas chaque commit.
assert.match(r.stderr, /le dernier commit envoyé \(HEAD\) n'a pas exactement le contenu d'une relecture gstack terminée/);
assert.match(r.stderr, /seul le dernier commit envoyé sur chaque branche est comparé/);
// Seul le dernier commit envoyé est comparé (choix du gérant, D3) : un commit
// intermédiaire jamais relu part avec lui. Les textes de la porte le disent
// (section 8) ; vérifier chaque commit demanderait de les changer aussi.
{
  fs.writeFileSync(path.join(project, 'brouillon.js'), '// jamais relu\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'intermédiaire jamais relu');
  const middle = git(project, 'rev-parse', 'HEAD');
  git(project, 'rm', '-q', 'brouillon.js');
  git(project, 'commit', '-qm', 'retour au contenu relu');
  const tipTree = git(project, 'rev-parse', 'HEAD^{tree}');
  journal(row({ wtree: tipTree, review_binding: { state: 'verified', start_wtree: tipTree, end_wtree: tipTree } }));
  r = push(['push', 'essai', 'HEAD:refs/heads/f']);
  assert.strictEqual(r.status, 0, `dernier commit relu : envoi accepté (${r.stderr})`);
  assert.ok(git(remote, 'rev-list', 'refs/heads/f').split('\n').includes(middle), 'le commit intermédiaire part avec le dernier');
}

// 5. Entrées invalides et coupure par l'utilisateur : les hooks Claude Code ne bloquent jamais.
assert.strictEqual(edit('zz', path.join(project, 'server.js'), { GSTACK_GATE: 'off' }), null, 'GSTACK_GATE=off');
assert.strictEqual(gate('edit', '{pas du json'), null);
assert.strictEqual(gate('edit', ''), null);
assert.strictEqual(gate('inconnu', { session_id: 's1' }), null);

// Entrée standard laissée ouverte (lancement à la main) : la porte ne l'attend pas.
const started = Date.now();
const open = spawnSync(process.execPath, ['-e', `
  const c = require('child_process').spawn(process.execPath, [${JSON.stringify(GATE)}, 'edit'], { stdio: ['pipe', 'ignore', 'ignore'] });
  c.on('exit', code => process.exit(code));`], { encoding: 'utf8', timeout: 20000 });
assert.strictEqual(open.status, 0);
assert.ok(Date.now() - started < 10000, 'la porte attend une entrée qui ne se ferme pas');

// 6. Les réglages du projet déclarent la porte sur les bons événements.
const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude', 'settings.json'), 'utf8')).hooks;
const command = (list, matcher) => (list || []).filter(e => e.matcher === matcher).flatMap(e => e.hooks.map(h => h.command)).join(' ');
assert.match(command(settings.PreToolUse, 'Edit|Write|MultiEdit|NotebookEdit'), /gstack-gate\.js" edit$/);
const githubMatcher = settings.PreToolUse.find(e => /gstack-gate\.js" github$/.test(e.hooks[0].command)).matcher.split('|');
assert.deepStrictEqual(githubMatcher.sort(), [...['mcp__github__create_or_update_file', 'mcp__github__delete_file', 'mcp__github__push_files']].sort());
assert.ok(!settings.PreToolUse.some(e => e.matcher && e.matcher.split('|').includes('Bash')), 'plus d\'analyse du texte des commandes Bash');
assert.match(command(settings.PostToolUse, 'Skill'), /gstack-gate\.js" skill$/);
assert.match(settings.UserPromptSubmit[0].hooks.map(h => h.command).join(' '), /gstack-gate\.js" prompt/);
assert.match(command(settings.PreToolUse, 'Skill'), /check-gstack\.sh/);
assert.match(fs.readFileSync(path.join(HOOKS, 'pre-push'), 'utf8'), /Porte gstack karafun-plus/, 'marque reconnue par l\'installateur');

// 7. Regression: M2-3 (seconde relecture) — la liste des dossiers où chercher
//    gstack existe en trois copies (porte, garde-fou des compétences,
//    installateur) : une copie oubliée lors d'un ajout ferait refuser les
//    compétences ou réinstaller gstack alors qu'il est présent. Les trois listes
//    doivent rester identiques, dans le même ordre. Le hook de démarrage répond
//    pour Claude Code, qui ne lit que ses propres compétences : GSTACK_ROOT puis
//    ce seul dossier, comme la branche claude de l'installateur.
{
  const read = name => fs.readFileSync(path.join(HOOKS, name), 'utf8');
  const shellList = name => {
    const loop = /for candidate in ((?:[^;]|\\\n)*?); do/.exec(read(name));
    assert.ok(loop, `${name} : boucle « for candidate in … » introuvable`);
    return [...loop[1].matchAll(/"([^"]*)"/g)].map(m => m[1].replace(/^\$HOME\//, '').replace(/^\$\{GSTACK_ROOT:-\}$/, 'GSTACK_ROOT')
      .replace(/^\$\{CLAUDE_CONFIG_DIR:\+\$CLAUDE_CONFIG_DIR\/skills\/gstack\}$/, 'CLAUDE_CONFIG_DIR'));
  };
  const gate = /function gstackDir\(\) \{([\s\S]*?)\n\}/.exec(read('gstack-gate.js'));
  assert.ok(gate, 'gstack-gate.js : gstackDir() introuvable');
  const gateList = ['GSTACK_ROOT', 'CLAUDE_CONFIG_DIR', ...[.../\.\.\.\[([^\]]*)\]/.exec(gate[1])[1].matchAll(/'([^']*)'/g)].map(m => m[1])];
  assert.match(gate[1], /process\.env\.GSTACK_ROOT \?[^,]*,\s*process\.env\.CLAUDE_CONFIG_DIR \?[^\n]*\n\s*\.\.\.\[/, 'gstack-gate.js : GSTACK_ROOT puis CLAUDE_CONFIG_DIR en premier');
  assert.ok(gateList.length >= 13 && gateList.includes('.claude/skills/gstack'), `liste de la porte lue : ${gateList.join(', ')}`);
  for (const name of ['check-gstack.sh', 'install-gstack.sh']) {
    assert.deepStrictEqual(shellList(name), gateList, `${name} : même liste de dossiers gstack que gstack-gate.js`);
  }
  assert.deepStrictEqual(shellList('gstack-session-start.sh'), ['GSTACK_ROOT', '$CLAUDE_SKILLS/gstack'], 'gstack-session-start.sh : Claude Code seul');
}

// 8. Regression: G1 (quatrième relecture finale, décision D3 du gérant) — les
//    textes qui décrivent la porte d'envoi disaient « chaque commit envoyé »
//    alors que seul le dernier commit envoyé sur chaque branche est comparé
//    (section 4). Commentaires et retours à la ligne ignorés.
//    Regression: G1 bis (vérification de la quatrième relecture finale) — « le
//    dernier commit envoyé (le contenu envoyé) » laissait croire que tout ce
//    qui part a été relu, alors qu'un commit intermédiaire jamais relu part
//    avec le dernier (section 4) : chaque texte le dit.
{
  const flat = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    .replace(/^[ \t]*(?:\/\/|#)[ \t]?/gm, '').replace(/\s+/g, ' ');
  for (const file of ['.claude/hooks/gstack-gate.js', '.claude/hooks/pre-push', '.claude/hooks/gstack-session-start.sh',
    'AGENTS.md', 'CLAUDE.md', 'CONTEXTE-REPRISE.md', 'docs/designs/retours-soiree-4-octobre.md']) {
    const text = flat(file);
    assert.match(text, /dernier commit/, `${file} : doit dire que le dernier commit envoyé est comparé`);
    assert.doesNotMatch(text, /chaque commit envoyé|envoyer un commit dont|tout envoi dont le contenu/,
      `${file} : laisse croire que chaque commit envoyé est comparé`);
    assert.match(text, /les commits intermédiaires ne sont pas comparés/,
      `${file} : doit dire que les commits intermédiaires ne sont pas comparés`);
    assert.doesNotMatch(text, /contenu envoyé/, `${file} : laisse croire que tout le contenu envoyé a été relu`);
  }
}

fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
console.log('Porte gstack : modification sans compétence gstack, envoi sans relecture /review du contenu exact et écriture GitHub directe refusés OK');
