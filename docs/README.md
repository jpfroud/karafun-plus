# Documentation

Chaque document a un seul lecteur et un seul sujet. Une information n'est écrite qu'à un endroit ; les autres y renvoient.

## Au bar

| Document | Il répond à |
|---|---|
| [Guide du bar](../GUIDE-BAR.md) | Comment préparer, tenir et finir une soirée ? Commencer par [L'essentiel en une page](../GUIDE-BAR.md#lessentiel-en-une-page). |
| [KIT-BAR-LISEZMOI.txt](../KIT-BAR-LISEZMOI.txt) | Que faire du ZIP téléchargé ? Texte joint au kit Windows, lisible sans Internet. |
| [LISEZMOI.txt](../LISEZMOI.txt) | Le même départ, en une page de texte, avec la démo et le serveur. |

## Sur le serveur

| Document | Il répond à |
|---|---|
| [Déploiement sur un serveur Linux](../DEPLOIEMENT-SERVEUR.md) | Comment installer, protéger, sauvegarder, mettre à jour et dépanner la file sur un VPS ? |
| [Mode hébergé](MODE-HEBERGE.md) | Comment un hébergeur règle-t-il l'exemplaire qu'il fait tourner pour un bar ? |

## Pour développer

| Document | Il répond à |
|---|---|
| [Contribuer](../CONTRIBUTING.md) | Comment préparer mon poste, essayer et proposer un changement ? |
| [Architecture](ARCHITECTURE.md) | Comment le programme est-il fait, et par où commencer ? |
| [Règles et décisions](../CONTEXTE-REPRISE.md) | Pourquoi telle règle existe-t-elle, et que faut-il préserver ? |
| [Charte visuelle](../DESIGN.md) | Quelle couleur, quel bouton, quelle forme de message prendre ? |
| [Reste à faire](../TODOS.md) | Qu'est-ce qui est connu, décidé ou écarté ? |
| [Règles des agents](../AGENTS.md) | Comment un agent (Claude Code, Codex) travaille-t-il sur ce dépôt ? |

## Pour publier et protéger

| Document | Il répond à |
|---|---|
| [Publier une version](../.github/RELEASE.md) | Que vérifier avant, pendant et après une publication ? |
| [Notes de version](versions/) | Que change chaque version pour le bar, et la rotation a-t-elle bougé ? |
| [Sécurité](../SECURITY.md) | Comment signaler une faille ? Qu'est-ce qui est automatisé, quels risques sont acceptés ? |

## Plans détaillés

Les gros changements ont été écrits avant d'être codés. Ces plans disent pourquoi le code est ainsi ; ils ne sont pas tenus à jour après coup.

| Plan | Sujet |
|---|---|
| [Retours du 4 octobre 2026](designs/retours-soiree-4-octobre.md) | premiers retours du bar : duos, présence, Battle |
| [Retours du 8 novembre 2026](designs/retours-2026-11-08.md) | bornes des soirées, tables, déplacements, page des chanteurs. Très détaillé : `node tools/lire-plan.js` en écrit une copie où chaque révision suit ce qu'elle remplace. |

## Écrire un document

- Une phrase, une idée. Un paragraphe tient en une dizaine de lignes ; au-delà, une liste ou un titre.
- Le lecteur du guide est au bar, debout, un soir de service : ce qu'il fait d'abord, l'explication ensuite, le cas rare en dernier.
- Un nom de bouton s'écrit comme à l'écran, entre « guillemets ». Un essai vérifie les chemins de menu.
- Un lien plutôt qu'une copie : deux textes sur le même sujet finissent par se contredire.
- `node test/documentation.test.js` vérifie les liens, les titres visés, les chemins, les commandes et les longueurs.
