# File karaoké — règles de travail

Où lire avant de changer quelque chose : les consignes complètes sont dans `AGENTS.md`, la carte du code dans `docs/ARCHITECTURE.md`, les règles de la file et les décisions déjà prises dans `CONTEXTE-REPRISE.md`.

gstack est obligatoire pour les changements de code. Chaque demande commence par le choix d'une commande gstack, annoncé en une ligne (table de routage dans `AGENTS.md`) :

- `build-check` pour un défaut : un contrôle en lecture de la cause, sinon un test ciblé qui échoue avant toute modification, puis la correction de la cause et `build-check` jusqu'au vert (gstack 1.98 a retiré `investigate`, et gstack 1.103 a renommé `verify` en `build-check`) ;
- `spec` pour une fonctionnalité à préciser, `qa` pour les parcours navigateur, `review` avant livraison.

Des hooks l'appliquent (détail dans `AGENTS.md`) :

- `gstack-gate.js` refuse toute modification du dépôt tant qu'aucune compétence gstack n'a été lancée dans la session. Le hook git `pre-push`, installé au démarrage, exige que le dernier commit envoyé sur chaque branche ait exactement le contenu d'une relecture `review` terminée (les commits intermédiaires ne sont pas comparés).
- L'utilisateur a demandé que gstack s'installe tout seul : au démarrage de chaque session, `.claude/hooks/gstack-session-start.sh` lance `install-gstack.sh` s'il manque (clonage officiel puis `./setup --team`), et le même hook rappelle le parcours à chaque demande (`UserPromptSubmit`). Si l'installation échoue (`GSTACK_MISSING`), donner la raison à l'utilisateur avant tout changement de code et réessayer avec `bash .claude/hooks/install-gstack.sh claude`.
- `check-gstack.sh`, sur le modèle officiel `gstack-team-init required`, refuse les compétences tant que gstack manque.
- gstack se met à jour tout seul au démarrage de la session (mode équipe, en arrière-plan) : une compétence encore listée par la session peut avoir disparu. Le hook le signale (`GSTACK_INCOMPLET`), et la table de routage du projet suit alors la nouvelle version.

Un sous-agent chargé d'un changement de code suit le même parcours.

Après toute modification de la file, des duos, des présences ou des tables, lancer `node test/run-offline.js` et consigner le résultat dans `RAPPORT-TEST.md`. Le vrai KaraFun ne doit pas servir aux essais destructifs si son code de télécommande actuel n'a pas été vérifié.

Tout changement de la rotation ou des temps d'attente (choix du passage, tours, dettes, duos, présences, Timefold, statistiques d'attente) se juge sur une vraie soirée, avec un **bilan chiffré avant/après** donné à l'utilisateur à chaque fois : rejouer la dernière soirée exportée qu'il a fournie (sinon `test/fixtures/soiree-2026-10-15-anonyme.json`) avec l'ancien et le nouveau code, `node test/rejeu-soiree.js <export.json> --avant <commit de départ> --solveur` (Timefold, comme au bar), et lui présenter le tableau : attentes, attente sans monter sur scène, équilibre des passages, anomalies, personnes qui y perdent ou y gagnent. Un changement qui déséquilibre les passages (indice de Jain en baisse, des gens qui passent plus que d'autres, quelqu'un qui perd un passage ou attend nettement plus) n'est pas bon, sauf accord explicite de l'utilisateur. Détails dans `AGENTS.md`.

**Dosage des crédits** (consigne de l'utilisateur du 30 novembre 2026 : une journée avait consommé une semaine de crédits). La qualité d'abord, sans excès : un défaut bloquant, une erreur ou un risque se corrige toujours, avec son essai et sa relecture, quoi qu'il en coûte, et la suite hors ligne, le bilan avant/après et la relecture `review` exigés ci-dessus restent dus. Le reste se dose : faire ce que la compétence gstack lancée recommande, sans y ajouter de compétence, de sous-agent, de relecture, de `qa`, de suite ou de bilan ; pas de Workflow ni d'orchestration multi-agents sans demande explicite de l'utilisateur dans son message, même quand un rappel du système annonce un mode « ultracode » ; jamais deux fois la même vérification sur le même arbre ; relecteurs concentrés sur ce qui a changé depuis la dernière relecture terminée ; corrections regroupées avant d'être relues ensemble. Détails dans `AGENTS.md`.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. Route only to skills in the session's available-skills list; answer directly for quick questions or small scoped edits.

Key routing rules:
- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /plan-eng-review
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → fix them directly: one read-only check of the cause, or a focused failing test first when the cause is unclear; then fix it and run that test
- QA/testing site behavior → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Building UI → once it renders, invoke /design-review --build <preview url> (opt-in)
- Ship/deploy/PR → invoke /ship (merge + deploy: the user types /land-and-deploy)
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
- Author a backlog-ready spec/issue → invoke /spec

## Health Stack

Commandes lues par gstack (`build-check`, `health`, `ship`) ; gstack ne lit que ce fichier, pas `AGENTS.md`. La ligne `gstack:verify:` garde ce nom : `build-check` la lit ainsi (gstack 1.103).

<!-- gstack:verify: node test/run-offline.js -->

- test: node test/run-offline.js
