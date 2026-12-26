<div align="center">

# KaraFun Plus

**La file de karaoké qui fait chanter tout le bar.**

Les clients choisissent leurs titres depuis le QR de leur table.<br>
La personne qui attend depuis le plus longtemps chante. Le bar garde la main.

[![Tests](https://github.com/jpfroud/karafun-plus/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jpfroud/karafun-plus/actions/workflows/ci.yml)
[![Sécurité](https://github.com/jpfroud/karafun-plus/actions/workflows/securite.yml/badge.svg?branch=main)](https://github.com/jpfroud/karafun-plus/actions/workflows/securite.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/jpfroud/karafun-plus/badge)](https://scorecard.dev/viewer/?uri=github.com/jpfroud/karafun-plus)
[![Dernière version](https://img.shields.io/github/v/release/jpfroud/karafun-plus?label=version)](https://github.com/jpfroud/karafun-plus/releases/latest)
[![Licence : Unlicense](https://img.shields.io/badge/licence-Unlicense-blue)](LICENSE)

[Installer](#installer) · [Guide du bar](GUIDE-BAR.md) · [Serveur Linux](DEPLOIEMENT-SERVEUR.md) · [Toute la documentation](docs/README.md) · [Contribuer](CONTRIBUTING.md)

<img src="docs/images/telephones.png" width="900" alt="Trois écrans de téléphone : l'arrivée d'un client à sa table avec le nom et le logo du bar, la file avec l'heure estimée de chacun, et l'écran Scène du bar">

</div>

## Pourquoi

Dans une file de karaoké ordinaire, premier arrivé, premier servi : une table qui arrive tôt et ajoute dix titres occupe la scène, les autres attendent. KaraFun Plus se place entre les téléphones et KaraFun, et n'envoie qu'un titre à la fois, celui dont c'est le tour.

**Une règle que tout le monde comprend** : la personne qui attend depuis le plus longtemps chante ; à attente presque égale, les tables alternent. Ajouter dix titres ne fait pas passer plus souvent, et arriver tard ne fait pas passer devant.

**Une règle mesurée.** Une vraie soirée, 56 titres le 15 octobre 2026, rejouée avec cette règle :

| | Soirée vécue | Avec la file d'attente |
|---|--:|--:|
| Plus longue attente d'un titre | 81 min | **53 min** |
| Titres attendus une heure ou plus | 4 | **0** |
| Plus long moment sans monter sur scène | 72 min | **59 min** |
| Attente moyenne | 24,2 min | 23,8 min |

La soirée anonymisée est dans le dépôt, et la mesure se refait en une commande : `node test/rejeu-soiree.js test/fixtures/soiree-2026-10-15-anonyme.json --libre --court --option waitLine=true`.

## Ce que ça change

**Pour les clients**, sans rien installer ni créer de compte :

- scanner le QR de la table, donner son prénom, chercher un titre ;
- voir son rang et une heure estimée, être prévenu quand c'est bientôt son tour, même téléphone verrouillé ;
- garder la page comme une application, s'il le veut : son icône, au nom et au logo du bar, rouvre directement sa place et scanne le QR du soir ;
- chanter à deux, avec quelqu'un de sa table ou de l'autre bout de la salle ;
- proposer une Battle KaraFun et la faire voter ;
- venir seul : un QR personnel donne sa propre place ;
- lire la page en français ou en anglais.

**Pour le bar**, depuis un PC, une tablette ou un téléphone :

- voir qui chante, qui suit, et reconnaître chacun au micro ;
- faire passer quelqu'un tout de suite, déplacer, retirer, annuler ;
- mettre son nom et son logo sur la page des clients et sur les QR imprimés ;
- fixer l'heure de fermeture : la file s'arrête d'elle-même à temps ;
- relancer Spotify quand la file est vide ;
- lire les statistiques de chaque soirée.

<div align="center">
<img src="docs/images/page-du-bar.png" width="900" alt="La page du bar sur un PC : à gauche la personne sur scène et les boutons de lecture, à droite la file avec l'heure prévue de chaque passage">
</div>

## Installer

| Pour… | Il faut | Départ |
|---|---|---|
| **Essayer** sans KaraFun | Node.js 26 | `npm ci --ignore-scripts`, puis `npm run demo` : un faux KaraFun joue la soirée |
| **Un PC Windows** au bar | KaraFun sur ce PC | [Télécharger le kit](https://github.com/jpfroud/karafun-plus/releases/latest), le décompresser, ouvrir `KaraFun Plus.exe`. Rien d'autre à installer. |
| **Un serveur Linux** | Docker et un nom de domaine | [Suivre le guide du serveur](DEPLOIEMENT-SERVEUR.md) : image `ghcr.io/jpfroud/karafun-plus`, HTTPS automatique, sauvegardes et mise à jour depuis la page du bar |

KaraFun s'installe à part, avec son propre abonnement. Au bar, commencer par [L'essentiel en une page](GUIDE-BAR.md#lessentiel-en-une-page).

## Comment ça marche

```mermaid
flowchart LR
    T["Téléphones des clients<br>QR de table ou personnel"] -->|"port 3001, HTTPS"| S
    B["Page du bar<br>PC, tablette, téléphone"] -->|"port 3000, privé"| S
    S["KaraFun Plus<br>choisit qui chante ensuite"] -->|"un titre à la fois"| K["KaraFun<br>sur le PC du bar"]
    K -->|"titre en cours, file réelle"| S
    S --> D[("Soirée enregistrée<br>en continu")]
```

- **Un seul programme**, en Node.js, sans framework ni base de données : trois dépendances en production.
- **Il survit aux coupures.** La soirée est enregistrée à chaque changement ; après un arrêt, un redémarrage ou une coupure de KaraFun, chacun garde sa place.
- **Il suit KaraFun tel qu'il est** : la file réelle fait foi, et un envoi interrompu attend une vérification du bar au lieu de partir deux fois.

Le détail est dans [l'architecture](docs/ARCHITECTURE.md).

## Documentation

| Je suis… | Je lis |
|---|---|
| gérant ou barman | [Guide du bar](GUIDE-BAR.md) |
| administrateur du serveur | [Déploiement sur un serveur Linux](DEPLOIEMENT-SERVEUR.md) |
| développeur | [Contribuer](CONTRIBUTING.md), [Architecture](docs/ARCHITECTURE.md), [Règles et décisions](CONTEXTE-REPRISE.md) |
| mainteneur | [Publier une version](.github/RELEASE.md), [Sécurité](SECURITY.md) |

L'[index complet](docs/README.md) dit à quoi sert chaque document. Les nouveautés de chaque version sont sur [la page des versions](https://github.com/jpfroud/karafun-plus/releases).

## Développer

```bash
npm ci --ignore-scripts                # dépendances
npm run demo                           # la file avec un faux KaraFun, sur http://localhost:3000
npm test                               # toute la suite hors ligne
node test/run-offline.js duo           # seulement les essais dont le nom contient « duo »
```

Node.js 26, et Java 25 avec Maven pour l'optimiseur. La suite rejoue des soirées entières, pilote de vrais navigateurs et n'approche jamais du KaraFun du bar. Tout le reste est dans [CONTRIBUTING.md](CONTRIBUTING.md).

## Sécurité et données personnelles

- Une faille se signale **en privé** : [SECURITY.md](SECURITY.md).
- La page du bar reste privée ; un QR ne donne accès qu'à sa table.
- Les prénoms et l'historique restent sur la machine du bar, dans `data/` et `journal/` : ne jamais publier ces dossiers, ni les codes de la télécommande.
- Chaque version porte la liste de ses composants (SBOM) et une attestation qui prouve son origine.

## Licence

Domaine public ([Unlicense](LICENSE)) : utilisation, copie et modification libres, sans garantie.

Projet indépendant, ni édité ni approuvé par l'éditeur de KaraFun. Il parle à la télécommande web de KaraFun par un protocole observé, qui n'est pas une API publique : une mise à jour de KaraFun peut demander une mise à jour de KaraFun Plus.

---

**In English.** KaraFun Plus is a fair karaoke queue for bars. Guests scan their table's QR code and pick songs on their phone; whoever has been waiting the longest sings next, and the bar stays in control. It drives the KaraFun app from a Windows PC or a Linux server. The guests' page is available in English; the documentation is in French.
