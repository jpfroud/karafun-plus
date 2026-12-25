# Règles de travail

Pour tout agent (Claude Code, Codex et les autres) et pour toute personne qui change ce dépôt. Où lire quoi :

- ouvrir une PR, pas à pas : [CONTRIBUTING.md](CONTRIBUTING.md) ;
- la carte du code et ses invariants : [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ;
- les règles de la file, leurs raisons et qui les a décidées : [CONTEXTE-REPRISE.md](CONTEXTE-REPRISE.md), à lire par sujet avant d'y toucher ;
- comment écrire un document, et lequel : [docs/README.md](docs/README.md).

## Choisir une commande gstack

Ce projet utilise [gstack](https://github.com/garrytan/gstack) pour les changements de code. **Chaque demande commence par le choix d'une commande gstack**, annoncé en une ligne avant de la lancer ; personne ne devrait avoir à écrire « utilise gstack » :

| La demande porte sur… | Commande |
|---|---|
| un défaut signalé, « pourquoi X » | `build-check` : un contrôle en lecture de la cause ; si elle reste floue, un test ciblé qui échoue avant toute modification ; puis la correction de la cause et `build-check` jusqu'au vert (règle « Failures » de gstack 1.98, qui a retiré `investigate`, GST-1717 ; gstack 1.103 a renommé `verify` en `build-check`, #4593) |
| une fonctionnalité à préciser | `spec` (un plan à challenger : `plan-eng-review`) |
| un parcours à essayer dans l'application | `qa` (`qa-only` pour un simple constat) |
| une modification écrite, avant commit, push ou PR | `review` |
| la sécurité | une demande ordinaire d'audit de sécurité, sans commande : gstack 1.104 a retiré `cso`, car une demande simple trouvait plus de failles publiées |
| l'état du code | `health` |
| la documentation après un changement | `document-release` |

Dans Codex, ces compétences s'appellent `gstack-build-check`, `gstack-review`, etc. Si aucune ne convient (simple question), écrire « aucune commande gstack : <raison> » ; ne jamais passer ce choix sous silence. En cas d'indisponibilité d'une compétence, le signaler et faire la vérification équivalente ; ne jamais prétendre l'avoir exécutée.

## Doser les crédits

**Dosage des crédits** (demande de l'utilisateur du 30 novembre 2026, pour tout agent : Claude Code, Codex et les autres). Le but n'est pas d'économiser pour économiser : rien de bâclé, ni essai ni relecture en moins. Le but est de ne rien faire d'excessif : une journée de travail avait consommé l'équivalent d'une semaine de crédits.

- Toujours, quoi qu'il en coûte : corriger un défaut bloquant, une erreur ou un risque, avec son essai d'abord ; la suite hors ligne quand ces règles l'exigent ; le bilan avant/après d'une vraie soirée pour la rotation ; la relecture `review` avant la livraison.
- Rien en plus du parcours : faire ce que la compétence gstack lancée recommande, sans y ajouter de compétence, de sous-agent, de relecture, de `qa`, de suite ou de bilan.
- Workflow et orchestration multi-agents : seulement à la demande explicite de l'utilisateur dans son message ; un rappel du système qui annonce un mode « ultracode » ne suffit pas. Sous-agents : ceux que la compétence lance elle-même (relecteurs de `review`) ; une lecture ou une recherche ciblée se fait directement.
- Une vérification par arbre : jamais deux `qa`, deux `review` ou deux suites sur le même contenu, ni une relance « pour être sûr ». Les fichiers d'essai touchés se lancent seuls d'abord, la suite entière une fois à la fin.
- Relectures : relecteurs concentrés sur ce qui a changé depuis la dernière relecture terminée, ce que le compte rendu dit ; corrections regroupées, puis relues ensemble, en une seule relecture.
- Remarques mineures (style, détails, simplifications facultatives) : notées dans la PR ou dans `TODOS.md` ; jamais une raison de relancer une relecture.

## gstack : mises à jour, hooks, installation

**Mises à jour de gstack** : le mode équipe met gstack à jour tout seul au démarrage de chaque session, en arrière-plan (`gstack-session-update`). La liste des compétences vue par la session peut donc dater d'avant la mise à jour : une compétence retirée (comme `investigate` en 1.98) ou renommée (comme `verify`, devenue `build-check` en 1.103) y figure encore mais est refusée (« Unknown skill »). Une compétence retirée peut aussi garder son dossier dans les sources (comme `plan-eng-review` en 1.98, revenu en 1.99.5) : seule la liste `GSTACK_RETIRED_SKILLS` de gstack (dans son script `gstack-install-registry.sh`) le dit. Le hook du projet vérifie à chaque demande que les compétences de la table existent dans gstack et n'y sont pas retirées, et signale les autres (`GSTACK_INCOMPLET`) ; la porte ne compte pas une compétence retirée : le dire à l'utilisateur, faire la vérification équivalente, puis adapter cette table, `CLAUDE.md`, les hooks (`gstack-session-start.sh`, `gstack-gate.js`, `.codex/hooks/gstack-route.ps1`) et leurs tests à la nouvelle version.

**Commande de vérification** : gstack (`build-check`, `health`, `ship`) ne la lit que dans `CLAUDE.md` (ligne `gstack:verify:`, qui garde ce nom après le renommage de la 1.103, et section `## Health Stack`), pas dans ce fichier : `node test/run-offline.js`. `build-check` demande l'accord de l'utilisateur avant de l'exécuter la première fois (`gstack-checks trust`, à refaire si la commande change).

**Application par les hooks de Claude Code** (`.claude/settings.json`, sur le modèle de [RetroGemini](https://github.com/republique-et-canton-de-geneve/RetroGemini)) :

| Hook | Événement | Rôle |
|---|---|---|
| `gstack-session-start.sh` | `SessionStart` | installe gstack s'il manque (ci-dessous) et le hook git `pre-push` de la porte ; répond non à la question des statistiques d'usage de gstack, refusées par l'utilisateur, si ce poste n'y a pas encore répondu |
| `gstack-session-start.sh` | `UserPromptSubmit` | ajoute la table de routage ci-dessus à chaque demande |
| `check-gstack.sh` | `PreToolUse` sur `Skill` | garde-fou officiel du mode équipe : refuse les compétences sans gstack |
| `gstack-gate.js` | `PostToolUse` sur `Skill`, `UserPromptSubmit` | note les compétences gstack lancées (outil `Skill` ou commande `/build-check` tapée) |
| `gstack-gate.js` | `PreToolUse` sur `Edit`, `Write`, `MultiEdit`, `NotebookEdit` | refuse toute modification du dépôt tant qu'aucune compétence gstack n'a été lancée dans la session (sous-agents compris) ; `RAPPORT-TEST.md`, `.gstack/` (sauf `.gstack/porte/`, l'état de la porte), `data/`, `journal/` et `node_modules/` restent libres |
| `pre-push` (hook git) | `git push` lancé par Claude Code (`CLAUDECODE=1`) | refuse l'envoi si le dernier commit envoyé sur une branche ou une étiquette n'a pas exactement l'arbre d'une relecture `/review` terminée et convergée (journal de relecture de gstack, `gstack-review-read`) ; les commits intermédiaires ne sont pas comparés ; un commit déjà présent sur le serveur, une étiquette de version déjà publiée et une suppression passent ; une relecture terminée avec des remarques laisse passer, à signaler à l'utilisateur |
| `gstack-gate.js` | `PreToolUse` sur l'écriture de fichiers par l'API GitHub | refuse `push_files`, `create_or_update_file` et `delete_file` vers ce dépôt : les fichiers partent par `git push` |

Le hook `pre-push` est copié dans le dossier des hooks du dépôt (`.git/hooks/`, commun aux worktrees) au démarrage de chaque session, sauf si un autre hook `pre-push` existe ou si `core.hooksPath` est réglé (le message de démarrage le signale).

- **Ce qu'il voit.** C'est git qui l'appelle : l'écriture de la commande (`git -C`, alias, worktree lié) n'y change rien. Les `git push` tapés par l'utilisateur ou lancés par Codex ne sont pas concernés. Les modifications faites par une commande `Bash` (redirection, `sed`) échappent à la porte des modifications, pas à celle de l'envoi.
- **Ce qu'il ne protège pas.** La porte guide l'agent ; ce n'est pas une barrière de sécurité : le journal de relecture repose sur ce que déclare la relecture. Elle protège contre un envoi non relu fait **par mégarde** par Claude Code, pas contre un contournement voulu. La font passer : `git push --no-verify`, une référence `refs/remotes/…` locale forgée (le commit paraît « déjà sur le serveur »), `CLAUDECODE` absent de l'environnement, `GSTACK_GATE=off`, ou une modification de la porte elle-même dans la copie de travail. La vraie barrière est la protection de branche de GitHub (relecture et CI exigées avant fusion).
- **La couper.** `GSTACK_GATE=off` dans l'environnement de Claude Code : décision réservée à l'utilisateur.
- **La réinstaller.** Relancer `gstack-team-init required` réécrit `check-gstack.sh` et `.claude/settings.json` : rajouter ensuite les autres hooks.
- **Ses tests** : `bash test/gstack-session-hook.test.sh`, `node test/gstack-gate.test.js` et `test/gstack-hook.test.ps1` (lancés par la CI).

**Verrou `freeze` de gstack et travail en parallèle** : `/freeze` pose un verrou de modification global (`~/.gstack/freeze-dir.txt`) sur un dossier. Avec plusieurs agents en parallèle dans des worktrees, le premier verrou bloque les autres ; choisir alors un verrou commun avec `/freeze` (décision de l'utilisateur) et le retirer avec `/unfreeze` à la fin.

**Au début de chaque session, quel que soit l'agent**, s'assurer que gstack est installé avant tout changement de code. L'utilisateur a donné son accord pour l'installer automatiquement :

- Claude Code : son hook `SessionStart` (`.claude/hooks/gstack-session-start.sh`) lance `install-gstack.sh` si gstack manque ou si ses compétences ne sont pas dans `~/.claude/skills` (`$CLAUDE_CONFIG_DIR/skills` si ce réglage existe, dossier que `check-gstack.sh` et `gstack-gate.js` lisent aussi) : la copie d'un autre agent (`~/.codex/skills/gstack`, `~/.gstack/repos/gstack`) ne lui en donne aucune ;
- Codex : le hook `SessionStart` de `.codex/hooks.json` signale `GSTACK_MISSING` ; lancer alors `bash .claude/hooks/install-gstack.sh codex` depuis la racine du dépôt (Git Bash sous Windows), puis faire redémarrer Codex ;
- tout autre agent : lancer lui-même `bash .claude/hooks/install-gstack.sh` (code 0 et dossier affiché : gstack est prêt).

gstack prêt (`GSTACK_OK`) : suivre le parcours ci-dessus. Échec de l'installation : le dire tout de suite à l'utilisateur avec la raison affichée (git ou bun manquant, réseau…), faire les vérifications équivalentes et ne jamais prétendre avoir exécuté une compétence.

Dans Codex, les compétences sont installées sous les noms `gstack-*` par `setup --host codex --prefix` (c'est ce que lance `install-gstack.sh codex`). Choisir la compétence en début de tâche et noter dans le rapport celle qui a réellement été appliquée. Les hooks Claude Code du projet installent gstack s'il manque et rappellent ce parcours à chaque demande. Le hook Codex de `.codex/hooks.json` vérifie gstack au démarrage et rappelle ce parcours à chaque demande ; après clonage, l'examiner et l'approuver dans `/hooks`. Il se termine sans bloquer Codex en cas d'erreur. Ce rappel ne prouve pas qu'une compétence a été exécutée : `gstack-review` reste exigé par cette consigne avant livraison.

## Essayer un changement

Pour tout changement qui touche la file, les duos, les présences ou les tables :

1. ajouter des tests de régression ciblés, et les lancer seuls d'abord : `node test/<fichier>`, ou `node test/run-offline.js <mot du nom>` pour un fichier qui a besoin de la démo ;
2. lancer la suite hors ligne avec `node test/run-offline.js`, une fois à la fin ;
3. vérifier dans l'interface concernée, sur la simulation locale (`npm run demo`) : ne pas utiliser la session KaraFun réelle pour les tests destructifs ;
4. mettre à jour `RAPPORT-TEST.md` avec les résultats observés et les limites.

La suite :

- **Avant.** `node test/run-offline.js --verifier-poste` nomme ce qui manque au poste (Playwright et Chromium, jar du solveur, Java, Node, `jq`) et comment l'installer. Sans ces outils, la suite reste verte en sautant des essais.
- **Durée.** Plusieurs minutes, et une commande au premier plan s'arrête à 10 min : la lancer en arrière-plan, sa sortie dans un fichier.
- **Fin.** À son code de sortie et à sa dernière ligne : verte, code 0 et « T1 et recette approfondie hors ligne OK ». Sinon, un échec n'arrête pas les autres fichiers : la ligne « En échec : … » les nomme tous. Ils se corrigent et se relancent seuls, avant toute la suite.
- **Échec.** Aucun ne se relance tel quel, 8 h traversée ou non : les fichiers qui lancent une copie hors démo à l'heure réelle attendent d'eux-mêmes 08:01 quand le prochain 8 h local tomberait pendant eux (« Attente de 08:01 : … », `apresHuitHeures()` de `test/server-mode-startup.test.js`).
- **Compte rendu.** `RAPPORT-TEST.md` donne la durée de la suite, les versions de Node, de Java, de Playwright et de Chromium, et les essais ignorés : `grep -E 'ignoré \(Playwright ou Chromium absent\)|^(ℹ|#) skipped [1-9]'` sur sa sortie ne doit rien trouver, sinon la suite ne prouve pas le changement.

`npm run lint` analyse le JavaScript et `npm run coverage` lance la suite avec sa couverture (95 % des lignes au moins) : la CI fait les deux ([CONTRIBUTING.md](CONTRIBUTING.md)).

## Juger la rotation sur une vraie soirée

**Bilan avant/après sur une vraie soirée** (demande de l'utilisateur du 16 octobre 2026) : tout changement de la rotation ou des temps d'attente (choix du passage, tours, dettes, duos, présences, `QueueScore.java`, statistiques d'attente) est jugé sur les statistiques d'une soirée réelle, pas sur les seuls tests.

- **La commande.** Rejouer la dernière soirée exportée fournie par l'utilisateur (bouton « Exporter » des statistiques), sinon la copie anonymisée `test/fixtures/soiree-2026-10-15-anonyme.json` : `node test/rejeu-soiree.js <export.json> --avant <commit de départ de la branche> --solveur`.
- **Ce qu'elle compare.** L'ordonnanceur de l'ancienne version (révision git extraite à part dans `.git/karafun-rejeu`, son jar Timefold construit par Maven) et celui de la version de travail rejouent la même soirée dans les mêmes conditions ; les deux sont mesurés par `evening-stats.js` d'aujourd'hui.
- **Avec Timefold, comme au bar.** Sans Timefold, les deux versions peuvent donner le même ordre alors qu'elles diffèrent au bar. Il est limité en mouvements (20 000 par décision, `--mouvements`), pas en temps : le bilan est le même sur toute machine, même chargée ; une ligne « ATTENTION Timefold arrêté au plafond » demande de le relancer sur une machine libre. Ce qu'apporte Timefold lui-même : `--avant . --solveur --solveur-avant sans` (même code, sans puis avec).
- **Dans la file d'attente**, Timefold n'est pas demandé, au bar comme dans le rejeu : l'en-tête du bilan l'écrit (« file d'attente : Timefold pas demandé ») pour le côté rejoué dans ce mode.
- **Une soirée jouée avant la v4.0.0** (journal sans la règle `waitLine`) se rejoue dans son mode par tours ; `--option waitLine=true` la rejoue dans la file d'attente, le mode par défaut depuis. Une version d'avant ignore cette règle : seul le côté « après » change.
- **Un export qui mêle plusieurs soirées** (journal de plusieurs nuits, exporté avant sa réparation) est refusé avant tout rejeu, en une ligne qui liste leurs ouvertures. `--soiree liste` les montre (ouverture, coupure, nombre de lignes) ; `--soiree <k>` rejoue la k-ième, coupée comme au bar, une fois, par la version de travail, avant les deux rejeux ; le bilan se fait alors sur chacune. Un export d'une seule soirée se rejoue sans cette option.
- **Les gestes du bar.** Les déplacements et « Priorité » (et leurs annulations), ainsi que les déplacements de table (`person.moved`, un seul `moveToTable` par bloc de même source et même cible), ne sont rejoués qu'avec `--gestes`, à leur heure et à la même place de la file rejouée : à ajouter pour un changement qui touche ces gestes, sur une soirée qui en contient (sinon le bilan n'en dit rien).
- **Les déplacements de table** ont leur propre bilan (plan du 8 novembre, C6) : `node test/bilan-deplacements.js --sortie <dossier hors du dépôt>`. Sept cas sur la soirée du 15 octobre, trois réglages, deux tableaux par cas et par réglage, (R) contre la référence (`--reference <export>`) et (S) contre « sans déplacement » (`--avant 1c15d72`).
- **Fidélité.** La version de la soirée, avec Timefold, doit refaire l'ordre vécu (ligne « ordre vécu refait » du bilan) ; sinon, le dire et lire le bilan avec prudence.
- Donner à l'utilisateur, dans la réponse, le bilan chiffré : titres chantés ; attente par titre (moyenne, médiane, 9 sur 10, plus longue, titres à 45 et 60 min) ; plus longue attente sans monter sur scène ; équilibre des passages (indice de Jain sur les passages par heure de présence, part la plus haute et la plus basse, jamais passés) ; anomalies (attente plus longue que le plus long tour, quelqu'un vu deux fois, prêt tout un tour sans passer) ; personnes qui y perdent et qui y gagnent ; titres dont l'attente change de 5 min ou plus. La colonne « réel » (soirée vécue, gestes du bar compris) sert de repère ; le verdict compare avant et après. Si l'export a des prénoms, ce tableau de la réponse se fait avec `--prenoms`, qui les montre : sortie gardée hors du dépôt et de la PR.
- Un changement qui déséquilibre les passages (Jain en baisse, des gens qui passent plus que d'autres, quelqu'un qui perd un passage ou attend nettement plus) n'est pas bon, même si une autre attente baisse : le dire, et ne le livrer qu'avec l'accord explicite de l'utilisateur.
- Reporter le bilan dans `RAPPORT-TEST.md` et dans la PR avec les clés S01… et T1…, que l'outil prend par défaut : sans option, il masque les prénoms d'un export qui en a, et le dit en tête (« Prénoms masqués (clés S01…) … ») ; `--cles` les prend aussi, sans cette ligne, et ne va pas avec `--prenoms`. Jamais de prénom ni de nom de table dans le dépôt, public : la sortie de `--prenoms` reste hors du dépôt et de la PR.

## Dépendances et sécurité

Détail dans `SECURITY.md`.

- PR de Dependabot : un correctif mineur fusionne seul une fois la CI verte, sauf une action GitHub (relue : la publication l'exécute avec ses droits d'écriture), l'optimiseur (Timefold et ses autres dépendances Maven, dossier `solver/`) et toute la pile Socket.IO (Socket.IO, Engine.IO, ws, xmlhttprequest-ssl), toujours relus. Une PR qui change l'optimiseur (groupes `timefold` et `maven-correctifs`) peut changer la rotation : lire le bilan du workflow « Bilan Timefold » sur la PR (ou le refaire avec `node test/rejeu-soiree.js <export.json> --avant <base> --solveur`) et le donner à l'utilisateur avant toute fusion, comme ci-dessus. Socket.IO reste en 2.x (protocole historique de KaraFun) : toute mise à jour de sa pile demande un essai de la télécommande KaraFun, et une version majeure des essais du protocole, jamais une fusion directe.
- Règle de la dernière LTS (`SECURITY.md`) : Node, Java, Debian, Ubuntu et Maven montent quand le workflow « Veille des versions » l'annonce, jamais par une PR de Dependabot, et d'un seul tenant : `Dockerfile`, CI, tests et documents (test W11 de `test/workflows.test.js`). Une PR de Dependabot sur la seule empreinte de ces images fusionne seule une fois la CI verte : le workflow vérifie dans le diff que seules les empreintes des lignes `FROM` changent. Avant chaque publication, `node test/comparer-images.js <dernier tag>` compare alors, au même code, les versions et les décisions des images de base de la dernière version (ou de la montée, pour une ligne montée depuis) et de `main` (`.github/RELEASE.md`). `--avant` utilise le même Java et le même Node des deux côtés : pour une montée de Java ou de Node, comparer en plus la sortie `--json` du rejeu libre sur l'ancien et le nouvel outil (décisions identiques, aux identifiants aléatoires près), et donner l'écart s'il y en a un. Node : essai de la télécommande KaraFun.
- Une action GitHub s'ajoute épinglée par SHA complet avec sa version en commentaire ; chaque workflow déclare ses `permissions` au moindre droit, chaque job son `timeout-minutes` ; jamais d'expression `${{ }}` dans un script `run:` (passer par `env:`) ; `npm ci --ignore-scripts` ; aucun cache dans `release.yml`. `node test/workflows.test.js` le vérifie.
- Une alerte de sécurité se traite par une mise à jour ; sinon, la consigner avec sa raison dans « Risques connus et acceptés » de `SECURITY.md`. Une nouvelle dépendance est justifiée dans la PR.
- Ce que la sauvegarde de la soirée (`night-state.js`) gagne (champ, valeur nouvelle, règle de reprise) est perdu par une version plus ancienne : mettre `FULL_RESTORE_SINCE` à la version qui le publiera, et la citer au §17 de `DEPLOIEMENT-SERVEUR.md` (test J11). Tant qu'une soirée est en mémoire (jusqu'à « Nouvelle soirée »), le retour à une version précédente s'arrête à elle (route `POST /api/staff/update` et page du bar). `test/night-state-versions.test.js` le rappelle pour les champs de premier niveau, de l'ordonnanceur et des sélections de l'envoi en cours et des titres suivis ; les autres champs de ces deux-là, posés par `server.js`, se vérifient à la main.
- L'agent de mise à jour du VPS (`deploy/update-agent.py`) n'accepte du conteneur qu'un identifiant et, pour une version choisie, un numéro `vX.Y.Z` qu'il vérifie sur le dépôt officiel : ne jamais y faire passer une commande, une image ou une empreinte. Son code ne suit pas les mises à jour : tout changement de l'agent relève `AGENT_VERSION` (l'installation refuse un agent plus ancien) et se signale dans la PR, avec la réinstallation (`DEPLOIEMENT-SERVEUR.md`, section 17).

## Garder les deux modes cohérents

**Cohérence des deux modes** : la file tourne en mode PC (kit Windows, lanceurs `.bat`) ou en mode serveur (`--server` ou `KARAOKE_MODE=server`, image Docker derrière Caddy).

- Un texte qui parle du PC, des `.bat`, du Wi-Fi local, de `localhost` ou d'une clé qui change à chaque démarrage a sa variante serveur : `app.mode === 'server'` dans la page, `SERVER` dans `server.js`, `DEPLOIEMENT-SERVEUR.md` dans les documents.
- Un texte du mode PC ne change qu'avec son test, et ce changement est signalé dans le résumé : `test/startup-port.test.js`, `test/staff-ui-coverage.test.js`, `test/server-table-routes.test.js`, `test/kcs-connection.test.js`, `test/kcs-protocol.test.js`, `test/kcs-ratelimit.test.js`, `test/cli-persistence.test.js`, `test/server-mode.test.js`, `test/server-mode-startup.test.js`.
- Une règle « deux modes » a un test dans chaque mode.
- Toucher une variable `KARAOKE_*`, une option de `server.js`, `deploy/`, le `Dockerfile` ou `livrable.json` met à jour `DEPLOIEMENT-SERVEUR.md` (`test/documentation.test.js` le vérifie en partie).
- Aucun nom d'hôte ni adresse réels dans le dépôt : `exemple.fr` et les adresses de documentation.
- CI Windows et Linux vertes, job `image` compris, avant toute fusion.

## Health Stack

- test: node test/run-offline.js

