# Architecture

Ce document donne la carte du programme en dix minutes : qui fait quoi, dans quel ordre, et les règles à ne pas casser. Les raisons de chaque décision sont dans [CONTEXTE-REPRISE.md](../CONTEXTE-REPRISE.md), et chaque module commence par un commentaire qui explique le sien.

- [Vue d'ensemble](#vue-densemble)
- [Le trajet d'une chanson](#le-trajet-dune-chanson)
- [Les modules](#les-modules)
- [Les règles qui tiennent le tout](#les-règles-qui-tiennent-le-tout)
- [Deux modes, un seul programme](#deux-modes-un-seul-programme)
- [Ce qui est écrit sur le disque](#ce-qui-est-écrit-sur-le-disque)
- [Les pages](#les-pages)
- [Les essais](#les-essais)
- [Je veux changer…](#je-veux-changer)

## Vue d'ensemble

Un seul processus Node.js, sans framework ni base de données. Il tient la soirée en mémoire, l'enregistre à chaque changement et pilote KaraFun comme le ferait une télécommande.

```mermaid
flowchart TB
    subgraph navigateurs["Navigateurs"]
        client["public/client.html<br>clients"]
        staff["public/staff.html<br>bar"]
    end
    subgraph processus["Processus Node.js"]
        serveur["server.js<br>routes, droits, synchronisation"]
        file["scheduler.js + lib/scheduler/<br>qui chante ensuite"]
        pont["karafun.js + kcs-transport.js<br>télécommande"]
        nuit["night-state.js<br>evening-journal.js"]
    end
    client -->|"port 3001"| serveur
    staff -->|"port 3000, clé du bar"| serveur
    serveur <--> file
    serveur <--> pont
    serveur --> nuit
    serveur -->|"notifications chiffrées"| push["service du navigateur<br>Apple, Google…"]
    push --> client
    pont <-->|"WebSocket"| karafun["KaraFun<br>PC du bar"]
    nuit --> disque[("data/")]
```

| Partie | Ce qu'elle sait | Ce qu'elle ignore |
|---|---|---|
| L'ordonnanceur (`scheduler.js`, `lib/scheduler/`) | les personnes, les tables, les titres, l'ordre | le réseau, le disque, KaraFun |
| Le pont (`karafun.js`) | la télécommande et la file réelle de KaraFun | qui doit chanter |
| Le serveur (`server.js`) | les droits, les routes, l'accord entre les deux | comment un ordre est calculé |
| Les pages (`public/`) | l'affichage | toute règle : elles montrent ce que le serveur décide |

## Le trajet d'une chanson

1. **Demande.** Le téléphone envoie le titre avec le secret de sa table et le jeton de sa personne. Le serveur vérifie les deux, puis le confie à l'ordonnanceur.
2. **Ordre.** L'ordonnanceur recalcule tout de suite la file prévue. La plus ancienne attente passe d'abord (`lib/scheduler/line.js`).
3. **Annonce.** Le prochain passage est réservé : les arrivées ne le déplacent plus. La personne est prévenue sur son téléphone, page fermée comprise, et peut répondre « Je suis là » ou « Pas prêt ».
4. **Envoi.** Au moment voulu, `sync()` envoie à KaraFun ce seul titre, avec ses réglages (tonalité, tempo, voix), puis attend de le voir dans la file réelle avant de le considérer comme parti.
5. **Scène.** KaraFun annonce la lecture. Le passage est compté, l'attente de la personne repart, le suivant est réservé.
6. **Trace.** Chaque étape est une ligne du journal de la soirée, d'où viennent les statistiques et le rejeu d'une soirée réelle.

Pour se relier, le serveur lit une page du site de KaraFun, qui limite ces lectures par adresse Internet. Quand il n'en a plus le droit, il le demande à une page du bar ouverte (`pageRequest` dans `karafun.js`, `readKaraFun` dans `public/staff.html`), qui lit par un cadre isolé (`public/karafun-reader.html`), puis juge lui-même ce qu'elle a lu (`classifyDiscovery`, `browserLink`).

La file réelle de KaraFun fait foi : un titre ajouté, retiré ou lancé directement dans KaraFun est vu et suivi.

## Les modules

**Le serveur**

| Fichier | Rôle |
|---|---|
| `server.js` | options, droits, routes HTTP, vues envoyées aux pages, synchronisation avec KaraFun, fin de soirée, démarrage |
| `lib/static-files.js` | fichiers de `public/`, compressés, chaque page avec sa politique de sécurité |
| `lib/durable-write.js` | écriture d'un fichier qui survit à une coupure |
| `lib/bar-identity.js` | nom, logo et icônes du bar |
| `lib/passkeys.js` | « Te retrouver aussi sur un autre téléphone » : la clé que garde le téléphone (WebAuthn), demandée et vérifiée ; rangée par `lib/sung-songs.js` |
| `lib/next-evening.js` | « Prochain karaoké » : jours ou date réglés par le bar, et la prochaine date à l'heure du bar |
| `lib/hosted.js` | mode hébergé : réglages déposés par l'hébergeur, relus en marche |
| `lib/client-link.js` | mode hébergé : lien de l'hébergeur sur le téléphone des chanteurs, et le choix du bar de le retirer |
| `lib/assist.js` | mode hébergé : ce que l'assistance peut lire et faire, en listes fermées, et l'état construit pour elle |
| `lib/report.js` | mode serveur : rapport d'état pour l'hébergeur ou le suivi à distance, sans nom ni secret |
| `lib/song-allowance.js` | mode hébergé : compte des chansons permises pendant un essai |
| `lib/remote-watch.js` | mode serveur, si le bar l'accepte : envoi du rapport à un service de suivi, installation demandée par lui au vrai calme |
| `lib/room-screen.js` | écran de salle : code de quatre lettres, écrans reliés, et ce qu'ils reçoivent, champ par champ |
| `lib/staff-phones.js` | mode PC : clés des téléphones du bar, valables après un redémarrage |
| `lib/first-steps.js` | guide « Premiers pas » : installation neuve ou non, étape en cours, table d'essai |
| `lib/phone-alerts.js`, `lib/web-push.js` | notifications d'un téléphone dont la page dort : quoi annoncer et quand ; chiffrement et envoi |
| `lib/left-songs.js` | Les chansons d’une personne notée partie, gardées pour son retour, et l’attente déjà faite |
| `lib/one-person.js` | Deux fiches de la même personne ce soir, réunies en une : passages, dernier passage et attente |
| `lib/sung-songs.js` | « Déjà chantées » : les chansons d'un téléphone, d'une soirée à l'autre, et son lien personnel ; « Habitués » : ses prénoms, ses soirées, les fiches que le bar réunit |
| `lib/demo-regulars.js` | démonstration : douze habitués fictifs et leur disque, en mémoire |
| `public/alerts.js` | ce qui s'annonce à un chanteur, et ses mots : lu par la page des clients et par le serveur |
| `server-update.js`, `deploy/update-agent.py` | mise à jour depuis la page du bar, en mode serveur |

**La file**

| Fichier | Rôle |
|---|---|
| `scheduler.js` | la classe `Scheduler` : personnes, tables, titres et vue ; ses méthodes sont rangées par thème dans `lib/scheduler/` |
| `lib/scheduler/line.js` | la file d'attente : la place de chacun |
| `lib/scheduler/rotation.js` | choix du prochain, réservation, prévision |
| `lib/scheduler/duets.js`, `lib/scheduler/presence.js` | duos ; « Je suis là » et « Pas prêt » |
| `lib/scheduler/staff.js`, `lib/scheduler/tables.js` | gestes du bar ; déplacer, regrouper et scinder des tables |
| `lib/scheduler/passages.js` | envoi, scène, crédit rendu quand un titre n'est pas chanté |
| `lib/scheduler/plan.js` | ordre gardé après un geste du bar |
| `song-repeats.js`, `song-settings.js` | titre déjà chanté ; tonalité, tempo et voix |

`solver/` ne sert plus, ni à l'application, ni à l'image, ni au kit : ses sources partent dès que l'ancienne analyse CodeQL de Java est retirée de GitHub.

**KaraFun et le son**

| Fichier | Rôle |
|---|---|
| `karafun.js` | connexion, commandes, lecture de la file et de l'état |
| `kcs-transport.js`, `karafun-state.js` | canal WebSocket ; rapprochement de la file et de la lecture |
| `fake-karafun.js` | faux KaraFun de la démo et des essais, qui parle le même protocole |
| `catalog.js`, `lyrics.js` | catalogue et paroles |
| `battle-vote.js`, `stage-progress.js` | vote et suivi d'une Battle ; barre de lecture |
| `spotify.js` | musique entre les chansons |

**Les accès et la soirée**

| Fichier | Rôle |
|---|---|
| `table-access.js`, `solo-invitations.js`, `private-event.js` | secrets des QR : table, personne seule, événement privé |
| `lib/lasting-qr.js` | QR de table imprimés une seule fois : la liste du bar et son secret |
| `night-state.js` | sauvegarde et reprise de la soirée |
| `evening-journal.js`, `evening-stats.js` | journal en ajout seul ; statistiques |
| `evening-record.js` | mode hébergé : une soirée sans nom ni titre, et son bilan en nombres |
| `evening-bounds.js`, `evening-split.js` | où finit une soirée ; journal qui mêle plusieurs nuits |

`start-evening.js`, `stop.js` et `launcher/` ne servent qu'au kit Windows. `start-one-night.js` lance une [soirée unique](../CONTRIBUTING.md#soirée-unique) depuis une copie du dépôt : le même serveur, dont `data/` et `journal/` sont dans un dossier temporaire effacé à la sortie.

## Les règles qui tiennent le tout

Les casser ne se voit pas toujours tout de suite. Chacune a ses essais.

1. **Tout changement de la file écrit `version`.** La vue est calculée une fois par état, puis resservie à toutes les pages. Un changement sans `version` ne s'affiche pas ; un refus qui l'écrit fait tout recalculer pour rien.
2. **L'ordonnanceur reste pur.** Ni réseau, ni disque : c'est ce qui permet de rejouer une vraie soirée en quelques secondes.
3. **Un geste ne tombe pas à cause de KaraFun.** Une route qui change la soirée appelle `syncAfterChange()`, jamais `sync()` directement : si KaraFun répond mal, le geste reste fait et la panne est notée. Un retrait de KaraFun, lui, n'est annoncé qu'une fois le titre sorti (`bridge.remove`).
4. **Dans le doute, on n'envoie pas.** Message illisible, envoi interrompu, disque plein : l'envoi automatique s'arrête et le bar est prévenu, pour qu'un titre ne parte pas deux fois.
5. **Ce qui est sauvegardé doit pouvoir être relu.** Un champ ajouté à `night-state.js` a sa valeur par défaut pour les anciennes sauvegardes, et relève `FULL_RESTORE_SINCE`.
6. **Rien de privé ne sort.** Une page de client ne reçoit ni bonus, ni repère du bar, ni jeton d'une autre personne. Le journal ne porte pas de prénom.

## Deux modes, un seul programme

| | Kit Windows | Serveur Linux |
|---|---|---|
| Lancement | `KaraFun Plus.exe` ou `DEMARRER.bat` | image Docker, `KARAOKE_MODE=server` |
| Page du bar, port 3000 | sur le PC et le réseau local ; nouvelle clé à chaque démarrage | derrière Caddy, HTTPS et mot de passe ; clé durable |
| Page des clients, port 3001 | sur `127.0.0.1`, à exposer par un tunnel HTTPS | derrière Caddy, HTTPS |
| Arrêt | `ARRETER.bat` | `docker compose stop app` |
| Mise à jour | nouveau kit | carte « Mise à jour » de la page du bar ; par l'hébergeur en mode hébergé |

`livrable.json` liste ce qui part dans le kit et dans l'image : un nouveau module s'y ajoute. Un texte qui parle du PC ou du Wi-Fi a sa variante pour le serveur, avec un essai dans chaque mode. Le détail du serveur est dans [DEPLOIEMENT-SERVEUR.md](../DEPLOIEMENT-SERVEUR.md).

Le serveur a une variante, le **mode hébergé** (`KARAOKE_HOST_DIR`) : un hébergeur fait tourner un exemplaire par bar et règle de l'extérieur le nom affiché, un lien de retour, un message et l'heure de fin de service. Il lit aussi un rapport d'état et peut aider le bar sur sa page. Réglages : [docs/MODE-HEBERGE.md](MODE-HEBERGE.md).

Sur son propre serveur, le bar peut accepter un **suivi à distance** (`lib/remote-watch.js`), éteint sinon :

- l'application appelle un service choisi par le bar, en HTTPS ; elle n'ouvre rien et ne suit aucune redirection ;
- elle envoie l'objet de `GET /api/staff/report`, environ une fois par minute, et rien d'autre : ni le relevé d'une soirée, ni un nom, ni un titre ;
- le seul ordre qu'elle accepte est d'installer une version que l'agent de l'hôte propose déjà, au moins égale à `SUIVI_SINCE`, après trois heures sans activité. L'application en juge elle-même, puis prend le chemin du bouton « Vérifier et mettre à jour » (`launchUpdate`) ;
- l'identifiant de l'ordre est écrit avant la demande : une coupure ne fait jamais installer deux fois ;
- la file, KaraFun et les pages n'attendent jamais ces appels. Le jeton ne sort que vers ce service.

## Ce qui est écrit sur le disque

Tout est dans `data/`, jamais publié. Chaque fichier est écrit à côté, forcé sur le disque, puis renommé.

| Fichier | Contenu |
|---|---|
| `data/soiree-a.json`, `data/soiree-b.json` | la soirée, en deux générations qui alternent : une écriture coupée laisse la précédente |
| `data/tables.json` | tables, effectifs et secrets des QR |
| `data/qr-tables.json` | QR imprimés une seule fois : tables du bar, places et secret ; aucune remise à zéro n'y touche |
| `data/bar.json`, `data/default-options.json`, `data/spotify.json` | nom et logo ; options par défaut du bar ; lien Spotify |
| `data/prochain-karaoke.json` | jours et heure de karaoké, date précise ; gardé d'une soirée à l'autre |
| `data/photos/`, `data/battle-vote.json` | photos des chanteurs ; vote de la Battle |
| `data/premiers-pas.json` | guide « Premiers pas » : étape, réponses, réglages confirmés |
| `data/suivi.json` | mode serveur : dernière activité, dix dernières soirées en nombres, dates des pannes, pépins ; lien du suivi à distance et son jeton |
| `data/chansons-permises.json` | mode hébergé : chansons déjà comptées pendant un essai |
| `data/staff-phones.json` | mode PC : empreintes des clés des téléphones du bar |
| `data/ecrans.json` | empreintes des accès des écrans de salle, reliés et éteints |
| `data/phone-alerts.json` | clés des notifications ; téléphones abonnés, oubliés à la fin de la soirée |
| `data/deja-chantees/` | « Déjà chantées » et « Habitués » : `liste-` (chansons, cinq prénoms, soirs venus), `tel-` (la liste d'un téléphone), `reunions.json` (fiches réunies par le bar), `cles.json` (clés publiques des téléphones reconnus), `refus-` (téléphones dont rien n'est gardé) ; oublié après douze mois sans visite |
| `data/soirees/<id>/` | journal, prénoms et statistiques de chaque soirée |

`journal/` garde les échanges avec KaraFun et le journal du serveur, pour le dépannage.

## Les pages

Des pages HTML sans étape de construction : un fichier modifié se voit au rechargement. Elles relisent l'état toutes les 4 secondes (clients) ou 2 secondes (bar) et redessinent ce qui a changé, sans déplacer le focus ni le défilement.

- Chaque phrase de la page des clients passe par `t()` et a sa traduction dans `public/client-i18n.js` ; un essai échoue s'il en manque une.
- Tout texte venu d'une personne ou de KaraFun passe par `esc()`. La politique de sécurité de chaque page n'autorise que ses propres scripts, reconnus par leur empreinte.
- La page des clients s'installe comme une application (`public/manifest.webmanifest`) : un bouton sur Android, trois gestes sur iPhone, où c'est la condition des notifications. Ses icônes PNG viennent de `docs/images/icone.svg`, ou du logo du bar : la page du bar les dessine (`public/bar-logo.js`), `data/bar.json` les garde. `public/sw.js` affiche les notifications et ne touche à aucune requête. Le serveur y met le nom du bar (`withBarName`) et ses icônes (`withBarIcon`).
- Dans l'application installée, « Scanner un QR » lit le QR d'une table avec la caméra. Sans lecteur dans le navigateur (iPhone), la page charge celui du paquet npm `qr`, servi sous `/qr/`, au premier scan seulement. L'image reste dans le téléphone.
- Une page de client ouverte avant une mise à jour se recharge seule quand l'empreinte de la page (`page`, dans `/api/state`) change, jamais pendant une saisie, une recherche ou une fiche ouverte (`renewPage`). L'écran de salle fait de même. Le serveur ne dit cette empreinte qu'une minute après son démarrage (`pageTold`) : sur le serveur d'un bar, la porte d'entrée redémarre juste après l'application, et une page rechargée à cet instant resterait sur l'erreur du navigateur.
- Le guide « Premiers pas » et l'aide « Voir où » (`public/first-steps.js`, `.css`, images dans `public/guide/`) ne se chargent qu'à leur ouverture. La page du bar leur passe l'état qu'elle vient de lire ; ils n'interrogent pas KaraFun. Les images sont de vrais écrans de KaraFun, sans code, prénom ni chanson ; l'entourage est dessiné par la page.
- La fiche des réglages à imprimer (`public/fiche-karafun.pdf` et `-stage.pdf`) est fabriquée par `node scripts/fiche-karafun.js` avec ces mêmes images. `test/fiche-karafun.test.js` compare ses mots au guide et à `GUIDE-BAR.md`, et dit quand la refaire.
- L'écran de salle (`public/ecran.html`, `.js`) relit `GET /api/ecran` toutes les 4 secondes : une réponse courte, la même pour tous les écrans, tirée de l'état des téléphones et gardée 2 secondes. Il ne calcule rien. Son JavaScript s'en tient à l'ES5 (contrôle dans `tools/lint/eslint.config.js`), pour les vieux navigateurs de téléviseur.
- La date du prochain karaoké voyage en ISO avec le décalage du bar ; `public/next-evening.js` l'écrit partout de la même façon, en français et en anglais, et rend un texte vide si elle est passée. Il est en ES5 pour l'écran de salle. L'affiche (`/affiche`, `public/affiche.html`) est un seul dessin sur canvas, à la taille d'une feuille A4 ou d'une image pour les réseaux.
- La page du bar tient sur un téléphone, une tablette et un PC : cinq écrans en bas sur un téléphone, toutes les cartes à la fois sur un grand écran.

## Les essais

`npm test` lance toute la suite, hors ligne : règles de la file, routes sur un vrai serveur avec le faux KaraFun, pages dans un DOM simulé puis dans de vrais navigateurs, documents, workflows, kit et image. `test/rejeu-soiree.js` rejoue une vraie soirée avec l'ancien et le nouveau code et compare les attentes : tout changement de la rotation passe par lui. Mode d'emploi : [CONTRIBUTING.md](../CONTRIBUTING.md).

## Je veux changer…

| … | Commencer par | Ne pas oublier |
|---|---|---|
| l'ordre de passage | `lib/scheduler/line.js` | bilan avant/après d'une vraie soirée |
| un texte de la page des clients | `public/client.html` | sa traduction dans `public/client-i18n.js` |
| ce qui est annoncé à un chanteur | `public/alerts.js` | sa traduction ; l'essai qui compare la page et le serveur |
| une option du bar | `defaultOptions()` dans `server.js`, puis `public/staff.html` | sa valeur par défaut, la sauvegarde, le guide du bar |
| une route | les tables de routes de `server.js` | le droit exigé (table, personne, bar), un essai par refus |
| une donnée de la soirée | `night-state.js` | l'ancienne sauvegarde sans ce champ, `FULL_RESTORE_SINCE` |
| le dialogue avec KaraFun | `karafun.js`, `fake-karafun.js` | un essai réel de la télécommande, hors service |
| une alerte de réglage de KaraFun | `settingsIssues` dans `karafun.js`, `kfSetting` dans `public/staff.html` ; ce qu'il ne transmet pas : `startReminder` dans `server.js` | son image et ses gestes dans `public/first-steps.js` (« Voir où ») ; la liste « Les réglages de KaraFun » du guide du bar ; la fiche à imprimer (`scripts/fiche-karafun.js`) |
| le déploiement | `deploy/`, `Dockerfile` | [DEPLOIEMENT-SERVEUR.md](../DEPLOIEMENT-SERVEUR.md), `test/verifier-image.sh` |
