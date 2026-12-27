# Contribuer

Du poste vide à la PR prête à fusionner. Les règles complètes, qui valent aussi pour les agents, sont dans [AGENTS.md](AGENTS.md) ; ce guide en donne l'essentiel.

Une question, un défaut ou une idée : [ouvrir une issue](https://github.com/jpfroud/karafun-plus/issues/new/choose). Une faille de sécurité : jamais en public, suivre [SECURITY.md](SECURITY.md).

## Préparer le poste

```
git clone https://github.com/jpfroud/karafun-plus.git
cd karafun-plus
node test/run-offline.js --verifier-poste
```

La dernière commande nomme ce qui manque et comment l'installer : Node.js 26, les dépendances, Playwright, Chromium et WebKit. Sans eux, la suite d'essais reste verte en sautant des essais : elle ne prouve plus grand-chose. Sur GitHub, sous Linux, un essai sauté la fait échouer.

`npm run demo` lance une soirée simulée, sans KaraFun : la page du bar sur `http://localhost:3000`, celle des chanteurs sur `http://localhost:3001`. **La session KaraFun d'un vrai bar ne sert jamais aux essais.**

## Se repérer

| Question | Document |
|---|---|
| Comment l'application est faite, où changer quoi | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Pourquoi une règle existe, qui l'a décidée | [CONTEXTE-REPRISE.md](CONTEXTE-REPRISE.md) |
| Ce que voit le bar, avec ses mots | [GUIDE-BAR.md](GUIDE-BAR.md) |
| Quelle couleur, quel bouton, quelle forme de message prendre | [DESIGN.md](DESIGN.md) |
| Ce qui reste à faire, et ce qui a été écarté | [TODOS.md](TODOS.md) |

## Faire un changement

1. Partir de `main` à jour, sur une branche à part.
2. Écrire d'abord l'essai qui échoue : un par défaut corrigé, un par cas nouveau.
3. Faire la plus petite correction qui le fait passer.
4. Vérifier le changement dans la démo, au téléphone et sur la page du bar.
5. Lancer la suite entière une fois, à la fin, puis ouvrir la PR et remplir son modèle.

Une nouvelle fonction ou un changement visible par le bar ou les chanteurs se discute d'abord dans une issue : le gérant du bar décide.

### Trois règles qui surprennent

- **La rotation se juge sur une vraie soirée.** Tout changement du choix du passage, des duos, des présences ou des statistiques d'attente joint le bilan avant/après :
  `node test/rejeu-soiree.js test/fixtures/soiree-2026-10-15-anonyme.json --avant <commit de départ> --cles`.
  S'il déséquilibre les passages, il ne se fusionne pas sans accord explicite.
- **Deux modes, un seul code.** L'application tourne sur le PC du bar (kit Windows) et sur un serveur Linux (Docker). Un texte qui parle du PC, du Wi-Fi local ou d'une clé qui change a sa variante serveur, avec un essai dans chaque mode. Un changement de `deploy/`, du `Dockerfile`, d'une option de `server.js` ou d'une variable `KARAOKE_*` met à jour [DEPLOIEMENT-SERVEUR.md](DEPLOIEMENT-SERVEUR.md).
- **La page des chanteurs est bilingue.** Un nouveau texte passe par `t()` et reçoit sa traduction dans `public/client-i18n.js` ; `test/client-i18n.test.js` échoue sinon.

## Soirée unique

`SOIREE-UNIQUE.bat` (ou `node start-one-night.js`) lance la vraie application, avec le vrai KaraFun, sans rien garder : pour un événement d'un soir, ou pour essayer une branche avant sa fusion.

- Tout s'écrit dans un dossier temporaire, effacé à la fermeture de la fenêtre. Après une coupure, le reste s'efface au lancement suivant.
- Les `data/` et `journal/` habituels ne sont ni lus ni écrits. Le code KaraFun est donc à retaper à chaque fois.
- Une file déjà ouverte n'est pas dérangée : la soirée unique prend les ports libres suivants.
- Dans une copie neuve, le premier lancement installe les bibliothèques (Internet nécessaire).
- Écrit pour Windows et Mac, essayé sur Windows seulement.

Ce lanceur n'est pas dans le kit du bar : ouvert par erreur un soir de service, il perdrait la soirée.

## Lancer les essais

| Commande | Ce qu'elle fait |
|---|---|
| `node test/run-offline.js duo table-move` | les fichiers dont le nom contient un de ces mots |
| `npm test` | toute la suite, environ 5 minutes sur 4 cœurs |
| `npm run lint` | l'analyse du JavaScript ; une fois avant : `npm ci --prefix tools/lint --ignore-scripts` |
| `docker compose -f tools/images/compose.yaml run --rm actionlint` | la relecture des workflows, comme la CI |
| `npm run coverage` | la suite et sa couverture : 95 % des lignes au moins, comme la CI |

La suite est verte quand elle finit avec le code 0 et la ligne « T1 et recette approfondie hors ligne OK ». Un échec n'arrête pas les autres fichiers : ils sont tous nommés à la fin, chacun se relance seul avec `node test/<fichier>`. Un essai qui échoue ne se relance pas tel quel pour voir : on cherche pourquoi.

Un essai n'ouvre aucun programme du poste : ni navigateur (`--no-open`), ni KaraFun. Celui qui passe par `start-evening.js` remplace d'abord `execFile` et `spawn`, comme `test/cli-persistence.test.js` : sur le PC du bar, KaraFun est installé et s'ouvrirait pour de bon.

Les fichiers tournent ensemble : aucun ne doit compter sur ce qu'un autre peut changer.

- **Ports :** un essai qui lance un vrai serveur les prend par `test/ports.js`, qui les réserve jusqu'à sa fin.
- **`data/` et `journal/` du dépôt :** les démos y écrivent. Un essai qui les regarde prend une copie du serveur (`sandboxCopy`, dans `test/server-mode-startup.test.js`).
- **Dossier temporaire :** chaque fichier lancé par la suite a le sien, effacé avec lui. L'essai efface quand même ce qu'il crée, avec `maxRetries: 3`, car Windows peut le refuser un instant.

La mise en forme suit `.editorconfig`, que la plupart des éditeurs appliquent d'eux-mêmes ; `test/mise-en-forme.test.js` la vérifie.

`RAPPORT-TEST.md` garde le résultat sur le poste (il n'est pas publié) : durée, versions des outils, essais ignorés et limites.

## Essayer une branche au bar

Dans l'onglet **Actions**, ouvrir « Tests », puis **Run workflow** et choisir la branche. À la fin, l'artefact `kit-bar-test-…`, gardé 14 jours, contient `KIT-BAR-KARAFUN.zip` : un kit Windows complet, à décompresser à côté de l'ancien. Une PR produit le même artefact.

## Relecture et fusion

Une PR se fusionne quand « Tests OK » et « Sécurité OK » sont verts sur une branche à jour, et qu'elle a été relue. Une remarque de style ou une simplification facultative se note dans la PR ou dans [TODOS.md](TODOS.md) : elle ne la retient pas. Publier une version : [.github/RELEASE.md](.github/RELEASE.md).

## Dépendances et workflows

Une nouvelle dépendance se justifie dans la PR : l'application n'en a que trois. Une action GitHub s'ajoute épinglée par SHA complet, avec sa version en commentaire, dans un workflow aux droits les plus étroits ; `node test/workflows.test.js` le vérifie. Détail et réglages du dépôt : [SECURITY.md](SECURITY.md).

## Ce qui ne va jamais dans le dépôt

Le dépôt est public. N'y mettre ni prénom, ni nom de table, ni hôte ou adresse réels, ni code de télécommande KaraFun, ni clé du bar, ni `data/`, `journal/`, `deploy/.env` ou une archive de `deploy/sauvegardes/`. Les bilans de soirée utilisent les clés anonymes S01… et T1….
