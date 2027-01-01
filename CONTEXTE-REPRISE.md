# Règles et décisions — KaraFun Plus

Pourquoi la file se comporte ainsi : les règles à préserver, la décision qui les a fait naître et l'endroit du code qui les porte. À lire par sujet, avant d'y toucher, plutôt que d'un bout à l'autre. Pour la carte du programme, commencer par [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ; pour la façon de travailler, par [CONTRIBUTING.md](CONTRIBUTING.md).

Ce document ne contient ni code de télécommande, ni clé ou jeton d'accès, ni lien QR personnel, ni donnée de participant. Il distingue ce que vérifient les essais hors ligne de ce qui a été constaté sur la vraie installation KaraFun.

## Mission

KaraFun Plus gère la file d'un bar karaoké. Les clients scannent le QR de leur table pour choisir des titres, les gérants pilotent la soirée, et le serveur parle à la télécommande de KaraFun pour envoyer les chansons, par un protocole observé, **non garanti comme API publique**.

La priorité du produit est une rotation équitable, que chacun comprend. Depuis la v4.0.0, une phrase la dit : la personne qui attend depuis le plus longtemps chante.

**Une release est un instantané.** Un correctif n'est au bar qu'après son commit, une CI verte et une nouvelle release. Ne jamais déplacer un tag publié ni le remplacer par un code différent ; pour savoir ce qui tourne au bar, lire la version en haut de sa page, puis la release du même nom.

## Architecture utile

Le détail de ce que [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) résume, module par module.

### Serveur et pages

- `server.js` : API HTTP, page du bar, port client séparé, synchronisation et envoi KaraFun, orchestration de la soirée.
- `send()` compresse en gzip (niveau le plus rapide, hors du fil principal) les réponses JSON d'au moins 1 Ko quand le navigateur l'accepte (`Accept-Encoding`) : environ dix fois moins d'octets par lecture.
- `public/staff.html`, `public/client.html`, `public/print.html`, `public/app.css` : pages bar, clients et QR.
- La page des clients est bilingue : `public/client-i18n.js` (servi à `/client-i18n.js`) contient ses traductions anglaises, dont la clé est le texte français exact passé à `t('…')` / `tp(n, '…', '…')` ou marqué `data-i18n` / `data-i18n-attr` dans `client.html`, ainsi que les messages d'erreur du serveur qu'elle affiche.
- `public/alerts.js` (servi à `/alerts.js`) : ce qui s'annonce à un chanteur et ses mots, communs à la page et au serveur.
- Langue par défaut : français si la première langue du téléphone est le français, anglais sinon ; le bouton FR/EN enregistre le choix dans `localStorage` (`kfLang`).
- `test/client-i18n.test.js` échoue si un texte de la page n'a pas sa traduction ou si un message serveur traduit a changé : toute nouvelle phrase de la page des clients doit passer par `t()` et recevoir sa traduction.
- La page du bar reste en français.

**Page des chanteurs simplifiée** (lot E du plan du 8 novembre, `public/client.html`).

- Chaque titre n'a qu'un « ⋯ » (`data-song-more`, clé `r:` ou `s:` + personne + titre) qui déplie une rangée de boutons à texte ; un seul déplié (`songMenuOpen`).
- La liste est réécrite à chaque relevé de 4 s : `focusMark`/`findMark` rendent le focus au même bouton, ou au premier bouton de la fiche quand le titre a quitté sa liste ; `perform` garde ce repère pendant un geste (`heldFocus`), `closeSheet` aussi (`lastFocusMark`).
- Deux requêtes média seulement : `(prefers-reduced-motion: reduce)` (défilements sans animation) et `(max-height: 599.98px)` (une info au lieu de deux dans la barre, et un `change` qui redessine sans relire l'état).
- La pastille de « Ma table » (`navTableBadge`) compte `pendingActions({ withSnoozed: true })` sans les confirmations ; `#conn` est masquée à « À jour ».
- Les essais du DOM simulé déplient le « ⋯ » avant de toucher une action (`page.tap`), et `client-open-duo-layout` mesure les critères du premier écran.

### Ports et données

- Le port **3000** sert au bar et doit rester privé.
- Le port **3001** sert aux clients ; en mode PC, il écoute sur `127.0.0.1` et est le seul point à exposer par un tunnel HTTPS.
- En mode serveur, Caddy est la seule entrée depuis Internet (clients vers 3001, bar vers 3000 derrière un mot de passe), et le port 3000 est aussi publié sur `127.0.0.1:3000` de l'hôte pour le tunnel SSH de l'administrateur.
- Les deux ports et leurs droits sont distincts.
- Les fichiers `data/` conservent la soirée et ne sont pas publiés dans le dépôt ou le kit de release.
- `journal/` contient des journaux locaux et n'est pas publié non plus.
- Ne pas copier ces dossiers dans une question publique ou un ticket sans examen préalable.

### Ordonnanceur

- `scheduler.js` : personnes, tables, listes de titres, duos, rotation, priorité, réservation du prochain passage et prévisions.
- La classe `Scheduler` y garde son état, les tables, personnes, titres et la vue ; ses autres méthodes sont réparties par thème dans `lib/scheduler/` (`duets.js` duos et demandes de duo, `presence.js` « Je suis là » et « Pas prêt », `staff.js` gestes du bar et placement, `plan.js` ordre gardé après un geste du bar, `rotation.js` choix du passage `_pick` et prévision, `line.js` mode « File d'attente », `passages.js` crédits de tour, `commit` et scène ; constantes dans `common.js`) et recopiées sur `Scheduler.prototype` au chargement : même interface, mêmes noms internes.
- `turnCredit.roundCharged` garde la hausse de `roundUse` due à chaque personne du passage, pour qu'un retrait d'invitée ne rende que celle-là ; « Vider toutes les chansons » fait passer au nouveau tour l'état vivant et les reçus des titres encore en route.
- La prévision (`readyView`, donc `presenceView`) est calculée une fois par état puis resservie à toutes les lectures (téléphones toutes les 4 s, page du bar, POST, `sync()`), et oubliée à chaque écriture de `version` (même remise à une valeur d'avant), quand le plan adopté ou un réglage lu change, ou à la fin du report « Pas prêt » ou de la confirmation « Je suis là » la plus proche : tout changement de la file doit écrire `version`, et un refus qui ne change rien ne l'écrit pas.
  - *un refus qui ne change rien ne l'écrit pas* : `createPlaceholderDurably` lève le refus du QR de l'événement, 403 complet ou 429, avant tout retour arrière, et les retours arrière de `createPlaceholderDurably` et `joinPersonDurably` ne remettent `version` que si elle a bougé.
  - Des refus répétés faisaient recalculer la prévision à chaque lecture.
- L'ordre gardé derrière un geste du bar (`keptPlan`, `lib/scheduler/plan.js`) vaut tant que l'empreinte de la file (`queueFingerprint`) ne change pas.
- `/readyz` répond toujours `solver: 'available'` : l'agent de mise à jour déjà installé sur les serveurs (`deploy/update-agent.py`) refuse une version qui répond autre chose. L'optimiseur, lui, n'existe plus.

### Dialogue avec KaraFun

- `karafun.js`, `kcs-transport.js`, `karafun-state.js` : communication et interprétation de l'état KaraFun ; `fake-karafun.js` fournit un simulateur hors ligne, qui parle KCS sur un vrai WebSocket comme le KaraFun du bar (issue #59).
- Lecture de KaraFun (pont de novembre 2026) : `kcs-transport.js` coupe un contenu de plus de 32 niveaux (`MAX_DEPTH`, événement `message-pruned`) et ne laisse sortir aucune erreur d'un écouteur (`message-error`) ; `karafun.js` lit chaque valeur avec son type (`kcsText`, `kcsKey`, `kcsReason`), et un titre, une file ou un état illisibles font ignorer tout le message (`_ignoredMessage`) : `unreadable` et `queueUnreadable` allument l'alerte « Message de KaraFun illisible », pendant laquelle la file n'envoie plus rien d'elle-même à KaraFun.
- Nom de la file (mesuré sur le vrai KaraFun le 25 décembre 2026, soirée jouée puis redémarrages) :
  - KaraFun garde l'ancienne connexion plus de 15 min après un arrêt, même propre, et ne rend un nom qu'au même appareil. Il le reconnaît au cookie `remote_uid` que donne la page de la télécommande. La file le garde donc avec son nom (`data/karafun-login.json`, `device`) et le rend à la page suivante : nom accepté en 0,1 s. Le même vaut pour `karafun.com` et `karafun.fr`, que la file essaie tour à tour. Sans lui, chaque démarrage perdait KaraFun deux minutes, puis le nom et ses droits. Ce cookie ne va ni dans un journal ni sur une page.
  - KaraFun envoie sa file et la lecture (`ready`) avant de répondre au nom, et refuse toute commande tant qu'il ne l'a pas accepté. `bridge.awaitingName` les retient donc : `_checkCommands` dans `karafun.js`, `commandsHeld()` et `sendStop()` (`name`) dans `server.js`. Un titre choisi pendant ce temps part ensuite une seule fois, au lieu de finir en « Envoi à vérifier » ; un réglage de titre répond « pas encore envoyé », comme pendant l'alerte d'un message illisible.
  - Les droits reçus avant le nom sont ceux d'un participant sans nom. Rien n'en est conclu (`rightsPending`), ni alerte de réglage, ni envoi automatique coupé, ni réglages de titre dits refusés, jusqu'au nom accepté, puis 2 s au plus : KaraFun envoie alors ceux de la file.
  - Nom tenu par un autre appareil (page lue par le navigateur du bar, soirée d'essai du 27 décembre 2026) : KaraFun ne le rend pas avant un quart d'heure. Les deux minutes d'attente sont le choix de la file, pas celui de KaraFun, parce que les droits d'administrateur sont donnés à un nom. Quand KaraFun donne déjà tous ses droits à un participant sans nom (`_nameIsFree`), rien ne dépend du nom : la file en prend un autre tout de suite, une fois par connexion, sans avis. Sinon elle attend, avec une ligne et un compte à rebours ; l'avis du nouveau nom s'efface dès que KaraFun accepte ses commandes.
  - Deux connexions du même appareil : KaraFun ferme la plus ancienne avec le code 4090. Un dossier `data/` copié ferait donc deux files qui se coupent sans fin. La file connectée depuis une minute revient sous son nom ; celle qui vient d'arriver, coupée à son tour, prend un nom et un appareil à elle, une fois par lancement.
- Dans `server.js`, une route qui change la soirée appelle `syncAfterChange()`, jamais `sync()` directement (seule l'inscription, `joinPersonDurably`, garde son propre filet autour de `sync()`), et relit KaraFun par `routeRead(lecture, repli)` : une panne de la mise à jour est notée (`noteSyncFailure`), le geste reste fait et l'enveloppe des POST enregistre la soirée ; hors requête, `safeSync()`.
- Un repli qui finit dans la soirée enregistrée doit en avoir la forme (empreinte `NATIVE_UNREAD` d'un changement manuel du bar), sinon la reprise refuse la sauvegarde et le serveur ne redémarre plus ; de même, pendant l'alerte, un retrait de KaraFun décidé d'après une vue peut-être figée est noté puis envoyé à la première vue lisible (envoi annulé, duo noté pendant un envoi).
- Publication : `test/comparer-images.js` compare l'image de `main` à celle de la dernière version et dit quand essayer la télécommande (`test/probe-kcs.js`, `.github/RELEASE.md`), inutile quand `test/essai-liaison.js` trouve la même liaison dans les deux Node ; `scripts/version-entretien.js` publie seul, chaque nuit, une version de correctif quand seules des dépendances ont changé (demandes des 26 et 27 décembre 2026 : tout ce qui est simple se fait seul après essais, une alerte seulement si une personne est nécessaire) ; `scripts/veille-versions.js` écrit l'issue de la veille des versions ; `scripts/notes-version.js` refuse une version sans ses notes et son bilan de rotation (`docs/versions/`). Toute nouveauté mise en service, hébergeur compris, passe par une version publiée, sous un seul numéro (demande du 26 décembre 2026).

### Barre de lecture et écart entre deux titres

- `stage-progress.js` : barre de lecture du titre sur scène.
- KaraFun ne donne ni position ni durée : temps écoulé compté par l'application (pauses exclues, tempo intégré, horloge gardée dans la sauvegarde), durée du catalogue (cache rempli par les réponses relayées), sinon celle du téléphone bornée à 30–1200 s ; `--song-seconds` en démo.
- Exposé dans `stage.progress` ; avec la durée du catalogue (jamais celle d'un téléphone pour retarder), elle donne aussi la fin de scène de la fermeture (`stageFreeAt` dans `server.js` : arrêt des envois, retraits, repère « Après la fermeture » et heures affichées tant qu'une heure de fermeture est fixée).
- Cette fin de scène et chaque passage prévu après elle comptent aussi l'écart entre deux titres (`Scheduler#songGapSec`, `passageSec` = durée moyenne d’un titre + écart, retours du gérant après les soirées des 23 et 24 octobre) : `measureSongGap` dans `server.js` le mesure de la fin d'un titre au début du suivant quand un titre attendait (pas après une file vide, la fermeture, une Battle, un envoi coupé, un vidage, une relance ni une déconnexion de KaraFun ; au plus 60 s), médiane des 20 derniers, 10 s par défaut avant trois mesures (0 s en démo).
  - Gardé dans la sauvegarde (`songGapSamples`), remis à zéro par « Nouvelle soirée » comme `slotSamples`, et affiché dans le diagnostic KaraFun du bar.

### Battle, paroles et Spotify

- `battle-vote.js` : vote Battle, sélection du titre, pause entre votes (longue après une Battle jouée, courte après un refus) et suivi de l'automatisation.
- `lyrics.js` : paroles lues sur la page publique du titre chez KaraFun (www.karafun.fr/karaoke/<artiste>/<titre>/), identifiant vérifié, recherche du site en secours, cache.
- `spotify.js` : API Web Spotify (PKCE, sans secret ; jeton dans `data/spotify.json`) et décision « une action par silence ou par titre ».
  - Attente de la Battle (demande du 26 octobre 2026) : `karaokeOutlook()` rend « battle » quand rien n'est sur scène et qu'une Battle (`isBattleItem`, suivie ou ajoutée dans KaraFun) est en tête de KaraFun, ou au départ de la Battle, ou que la Battle est finie (`after`), et `SpotifyAutomation.step` y relance comme en silence (même `resumeDelaySec`, `autoResume` respecté), sans `holdAutoPlay` (journal `spotify` en `trigger: 'battle'`).
  - Une période de l'automate vaut pour une scène : `SpotifyAutomation.step` et `handled(karaoke = this.phase, stage = undefined)` reçoivent la scène vue, `spotifyStage()` (clé du titre sur scène, null pour une scène libre, undefined quand KaraFun n'est pas prêt), et un autre titre, ou le silence après un titre, ouvre une nouvelle période même sans autre état vu entre les deux (titre enchaîné, alerte).
  - Pendant l'alerte « Message de KaraFun illisible », `karaokeOutlook()` rend « blind » (pont prêt et message illisible, ou « Reconnecter » demandé depuis l'alerte jusqu'à la première vue complète de KaraFun, `alertReconnect`), « unknown » restant KaraFun déconnecté : l'automate n'agit pas, et la période d'avant l'alerte continue, avec le choix du bar, tant que la scène vue ne change pas.
  - Une scène qui change pendant l'alerte (état lisible, file seule illisible) ouvre une période « blind » sans action, que la première vue lisible reprend si la scène n'a plus changé (`_enter`).
  - Tout lancement depuis l'application coupe Spotify (`pauseSpotifyBeforeStart()` : `playKaraFun`, et « Lecture » du titre suivant après la Battle avant `resuming`, dont un second appui attend le premier, `afterBattleStarting`, sans écourter le silence d'avant-titre).
  - Dans l'attente de la Battle, il clôt aussi la période de l'automate avec la scène vue (`handled('battle', spotifyStage())`), comme les boutons Spotify du bar en « battle » ou en « blind » (`handled(seen.karaoke, seen.stage)`) : un tel geste ouvre au besoin la période que l'automate n'a pas encore vue (un geste juste après la fin du titre d'avant vaut pour toute l'attente, un geste pendant l'alerte pour la scène vue à ce moment).
  - Sans la scène, le passage suivant de l'automate la verrait changer et rouvrirait l'attente, relancée malgré ce choix (`test/battle-spotify.test.js`).
  - Ailleurs, un geste du bar vaut pour la sorte de période que l'automate a vue (spec du 26 octobre, F2 critère 4), pour la scène vue au moment du geste (`handled(undefined, seen?.stage)` : un titre enchaîné sans scène libre vue, pas encore vu par l'automate, est celui du geste, et le passage suivant de l'automate ne défait pas le choix).
  - Une Battle lancée dans KaraFun est coupée par la pause « singing ».
  - `checkHealth()` (appareils et lecteur, toutes les minutes depuis `spotifyTick`, état `ready`/`no-device`/`error`/`disconnected` dans `view().health`), `resolveDevice()` (identifiant périmé : appareil du même nom repris et enregistré, `deviceType` départage), un seul nouvel essai par transfert `PUT /me/player` après un 404, `SpotifyAutomation.recover()` après un rétablissement.
  - *au départ de la Battle* : `battleStarting()` : suivi `playing`, `queued` qui patiente quand KaraFun la retire de sa file avant d'annoncer sa lecture, ou Battle que KaraFun nomme hors de sa file pendant son chargement et son annonce, y compris montée à la main, suivi `manual` ou `failed`.
  - Elle retient aussi « Lecture » et la lecture automatique du titre resté dans la file.
  - `SpotifyAutomation.recover` après un rétablissement : au plus une fois par 10 minutes dans une même période, limite remise à zéro à chaque nouvelle période.
  - Jamais quand seul l'appel de lecture `PUT /me/player/play` ou le transfert échoue en 5xx (erreur de la commande marquée `actionCall` par `_command()`) sans vérification en échec ou sans appareil (`no-device`) depuis (`spotifyCheck` appelle `checkFailed()`).
  - Une pause en échec, même en 5xx, et un lecteur `GET /me/player` en panne sont repris.
  - Rien au journal sans reprise.

### Accès, titres et sauvegarde

- `table-access.js` : QR et accès des tables.
- `lib/lasting-qr.js` : QR de table imprimés une seule fois (27 décembre 2026, décision du gérant : un bar imprime une fois, et ses QR marchent à chaque soirée ; celui qui ne fait rien garde les QR du soir). Le secret d'une table change toujours à chaque soirée : c'est lui qui écarte les clients d'avant. Le QR imprimé (`/q/<table>/<jeton>`) mène donc à une page (`public/table.html`) qui demande l'accès du soir et y va.
  - La liste des tables et un secret du bar (128 bits) vivent dans `data/qr-tables.json`, hors de la soirée : rien de ce qui la remet à zéro n'y touche. Le jeton est tiré du secret et du nom (HMAC) : changer le nom dans l'adresse ne donne pas une autre table. Le secret ne sort jamais ; les adresses se lisent seulement sur la page d'impression (`GET /api/staff/lasting-qr`), jamais dans l'état du bar.
  - Lire la page ne crée rien (aperçu de lien, robot) : seule sa demande `POST /api/table/scan` ouvre la table, et seulement une table de la liste. Pas de table vide préparée d'avance : « Accueil » ne montre que les tables qui servent.
  - Une table retirée ou renommée tue le QR déjà collé : seule la page d’impression change la liste, et elle prévient ; « Premiers pas » ne fait que la créer. Une casse changée garde le nom et le QR.
  - Jeton faux : 30 par minute et par adresse, puis 429 ; un vrai QR passe toujours, car tous les téléphones du Wi-Fi d'un bar ont la même adresse.
  - Le jeton est vérifié avant de dire que la soirée est fermée (`clientAccess.open` à `false`, 409 `NOT_OPEN`) : un faux QR n'apprend rien.
  - 59 tables au plus : les soixante d'une soirée comptent « En solo ». Un nom déjà pris ce soir par une autre table renommée donne « Table 5 (2) ».
  - Fichier illisible : dit sur la page d'impression et dans « Accès et QR », gardé à côté (`.illisible`) quand le bar refait sa liste. Une version d'avant ignore le fichier ; ses QR du soir marchent, les QR imprimés une seule fois attendent le retour de la nouvelle.
- `solo-invitations.js` : invitations personnelles « En solo » à usage unique.
- `private-event.js` : événement privé.
  - *événement privé* : un seul QR pour un bar privatisé, secret de 128 bits, plafonds de 30 créations par minute par appareil et 120 par minute pour le bar, refus `PRIVATE_EVENT_BUSY` en 429 avec `Retry-After` (secondes avant qu'une création se libère, `retryAfter()`), que la page réessaie seule pendant 5 minutes environ (ce délai, sinon 15 à 20 s), puis bouton « Réessayer ».
    - *plafonds de 30 créations par minute par appareil* : `clientKey()` : l'adresse IPv4, IPv4 mappée comprise, ou le préfixe /64 d'une IPv6.
    - Adresse de la connexion `req.socket.remoteAddress`, jamais `X-Forwarded-For`.
    - Sur le port public du tunnel, l'en-tête `CF-Connecting-IP` réécrit par Cloudflare, sans lui pas de limite par appareil : `eventClient()` dans `server.js`.
  - Plafond de 200 personnes `viaEvent` nommées présentes et plafond dur de 400 fiches `viaEvent` de tout âge, non parties ou parties d'elles-mêmes, refus `PRIVATE_EVENT_FULL` en 403 qui demande un QR individuel, sans nouvel essai automatique.
    - Plafond de 200 personnes `viaEvent` nommées présentes : `MAX_PEOPLE`, valeur mesurée : chaque écriture acceptée fait recalculer toute la prévision, en O(titres × chanteurs), environ 0,2 s à 200 invités avec trois titres chacun, 0,7 s à 400.
    - `PrivateEvent.present()` : non `withdrawnAt`, sans `nameRequired`.
    - Une place sans prénom n'a aucun titre et ne coûte rien à la prévision, elle ne compte que dans les fiches.
    - Vérifié à la création et au premier prénom d'une place `viaEvent`, `PrivateEvent.full()` dans `POST /api/table/person/rename` après `sched.validName` (à l'événement complet, un prénom déjà inscrit garde `NAME_TAKEN` et `recoverable`), même refus `privateEventFullError()`.
    - *non parties ou parties d'elles-mêmes* : `PrivateEvent.held()`, `MAX_EVENT_PEOPLE`.
    - `withdrawnBy` « self » posé par `scheduler.leave`, sauvegardé et repris au redémarrage, abîmé ou absent d'une ancienne sauvegarde : fiche libérée.
    - « staff », départ marqué par le bar, la libère.
    - « Renouveler » passe à « staff » le `withdrawnBy` « self » des personnes `viaEvent` parties, qui libèrent leur fiche : les 400 valent pour chaque QR, et couper puis rallumer le mode ne libère rien.
  - Avant chaque création, `sweepAbandonedEventPlaces()` (`server.js`) retire sans trace les places abandonnées (`PrivateEvent.abandoned()` : `viaEvent`, `nameRequired`, sans `soloKeyHash`, pas partie, ouverte depuis 10 minutes ou plus, `lastSeen` au plus 1 s après `joinedAt`, aucun `lastActionAt`, sans titre ni code ou lien de reprise encore valable dans `personShareCodes` ; `touchSeen` change `lastSeen` dès la première relecture visible d'une place sans prénom passé cette seconde, une page vue quelques secondes garde donc sa place) : une boucle sans cookie ne fait plus grossir la soirée.
  - Les personnes nommées ne sont jamais retirées.
  - « Renouveler » retire les places `viaEvent` sans prénom ni titre (la page s'en souvient pour l'onglet, `kfEventPlace` en `sessionStorage`, et affiche « QR d'événement plus actif », même rechargée), et `POST /api/leave` (qu'aucune page n'appelle) supprime une telle place au lieu de la marquer partie, sans trace dans les deux cas, ainsi qu'une personne `viaEvent` nommée sans aucun historique, sinon marquée partie et comptée dans les fiches.
    - Ainsi qu'une personne `viaEvent` nommée sans aucun historique : `withoutHistory()` : jamais montée sur scène ni en duo, pas dans `sched.roundPeople` (un duo passé dans KaraFun avant la lecture, après une autre intervention du bar, y laisse son invitée compteurs remis à zéro : `rollbackUnplayed` ne touche pas au tour qu'il avait ouvert ; la reprise refusait alors une personne du tour inconnue, elle l'oublie désormais avec un avertissement), aucun titre demandé ni en route vers KaraFun, aucun duo, aucun vote ni proposition dans la Battle en cours.
    - `forgetEventPerson()` : départ noté au journal, `person.left` par elle-même, prénom libéré.
    - Une boucle de tours sans historique n'est jamais arrêtée et grossit seulement le journal de la soirée, limite connue.
  - Tout départ libère la photo (`scheduler.leave`).
  - État sauvegardé dans le champ `privateEvent` de la soirée.
- `song-repeats.js` : détection des titres en double (déjà prévus ou chantés récemment).
- `song-settings.js` : réglages d'un titre (tonalité, tempo, voix guide, chœurs), plages annoncées par KaraFun, options d'ajout et d'un titre de la file, rattrapage au début du titre et valeurs neutres de chaque titre qui se charge.
  - *valeurs neutres de chaque titre qui se charge* : rien ne passe d'un titre au suivant.
  - Un titre vu pour la première fois déjà en lecture, après un redémarrage ou une reconnexion, ne reçoit que ses propres réglages.
  - Les titres vus se charger et les chœurs observés sont oubliés à chaque session KCS perdue ou reprise (coupure, AppLeftEvent, Reconnecter : KaraFun relancé renumérote sa file depuis 1, `kcsSession`/`statusSession` dans `karafun.js`), pas les chœurs par défaut relevés.
  - Après une session perdue où un titre a été vu, la chaîne des chœurs passe pour inconnue (`_carriedUnseen`).
  - Côté serveur, `noteLoadedLive` garde un titre de même numéro et même chanson d'une session à l'autre (pas de nouvelle remise aux valeurs neutres), et l'ancienne télécommande ne tient pour vu se charger qu'un titre suivant un titre vu dans la même session.
  - Chœurs par défaut relevés gardés dans `settings.karafunDefaults` avec une empreinte du code KaraFun et repris au redémarrage, remplacés par une remise de KaraFun à une autre valeur au chargement.
  - Relevés après un titre vu déjà en lecture, une session perdue, un pont neuf (application relancée, même entre deux titres) ou un nouveau code (`_carriedUnseen` vrai au départ, `forgetDefaults()`) : `provisionalDefaults`, sauvegardés comme provisoires (`settings.karafunDefaults.provisional`) et repris comme tels sans valeur confirmée, jamais remplacés par une valeur provisoire relevée ensuite, seulement par une telle remise.
  - « Nouvelle soirée » (`clearEvening`, `forgetDefaults({ keepConfirmed: true })`) oublie une valeur provisoire (`settings.karafunDefaults` et pont) et garde une valeur confirmée.
  - `forgetDefaults()` garde les chœurs changés depuis le démarrage du pont (`_backingChanged`, jamais remis à faux, même après une session perdue : file, options d'un titre, réglage en direct, titre vu à une autre valeur que la valeur connue sans remise ; une valeur reprise de la sauvegarde ne compte pas) : ceux que KaraFun garde d'un titre ne sont alors jamais relevés, seulement une remise au chargement.
  - Sans chœurs changés, le titre suivant redonne la valeur, provisoire.
- `night-state.js` : sauvegarde de la soirée et reprise après crash (compteurs dérivés en désaccord, que l'application en marche tolère, réparés au lieu de refuser toute la soirée : un `lastAppearanceTurn` au-dessus de `appearanceSerial` ramené au compteur, une personne du tour inconnue oubliée ; chaque réparation est rendue dans `warnings` et notée au journal du serveur par `main()`, « Sauvegarde de soirée réparée : … » ; une valeur qui n'est pas un entier positif reste refusée).
- `catalog.js` : recherche dans le catalogue KaraFun. KaraFun choisit la langue de ses listes par le domaine (français sur karafun.fr, anglais sur karafun.com), jamais par `Accept-Language` : `catalogBases` met celui de la langue du bar en premier (`KARAOKE_LANG`, français par défaut), et le catalogue y revient 5 minutes après une panne.

### Journal et bornes des soirées

- `evening-journal.js`, `evening-stats.js`, `evening-bounds.js` et `evening-split.js` : journal et statistiques des soirées.
- Chaque soirée a son dossier `data/soirees/<id>/` : `journal.jsonl` (un événement par ligne, sans prénom), `meta.json` (début, fin, prénoms, tables) et `summary.json` (résumé de `computeStats`, écrit à la clôture).
- **Bornage des soirées** (plan du 8 novembre 2026, `docs/designs/retours-2026-11-08.md`, lot A).
- `evening-bounds.js`, pur, porte la règle de fin de soirée, la même en direct et à la réparation : une soirée finit à son point de clôture `C` (`closurePoint`), le premier instant calme, sans titre commencé ni relancé depuis `QUIET_MS`, 180 min, à partir de `M` (`closingMorning`), le premier 8 h local (`MORNING_HOUR`, 8 h) qui suit sa première activité (`morningAfter`), ou celui du lendemain quand elle a commencé entre `DAY_START_HOUR`, 4 h, et 8 h.
- Demande du gérant du 26 décembre 2026 : la file sert aussi à des événements en journée ou qui passent la nuit, et ne doit pas se vider pendant qu'ils ont lieu. Avant, `M` était toujours le premier 8 h, et le calme durait 60 min : un événement de 6 h à 14 h perdait sa file à la pause déjeuner.
  - Trois heures, pour qu'une pause de deux heures entre deux titres ne close rien ; une soirée dont le dernier titre a commencé à 5 h au plus tard finit toujours à 8 h.
  - Quatre heures du matin, et non « six heures après la première activité » : quelqu'un qui s'inscrit à 2 h 20, après un « Supprimer toutes les tables » de fermeture, reste clos le matin même, sinon il se mêlerait à la soirée suivante.
  - `SPLIT_RULE` ne change pas : une soirée close et vérifiée n'est pas relue, et relue quand même (index illisible), elle n'est jamais recoupée (essai par propriétés d'`evening-split.test.js`).
- `eveningOver` et `eveningBreaks` emploient la même fonction ; l'activité suit `ACTIVITY_TYPES` (ni « En solo », ni lignes reportées, ni `person.seen`), au fuseau de `meta.timezone`, sinon du processus.
- `evening-split.js`, pur, calcule les morceaux d'un journal qui mêle plusieurs nuits (`planSplit`), les mêmes pour `EveningJournal.repair`, pour `splitAt` (découpage en direct de la soirée ouverte) et pour `test/rejeu-soiree.js --soiree`.
- `repair` et `splitAt` sont les seules exceptions à l'ajout seul du journal (en-tête d'`evening-journal.js`) : copie d'abord, dans `data/soirees-originales/` (`<id>/<g>/`, une par génération g, marquée complète par `copie-complete`, gardée sans purge, prénoms compris), puis chaque morceau, puis le dossier d'origine, son `meta.json` en dernier ; chaque fichier passe par un `.tmp` créé en `'wx'`, synchronisé puis renommé.
- Chaque morceau après le premier commence par ses lignes reportées (`carried: true`, datées de son début : règles, phase de KaraFun, tables et personnes citées dans le morceau, bonus), que `computeStats` lit comme de l'état, sans compteur.
- Son `meta.split` (`from`, `part`, `generation`, `rule`) dit d'où il vient ; le dernier morceau garde l'identifiant d'origine.
- Chaque morceau clos, comme chaque soirée close, reçoit `meta.karaoke` (`openedAt` et `closedAt` du karaoké, jamais avant la première activité) et `meta.closedBy` (`'auto'` pour un morceau clos par une coupure).
- `list()` montre chaque soirée une fois, les morceaux d'une réparation seulement quand l'origine est réécrite, avec ses marques dans le menu de `/stats` : « · séparée » d'après `meta.split`, « · à vérifier » d'après l'index (`retry` ou `failed`), qui l'emporte.
- Alternative écartée : garder les journaux en ajout seul et noter les coupures à part.
- Chaque lecteur (`computeStats`, `list()`, exports, rejeu, page des statistiques, `journal.open`, sauvegarde de soirée) ferait alors sa coupe, au risque de deux bornes pour une même soirée ; un seul code coupe (`planSplit`), chaque lecteur ne voit qu'un karaoké par journal, et l'original reste.
- **Titres les plus joués** (20 décembre 2026) : `GET /api/staff/stats/songs`, réservée au bar, compte les passages de toutes les soirées de `list()` (`playedTitles` et `songTotals` d'`evening-stats.js` : un titre se reconnaît à son titre et à son artiste, sans la casse ; un faux départ, fini après moins de 30 s et moins de la moitié de sa durée, ne compte pas).
  - Le résumé d'une soirée close n'est lu qu'une fois par démarrage (`songPassages`), une soirée par tour de boucle, et deux demandes simultanées partagent le calcul.
  - La page `/stats` la demande à son ouverture et sur « Actualiser », jamais dans sa boucle de 15 secondes.

### Réparation des soirées au démarrage

Dans `server.js`.

- Le port du bar est pris d'abord, et `data/runtime-<port>.json` écrit avec `starting: true` : `helperRunning` (`start-evening.js`) le lit, et un second lancement écrit « La file karaoké démarre déjà : la page du bar s’ouvrira dans un instant. », code 0, sans second serveur.
- `startNight()` tourne ensuite d'un bloc dans ce rappel, avant toute requête : ligne d'état de la réparation, sauvegarde lue, soirée en cours réparée avant `journal.open`, restauration, première sauvegarde obligatoire.
- Une exception d'un des deux rappels donne « Impossible de démarrer : … », le fichier d'arrêt effacé s'il est le sien, et le code 1.
- Après la mise en écoute, `repairClosedEvenings` répare les soirées closes une par tour de boucle, jamais pendant une mise à jour (`isBusy()`), aucune après une demande d'arrêt.
- Soirée en cours en échec : ouverte telle quelle, envoi automatique coupé, note au bar.
- L'index `data/soirees/.bornage.json` (`{ rule, checked: { <id>: 'ok' | 'split' | { status: 'retry' | 'failed', attempts, code, version } } }`) évite de relire une soirée close déjà vérifiée.
- Ses codes stables, chacun avec ce qui le rend : le code de Node d'une erreur de fichier (`ENOSPC`, `EIO`, `EBUSY`…, tout code d'un appel de `fs` qui ne commence pas par `ERR_`, sauf `EISDIR`), `retry`, puis `failed` au troisième essai.
  - Puis les erreurs de données, `failed` aussitôt : `BAD_JSON`, un `meta.json` qui n'est pas du JSON.
  - `EISDIR`, le code de Node, un dossier à la place d'un fichier (`meta.json`, `journal.jsonl` ou `summary.json`).
  - `BAD_META`, un champ de `meta.json` que lit la réparation, mal formé (`checkMeta`).
  - `BAD_PATH`, un chemin refusé : `meta.split.generation` qui n'est pas un entier d'au moins 1, identifiant de morceau invalide, ou aucun identifiant libre pour un morceau.
  - Enfin `EXCEPTION`, une exception du calcul (erreur sans code, ou au code `ERR_…`), `failed` aussi.
- L'index lui-même, illisible (`BAD_JSON`, `EISDIR`) ou mal formé (`BAD_META`), est lu comme vide : les soirées closes sont revues, puis il est réécrit, et sa ligne « Réparation : » renvoie à « Revenir à l'original d'une soirée découpée » ; toute autre erreur de lecture le laisse tel quel, et aucune soirée close n'est revue sans lui.
- Une entrée `failed` n'est refaite qu'avec une règle ou une version nouvelle.
- `KARAOKE_REPAIR`, lue rognée et sans casse, coupe `repair` et `splitAt` dès qu'elle n'est pas vide (`off`, sinon par prudence, avec un avertissement), dans les deux modes.
- Elle n'est pas dans `SERVER_VARIABLES` ; `deploy/compose.yaml` la passe au conteneur sans clé dans `deploy/.env.example`, car l'agent de mise à jour exige les clés de ce fichier, et `updateState().repairOff` le dit sous le bouton de la carte « Mise à jour ».

**Journal du serveur de la réparation** (`appLog`, une ligne chacune, sans prénom ni message d'erreur).

- À chaque démarrage, dans les deux modes, une ligne « Réparation des soirées : » suivie de l'état (`repairSwitch` : « active. », « coupée (KARAOKE_REPAIR=off)… » ou « coupée par prudence… »).
- Puis une ligne « Réparation : » par soirée revue (vérifiée sans coupure ; découpée, avec chaque morceau ; en échec à une étape, avec son code, l'essai et ce qu'il faut faire ; « Réparation : pile de <id> : … » après une exception), et pour un index illisible.
- Enfin « Réparation des soirées closes terminée : N vérifiées, D découpées, E en échec, R à refaire » et sa durée, ou « Réparation des soirées closes interrompue (…) : reprise au prochain démarrage. ».
- Ces lignes renvoient aux procédures du §18 de `DEPLOIEMENT-SERVEUR.md` : « Couper la réparation » (ligne d'état), « Refaire une réparation en échec » et « Envoyer une soirée au développeur » (lignes d'échec), « Revenir à l'original d'une soirée découpée » (index illisible).

### Fin de soirée en direct

Dans `server.js` (A2 du plan du 8 novembre).

- `checkEveningEnd(now, appel)` tourne au démarrage, avant `connectKaraFun()`, chaque minute et dans `sync()` (hors démo), sous une seule garde (`guardEveningEnd`) ; il demande `eveningEndAction` (`evening-bounds.js`, pure) et fait la remise à zéro (`clearEvening({ by: 'auto' })`), le découpage (`journal.splitAt`), l'attente (`sendStop` « evening-end »), le bandeau d'une coupure du démarrage (`holdPreviousEvening`) ou rien.
- Son état vivant, `eveningEnd`, n'est jamais sauvegardé ; `staffState` en tire `eveningIssue`.
- Sauvegardés avec la soirée : `settings.autoClose`, le bandeau X1 de la page du bar (`kind` reset ou split, `at`, `closedAt`, `eveningId`… voir le plan), effacé par « OK » (`/api/staff/auto-close/ack`) ou après 24 h ; `settings.startReminderDone`, le début de la soirée dont le rappel est fermé (« Réglages de KaraFun ») ; `settings.splitHandledAt`, la marque durable d'un découpage traité ; `settings.autoNewEvening`, l'interrupteur « Nouvelle soirée automatique le matin ».
- `settings.auto` ne s'écrit que par `setAuto`, qui remet `autoClose.autoStopped` à faux quand l'envoi revient.
- Les lignes du journal du serveur de cette fin commencent par « Fin de soirée : », sans prénom.
- Depuis le 20 décembre 2026 (demande du gérant), la remise à zéro automatique remet aussi toutes les options du bar par défaut ; depuis le 21 décembre, à deux niveaux.
- Réglages d'usine : `defaultOptions()` et `SPOTIFY_DEFAULTS`.
- Options par défaut du bar : `barDefaults()`, l'usine avec par-dessus `data/default-options.json` (`{ version: 1, savedAt, options }`, seulement les écarts à l'usine au moment de l'enregistrement, hors de `settings` et de la sauvegarde de soirée), lu une fois au démarrage par `loadBarOptions` (bornes `DEFAULT_OPTION_CHECKS`, les mêmes que la page, comparées par un essai ; valeur invalide écartée avec une ligne au journal du serveur ; fichier illisible : usine et erreur montrée au bar), jamais en démo.
- Routes : `POST /api/staff/settings-defaults` (`GARDER CES OPTIONS`, écrit par fichier temporaire puis renommage, fichier retiré sans écart) et `POST /api/staff/settings-reset` (`OPTIONS PAR DÉFAUT` : `barDefaults()` ; `RÉGLAGES D’USINE` : fichier effacé d'abord, puis l'usine).
- `staffState().defaultOptions` : `{ savedAt, changed, differs, error }`, que la page nomme avec ses propres libellés (`DEFAULT_OPTION_NAMES`).
- Exclus : envoi et lecture automatiques, « Duos uniquement », heure de fermeture.
- `assignDefaultOptions(barDefaults())` sert à `clearEvening` quand `by` vaut `'auto'` (le matin, et au démarrage sur une soirée close d'office) et au démarrage sans sauvegarde de soirée, avant `journal.start` : la soirée neuve note ces règles, sans ligne `settings.changed`, et le bandeau le dit (`autoClose.defaults`).
- L'envoi automatique y est rallumé, sauf titres de la soirée close encore dans KaraFun ou en route (suspendu avec `autoStopped`, même s'il était déjà coupé) et sauf raison d'`autoResumeBlocked()` (laissé coupé, raison dans la note du bar ; quand KaraFun refuse l'ajout, `permissionPause` le fait reprendre au retour des droits).
- Une écriture impossible (réglages Battle, Spotify) est notée et la remise à zéro va au bout.
- « Supprimer toutes les tables » garde les réglages du bar.

**Instants de la fin de soirée** (glossaire du plan du 8 novembre, « Comment lire ce plan »).

- `C`, le point de clôture (`closurePoint`), est aussi l'`at` que rend `eveningOver` et celui que reçoit `journal.close({ at })`, donc le `meta.endedAt` d'une soirée close d'office et le `closedAt` de sa ligne `evening.closed` ; c'est aussi l'heure `t` de la ligne `evening.closed` d'un morceau découpé, puis le `meta.split.cut` et le `meta.startedAt` du morceau qui continue.
- `at` a deux sens : ce point `C`, ou l'heure réelle de l'action, à l'horloge du serveur, comme le champ `at` de la ligne `evening.closed` d'un morceau découpé.
- Ne sont pas `C` : `karaoke.closedAt`, la fin du karaoké ; `karaoke.openedAt`, son ouverture ; `firstActivityAt`, la première activité du morceau en cours ; `M`, son matin de clôture (`closingMorning`).

### Kit Windows et essais

- `start-evening.js`, `launcher/`, `KaraFun Plus.exe` dans le kit, `DEMARRER.bat` et `ARRETER.bat` : démarrage et arrêt Windows.
- Sur un serveur Linux, l'image lance `node server.js --no-open` et l'arrêt passe par SIGTERM (`docker compose stop app`) ; ni `start-evening.js` ni `stop.js` n'y sont livrés.
- `test/` : tests unitaires, simulations de soirée, API avec faux KaraFun, tests du kit.
- Les mesures de la page du bar en vrai navigateur (`staff-qr-layout`, `staff-idle-layout`) demandent Playwright et Chromium (`test/playwright-browser.js`) ; sans eux elles sont ignorées, et la CI le signale par une annotation `::warning::` ; sous Linux, où elle les pose, un essai ignoré la fait échouer (`RIEN_IGNORER`) ; la raison est la même en local et dans la CI, « Playwright ou Chromium absent » (`loadPlaywright()` ne les distingue pas).
- Les fichiers qui lancent une copie hors démo à l'heure réelle (`night-restart-api`, `server-mode-startup`, `server-update-routes`, `evening-end-process`) appellent d'abord `apresHuitHeures()` (`test/server-mode-startup.test.js`) : si le prochain 8 h local tombe dans les 5 min, elle écrit « Attente de 08:01 : le prochain 8 h local tomberait pendant cet essai. » et attend 08:01 ; les trois premiers échouent s'ils durent plus de 5 min ensuite (`dureeApresHuitHeures`).
- `test/disque-memoire.js` tient `data/` et `journal/` en mémoire pour les bacs à sable `vm` (onze méthodes de `fs` ; toute autre lève « méthode non simulée »).
- `test/dossier-reparation.js` prépare le dossier d'essai des commandes du §18 de `DEPLOIEMENT-SERVEUR.md`, que lancent `test/documentation.test.js` et, sous Windows, `test/verify-portable-kit.ps1`.
- `RAPPORT-TEST.md` est le rapport local, avec les résultats les plus récents **en tête** ; des sections historiques plus anciennes peuvent décrire des limites déjà corrigées.

## Règles fonctionnelles à préserver

### Titres, téléphones et transfert

- Chaque chanteur peut préparer plusieurs chansons et en changer l'ordre tant qu'elles ne sont pas déjà dans KaraFun.
- Aux tables ordinaires, un téléphone gère une seule personne (« un prénom = un téléphone », demande du 18 décembre 2026) : au-delà, il demande l'accord du bar, qui choisit combien de personnes ce téléphone pourra gérer au plus, téléphone par téléphone (pas d'interrupteur général) ; il ne peut modifier que les personnes qu'il a inscrites ou récupérées.
- Un transfert par QR code ou lien (paramètre `reprise`, secret de 128 bits, 30 min, usage unique, envoyable par WhatsApp/SMS/e-mail) ou, en secours, par code court à 4 chiffres (10 min, 5 essais) transfère la gestion vers le nouveau téléphone et révoque l'ancien accès pour cette personne ; le premier moyen utilisé annule l'autre, et un départ annule les deux (`leavePerson` ; `restoreNight` oublie ceux d'une personne partie) : « Réactiver » ne les ranime pas.
- L'ouverture du lien n'affiche qu'une confirmation (« Récupérer … ») : un aperçu de lien ne consomme rien.
- Le bar obtient le même QR si le téléphone précédent est perdu ou déchargé.
- Quand un titre choisi est déjà prévu dans la file ou a été lancé dans KaraFun depuis moins de `repeatWarnMin` minutes (45 par défaut, 0 coupe ce volet), la page prévient sans bloquer, avant et après l'ajout ; la file du bar porte un repère de doublon (`song-repeats.js`, historique `playedSongs` sauvegardé avec la soirée).

### Un prénom par téléphone

- **Un prénom par téléphone** (demande du 18 décembre 2026 : des places de table réutilisées par d'autres après un départ faussaient la rotation).
- Le téléphone est reconnu par le cookie HttpOnly `karaoke_device` (24 octets aléatoires, un an, `Secure` sur le port public), gardé en SHA-256 dans `person.deviceHash` à l'inscription et à la reprise aux tables ordinaires (« En solo » garde `soloDeviceHashes`).
- `phonePeople(hash, req)` compte les personnes actives de ce téléphone, celles qu'il a menées dans un autre navigateur (« Continuer dans Safari »), plus son soliste nommé (`activeSoloDeviceOwner`), même passé à une table par le bar (`currentSoloDevice`), que la page du bar ne voit pas sans le cookie « En solo » : la demande note cette place (`soloId`) et `requestPeople` la compte pour le bar ; `phoneLimit` vaut 1 sauf accord du bar (`phoneLimits`, de 2 à `PHONE_LIMIT_MAX` = 20).
- Au-delà, `requirePhoneRoom` refuse `POST /api/table/person` et `POST /api/table/person/claim` (409, `PHONE_LIMIT`), avant le contrôle du code ou du lien : un refus ne brûle ni essai ni lien.
- La page (« Ajouter », « Rejoindre la table », reprise par lien ou par code) propose alors de demander au bar (`POST /api/table/phone/request`, `{ name }` ou `{ personId }` ; une demande par téléphone dans `phoneRequests`, type `add` ou `claim`, sauvegardée avant d'être annoncée, sinon 503 sans effet ; `{ room: true }` sans rien écrire s'il reste de la place) ou annule (`POST /api/table/phone/request/cancel`) ; ces deux routes ne portent ni personne ni jeton et ont leur propre contrôle (`test/server-table-routes.test.js`).
- La page du bar montre `staffState().phoneRequests` en alerte 📱 avec le nombre au plus (par défaut une personne de plus que le téléphone n'en gère), `POST /api/staff/phone/grant` (`{ id, limit }`, plus que ce qu'il gère, 20 au plus) ou `/refuse` (`{ id }`), noté au journal du bar et dans celui de la soirée (`phone.requested`, `phone.granted`, `phone.refused`) ; `people[].phoneMates` donne « 📱 avec … » dans « Repères ».
- La page du téléphone reçoit `state.phone` (`managed`, `limit`, `request`) : au plafond, « Ajouter » devient « Demander au bar », et la réponse s'applique une fois (`settlePhoneRequest` : ajout fait par la page, reprise à refaire, ou refus affiché), puis la demande s'efface.
- Sauvegarde : `phones` dans la soirée (`restorePhones` vérifie chaque entrée), `FULL_RESTORE_SINCE` v3.9.0 ; « Nouvelle soirée » efface tout.
- Interrupteur du bar (même jour, suite : demander l'accord gênait les clients) : `settings.onePersonPerPhone`, coupé par défaut (`phoneRule()`), validé (booléen) par `POST /api/staff/settings`, relu par `restoreNight`, noté par `journalSettingsState` et `journalRules`, remis par « Options par défaut » et par la nouvelle soirée automatique (20 décembre 2026) ; « Supprimer toutes les tables » le garde.
- Coupé, `phoneLimit` vaut `Infinity` (ni `PHONE_LIMIT` ni demande : `{ room: true }`), `phoneView` rend `null` et `staffState().phoneRequests` est vide ; le couper efface les demandes en attente (noté au journal du bar), les accords (`phoneLimits`) restent.
- Dans les deux cas, `staffState().phoneShares` (ids des personnes présentes d'un même téléphone, groupes de deux ou plus, tirés des mêmes groupes que `phoneMates`) donne la liste « 📱 Plusieurs personnes sur un même téléphone » de « Repères », et `phoneMates` le badge `phone-shared` de la file et « 📱 avec … » sur la carte de la scène.
- Limite connue : un autre navigateur ou un onglet privé est un autre téléphone, et une place « En solo » (`soloDeviceHashes`) n'entre pas dans ces groupes ; l'effectif de la table et « Je suis là » restent les garde-fous.
- Tests : `test/phone-ownership-api.test.js`, `test/server-table-routes.test.js`, `test/night-state.test.js`, `test/client-ui-coverage.test.js` et `test/staff-ui-coverage.test.js`.

### Personnes seules et événement privé

**Accès « En solo » (retours du 4 octobre, v0.5.0).** Règle à préserver : **hors événement privé, une personne n'a jamais deux places dans la rotation.**

#### QR individuel

- Le QR individuel compte dès son ouverture : `POST /api/table/solo/open` (jamais en GET, un aperçu de lien ne crée personne) crée la personne sous un prénom provisoire `Solo <n>` avec `nameRequired`, consomme l'invitation et garde `soloKeyHash`.
- Le délai de 30 minutes ne court que jusqu'à l'ouverture.
- Tant que `nameRequired`, la page affiche une fenêtre de prénom qui ne se ferme pas ; le serveur refuse titre, duo et Battle (« Indique d'abord ton prénom. »), la personne n'est ni dans l'électorat Battle ni proposée en partenaire de duo, et `person.joined` n'est journalisé qu'au premier vrai prénom.
- Le QR individuel reste ensuite la clé personnelle de la soirée : rouvert dans un autre navigateur, il propose « Récupérer mes chansons » (`POST /api/table/person/claim {key}`, l'ancien téléphone perd l'accès), jamais une deuxième place ; l'adresse garde `?invitation=`.
- Marquer une personne partie révoque sa clé pour de bon (`scheduler.leave` pose `soloKeyRevoked`, sauvegardé ; à la reprise d'une sauvegarde plus ancienne, une personne partie qui a une clé compte comme révoquée) : partie, la clé répond `PERSON_LEFT`, à son ouverture comme à la reprise par la clé (`claimPersonDurably`, seul appelant de `claimPerson`, regarde `keyHolder` avant `keyTarget`, comme `openSoloInvitation`) ; réactivée, `SOLO_KEY_REVOKED` (403, « Ce QR personnel n’est plus valable. Demande au bar un QR de reprise. ») aux deux, le bar donne un QR de reprise (la réponse de « Réactiver » le rappelle).
- Sur ces deux refus de la reprise par la clé, la page remplace « C'est bien toi ? » par le refus (`claimWithKey` : `entry.status` `failed` avec son `code`), sans « Réessayer » pour une clé morte (`renderSongAccess`, aussi quand l'ouverture du QR est refusée) ; un refus passager (réseau, serveur) garde l'offre.
- Sur un téléphone qui garde une place sans prénom, la fenêtre de prénom recouvre ce refus : `showEntryRefusal` l'y affiche (reprise par la clé ou ouverture du QR), jusqu'à la première saisie.
- La clé ne sert pas non plus à la soirée suivante.
- Seule la première ouverture d'une invitation appelle `sched.join`.

#### Événement privé

- **Exception, l'événement privé** (`private-event.js`, `POST /api/staff/private-event`, QR `/qr-evenement.svg`, lien `?evenement=`, `POST /api/table/enter`) : chaque nouveau navigateur crée un chanteur, le même navigateur retrouve le sien ; décision du gérant (D1), pas de reprise par prénom.
- Dans un navigateur intégré (Instagram, Snapchat…), la page d'une personne venue par ce QR (`viaEvent`, transmis dans `tablePeople`) conseille de rescanner le QR de l'événement depuis la même application, pas d'ouvrir Safari ou Chrome (son adresse perd `?evenement=`).
- `POST /api/table/enter` reprend d'abord la personne nommée et présente dont ce navigateur est le téléphone actuel, même QR renouvelé ou mode coupé.
  - Seule la création d'une place (et la reprise d'une place sans prénom) exige le secret actif, et seulement sur « En solo » (`Comptoir`, le groupe du QR de l'événement : un autre groupe individuel répond `PRIVATE_EVENT`).
  - La page envoie donc sa demande dès que l'adresse porte `?evenement=` et qu'elle ne gère personne de présent (`managedPeople()` : une personne marquée partie de ce navigateur ne retient pas la demande, le serveur répond `PERSON_LEFT`, affiché par la page), et un refus `PRIVATE_EVENT` affiche « QR plus actif » sans « Réessayer ».
- Un téléphone qui ne gère que des personnes marquées parties affiche « Tu es noté parti. Si tu es là, demande un nouveau QR au bar. » au lieu de « demande au bar un QR individuel ».
- « Parti » du bar (`POST /api/staff/person/leave`) sur une place `viaEvent` `disposablePlaceholder` la supprime sans trace (`dropPlaceholder`, comme `POST /api/leave`) ; son navigateur rescanne le QR de l'événement et reçoit une nouvelle place ; la réponse porte un `message` (toast du bar au lieu de « marqué parti »), et « Repères » demande « Retirer la place « Solo N » ? » (`viaEvent`, `nameRequired`, sans titre) en envoyant `expectPlaceholder` : si la place a reçu un prénom entre-temps, le serveur refuse sans rien changer (400 « Cette place vient de recevoir un prénom : vérifie avant de la marquer partie. »).
- Une place sans prénom d'un QR individuel et une personne nommée restent marquées parties.
- Les comptes de présents (relevé `queue.sample.present` du journal, `activeCount` de la tuile du bar et de la page) excluent les places `nameRequired` (`countsAsPresent`) ; côté bar, les « sans nouvelles » de la tuile « En solo » et le nombre de la liste « Solistes » aussi.
- La page garde dans `sessionStorage` (`kfEventPlace:`) la place sans prénom ouverte par le QR de l'événement, pour dire « Ta place sans prénom a été retirée. Rescanne le QR de l’événement… » si « Renouveler » ou « Parti » du bar la retire (la page ne distingue pas les deux ; l'ancien QR rescanné répond « QR plus actif ») ; `refresh()` l'oublie dès qu'elle a un prénom ou que le téléphone gère quelqu'un d'autre (toute reprise : code, lien, clé personnelle, QR individuel neuf).
- Couper puis rallumer garde le secret, « Renouveler » le change, « Supprimer toutes les tables » l'efface.

#### Un navigateur, une place

- **Un navigateur ne tient jamais deux places solo actives** : une place marquée partie (un doublon) ne bloque pas la reprise d'un profil existant (QR de reprise, QR personnel, code ; `activeSoloDeviceOwner`), et ce navigateur la quitte (`releaseSoloDevice`) : réactivée, elle revient sans téléphone.
- Une place encore sans prénom ni titre de ce navigateur (`disposablePlaceholder`, souvent le QR de l'événement rescanné depuis une autre application) ne bloque pas non plus : la reprise la retire de la soirée (aucune trace au journal ni dans « Solistes », remise en place si la sauvegarde échoue), et la page montre l'offre de reprise (lien `reprise` ou clé personnelle d'une autre personne) avant la fenêtre de prénom.
- Créer une nouvelle place (QR individuel, `/api/join`, `/api/table/person`) reste refusé à un navigateur qui a une place : `SOLO_DEVICE_USED`, ou `PERSON_LEFT` quand cette place est marquée partie et que ce navigateur en est le téléphone actuel (`refuseSoloDeviceOwner`).
- Exception : une place du QR de l'événement encore sans prénom ni titre dont ce navigateur est le téléphone actuel (`ownEventPlaceholder` : `ownDisposablePlaceholder`, `viaEvent`, sans `soloKeyHash`) ; un QR individuel neuf la retire (sans trace, remise en place si la sauvegarde échoue) et s'ouvre.
- Une place sans prénom ouverte par un autre QR individuel n'est jamais retirée (elle porterait la clé de quelqu'un d'autre) : un QR neuf ou la reprise d'une autre place sans prénom sont refusés (`SOLO_DEVICE_USED`, le premier QR reste valable) ; la reprise d'un profil nommé (code, lien, clé : son propriétaire revenu, RT1) passe, et ce navigateur quitte la place (`releaseSoloDevice`), qui reste à son papier.
- Retirer une place provisoire exige d'en être le téléphone actuel (`currentSoloDevice`).
- Toute reprise d'une place encore sans prénom (`claimPerson`, `nameRequired`) efface ses anciens navigateurs (`soloDeviceHashes`) avant d'attacher le nouveau : l'ancien navigateur est libre tout de suite, un QR neuf lui donne sa propre place.
- Une clé personnelle d'une personne marquée partie répond `PERSON_LEFT` dans tout navigateur (`keyHolder`).
- Reprise par code et place provisoire : `publicState` garde `recoveryPeople` pour une place `disposablePlaceholder`, et les deux lectures de `/api/state` ne le réduisent à la personne elle-même que si ce navigateur n'est pas le téléphone actuel de cette place (`ownDisposablePlaceholder`) ; la page calcule la liste d'après ses personnes nommées (`holdsNamedPlace`) et la fenêtre de prénom offre « Déjà inscrit ? J’ai un code » (`nameGateClaim` : choix du prénom puis code, `claimByCode`), la réussite retirant la place provisoire.
- Un `NAME_TAKEN` d'un soliste porte `recoverable` (`nameRecoverable` : même règle que la liste de reprise, place provisoire de ce téléphone actuel, rival du même groupe, pas parti) ; la fenêtre de prénom ne renvoie vers « Déjà inscrit ? J’ai un code » que si `recoverable`, sinon l'initiale et « demande au bar ».
- En reprise par code, le titre `nameGateTitle` de la fenêtre devient « Récupérer mes chansons » (un seul titre), rendu par « Retour ».
- `POST /api/photo` exige un prénom (`requireNamed`, 400 Ko au plus).
- `soloDeviceHashes` garde au plus les 8 derniers téléphones, l'actuel en dernier, et le téléphone actuel qui redemande une reprise garde son cookie (`bindSoloDevice`).

#### Dernière activité et page d'une table

- Dernière activité des solos : `lastSeen` ne bouge pas pour une page cachée (en-tête `x-page-visible: 0` ; la page envoie `1` visible, et une page en cache d’avant la mise à jour, sans en-tête, compte), `lastActionAt` à chaque action personnelle ; le bar reçoit `lastActiveAt` et l'affiche pour les solos seulement (seuils 20 et 45 min ; minutes écoulées au début de la minute de `now`, tous les libellés changent ensemble, et « Solistes » range les « Actif à l'instant » par prénom).
- Tables : la page d'un téléphone ne montre que ses personnes, « Voir toute la table (N) » ouvre la liste complète avec la reprise par code, et `GET /api/table/invite` donne le QR de la table au téléphone (carte « Fais scanner ta table », ouverte après la première inscription de chaque téléphone, puis bouton « Faire scanner ma table »).

### Duos

- La rotation place les chansons déjà chargées dans KaraFun avant les passages encore calculés.
- Le **participant invité à un duo garde son propre titre et son tour**, mais sa présence sur scène compte dans l'équité et espace son retour.
- Le chanteur qui lance le duo consomme le passage de sa chanson.
- Un duo au sein de la même table est direct ; un duo entre tables ou avec une personne « En solo » demande l'accord de l'invité.
- Une invitation sans réponse ne retient jamais le titre (décision du 3 octobre, « Solo tout de suite ») : il garde sa place comme un solo (présence et « Pas prêt » pour l'auteur seul), part en solo à son tour et l'invitation expire à l'accusé de KaraFun (`Scheduler#_expireInvite`, avis `inviteExpired` / `inviteUnanswered`, événement `duo.inviteExpired`) ; l'accepter pendant l'envoi est refusé.
- Décision du 6 décembre 2026, qui précise celle du 3 octobre : le titre ne retient toujours pas la scène, mais quand il est le prochain passage annoncé et qu'un titre joue, son envoi à KaraFun attend la réponse (invitation, demandes de duo, duo ouvert sans partenaire : `Scheduler#duoAwaitsAnswer`, `duoAnswerHold` de `server.js`), au plus tard 30 s avant la fin du titre en cours ; scène libre, aucune retenue ; ni l'ordre ni les tours ne changent, et `test/rejeu-soiree.js` rejoue cette retenue.
  - *30 s avant la fin du titre en cours* : `stageFreeInfo` : la fin de scène et si elle est estimée, moins l'écart entre deux titres, `songGapSec`, puis `DUO_HOLD_MARGIN_MS`.
  - Une fin estimée, durée inconnue de KaraFun, est bornée à `curSince` + `avgSlotSec` + écart, pour que la retenue ne glisse pas avec l'estimation.

#### Duo ouvert

- **Duo ouvert** (« Qui veut chanter en duo avec moi ? », spec du 26 octobre 2026) : `song.duet = { state: 'open', openedAt, excludedIds? }`, sans partenaire ; il passe comme un solo et part en solo à l'accusé de KaraFun (`_expireOpenDuet`, avis `openUnanswered`, événement `duo.openExpired`), sauf en « Duos uniquement » (`settings.duoOnly`, lu par l'ordonnanceur via `sched.duoOnlyRule`) où il ne part pas et garde sa place jusqu'à ce que son auteur choisisse un partenaire.
  - *sans partenaire* : son auteur ne donne plus de niveau depuis les retours d'essai du 7 décembre 2026 : ce sont les candidats qui le donnent, et un niveau envoyé par une page en cache est ignoré.
  - `excludedIds` : qui a refusé, s'est retiré ou a été remplacé, voir `_reopenCall`, et tout candidat que l'auteur refuse (`answerDuetJoin` : sinon il repostulait aussitôt, faisait revenir la fenêtre remise à plus tard et pouvait être pris d'office ; une candidature que son candidat retire se renvoie ; une demande « Duo ? » refusée avant l'appel, ou une nouvelle place de la même personne, n'est pas écartée : limites notées dans `TODOS.md`).
  - `Scheduler#openDuet`, depuis un titre du catalogue ou un titre de la liste pas encore envoyé, `POST /api/table/duet/open`.
  - Plusieurs par personne, un par titre, depuis le 6 décembre 2026.
  - Refusé tant que `nameRequired`, sur un titre déjà en duo ou en cours d'envoi.
  - Les demandes de duo déjà faites sur le titre deviennent ses candidatures.
  - *en « Duos uniquement », où il ne part pas* : `_openHeld` : sauté par `_pick`, donc par la prévision, annonce libérée par `select()`, qui note au journal du bar une « Priorité » en attente pour cette raison : le geste reste noté et annulable, sa ligne en tête de l'ordre fixé, et `staffMove` garde à sa place parmi les lignes fixées une ligne placée que la file affichée ne montre pas.
  - Jamais compté absent par « Je suis là » obligatoire dans `_commit`, comme un « Pas prêt ».
- Depuis le 6 décembre 2026, les volontaires postulent : une candidature est une demande de duo, de n'importe quelle table, celle de l'auteur comprise (jamais de duo direct sur un appel), retirée par `cancelDuetJoin` ; `duo.joinRequested`, `duo.joinCancelled`, `duo.joinExpired` et `duo.joinAnswered` portent alors `open: true`.
  - *une candidature est une demande de duo* : `requestDuetJoin`, rangée de `song.duoRequests` avec `level` : à quel point le candidat connaît la chanson, 1 « Un peu », 2 « Moyen », 3 « Beaucoup », `duetLevel` de `lib/scheduler/common.js`, montré en étoiles ★☆☆ à ★★★.
  - Refusée à une personne d'`excludedIds`, `POST /api/table/duet/join`, cinq au plus, `DUET_JOIN_MAX`.
- L'auteur choisit (`answerDuetJoin`, `POST /api/table/duet/join/answer`) : le duo accepté garde `call: { partnerLevel?, excludedIds? }`, avec les gestes de `answerDuet` réunis dans `_becomePartner` (annonce hors priorité du bar libérée, `_duetOnAnnounced` ; « Pas prêt » en cours qui l'attend ; une annonce de la file dont l'invitée a son propre « Pas prêt » est libérée par `select()`) ; les autres candidats ne reçoivent rien (retours d'essai du 7 décembre 2026 : seul le choisi est prévenu ; une demande « Duo ? » acceptée prévient toujours les autres demandeurs).
- Sans choix à l'envoi réel (`select({ sending: true })`, appelé par `sync()` et par le rejeu, jamais par `reserveNext()` ni la prévision), le candidat au niveau le plus haut, à égalité le premier arrivé, présent et prêt (`_mayStepIn` : ni parti, ni en « Pas prêt », `_unready`, ni « peut-être parti », ni titre passé faute de « Je suis là »), devient l'invité (`_settleOpenCall`, `duo.joinAnswered` avec `auto`, avis `openAutoChosen` à l'auteur) s'il convient : en général si la file prendrait ce duo d'elle-même, comme un choix de l'auteur pendant la retenue (`_naturalDuo` : `_pick` sans annonce, présence comptée comme pour l'annonce, plan adopté du solo gardé).
  - Sur un passage que le bar garde à sa place (`_barKeeps` : priorité ou titre revenu de KaraFun annoncés, ligne placée par le bar, annoncée ou non), s'il peut chanter tout de suite (`_canJoinNow` : plafond du tour, `_roundCap`, et au moins `max(2, _spacing())` passages depuis sa dernière montée), et sur une autre ligne de l'ordre fixé, s'il ne l'en délogerait pas (`_guestEarly`, la règle de `_guestJoined`).
  - Quand la file ne prendrait pas d'elle-même le solo de l'auteur (`_soloLeads` : plan de l'annonce perdu ou changé depuis, arrivée depuis, report), `_canJoinNow` et `_guestEarly`.
  - Hors de l'essai, jamais un candidat que retient le « Pas prêt » d'un autre passage (`_heldFor` avec les reports de `select`), sauf sur un passage annoncé que le bar garde, comme dans `_pick`.
  - L'annonce du passage reste (`_becomePartner` avec `keepAnnounced`) et `select()` se rappelle avec `settledFor`, qui réserve la ligne de l'auteur pour ce seul appel : un autre appel annoncé n'est pas rempli d'office dans la même passe.
- Sans candidat qui convienne, le titre part en solo : `_closeJoinRequests(…, 'sent')` prévient chaque candidat (`joinExpired` avec `open: true`) et `_expireOpenDuet` reçoit leur nombre (`applicants` de l'avis `openUnanswered`).
- En « Duos uniquement », jamais d'office.

#### Un duo qui perd son invité

- Un duo qui perd son invité avant l'envoi se rouvre, avec une nouvelle heure et `excludedIds` cumulés (l'ancien partenaire, sauf parti) : toujours un duo né d'un appel (`call`).
  - Un duo sans appel (invitation, demande « Duo ? », ancien journal ; `fromInvite` au journal, compté comme un appel par `evening-stats.js`) seulement par « Changer de partenaire » ou en « Duos uniquement » (refus, retrait, départ : retours d'essai du 7 décembre 2026, pour que l'auteur ne chante pas seul), et seulement sur un titre que l'appel peut annoncer à toute la salle (`_mayAnnounce`, règle `openCallRule` branchée par le serveur : `catalogText`).
  - Jamais sur un titre en cours d'envoi à KaraFun.
  - `guestDuos` de `publicState` porte `reopens` quand le retrait de l'invité rouvrirait l'appel, pour le texte de sa confirmation.
  - *le duo se rouvre* : `_reopenCall`, règle `_mayReopen`, `duo.openReopened` avec `by` : `left` pour « Je ne chante plus ce duo », `departed` pour un départ, `declined` pour une invitation refusée, `owner` pour « Changer de partenaire », `reopenCall`, `POST /api/table/duet/open/reopen`, sur un duo accepté ou une invitation en attente.
  - *jamais sur un titre en cours d'envoi à KaraFun* : `_inFlight`, règle `sendingRule` branchée par le serveur : un refus, un retrait ou un départ pendant l'envoi laisse le titre partir tel quel, et `reopenCall` y est refusé.
  - Un envoi sans accusé que le bar doit vérifier, `recoveredPending`, compte aussi : si KaraFun ne l'avait pas reçu, le titre revient en solo, limite notée dans `TODOS.md`.
- « Chanter seul » reste `cancelDuet`, l'annulation d'une invitation en attente par son auteur reste un solo, une invitation sans réponse à l'envoi expire en solo, même en « Duos uniquement », et un duo déjà dans KaraFun ne change pas (`leaveSentDuet`).
- Les anciens journaux (premier volontaire pris d'office, `acceptOpenDuet`, `duo.openAccepted`) se rejouent tels quels.
- `POST /api/table/duet/open/accept` d'une page en cache devient une candidature sans niveau (`applied: true` ; second appui : `ok` sans rien refaire, `_joinedOpenDuet` compris ; duo déjà formé : « Quelqu’un a déjà rejoint ce duo. » ; titre parti ou retiré : « Cette demande de duo n’est plus ouverte. ») ; pendant l'envoi, `assertNotSending` refuse candidature, choix et réouverture.
- Fermé par son auteur (`closeOpenDuet`, `POST /api/table/duet/open/close` ou « Annuler duo », refusé en « Duos uniquement » comme un duo accepté, `assertDuoKept`), par le retrait du titre ou le départ de l'auteur (`duo.openClosed`, raison `self`, `removed` ou `left`) ; au départ de l'auteur, ses candidatures se closent d'abord comme des candidatures (`joinExpired` avec `open: true`, raison `removed`), et un invité qui part avec l'auteur (table partie) ne rouvre pas l'appel (`_removeDuetsForPerson`).
- Les empreintes de la file (`_duetKey`) le comptent comme un solo hors « Duos uniquement » : ouvrir un titre déjà dans la liste ou fermer la demande ne défait pas l'ordre du bar (un titre ouvert depuis le catalogue est un ajout à la fin de la liste : comme tout ajout, `chooseSong` laisse les lignes placées par le bar à leur place).

#### Ce que montrent les pages

- `publicState` envoie `openDuets` seulement à un téléphone qui gère au moins une personne présente et nommée.
  - `publicState` envoie `openDuets` : tous, du plus récent au plus ancien, sans celui en cours d'envoi : c'est le seul moyen de les rejoindre, et un duo retenu en « Duos uniquement » n'est pas dans la file.
  - `volunteerIds` : personnes présentes et nommées gérées par ce téléphone, jamais l'auteur.
  - `artist`, montré après le titre, et `note`, le mot facultatif de l'auteur pour la salle, 20 décembre 2026 : 80 signes au plus, `shortText`, texte brut toujours échappé, saisi dans la fiche « Chercher un duo », gardé quand l'appel se rouvre, lu aussi par le bar dans `staffState().openDuets`, jamais écrit au journal de la soirée, où `duo.openRequested` porte seulement `note: true`.
- La page en fait des bandeaux non bloquants en haut, et la ligne de la file porte « duo ouvert ».
  - *des bandeaux non bloquants en haut* : `infoBar`, `renderInfos` : repliés, deux messages au plus, ceux du téléphone qui pressent d'abord, puis ses messages du serveur (avis `inbox`), puis une seule carte pour tous les duos ouverts.
    - *une seule carte pour tous les duos ouverts* : un appel : son texte, ses candidats et « Postuler ».
    - Plusieurs : une ligne courte par appel, prénom, titre, candidats et « Postuler », dans une liste bornée qui défile, cibles de 44 px, `test/client-open-duo-layout.test.js`.
    - « × » la masque pour les appels présents, `memory.dismissed` avec la clé `opens:` suivie de leurs clés : un appel qui part ne la ramène pas, un nouvel appel si.
  - « Postuler » ouvre la fiche du niveau (`askLevel` : ★☆☆ « Un peu », ★★☆ « Moyen », ★★★ « Beaucoup » ; ailleurs, `starsMarkup` : étoiles lues « connaît : … »), après le choix de la personne quand le téléphone en gère plusieurs ou que la seule est déjà invitée d'un duo, avec l'avertissement du plafond de passages lu avant le choix.
  - « Me retirer » (« Retirer Bob » quand le téléphone gère plusieurs personnes) retire la candidature.
  - L'auteur reçoit la fenêtre des candidatures, et le « ⋯ » d'un duo accepté ou d'une invitation en attente dans « Ma table » propose « Changer de partenaire », celui d'un duo né d'un appel aussi « Chanter seul ».
    - *l'auteur reçoit la fenêtre des candidatures* : `pick` : candidats rangés par niveau puis arrivée, « Choisir », « Plus tard ».
    - Remise à plus tard pour `PICK_SNOOZE_MS` (dix minutes en « Duos uniquement », `PICK_SNOOZE_DUO_ONLY_MS` : personne n'y est choisi d'office), elle revient quand sa clé change : un nouveau candidat, le titre devenu le prochain envoyé, `:next`, acquis jusqu'au candidat suivant, ou « Duos uniquement » allumé par le bar, `:duo`.
    - Coupé, aucune fenêtre remise à plus tard ne revient (un « Plus tard » ordinaire tient sous sa clé, un « Plus tard (10 min) » jusqu'à son terme, `snoozedUntil`).
    - Le bar qui allume ou coupe ce mode redessine une fenêtre ouverte avec le « Plus tard » de la règle du moment, sans la faire sonner de nouveau (annonce, vibration et notification suivent la clé sans `:duo`, `ring`).
    - Une seule notification par appel dans le volet : son étiquette est celle de l'appel (`tag`, `pick:<auteur>:<titre>`), et un retour, un nouveau candidat ou `:next` la remplacent en alertant (`renotify`).
      - `renotify` vaut pour toute notification du téléphone : une demande qui revient sous l'étiquette de la précédente (invitation, « Duo ? » ou vote Battle remis à plus tard, « Je suis là » redemandé après un manque ou au tour suivant, demande renvoyée) alerte de nouveau.
      - Une demande « Je suis là » qui suit un manque s'annonce toujours, même si le téléphone n'a pas vu la précédente s'effacer : `presenceAsk` (le titre et ses manques) entre dans la clé d'annonce, et l'étiquette reste `presence:<id>`, pour que la nouvelle remplace l'ancienne.
    - Un refus ne la fait pas revenir.
    - Le candidat le plus récent vu et `:next` sont gardés avec l'onglet dès qu'ils changent, `memory.picks`, pour qu'un rechargement ne la fasse pas revenir.
    - *« Changer de partenaire »* : confirmation par `askConfirm`, qui nomme l'ancien partenaire et, pour un duo né d'un appel, les personnes déjà écartées, `duet.excludedNames`, prénom et table par `passageLabel`, et alors le partenaire de même, `duet.partnerLabel` : `fmtTableSong` ne les ajoute qu'aux titres d'une personne que le téléphone gère, dans `tablePeople`, jamais à la file publique ni aux autres téléphones de la table.
    - « Refuser » un candidat demande aussi confirmation, puisque le refus l'écarte de l'appel, en le nommant avec sa table (les boutons « Choisir » et « Refuser » sont nommés de même, avec le titre, pour les lecteurs d'écran), le focus sur « Annuler », et la confirmation se ferme si la candidature disparaît, sans mot si la gestion de l'auteur est passée sur un autre téléphone, son mot à la suite du message d'un autre transfert annoncé au même relevé (`transferNotice`), `askConfirm` avec `cancelFirst`, `valid` et `gone`, lu à la fermeture.
    - À la fermeture d'une fenêtre, le focus revient au même bouton de la fiche sans faire défiler la page, sinon à sa première action, jamais au bouton d'une autre demande, qui partirait d'un appui : `focusMark` et `findMark` reconnaissent une demande à son demandeur et à son titre, `requestOf`.
  - Vibration courte et son à l'arrivée, notification si la page est cachée, sauf sur un téléphone qui gère aussi l'auteur et au plus une fois toutes les cinq minutes par auteur (`CALL_QUIET_MS`, `public/alerts.js`), pour qu'un titre retiré puis reproposé ne fasse pas sonner toute la salle.
- « Chercher un duo » (dans le « ⋯ » du titre) demande toujours confirmation avant `POST /api/table/duet/open` (`openCallSheet`, « Lancer l'appel », sans niveau : la demande fait vibrer et sonner les téléphones de toute la salle).
- Hors « Duos uniquement », le texte dit que toute la salle sera prévenue, que chacun peut postuler et que l'auteur choisit ; sans choix avant son tour, la personne qui connaît le mieux la chanson est prise, et sans candidat le titre part en solo ; en « Duos uniquement », que ce téléphone ne pourra plus le repasser en solo, seulement le retirer (un invité qui s'en retire, ou un invité marqué parti, rouvre l'appel) ; sans aucun partenaire possible, le choix du partenaire propose quand même « Qui veut chanter en duo avec moi ? ».
- Le bar voit « Duo ouvert » sur la ligne et dans « Demandes de duo en attente » (`staffState().openDuets`, sans le titre en cours d'envoi ; `held` en « Duos uniquement », et alors `waiting` : les titres suivants de son auteur, qui attendent derrière lui hors de la file affichée, duos compris, `{ entryId, title, artist, duo, partnerName }`) ; `staffState().joinRequests` porte `open` et `level` sur une candidature, que la page du bar écrit « Bruno ★★★ postule pour chanter … ».
- Sur une ligne retenue, « Retirer » enlève le duo ouvert ou l'un de ces titres (`removeEntryButton` et `bindRemoveEntry` de `public/staff.html`, même question que le « Retirer » d'un titre suivant de la file, puis `POST /api/staff/remove-many`) ; retirer le duo ouvert remet le titre suivant dans la file, où « Priorité » et les déplacements s'appliquent (`test/server-staff-routes.test.js`, `test/staff-ui-coverage.test.js`).
- Aucune route du bar ne ferme la demande ni ne déplace un titre qui attend derrière elle.

#### Sauvegarde, statistiques et duo improvisé

- Sauvegardé avec le titre et ses candidatures (`night-state.js`, `cleanOpenDuet` répare l'heure, oublie le niveau d'auteur d'avant les retours d'essai (jamais publié), nettoie `excludedIds` et réduit `call` à `partnerLevel` et `excludedIds` ; `FULL_RESTORE_SINCE` v3.8.0) ; une version d'avant le lit comme un duo au partenaire inconnu et l'efface sans erreur (`_refreshDuetViews`).
- `evening-stats.js` compte `openRequests`, `openAccepted` (choix de l'auteur ou d'office), `openExpired`, `openClosed`, `openApplications`, `openAuto` et `openReopened`, à part des demandes « Duo ? » (une demande « Duo ? » encore en attente sur un titre qui devient un appel passe aux candidatures, `pendingJoins`), et le volontaire attend son duo depuis qu'il est choisi, comme l'invité d'un duo accepté ; `test/rejeu-soiree.js` rejoue ces gestes et « Duos uniquement » ; en rejeu libre, un choix d'office réel n'est pas appliqué : l'envoi rejoué fait le sien, remis au journal rejoué pour les attentes (`ctx.own`).
  - *en « Duos uniquement »* : un refus, un retrait ou un départ n'y rouvre l'appel que sur un titre que la soirée a rouvert, `duo.openReopened` : `openCallRule` du rejeu.
  - « Duos uniquement » imposé par `--option`, sur n'importe quel titre là où la soirée ne l'avait pas, le journal ne disant rien de ceux que la règle aurait rouverts, et seulement sur ceux du journal là où elle l'avait, dès le début ou allumé en cours de soirée, `recordedDuoOnly`.
- Tests : `test/duo-open.test.js` (dont la reprise par le serveur).
- Le bar peut noter après coup un duo improvisé avec n'importe quelle personne de la salle, sur le titre sur scène ou un passage fini des derniers passages : `POST /api/staff/duo-mark` refuse un `queueId` dont le titre n'a pas commencé et n'est pas sur scène (noté sur un titre chargé puis sauté, le duo laissait le dernier passage de l'invitée au-dessus du compteur).
  - L'invité est compté au tour du passage noté (`Scheduler#_passageTurn` : reçu du titre, ou `turn` relevé par `recordStage` pour un passage fini), jamais au dernier passage du chanteur, dont le titre suivant déjà chargé puis passé dans KaraFun fait redescendre `appearanceSerial` (la reprise ramène au compteur un `lastAppearanceTurn` au-dessus, avec un avertissement).
- Les personnes de la même table doivent être proposées d'abord dans la sélection.

### File d'attente

En service par défaut depuis la v4.0.0 (`opts.waitLine`, `lib/scheduler/line.js`, `test/wait-line.test.js`).

- Soirée du 18 décembre 2026 (40 inscrits, 120 titres) : dans les modes par tours, un premier passage passait toujours d'abord, sans limite, et une attente repartait de zéro quand la liste de titres avait été vide ; des habitués ont attendu plus de 100 minutes pendant que d'autres chantaient deux ou trois fois, et personne ne pouvait expliquer l'ordre.
- Décision du gérant du 19 décembre : juger la rotation sur l'attente entre la demande d'un titre et son passage, pas sur le nombre de passages, et rendre le nouveau mode actif d'office, désactivable.
- Règle : chacun a une place, qui est une heure, `max(fin de son dernier titre à lui, heure de sa demande − avance)`, et la plus ancienne chante ; l'avance (`opts.lineHeadStartMin`, 45 min, 0 à 120) fait passer une première chanson, ou un retour après une longue pause, comme après 45 minutes d'attente, pas plus.
- On attend depuis qu'on a quitté la scène, avec ou sans titre en liste.
- `_pick` sert toujours d'abord le prochain annoncé et l'ordre fixé par le bar ; tant qu'un geste du bar est en vigueur, les autres lignes gardent l'ordre affiché au moment du geste, à l'espacement près (plan « manuel » : sans lui, la règle des tables rejouée derrière la ligne déplacée échangeait deux lignes que le bar n'avait pas touchées).
- `_lineChoose` : espacement (les passages les plus reposés d'abord, jusqu'à trois chansons), places, puis « table arrivée d'un coup » (un passage d'une autre table passe avant celui de la table qui vient de chanter s'il tient dans l'avance de chaque demande qu'il double : seule l'avance est rendue), puis l'alternance des tables (`opts.lineTableTurn`, case « Alterner les tables », en service par défaut à la demande du gérant du 20 décembre 2026) : dans le même cas, ce passage double aussi quelqu'un qui attend depuis qu'il a quitté la scène, si son attente a commencé au plus une chanson après (`LINE_TABLE_TURN_SONGS`, compté en passages et non en minutes pour que la prévision ne bouge pas entre deux lectures) et si l'échange sépare vraiment deux passages d'une même table.
- `opts.lineFirstFirst` (case « Premiers passages d’abord », coupée par défaut, demandée le même jour pour pouvoir y revenir) range avant tous les autres les passages dont aucun chanteur n'est encore monté sur scène.
- Bonus et malus : 10 minutes d'avance ou de retard par niveau (`LINE_BONUS_MIN`), ceux de la personne et de sa table ajoutés, bornés à ±3.
- Le repère de la place (`placeTurn`, tour du dernier titre de la personne) est posé par `_commit`, rendu par `rollbackUnplayed`, échangé par `giveSpot` (dans ce mode, on ne cède que la place d'un titre en attente, jamais à quelqu'un qui passerait déjà devant avec sa propre place, `_lineOwnPlace` : son titre, une place déjà reçue, sinon une demande faite maintenant) et sauvegardé.
- Mesures de l'alternance (rejeux sans gestes du bar) : sans ses deux bornes, 13 et 6 doublements de plus par quelqu'un qui avait déjà chanté (15 octobre, 18 décembre) ; avec elles, 23 → 17 passages de suite d'une même table le 18 décembre et 10 → 6 le 19, pour un doublement de plus chaque soir, et rien le 15 octobre (une table de huit sur seize chanteurs). Mesuré de nouveau le 27 décembre 2026 avec un écart illimité au lieu d'une chanson (`LINE_TABLE_TURN_SONGS`) : 12 → 10 passages de suite le 15 octobre, mais trois personnes y voient leur plus longue attente s'allonger de 6 à 10 minutes ; soirées inventées de 8 tables, 10 → 4 sur 54 titres, attente moyenne égale, équilibre 0,9255 → 0,9205. Le propriétaire a choisi de garder une chanson d'écart.
- « Premiers passages d’abord » cochée, le 18 décembre : 11 personnes au lieu de 6 restent une heure sans monter sur scène.
- Limites connues, notées dans `TODOS.md` : pas de plafond de passages par tour pour l'invité de plusieurs duos (seul l'espacement le retient), les personnes d'une table qui domine la soirée se suivent encore, et la prévision lointaine d'une file avec bonus ou malus est une estimation.

- Au plus deux passages sur scène par personne et par tour (`roundAppearanceCap`, compteur `roundApps`) quand un partenaire d'un duo ouvert est choisi ou noté.
- Les chanteurs du groupe « En solo » comptent comme des tables distinctes ; ce groupe n'a pas de nombre de places.
- Nom d'un passage (lot K, `Scheduler#passageLabel`) : prénoms joints par « & », puis les tables non individuelles (« Léa », « Léa & Max · Table 4 ») ; l'affichage est recalculé à partir des personnes, `sel.label` ne sert qu'à reconnaître le titre dans KaraFun.
- Bonus et malus (-3 à +3, par table ou par personne) : réservés au bar, jamais exposés aux clients ni au journal public.

Les modes par tours (« Chacun son tour », « Tables à tour de rôle », « Compromis ») et leur optimiseur ont été retirés, de l'application en v4.4.0 puis du code (décision de l'utilisateur du 26 décembre 2026 : une option qui consomme plus se retire, et la file d'attente est aussi la plus juste). Un ancien réglage (soirée, options par défaut, page restée ouverte) passe en file d'attente : `RETIRED_OPTIONS` (`lib/scheduler/common.js`), `leaveTurnModes` et `POST /api/staff/settings` (`server.js`) ; le bar qui avait choisi un de ces modes le lit une fois (`settings.turnsNotice`). La sauvegarde écrit encore vides `roundGroups`, `tableServeCounts` et `duetCooldowns`, qu'une version précédente exige.

#### Prochain annoncé

- Une place **annoncée comme la prochaine après la scène** est réservée ; un nouvel arrivant ou un recalcul ne doit pas la lui retirer.
- Un départ, un titre retiré ou une action explicite du bar peuvent encore changer cette place.
- Les autres rangs et heures restent des prévisions, qui peuvent bouger après changement d'état.
- L'interface distingue « Dans KaraFun », « Titre suivant » et les autres titres « À venir » ; la place et l'heure des titres futurs sont indicatives.

### Gestes du bar sur la file

- Le bar peut avancer un titre avec « Priorité », déplacer des passages par glisser-déposer et annuler ses interventions manuelles une par une ou toutes.
- Depuis v0.2.0, **seule la ligne déplacée bouge** : l'ordre affiché des autres est figé (plan « manuel ») jusqu'au prochain changement réel.
- **Un geste du bar a la précédence sur le calcul** (demande du gérant après la soirée du 23 octobre, où chaque titre ajouté par quelqu'un d'autre effaçait ses déplacements) : la ligne placée et celles devant elle (`manualOrder`, jusqu'à la dernière ligne d'un geste encore valable de `manualChanges`) gardent leur ordre jusqu'à ce que leur titre parte vers KaraFun, que la liste de la personne soit vide (un titre remplacé, réordonné ou retiré avec un titre suivant garde la place ; un retrait faute de « Je suis là » la perd), qu'elle parte, ou que le bar annule ou redéplace.
  - La place avance quand les passages au-dessus partent (4 → 3 → 2 → 1).
- Ni un titre ajouté, ni une arrivée, ni un duo ne passent devant ; les titres après la dernière ligne placée sont recalculés au prochain changement réel.
- Plusieurs gestes se cumulent.
- Les gestes, l'ordre fixé et la priorité sont gardés dans la sauvegarde de la soirée.
- Une priorité ne déplace pas les titres déjà dans KaraFun, sauf le retrait confirmé par le bar décrit plus bas.

#### Une ligne placée dont la personne chante avant elle

- Les lignes gardées devant un geste sans être placées elles-mêmes (pas d'entrée dans `manualChanges`) ne font chanter personne deux fois ni revenir avant les premiers passages des autres : une personne montée sur scène hors de sa ligne (invitée d'un duo parti, duo improvisé noté au bar) la quitte (`_unpinSingers`), et quand une ligne fixée devient un duo (`_guestJoined` : invitation ou demande acceptée, titre suivant devenu le titre en cours), la propre ligne de l'invitée quitte l'ordre fixé, ou, si l'invitée a déjà chanté ou chante plus tôt dans l'ordre fixé, c'est le duo qui repasse par le calcul.
  - La ligne placée avance alors d'une place.
- Ces lignes sont notées sur le duo (`song.duet.unpinned`) : défait avant son envoi (invitée qui se retire, duo annulé, titre retiré, départ), il les remet à leur place (`_guestLeft`), de même quand il n'est plus le titre en cours de sa ligne (liste réordonnée, titre revenu de KaraFun en tête : `_currentChanged` ; remis en tête, il les ressort) et quand l'invitée ne chante plus le duo déjà chargé (`leaveSentDuet` ; invitée marquée partie par le bar : sa propre ligne ne revient pas, celles des autres personnes sorties pour ce duo si) ou que son auteur part ou que KaraFun le passe avant la lecture (titre qui n'est pas renvoyé : `sync` de server.js appelle `_guestLeft`).
  - Les gestes notés avant le duo qui comptaient ces lignes dans leur état d'avant (`kept`) les y retrouvent, même si l'envoi du duo les en avait retirées.
  - *son auteur part* : marqué parti, table partie : le duo chargé est retiré de KaraFun sans être chanté, et `rollbackUnplayed` les remet, la ligne de l'invitée comprise, comme au même départ avant l'envoi.
  - Un duo revenu dans la liste de son auteur présent, `putBackFirst`, garde son reçu, rendu à son auteur parti, absent à l'appel, il ne l'a plus.
- **Une ligne placée par le bar dont la personne monte sur scène avant elle retrouve le calcul** (décision du gérant du 26 octobre : « si je place quelqu'un, mais que pour une raison ou une autre il passe devant son propre passage que j'ai positionné, alors il faut le recalculer ») : invitée d'un duo parti vers KaraFun (au `commit`, quand le duo est envoyé ; tant qu'il ne l'est pas, il peut être annulé et la place tient), duo improvisé noté au bar (`staffCountPartner`), priorité donnée au duo où elle est invitée, quel que soit son rôle.
- `Scheduler#_endPlaced` (appelé par `_unpinSingers`) : sa ligne quitte l'ordre fixé (`_unpinManual`), sa priorité est levée (`reservedNext.byStaff`), le geste sort des gestes annulables avec une note au journal du bar (« Léa chante avant la place donnée par le bar : sa ligne retrouve le calcul », ou « … avant sa priorité … »), et les autres gestes restent.
- L'ordre gardé est abandonné, même au passage d'un titre (`_carryPlanAcross` ne le reporte pas) : le calcul repart de l'ordre fixé qui reste.
- Seule la personne de la ligne compte (l'auteur du titre) : l'invitée d'un duo placé qui chante ailleurs avant lui ne met pas fin au geste.
- Un geste fait après le départ du duo (titre déjà chargé dans KaraFun) tient.
- **Si la personne ne monte finalement pas sur scène, le geste revient** : `_endPlaced` rend de quoi le rétablir (gestes, ordre fixé, priorité, `serial`), gardé dans le reçu du passage (`sel.placedUndo`, sauvegardé avec `tracked`) ou du duo noté (`staffDuo.placed`).
  - `Scheduler#_restorePlaced` le rend quand le duo sort de KaraFun sans être chanté (`rollbackUnplayed` : « Pas prêt » de l'auteur ou de l'invitée, priorité du bar avant lui, absent à « Je suis là », fermeture, titre passé dans KaraFun) ou quand le bar annule ou corrige le duo improvisé (`staffUncountPartner`, aussi pour « remplacer »), ou dès que l'invitée ne chante plus le duo déjà chargé : le geste reprend son rang parmi les gestes, sa ligne sa place parmi les lignes fixées qui attendent encore (avec les lignes gardées devant elle), jamais devant une priorité donnée depuis.
  - Sa priorité revient si personne n'est annoncé entre-temps.
  - *l'invitée ne chante plus le duo déjà chargé* : `leaveSentDuet` : « Je ne chante plus ce duo », « Chanter seul » de l'auteur.
  - Ses reçus quittent `sel.placedUndo`, qui ne les rend pas une seconde fois.
  - Invitée marquée partie par le bar (`by: 'staff'`, juste avant son départ) : ses reçus sont seulement retirés, rien ne revient.
- Journal du bar : « Léa n’a finalement pas chanté : la place donnée par le bar revient » (ou « sa priorité revient »).
- Rien ne revient si elle est remontée sur scène depuis (passage compté après `serial`), si sa ligne n'a plus de titre, si le bar l'a replacée, ou si le bar a abandonné tous les gestes depuis (« Refaire l'ordre », « Annuler tous les changements manuels », « Vider toutes les chansons » : `Scheduler#manualEpoch`, sauvegardé avec la soirée, a dépassé l'`epoch` du reçu ; un reçu sans ce champ revient comme avant).
- Les gestes rangés après lui retrouvent aussi sa ligne dans leur état d'avant (`before.manualOrder`, même règle de place) : annuler l'un d'eux ne la retire plus (avant, elle retournait au calcul alors que le geste restait annulable).
- À l'inverse, `_unpinSingers` oublie dans l'état d'avant des gestes qui restent les lignes qu'il retire et l'annonce de ces chanteurs comme prochain : un duo improvisé noté au tour même de ces gestes ne se voit pas dans le compteur des passages (`_undoRebased` compare `lastAppearanceTurn > serial`), et annuler l'un d'eux faisait rechanter la personne juste après son duo (sa priorité, la ligne gardée où elle chantait ou son annonce revenaient).
- Avant, la place était perdue alors que la personne n'avait pas chanté, et le journal disait l'inverse.
- Avant (décision provisoire), la ligne gardait sa place et la personne chantait deux fois à peu d'intervalle.
- Une personne supprimée (table partie) est aussi oubliée dans l'état d'avant des gestes restants (`_forgetManual`) ; `restoreNight` oublie de même, avec un avertissement, une telle mention dans une ancienne sauvegarde au lieu de refuser la soirée.

#### Priorité

- Une priorité reste la prochaine (`reservedNext.byStaff`) sauf « Pas prêt » ou « Je suis là » manqué de la personne elle-même (avec un report déjà en cours sur un autre passage, son téléphone ne propose que « Je suis prêt » et « Encore une chanson », qui portent sur ce report, trouvé par `deferralFor` : la priorité tient) ; sur un duo, le « Pas prêt » de l'invitée repousse aussi le duo (`deferTurn` reporte le premier passage de la file, ici le duo prioritaire où elle chante, et `deferPassage` lève sa réservation).
- Seul un report déjà en cours sur un autre passage ne la retient pas : celui du propre titre de l'invitée, ou celui du duo d'une autre personne où chante l'une des deux (`Scheduler#_heldFor` ; celui de l'invitée prend fin quand elle monte sur scène, et « Encore une chanson » prolonge ce report-là, trouvé par `deferralFor`, sans toucher au duo).
- Elle passe après les titres déjà chargés dans KaraFun (envoi `pushDelaySec` après le début du titre en cours) ou en cours d'envoi, que la page annonce (« première place libre ») ; rien n'est retiré de KaraFun d'office.

#### Priorité avant un titre déjà chargé

- **Priorité avant un titre déjà chargé** (décision du gérant du 26 octobre) : quand un titre de la file attend dans KaraFun, seul, pas commencé ni sur scène (`priorityPullCheck`, `staffState().priorityPull`), le bouton « Priorité » de la page du bar (aussi sur le premier passage libre) ouvre la question « Faire passer Léa avant « titre » ? » dans une fenêtre de la page (`priorityDialog`, trois choix : avant, juste après, Annuler : le confirm() d'avant faisait d'« Annuler » une priorité juste après, sans moyen de renoncer), seulement pour les lignes que le serveur accepterait (`priorityPull.lineIds`, calculé par `priorityPullRefusal`, la règle de ligne de `priorityPullFor` : la page n'en garde plus de copie).
- « Avant », `POST /api/staff/move` reçoit `{ priority: true, pullLoaded: true, queueId }` : le titre sort de KaraFun par le chemin de « Pas prêt » (`pullFromKaraFun(tr, 'priority', { forId })`, retrait confirmé par la file réelle de KaraFun avant de reprendre les envois, renvoyé toutes les 20 s, alerte au bar après 45 s ; ligne KaraFun « Sort de KaraFun », `leaving`), la priorité est notée comme un geste, puis `restorePulled` → `requeueUnplayed` → `Scheduler#yieldToPriority` : un report d'une chanson marqué `afterPriority` (même mécanique que le titre d'un « Pas prêt » qui devient prochain annoncé dans `_commit`, `_forecast`, `select`, jamais compté absent), qui n'est pas un « Pas prêt » de sa personne : ni décompte de `DEFER_MAX`, ni `defer.*` au journal de soirée (`_endDeferral`), ni « Je suis prêt » / « Encore une chanson » (`deferralFor` l'ignore), repère « Après la priorité » au bar.
  - Un « Je suis là » déjà donné pour ce titre tient.
  - `restorePulled` → `requeueUnplayed` : rollback avec `requeue` : crédits, début d'attente et place dans la file rendus.
  - Un « Pas prêt » que l'envoi de ce titre avait levé ne revient pas pour une personne qui chante sur une ligne où le bar a agi depuis (la sienne, ou le duo dont elle est l'invitée : `_singsOnLine`), priorité en cours ou geste noté après ce passage, et une priorité du bar n'y est jamais libérée.
- Si un titre passé faute de « Je suis là » prend l'annonce à l'envoi de la priorité, le titre retiré la suit juste derrière elle, maillon `pulled` de la chaîne (`_commit` : il retombait derrière les nouveaux venus) ; s'il ne peut pas suivre la priorité (l'invitée de son duo chante dans ce passage), son report n'est plus lié à elle (`_commit` efface `forId`/`forAt`) et il passe dès le passage suivant, comme `_forecast` le montre.
- Un passage parti comme priorité du bar (`sel.staffSent`) qui revient sans être chanté ne rend pas les « Pas prêt » de ses chanteurs auxquels la priorité était passée outre (`rollbackUnplayed` : le duo retiré pour une autre priorité revenait retenu par le report de son invitée).
- « Parti comme priorité » : la priorité encore annoncée à l'accusé de KaraFun, ou celle sous laquelle `select` l'a choisi (`sel.staffPick`) si son geste reste noté (`staffPick` porte l'identifiant de ce geste), car le bar a pu donner une autre priorité pendant l'envoi ; annulée pendant l'envoi, les reports reviennent, même si un déplacement plus ancien de la même ligne reste noté.
- Si cette priorité ne tient plus (annulée, « Refaire l'ordre », avant ou après le retrait, pendant son envoi ; sa personne partie, son titre retiré, « Pas prêt » ou « Je suis là » manqué), le titre retiré redevient le prochain annoncé, comme quand il était chargé (`_backFirst`) : personne d'arrivé depuis ne passe devant lui (nouvelle table, ligne placée par le bar).
- Les annonces qui le suivaient dans KaraFun restent juste derrière lui telles qu'elles étaient et redeviennent la prochaine à son envoi, dans l'ordre (`_commit`, `_nextBehind`) ; une annonce tombe si l'une de ses personnes chante dans un passage en route, ou, hors priorité du bar, vient de chanter (une priorité du bar pour la personne sur scène tient, comme annoncée), si le bar place une autre ligne juste derrière le titre ou la déplace, et une personne sautée faute de « Je suis là » attend alors de nouveau un passage (`_dropBehind`).
  - *les annonces gardées derrière lui* : `reservedNext.then`, une chaîne de quatre annonces au plus, sans compter les titres retirés de KaraFun (`pulled`), qui reprennent la place qu'ils avaient avant ces priorités : priorité plus ancienne du bar, personne sautée faute de « Je suis là », annonce rendue par l'annulation.
- Un « Pas prêt » de la personne du titre, terminé par son envoi et rendu par son retour, ne revient pas.
- Le retrait note la priorité de son geste (`pulled.forAt`, son heure d'annonce, que `staffMove` fait toujours suivre celle qu'elle remplace) et le geste lui-même (`pulled.changeId`) : un geste annulé ou tombé rend la tête au titre à son retour devant toute annonce, même une priorité donnée depuis (affichée « juste après » le titre encore chargé).
  - Une priorité plus ancienne de la même personne ne le retient pas.
  - Encore noté mais une autre priorité donnée depuis en tête, le titre prend place dans la chaîne des annonces juste derrière la ligne de sa priorité (maillon `pulled`, avec `forId`/`forAt`, `_insertPulled`).
- Le titre n'attend sous forme de report « après la priorité » que tant que sa priorité est le prochain annoncé ; les annonces que cette priorité gardait restent dans la chaîne (`then`), et à son envoi le titre passe devant elles (`_commit`).
- Dès qu'elle cesse d'être en tête sans partir (une priorité plus récente, même pendant son envoi), le titre devient un maillon juste derrière elle (`staffMove`).
- Une seule représentation, la chaîne : avant, ces annonces vivaient à part sur le report du titre, et plusieurs fins (un geste sur le titre, sa liste réordonnée, un duo avec la priorité, une priorité plus récente) les perdaient.
- Une nouvelle priorité garde de même derrière elle l'annonce qu'elle remplace s'il s'agit d'une priorité plus ancienne du bar, d'un titre revenu de KaraFun ou d'une personne sautée faute de « Je suis là » ; si sa priorité a sorti un titre de KaraFun, ce titre la reprend et passe devant.
- Donnée pendant l'envoi de l'annonce, ou redonnée à la même ligne, elle garde derrière elle ce que celle-ci gardait ; le titre retiré annoncé après sa priorité (`pulled`) et la personne sautée annoncée (`retry`, même confirmée depuis) restent gardés aussi, marques sauvegardées (avec `forId`/`forAt` d'un maillon `pulled`) ; au-delà de quatre annonces gardées, la plus ancienne tombe comme une annonce qui ne peut pas suivre (`_dropBehind`), partout où la chaîne grandit et au redémarrage de même (`_behindCopy`, `_backFirst`, `_restorePlaced`, `restoreNight`).

#### Annonces gardées derrière une priorité

Une priorité qui passe devant des annonces déjà faites les garde derrière elle, dans l'ordre : c'est la chaîne (`reservedNext.then`). Un « maillon » est une annonce de cette chaîne ; une « personne sautée » est passée après d'autres faute de « Je suis là ».

##### Fin d'une ligne et glissements

- Une ligne de la chaîne qui prend fin (« Pas prêt », plus de titre, départ, duo improvisé noté, « Céder ma place ») sort de la chaîne et ce qu'elle gardait avance (`_endLine`).
- Un déplacement du bar ne s'insère jamais parmi les annonces gardées (décision prise après trois séries de défauts nés de la reconstruction de la chaîne par `staffMove`) : une ligne glissée entre l'annonce en cours, sa chaîne, le titre retiré qui attend sa priorité et une personne sautée qui repasse juste après le prochain passage se place juste après elles (`_keptEnd`), seule « Priorité » passe devant.
- Une ligne gardée glissée juste après elles y reste gardée, en dernier, telle qu'elle était (sauf l'annonce en cours, et sauf si une personne sautée termine les annonces gardées).
- Plus bas, elle sort de la chaîne (`_moveKept`).
- L'annonce en cours glissée plus bas cède la tête comme si elle prenait fin (`_passNext`, le titre retiré qui l'attendait la reprend).
- Une annonce gardée dont la personne vient de chanter tombe, comme une priorité du bar gardée pour elle, finie avec ses gestes (`_commit`, et la prévision qui le simule).
- Deux priorités données dans la même milliseconde ont des heures d'annonce différentes (`_staffStamp`).
- Une annonce de la file qui reprend le calcul laisse derrière la nouvelle priorité ce qu'elle gardait (`staffMove`).
- L'annonce en cours glissée plus bas sort de la chaîne comme une ligne qui prend fin (`_endLine`), sans y garder son heure d'annonce (que son titre retiré reconnaîtrait encore), et une annulation recalculée de ce glissement lui rend la tête, le titre retiré l'attendant de nouveau (`_undoRebased`, `headMoved`).
- Un maillon glissé juste après les annonces gardées n'est remis au bout de la chaîne que si aucune personne sautée ne les termine.
- Un glissement que la règle ramène à la place de la ligne ne change rien et n'est pas noté (`staffMoveTarget`, route du bar).

##### Titre retiré de KaraFun

- Le chanteur qui réordonne sa liste, ou dont le titre retiré est supprimé (par lui ou par le bar) avec un titre suivant ou remplacé (« Remplacer ma prochaine chanson »), garde la place du titre retiré, que celui-ci attende en report ou dans la chaîne (`_keepWaitingSlot`).
- Une personne déjà dans la chaîne n'y prend pas un second maillon pour son titre retiré (`_insertPulled`), et le journal du bar dit que le titre part à la place de sa priorité.
- À l'envoi d'une priorité, le titre retiré qui l'attend passe avant tout autre report arrivé au bout.
- Qu'il l'attende en report ou en maillon de la chaîne (une priorité donnée depuis), une personne sautée arrivée au bout de son attente passe d'abord, lui juste derrière, et la prévision le simule.
- Un titre retiré gardé dans la chaîne qui ne peut pas suivre (l'invitée de son duo vient de chanter) attend en simple report, comme en report (`_dropBehind`, `_waitsAfterPriority`).
- Un titre revenu de KaraFun en tête (`pulledBack`) copié dans la chaîne y garde la marque `back` (sauvegardée), et une nouvelle « Priorité » le garde derrière elle quand il redevient la tête.
- Le rapport simple d'un titre retiré qui ne peut pas suivre ne vaut pas quand son propre chanteur vient de chanter (`_waitsAfterPriority`, comme son report qui prend fin à son envoi).
- Quand une priorité prend fin, le titre retiré qu'elle laissait et que `_backFirst` refuse attend en simple report, par quelque chemin qu'elle prenne fin (« Pas prêt », glissement, « Annuler », « Refaire l'ordre », pendant le retrait ou après : `_backOrWait`), et ce report garde la trace de la priorité finie (`endedFor`, `endedAt`) : une annulation qui la rend telle quelle (exacte, recalculée, `_restorePlaced`) lui rend son attente (`_rewaitEnded`), et l'annulation exacte efface le simple report né du geste.
- Un titre revenu de KaraFun en tête qui ne peut pas suivre le passage à l'accusé attend de même (`_asPulled`), et la prévision retient la personne sautée gardée qui ne peut pas suivre une priorité comme l'accusé (`_dropKind`).
- `_dropKind` traite tout titre revenu de KaraFun (`pulledBack`, `back`) comme un maillon `pulled`, où qu'il tombe.
- Un report « après la priorité » n'est pas un « Pas prêt » de sa personne (`_unready`) : il ne retient pas l'annonce d'une autre ligne où elle chante (`_announcedGuestHeld`, `_heldFor`, reservePresenceNext, la prévision), ses autres lignes attendent toujours ce titre.
- Le simple report né à l'accusé d'une tête périmée revenue de KaraFun est noté dans le reçu (`staleBack`) et `rollbackUnplayed` lui rend la tête si le passage n'est pas chanté.
- `_dropBehind(link, busy)` compte les personnes d'un passage en route comme ayant chanté (`_nextBehind` reçoit `excludeIds` de `_undoRebased`, `_backFirst` ses `busyIds`) : sinon le titre en route prenait un simple report caché, réveillé à son retour de KaraFun.
- Le titre retiré sorti de la chaîne à l'accusé parce que sa personne chante en invitée est noté dans le reçu (`ownBack`), et `rollbackUnplayed` (`_ownBack`) lui rend sa place.
- Quand l'invitée quitte un duo déjà chargé, `_guestLeftSent` revoit ce que l'accusé avait décidé parce qu'elle y chantait (`staleBack`, `waitedFor`, son `ownBack`, `dueHeld`).
- `_duetOnAnnounced` garde la tête à un titre revenu de KaraFun qui devient un duo, sauf si l'invitée vient de chanter (simple report).

##### Personne sautée

- Une personne sautée qui ne peut pas suivre le titre revenu (son duo avec lui) attend un passage, sans être annoncée par le même envoi.
- Une personne sautée arrivée au bout de son attente passe devant le titre retiré, qui la suit avec la chaîne.
- Une personne sautée dont l'annonce serait aussitôt libérée (`_reservationBlocked` : l'invitée de son duo retenue par son propre « Pas prêt ») n'est pas annoncée par `_commit`, ni par la prévision.
- Une personne sautée ne revient jamais juste après un passage où chante l'une des personnes de sa ligne, ni deux fois avec le titre retiré qui part derrière la priorité.

##### Annulations

- Une annulation recalculée d'un déplacement rend à la personne sa place dans la chaîne d'avant le geste, juste derrière l'annonce qui la précédait, si elle peut encore partir (`_undoRebased`).
- Le passage de la priorité revenu sans être chanté laisse le titre annoncé (`rollbackUnplayed`).
- Une annulation qui rend l'état d'avant une priorité plus récente remet le titre en attente de la sienne (`_waitAgain`).
- Une annulation qui le sort de la chaîne, son geste encore noté et une priorité plus récente en tête, le remet juste derrière celle-ci (`_waitAgain`, comme `returnFromKaraFun`).
- L'annulation recalculée du glissement de l'annonce en cours la rend en tête par le même chemin que « Priorité » (`_placeAhead`, extrait de `staffMove`), avec son heure d'annonce, le titre retiré qui l'attend sortant de la chaîne et n'étant plus une personne sautée.
- L'annulation recalculée d'un geste dont le report « après la priorité » rendu ne vaudrait plus rien passe par `_waitAgain`.
- `_undoRebased` appelle `_rewaitEnded` après toutes ses branches, et `_rewaitEnded` ne double pas un titre déjà maillon de la chaîne.
- Une priorité en tête que `_endPlaced` termine note l'annonce que sa fin fait passer en tête (`promoted`), et `_restorePlaced` lui rend la tête devant elle (« Annuler ce duo » sur deux priorités empilées).
- L'annulation recalculée du glissement de l'annonce en cours lui rend aussi ce qu'elle gardait (`_placeAhead`, `keepIds`).
- Le geste de l'invitée d'un duo qui prend fin au départ de ce duo (`_endPlaced`) rend au calcul, à ce départ, les lignes fixées devant sa ligne : la file les montre à leur place jusque-là, le duo pouvant encore être annulé (décision prise).
- Une annulation recalculée de la priorité en tête rend ce qu'elle gardait (l'annonce d'avant le geste telle qu'elle était si elle peut revenir, suivie de ce que la priorité a gardé depuis ; sinon la première de sa chaîne qui peut partir).
- Une annulation qui rend une chaîne y rend leur annonce aux personnes sautées qu'elle contient (`_chainAnnounced`).
- Une priorité gardée derrière une plus récente revient gardée après un duo improvisé noté par erreur puis annulé (`behindAt`).

##### Prévision et plan

- La prévision simule aussi la coupe de l'ordre fixé quand une ligne placée part avant les lignes fixées devant elle (`_forecast`, `sim.manual`).
- La prévision crée le simple report d'un titre retiré après la règle des personnes sautées, comme `_commit`.
- À l'accusé d'un passage, une annonce faite pendant son envoi (hors priorité du bar) dont la ligne y chante n'est pas la prochaine, ni celles d'après qui ne peuvent pas le suivre (`_commit`, et la prévision pendant l'envoi).
- La prévision libère une annonce de la file retenue par le « Pas prêt » de l'invitée de son duo comme select (`guestHeld`), et, quand plus rien ne peut chanter, montre d'abord ce que l'annonce ferait partir.
- La prévision libère aussi en cours de route une annonce retenue par le « Pas prêt » de l'invitée de son duo (`releaseHeld` après chaque `after`, comme select à chaque envoi).
- La prévision pendant l'envoi d'un passage, une priorité donnée entre-temps, retire déjà de la chaîne les personnes de ce passage, comme l'accusé.

##### Sauvegarde, tests et rejeu

- `keptAgain` compte un simple report rendu.
- `keptAgain` compte un report « après la priorité » rendu en simple report, ou un simple report devenu annonce.
- La sauvegarde oublie seulement une trace `endedFor`/`endedAt` abîmée (`cleanEnded`).
- `cleanEnded` garde le simple report d'une sauvegarde qui porte à la fois `forId` et `endedFor`.
- L'aide `gesture` des tests et le rejeu `--gestes` notent la place prise.
- Le rejeu saute aussi un glissement sans effet, comme la route (l'aide `gesture`, elle, note encore un glissement à la même place, que la route refuserait : quelques tests anciens en font).

#### Refus et retours

- Refusé sans rien retirer ni avancer, avec un message clair : titre commencé pendant la confirmation, KaraFun déconnecté ou qui refuse la commande, envoi en cours, rien ne partirait ensuite vers KaraFun, Battle chargée (jamais retirée par ce geste), autres titres dans KaraFun, fermeture qui l'empêcherait de repasser, personne commune aux deux passages, personne de la priorité sur scène (elle chanterait deux fois de suite), personne de la priorité qui ne pourrait pas partir juste après, titre déjà sur le lecteur de KaraFun (`status.current`, états KCS 1 à 3 entre deux titres : KaraFun pourrait le garder comme titre en cours après son retrait, et plus rien ne repartirait).
  - *rien ne partirait ensuite vers KaraFun* : `sendStop`, la règle d'envoi de `sync()` : relance, vidage, envoi interrompu à vérifier, Battle qui retient les envois, droit d'ajout retiré par KaraFun, envoi automatique coupé par le bar ou après une sauvegarde impossible.
  - Une Battle qui attend seulement une place laisse partir la priorité.
  - Avant ce refus, le retrait vidait KaraFun et la scène restait muette.
  - *personne de la priorité qui ne pourrait pas partir juste après* : titre passé faute de « Je suis là » sans confirmation depuis : quelqu'un d'autre partait et le titre retiré attendait derrière elle.
  - `priorityPullFor`.
  - Seule compte la confirmation, une priorité levant la retenue du titre passé, `_isPresenceRetry`.
  - Un « Pas prêt » déjà en cours sur un autre passage de ses chanteurs, duo d'une autre personne ou propre titre de l'invitée, n'est plus refusé : `_heldFor` ne le laisse pas retenir la priorité, qui part d'abord.
- « Juste après » : comportement d'avant (« Léa passe juste après « titre », déjà chargé dans KaraFun ») ; « Annuler », Échap ou Retour : rien n'est envoyé.
- KaraFun qui lance le titre malgré le retrait : il continue, la priorité passe juste après.
- Le report ne vaut que pour cette priorité (`forId`, `forAt` : sa personne et l'heure de son annonce, `Scheduler#_priorityHolds`, vérifié par `_isDeferred`) : annulée (avant ou après le retrait), « Refaire l'ordre », son titre retiré, sa personne partie ou passée faute de « Je suis là », le titre retiré reprend sa place calculée au lieu de laisser passer quelqu'un d'autre (avant, il passait après le prochain passage quel qu'il soit).
- Au passage de la priorité, `_commit` compte les reports avant de lever sa réservation ; arrivé au bout au même passage qu'un « Pas prêt », le titre retiré est annoncé d'abord (`_commit`, `_forecast`).
- Un duo chargé revient entier.
- Redémarrage pendant le retrait : `tracked[].pulled` (raison et `forId`) et le report sont sauvegardés.
- `staff.move` porte `pulledEntryId` ; le rejeu le refait comme une priorité sans retrait.
- Tests : `test/bar-gestures.test.js` (ordonnanceur), `test/priority-pull-api.test.js` (routes, faux pont KaraFun), `test/bar-gestures-api.test.js` (démo et faux KaraFun), page du bar dans `test/staff-ui-coverage.test.js` et, en vrai navigateur à 360 et 390 px, `test/staff-layout-priority.test.js`.

#### Annuler et recalculer

- Le geste le plus récent s'annule toujours, même après un changement de la file ou de KaraFun : sans autre changement, l'ordre et le plan d'avant reviennent exactement ; sinon sa ligne retrouve le calcul, ou la place d'un geste plus ancien qu'il remplaçait, moins les passages partis depuis (`_undoRebased`), et les autres gestes restent.
- Un « Pas prêt » rendu par une annulation remplace, comme un nouveau « Pas prêt », un titre sauté entre-temps faute de « Je suis là » (`_restoreDeferral`), et l'annulation recalculée ne rend pas l'annonce à une personne dont le titre est passé depuis faute de « Je suis là » : son manque laisse passer le titre suivant, comme sans le geste.
- Elle ne la rend pas non plus, priorité du bar comprise, à une personne dont le « Pas prêt » a commencé depuis (ni, hors priorité, à un duo dont l'invitée a le sien), et un report rendu à la personne devenue entre-temps la prochaine annoncée libère cette annonce, comme `deferPassage`.
- De même, l'annonce d'une personne dont le titre en cours redevient celui de son « Pas prêt » (liste réordonnée, titre retiré par elle ou par le bar) est libérée (`_duetOnAnnounced`).
- Scène libre, chaque passage retenu, part celui que la file montre en tête : ce qui le retient (« Pas prêt » de ses chanteurs, invitée comprise, titre passé faute de « Je suis là ») prend fin et il devient le prochain annoncé (`releaseAloneDeferral`, repli de `select()` et de `skipAbsentIfDue`).
- Avec des gestes en vigueur, un retrait par le bar d'une ligne sans titre de rechange garde le plan affiché pour les autres (`_carryPlanAcross`, comme un passage parti) ; sans geste, la file se recalcule comme avant.
- « Refaire l'ordre » (route `queue-optimize` : `undoAllManualChanges`, comme « Annuler tous les changements manuels », puis `forceReplan`) annule tous les gestes, priorités comprises, et rend ce qu'ils avaient levé (« Pas prêt », prochain annoncé d'avant une priorité) : son bouton devient « Annuler mes N changements et recalculer » et sa confirmation les nomme.

### Retraits, options et départs

- Le bar peut aussi retirer plusieurs titres d'un coup (`/api/staff/remove-many`, y compris un titre suivant précis d'une liste) et consulter les derniers passages sur scène (`stageHistory`, sauvegardé avec la soirée).
- « Vider toutes les chansons » garde les tables, les chanteurs et leur historique ; « Supprimer toutes les tables » lance une nouvelle soirée et invalide les anciens QR.
- « Remettre les options par défaut » (`POST /api/staff/settings-reset`, confirmation `OPTIONS PAR DÉFAUT`, passe par `POST /api/staff/settings`) remet `DEFAULT_SETTINGS`, les valeurs de `SCHED_DEFAULTS` (écart, plafond, « Je suis là », rotation et pondération des tables, arrivées intercalées), les délais et le minimum de votants Battle, retire l'heure de fermeture (`clearClosing('settings-reset')` : `closing.cleared` porte `reason: 'settings-reset'`, que `evening-stats.js` n'applique pas après le début du dernier titre) et remet `SPOTIFY_DEFAULTS`.
  - Il garde le code et la connexion KaraFun, la connexion et l'appareil Spotify, l'adresse des QR, l'événement privé, les tables, les bonus et la file.
- L'envoi automatique n'est rallumé que si rien ne l'interdit (sauvegarde impossible, envoi interrompu à vérifier, KaraFun qui refuse l'ajout) : la réponse porte alors `kept` avec `auto` et la raison `autoBlocked` ; un échec d'écriture Spotify ajoute `spotify` à `kept` et `spotifyError`, le reste étant remis.
- « Duos uniquement » (`settings.duoOnly`, `assertDuoKept` côté serveur) refuse les nouveaux solos et la sortie d'un duo accepté (par son auteur, ou par une invitée de la même table) ; « Nouvelle soirée » (`clearEvening`) le coupe.
- Les retraits dans KaraFun doivent être confirmés par sa file réelle avant de reprendre les envois.
- Un retrait n'est annoncé au bar qu'une fois confirmé (le 25 décembre 2026, « Chanson retirée de KaraFun » s'affichait alors que KaraFun avait refusé).
  - `KaraFunBridge#remove` rend une promesse, jamais rejetée : `ok` quand le titre n'est plus ni dans la file de KaraFun, ni sur son lecteur ; sinon refus (`refused`), silence de 4 s (`silent`) ou coupure (`lost`), avec la raison et le geste à faire.
  - « Retirer », « Absent » et « Retirer la sélection » attendent ce verdict. Un « Absent » refusé laisse le titre à chanter, sans absence comptée.
  - Refus connu d'avance (`queueRefusal`, d'après le droit `manageQueue` reçu) : « Priorité » avec retrait n'est pas proposée, « Pas prêt » est refusé sans rien changer, un duo noté laisse le titre du partenaire dans KaraFun et le dit.
  - Les retraits que la file fait d'elle-même (`removalPending`, vidage) gardent leur nouvel essai toutes les 20 s ; l'alerte donne la raison du refus.
  - Fermeture : les téléphones lisent « il est retiré de KaraFun » (`closingPulled`) une fois le titre sorti (`restorePulled`), jamais à la demande.
- Vidée sans KaraFun connecté, la file attend sa reconnexion (`queueClearPending`, gardé dans la sauvegarde) ; la bannière le dit et « Arrêter le vidage » (`/api/staff/queue-clear-stop`) arrête cette attente sans toucher à l'envoi automatique ; « Supprimer toutes les tables » l'arrête aussi.
- Les gérants peuvent marquer une personne partie puis la réactiver en conservant son historique.

### « Je suis là »

- L'option « Je suis là » demande confirmation à la personne qui passe **juste après** celle sur scène ; pour un duo, la réponse de l'un des deux suffit (`confirmedForTurn`).
- Depuis v0.3.0 elle **ne bloque plus** : sans réponse `presenceGraceSec` secondes (30 par défaut) après que la scène s'est libérée, `skipUnconfirmed` laisse passer le passage suivant et marque la personne `presenceRetry` ; la prévision (`_forecast`), `select()` et `_commit` la replacent juste après ce passage, comme prochaine annoncée.
- Depuis la v4.10.0, la scène n'attend plus une personne muette quand une autre est là (`askPresence`, `letPresentPass`, server.js). Décision de l'utilisateur, 27 décembre 2026, bilan chiffré vu (3 personnes sur 501 perdent un passage, 49 en gagnent un) : seulement quand « Exiger « Je suis là » » est coché. Décoché, comme d'origine, rien ne change :
  - Scène vide : dix secondes sans réponse, la demande part aussi à la suivante, puis à la suivante, quatre au plus. Pendant une chanson : à une seule de plus, 45 s avant la fin.
  - Fin d'une chanson : la prochaine garde 25 s (`PRESENCE_END_MS`), même si une autre est déjà là. Son téléphone sonne une seconde fois (`presenceNow`).
  - La mieux placée de celles qui ont répondu chante ; la personne muette revient juste après elle. Une personne demandée en second et qui ne chante pas garde sa place, sans absence comptée.
  - Son absence n'est comptée qu'au bout de ses `presenceGraceSec`, jamais pour quelqu'un sans téléphone, et pas plus vite qu'avant (`absenceCounts`).
  - `presenceFollowers` prend les passages que la file aurait choisis un par un. Aucun pendant un geste du bar (priorité, ordre fixé), pour un « Pas prêt », ni pour quelqu'un qui a chanté dans les `spacingSongs` dernières chansons : la règle d'origine s'applique.
  - « Recule de 3 places » (`held`) est retiré : il ne changeait que `Q`, lue à égalité parfaite seulement, et accusait des gens à qui rien n'avait été demandé.
  - Prix connu : qui répond après ces 25 s, quand une autre personne est déjà là, chante une chanson plus tard. Mesure : `node test/scene-vide.js --avant <révision>`.
- Une « Priorité » du bar sur ce titre l'emporte : tant qu'elle tient, `_isPresenceRetry` ne le compte plus comme passé (la demande « Je suis là » lui revient, `skipUnconfirmed` met fin à la priorité sans réponse).
- Au bout de `presenceMaxSkips` manques (3), le titre est retiré et `maybeGone` alerte le bar (« Toujours là » / « Marquer parti »).
- Un titre retiré faute de « Je suis là » (`presence-max`) n'est jamais un échange : le titre suivant de la liste, ou un titre rechoisi, part avec `readySerial` égal au compteur (la patience ne protège plus l'attente d'avant).
- La personne garde ses priorités de tour (premiers passages, une fois par tour), donc son titre suivant est en général réservé aussitôt par `reservePresenceNext` et redemande « Je suis là » (un premier passage repart toutefois derrière les premiers passages qui attendaient déjà : son `readySince` est neuf).
- « Toujours là » (`dismissMaybeGone`) ne fait que fermer l'alerte, sans confirmer la présence (seul le téléphone qui gère la personne, ou celui de son partenaire de duo, peut répondre).
- Son message nomme la personne (`personRef`) et donne son prochain passage (`presenceFollowUp` : premier passage de `presenceView` où elle chante, titre ou duo, « redemandera « Je suis là » » ou « présence déjà confirmée » selon `confirmedForTurn`, rien si l'option est coupée ; sans titre à son nom, un titre à rechoisir sur son téléphone).
- Alerte déjà fermée : « Alerte déjà fermée pour … », avec le passage déjà dans KaraFun (`pending`/`tracked`) ou la même suite.
- Personne déjà partie : refus (`ok: false`) qui renvoie à « Réactiver », qui rend ses titres.
- Limites connues : une personne partie sans être marquée, avec plusieurs titres, laisse la scène libre `presenceGraceSec` à chaque manque si personne d'autre ne répond, jusqu'à « Marquer parti » ; un titre rechoisi pendant l'envoi d'un passage ensuite annulé, ou un départ (« Parti » du bar, ou `POST /api/leave`) suivi d'un retour, ou « Vider toutes les chansons », avant que KaraFun ait confirmé le retrait du titre en route, ne suivent pas exactement les règles d'échange : `rollbackUnplayed` peut rendre l'attente d'avant.

### Notifications du téléphone

Demande du gérant du 25 décembre 2026 : « que les notifications se fassent comme une application, pour qu'il ne loupe rien ». Avant, la page affichait elle-même ses notifications : elle ne le pouvait que tant qu'elle tournait, or un téléphone l'endort dès qu'elle est réduite, l'iPhone le premier.

- **Le serveur notifie à la place de la page endormie** (`lib/phone-alerts.js`, envoi par `lib/web-push.js`). Le téléphone s'abonne au geste de la personne (`POST /api/table/alerts`). Sa page se tait dix secondes, ou se dit cachée depuis cinq : le serveur calcule alors, toutes les quatre secondes, la vue qu'elle aurait reçue, et envoie ce qu'elle annoncerait.
- **Mêmes demandes, mêmes mots.** `public/alerts.js` sert à la page et au serveur ; un essai compare les deux mot pour mot, en français et en anglais (`test/client-ui-coverage.test.js`). Un texte annoncé se change là, jamais dans la page seule.
- **Jamais en double, jamais perdu.** Chaque relevé (`x-alerts`) dit l'heure de la dernière vue affichée : une vue rendue juste avant la mise en veille, jamais montrée, ne compte pas. `alerts: true` dans la réponse fait taire la page ; `false` (les envois échouent) lui rend la main. Deux onglets de la même table ne font donc plus qu'une notification.
- **Un rappel, un seul** : une demande affichée puis laissée sans réponse repart en notification une minute après que la page a quitté l'écran. « Plus tard » est suivi par le serveur aussi.
- **Rentré chez soi** : les appels à toute la salle (duos ouverts, Battle) s'arrêtent une heure après la dernière page à l'écran. Une personne partie n'est plus suivie, un transfert vers un autre téléphone coupe l'ancien. La fin de la soirée oublie tous les abonnements (`clearEvening`), même constatée au démarrage : ils sont lus avant (`barListening`).
- **Personne déplacée par le bar** : la notification ouvre la page qui la gère. Tant que son téléphone ne l'a pas suivie, c'est l'ancienne, même fermée (`alertViews`) : elle sait l'y suivre après un déplacement, et après plusieurs quand le témoin du téléphone est celui de la personne (`movedFromTable`). Ensuite, c'est la nouvelle, même jamais ouverte : l'ancienne reste à l'écran pour une autre personne et ne montre plus rien de celle-ci (`follow`). La personne que ce téléphone n'a pas gardée (« Qui le garde ? », déjà un soliste) ne le fait plus sonner (`forget`). Le suivi porte le numéro d'abonnement (`x-alerts`) : sur un iPhone, Safari et l'icône ont chacun leur mémoire, et suivre dans l'un ne dit rien de l'autre.
- **« Prépare-toi » et les titres retirés** sont notifiés comme les messages de duo. Le déplacement à une autre table et l'heure de fermeture restent dans la barre d'infos.
- **Un choix par téléphone** (`kfAlerts`), gardé d'une soirée à l'autre ; la page se réabonne alors seule, sans rien demander. Son numéro d'abonnement (`kfAlertsId`) la fait connaître dès son premier relevé. Le choix et l'autorisation sont relus à chaque usage (`alertsOn`) : sinon, un second onglet les rallumait une fois coupées, et le bouton disait « Désactiver » quand Android avait repris l'autorisation.
- **Le bar n'a rien à régler.** Les clés du serveur naissent à la première activation (`data/phone-alerts.json`) ; perdues, elles sont refaites et chaque page se réabonne.
- **Vérifié le 25 décembre 2026** : envoi réel par le service de Google vers un vrai Chrome, page fermée, affiché en moins de deux secondes. Le parcours entier est dans la suite (`test/phone-alerts-browser.test.js`), les deux services remplacés. Le même jour, le gérant les a reçues sur son iPhone, l'application posée depuis Safari. À vérifier au bar : un Android réel, verrouillé.

### Application installée

Demande du gérant du 25 décembre 2026 : « un install en un clic en mode PWA et en donnant le message aux gens, parce qu'ils ne connaissent pas cette fonctionnalité ». Une fiche, « On te prévient quand c'est à toi ? » (`openAppSheet`, `public/client.html`), mène à l'application et aux notifications.

- **Android : un bouton.** Chrome confie son invite à la page (`beforeinstallprompt`), qui la garde pour « Installer l'application ». Le manifeste n'a pas de `start_url` : l'icône ouvre la page de la table d'où elle vient. Chrome s'en passe sur Android depuis fin 2024, jamais sur un ordinateur : là, comme dans un navigateur qui n'envoie pas d'invite, la fiche ne propose que les notifications.
- **iPhone : trois gestes.** Apple refuse aux sites un bouton d'installation ([position de WebKit](https://github.com/WebKit/standards-positions/issues/619)) et ne notifie que depuis l'écran d'accueil. La fiche montre donc les gestes, là où [le navigateur sait poser l'icône](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable) : Safari, Chrome, Firefox et Edge. Il faut iOS 17.2 : depuis, l'icône reçoit les cookies de ce navigateur, [Safari ou un autre](https://webkit.org/blog/14787/webkit-features-in-safari-17-2/), et le serveur y retrouve ses personnes (`devicePeople`, `restored`). Avant, elle ouvrirait une page sans personne.
- **iPhone, autres navigateurs : la suite dans Safari.** Demande du gérant du 25 décembre 2026, après son essai : inscrit dans Brave, qui ne pose pas d'icône ([demande toujours ouverte](https://github.com/brave/brave-browser/issues/42480)), il a rouvert le lien dans Safari, où son prénom était déjà pris. Brave, Opera, DuckDuckGo, l'application Google et les pages ouvertes par une application (Instagram, Snapchat…) proposent donc « Continuer dans Safari » (`homeScreenStep`).
  - Safari ouvre la même page avec `?suite=` et un code (`POST /api/table/phone/link`). Il gère alors les mêmes personnes (`createPhoneLink`, `openPhoneLink`), avec leurs chansons, et les trois gestes s'affichent aussitôt. L'autre navigateur les garde aussi, « En solo » compris : il y cherche toujours des chansons (ses lectures du catalogue portent ses jetons, `pageTokens`), et elles y comptent encore pour « un prénom par téléphone » (`phoneSharers`, en mémoire seulement).
  - Chaque navigateur garde ses propres cookies. Une première version donnait à Safari ceux de l'autre : la relecture a montré que l'icône d'un autre soir, qui garde les anciens, ne retrouvait plus rien, et qu'un lien envoyé à un ami liait leurs deux téléphones pour des mois.
  - Safari gère déjà quelqu'un ce soir (le gérant s'y était inscrit une seconde fois) : il gère les deux. Sauf « En solo », une place par navigateur, ou si « un prénom par téléphone » n'en permet autant ni à l'un ni à l'autre : la page dit alors que la place est restée dans l'autre navigateur.
  - Le code sert une fois (encore une minute, si la réponse s'est perdue), une demi-heure au plus, et ne quitte pas la mémoire du serveur. Lien mort : la page dit où en prendre un neuf (`phoneLink` dans l'état).
  - `x-safari-https://` ouvre Safari depuis iOS 17, sans qu'Apple le documente. Brave demande d'abord l'accord de la personne, et seulement sur un lien touché : le code est demandé avant d'ouvrir la fiche. Si Safari n'est pas venu après trois secondes, la fiche propose de copier le lien, pas avant : qui l'ouvre gère la personne pour la soirée, il n'est pas fait pour être envoyé.
  - Limites connues : une icône qui gère déjà quelqu'un d'autre ne reçoit pas la personne amenée ensuite dans Safari (la supprimer, puis la reposer) ; en solo, si le bar déplace ensuite la personne à une table, Safari et l'icône l'y suivent, l'autre navigateur non.
- **L'installation d'abord, les notifications ensuite.** Une fois l'application posée, Android lui confie les notifications du site, et les perd si elle n'a pas sa propre autorisation. La page attend donc la fin de l'installation : Chrome envoie `appinstalled` une première fois dès l'accord, une seconde quand l'icône est là (30 secondes au plus). Si l'autorisation repart quand même à zéro, la page et l'application la redemandent.
- **Jamais « par défaut »** : tout navigateur exige un geste et un accord pour notifier. La fiche s'ouvre donc d'elle-même, 2,5 secondes après un relevé, une fois par lien de table, chez qui a un titre ou un duo à chanter. Elle attend que la personne ait les mains libres (onglet « Ma table », ni champ, ni fenêtre, ni avertissement) et que ce ne soit pas à elle juste après. Jamais chez qui les a déjà, ou les a coupées. Dans l'application, elle vient dès l'inscription, pour les seules notifications. Ouverte, elle ne retient pas une page qui suit une personne déplacée, sauf pendant l'installation.
- **D'une soirée à l'autre**, l'icône garde l'adresse du premier soir, morte depuis. Le refus (403) porte alors `place`, l'adresse de ce soir, si un témoin de ce téléphone (cookie) y désigne déjà une personne présente : même règle que `devicePeople`, un autre téléphone n'apprend rien (`devicePlace`). L'iPhone ne recopie les témoins qu'à l'installation : chaque inscription pose donc les deux, celui des tables et celui d'« En solo », qui gardent leur valeur d'une soirée à l'autre et repartent pour un an (`setPhoneCookies`). L'application restée ouverte redemande quand elle revient à l'écran. Un lien mort ne laisse aucune étape dans l'historique (`enterNav`) : Retour y ramènerait, donc à la place, sans jamais quitter. Limite connue : une personne que le bar fait passer d'une table à « En solo » n'y retrouve son téléphone que lorsqu'une de ses pages l'y suit ; une icône ouverte pour la première fois avant cela ne la trouve pas.
- **Scanner un QR dans l'application** (demande du gérant du 26 décembre 2026 : « est-ce que j'ai la possibilité de rescanner un nouveau lien de table ou solo ? »). Avant, il fallait passer par l'appareil photo, Safari, puis revenir à l'icône. « Scanner un QR » est le bouton de « Lien périmé » et un lien en bas de « Ma table », dans l'application seulement : ailleurs, l'appareil photo suffit.
  - **Le lecteur** : celui du téléphone quand il existe (`BarcodeDetector`, Chrome sur Android), sinon le paquet npm [`qr`](https://github.com/paulmillr/qr), que l'iPhone utilise toujours. Choisi le 26 décembre 2026 : sans dépendance, licence MIT ou Apache 2.0, entretenu (dernière version en septembre 2026), 51 Ko compressés, chargés au premier scan seulement. `jsQR`, plus connu, n'a pas eu de version depuis 2021 ; sur les mêmes images il lit un peu mieux un QR très incliné, mais met 0,2 s par image contre 3 ms. Le `qr-scanner` de Nimiq repose sur lui ; `zxing-wasm` demanderait d'ouvrir la politique de contenu au WebAssembly.
  - **Ce qui s'ouvre** (`karaokePage`) : une page `/t/<table>/<secret>`, de cette adresse, directement ; un QR imprimé une seule fois (`/q/`) demande l'accès du soir sans quitter l'application, car sa page est hors de la portée `/t/` ; d'une autre adresse, en `https` seulement, montrée avec un bouton, jamais d'office. Tout le reste, « Ce n'est pas le QR d'un karaoké. »
  - **La caméra** s'éteint dès que la fiche se ferme ou change, ou que la page passe derrière ; elle se rouvre d'un geste. Refusée, absente ou prise, la page le dit et propose la photo du QR.
- **Un autre bar** a une autre adresse : l'icône n'y trouvera jamais rien, et « Lien périmé » ne le promet plus. Sur iPhone, `x-safari-https://` ouvre la page dans Safari, où elle propose sa propre icône ; un lien ordinaire resterait dans l'application, sans pouvoir la poser.
- **L'icône porte le nom du bar** (`withBarName` dans `server.js`) : titre de la page pour l'iPhone, `name` et `short_name` du manifeste pour Android. Plus de 12 lettres : sans son article, le téléphone coupe le reste. Ni `id` ni `start_url` dans le manifeste : ils changeraient l'identité des applications déjà posées sur Android. Les icônes déjà posées gardent leur nom. Bar sans nom : celui de l'application chez l'hébergeur (`appName`), sinon « Karaoké ».
- **Et son logo** (demande du gérant du 26 décembre 2026 ; le micro sans logo). L'iPhone lit `apple-touch-icon` dans la page reçue : un PNG de 180 px au fond plein, car le transparent y devient noir. Le serveur ne sait pas dessiner, et une bibliothèque d'images n'aurait servi qu'à cela : c'est la page du bar qui dessine les trois PNG (`icons` dans `public/bar-logo.js`) et les envoie, juste après l'enregistrement du logo, ou à sa première ouverture pour un logo d'avant (`barIconMissing`). D'ici là, ou si le logo est illisible, le micro. En assistance, elle n'envoie rien. Le dessin entier tient dans le carré arrondi de l'iPhone, et dans le rond de 80 % d'Android pour 192 et 512 px. L'adresse (`/bar-icon/…`) suit le contenu ; une icône déjà posée ne change pas. La page du bar prend le logo et garde son nom, « Page du bar ». Les notifications portent le logo aussi (`icon`), sauf celles que l'iPhone affiche avec l'icône de l'application.
- **Le même soir, personne changée de table** : l'icône ouvre toujours la première, où elle ne gère plus personne. Le relevé porte alors `place` aussi, et la page dit « Ta place et tes chansons de ce soir sont ailleurs. », avec « Ouvrir ma place ». Dans l'application seulement, et sans y aller d'office : sur Android, un QR scanné ouvre aussi l'application, peut-être pour inscrire quelqu'un à cette table.
- **Lien périmé rouvert** sans place ce soir (icône, ancien QR, favori) : la même page dit « Lien périmé », ou suit la personne que le bar a déplacée. Avant, le téléphone affichait la réponse technique du serveur. Rien n'y reste de la dernière lecture, ni chanson en cours, ni Battle, ni message (vu à la fin d'une soirée jouée sur KaraFun, le 25 décembre 2026).
- **À vérifier au bar** : « Scanner un QR » dans l'icône d'un vrai iPhone et d'un vrai Android (les essais filment un vrai QR avec la fausse caméra de Chromium, `test/qr-scan-browser.test.js`) ; l'installation sur un vrai Android (les essais jouent l'invite de Chrome, que Chromium n'envoie pas sur un ordinateur) ; sur un vrai iPhone, le passage de Brave à Safari et l'icône posée depuis Chrome. Celle posée depuis Safari marche sur l'iPhone du gérant (25 décembre 2026).

### « Déjà chantées » (28 décembre 2026)

Un habitué retrouve dans le « Catalogue » les chansons que son téléphone a chantées dans ce bar, un autre soir ou ce soir, et les redemande d'un geste (`lib/sung-songs.js`, `noteSung` dans `server.js`). La file et la rotation n'en savent rien.

- **Une liste est à un téléphone, jamais à un prénom.** Deux Julie au bar, ou Max qui signe Dédé un autre soir : un prénom mélangerait ou perdrait. Le téléphone est reconnu par `karaoke_device`, qui dure un an ; seule son empreinte est écrite.
- **Une seule personne par téléphone la remplit** (`person.homePhone`) : la première inscrite normalement par lui et encore là. « Ajouter une personne sans téléphone » ne la remplit jamais (`noPhone`), sinon la liste du téléphone deviendrait celle de la table. La personne garde sa liste quand le bar la renomme ou la déplace, et quand un autre téléphone la reprend. Limite acceptée : après « Continuer dans Safari » ou une reprise, le nouveau navigateur ne montre pas la liste ; le lien personnel sert à cela.
- **Une chanson compte** finie, après 30 secondes sur scène au moins (`SUNG_MIN_MS`). Passée, retirée, essai du guide, Battle ou titre ajouté dans KaraFun : non. Titre et artiste sont ceux de KaraFun. Un duo compte pour les deux téléphones et suit les corrections du bar (`settleSung`). Table partie ou fin de soirée en pleine chanson : les listes sont relevées avant que les personnes disparaissent (`keepSungPhones`). Un duo corrigé après le départ d'un chanteur ne lui retire rien.
- **Ce qui est gardé** : dans `data/deja-chantees/`, à part de la soirée, 100 chansons au plus par liste, avec la date de la dernière fois. Avec elles, les prénoms donnés et les soirs venus (« Habitués », plus bas). Ni table, ni adresse. Rien dans les exports, les statistiques ni le rapport à l'hébergeur. Une liste ou un téléphone sans visite pendant douze mois est effacé (`sweep`, chaque jour).
- **Le lien personnel** (`/deja-chantees#<secret>`) est reçu par la page, pas par le serveur : ce qui suit `#` ne part ni dans une demande, ni dans un journal. L'ouvrir ne lie rien ; il faut toucher « Retrouver mes chansons ». Les deux téléphones lisent alors la même liste, cinq au plus ; deux listes déjà remplies se réunissent. Effacer sur un téléphone laisse la liste à l'autre ; effacer sur le dernier l'efface pour de bon, et le lien avec.
- **Une panne du disque** ne gêne pas la soirée : la liste manque, la file continue, et le journal n'en garde que le code de l'erreur.
- **Titre retiré de KaraFun** : la page le cherche avant de l'ajouter et le dit. Recherche en panne : la chanson part comme elle est dans la liste.
- **Absent** d'une soirée unique, qui ne garde rien. En démonstration, voir « Habitués ».
- **Mesuré** avec 60 téléphones inscrits et 1 000 listes de 100 chansons : `/api/state` répond en 0,6 ms comme avant (médiane), la mémoire ne bouge pas (95 Mo). Le premier relevé d'un téléphone prend 10 ms de plus, une fois : sa visite est écrite sur le disque.

### « Habitués » (29 décembre 2026)

Le bar voit qui revient, dans « Repères », et réunit deux fiches quand un client a changé de téléphone (`everyone`, `card`, `join`, `split`, `rename`, `discard` de `lib/sung-songs.js` ; `/api/staff/regular…` de `server.js`). Avant, il ne voyait rien : un client sans son ancien téléphone ni son lien repartait de zéro.

- **Une fiche est à un téléphone, et rien ne se réunit tout seul** (sauf si son téléphone le prouve par sa clé, voir « Une clé, une personne »)**.** Les prénoms changent et les homonymes existent : c'est le bar qui reconnaît la personne. Même soir sur les deux fiches : la page prévient que ce sont sans doute deux personnes, sans l'interdire.
- **Réunir ne mélange pas les listes.** `reunions.json` dit quelles listes sont à la même personne ; chacune garde ses chansons, et la lecture les additionne. Un geste est une seule écriture : une coupure le laisse fait ou pas fait. « Séparer » rend donc à chacun exactement ce qu'il a chanté, même depuis la réunion. Une part sans aucune chanson (le nouveau téléphone, tout juste réuni) s'efface en étant séparée, avec son renvoi : son téléphone ne montrerait plus rien à effacer. Le ménage efface de même une liste sans chanson que le bar n'a réunie à personne. Cinq téléphones au plus. Le lien personnel, lui, mélange pour de bon, comme avant : c'est le chanteur qui le demande.
- **Une soirée** va de 4 h à 4 h, à l'heure du bar : elle compte une fois, même avec deux téléphones ou deux « Nouvelle soirée ». Elle compte dès la première chanson finie ; les listes d'avant prennent les dates de leurs chansons. « Sont revenus » compte ce soir dès l'inscription, comme la ligne de la personne, et encore une fois partie (`back`) ; sa fiche dit seulement les soirs chantés.
- **Personne sans chanson** : absente de la liste, mais le bar peut la choisir ce soir depuis sa ligne de « Repères ». C'est le cas courant du nouveau téléphone.
- **Prénoms** : les cinq derniers. Celui que le bar corrige reste devant, et n'est pas changé par une inscription suivante.
- **Le chanteur le sait et décide.** Une ligne à l'inscription ; dans sa liste, ce que voit le bar. « Ce n'est pas moi » défait une réunion. Il efface de ce téléphone, ou de tous. Retirer sa dernière chanson efface aussi la fiche. « Ne plus rien garder » efface et tient les soirs suivants (`refus-`), jusqu'à « Garder mes chansons » ; réunie par le bar, sa part disparaît aussi chez l'autre. « De tous mes téléphones » emporte ce que le bar a réuni : la page rappelle d'abord « Ce n'est pas moi ».
- **Journal** : le geste, jamais le prénom.
- **Revenir à la version d'avant** (v4.11.1) garde toutes les chansons et ne rouvre pas les listes effacées. Elle ignore les réunions et les refus : chacun n'y voit que les siennes, et elle garde de nouveau les chansons d'un téléphone qui a refusé. Remettre la v4.12.0 rend les deux et efface ce qui a été gardé malgré un refus (à la visite du téléphone, ou au ménage). Les prénoms et les soirs notés peuvent se perdre.
- **Absent** d'une soirée unique, comme « Déjà chantées ».
- **En démonstration** (`--demo`), tout marche, pour l'essayer sans KaraFun (demande du propriétaire du 29 décembre 2026) : `lib/demo-regulars.js` pose douze fiches fictives sur un disque en mémoire. Rien n'est écrit dans `data/` ; arrêter le programme ou « Supprimer toutes les tables » remet les douze fiches de départ. Le premier inscrit qui porte un de ces prénoms retrouve sa fiche : Léa, par exemple, est à sa « 5e soirée ». Sauf Hugo : il a « changé de téléphone », le bar le réunit. Le téléphone dit que tout s'efface à la fin, et ses deux témoins durent 12 heures ; un témoin déjà posé par une vraie soirée à la même adresse n'est pas touché.
- **Mesuré** avec 60 téléphones inscrits et 2 000 fiches de 40 chansons, avant et après : `/api/state` 0,9 ms et `/api/staff/state` 96 ms des deux côtés (médianes), mémoire 95 Mo. La liste du bar se lit par paquets de vingt fiches, à l'ouverture de « Repères » seulement : 0,2 s, et un téléphone n'attend pas plus de 40 ms pendant ce temps.

### Revenir, et se faire reconnaître (30 décembre 2026)

Demande du propriétaire : noté parti, il a rescanné un QR et restait bloqué ; revenu par un autre navigateur, il était une nouvelle personne.

- **Scanner un QR, c'est être de retour**, même si le bar a noté la personne partie (`comeBack`, `revivePerson`). Même fiche, mêmes passages, ses titres rendus. Une page restée ouverte, rechargée, restaurée avec ses onglets ou lancée par son icône n'est pas un scan (`freshScan`, `scan: false`) : elle montre « Je suis toujours là », en solo comme à une table. QR de table rescanné : retour d'office si une seule personne de ce téléphone est partie et aucune présente ; sinon, un bouton par prénom. À une table, il faut une place libre. Un téléphone écarté par une reprise ne redevient jamais le sien.
- **Ses chansons reviennent avec lui** (`lib/left-songs.js`), pour un retour par QR, par bouton ou par « Réactiver ». Le départ garde les titres et l'attente faite (`person.leftSongs`), sauf pour les personnes d'une soirée précédente. Au retour, chaque titre repasse par les règles d'un ajout, puis le début d'attente est posé à « maintenant moins l'attente faite » : l'absence ne compte pas. L'ordonnanceur n'est pas modifié. Attente plus courte que l'avance d'une demande, après un passage : le repère est la première fin de passage qui suit, donc au plus un passage de perdu, jamais de gagné. Un duo revient en solo. Un titre que KaraFun n'a pas encore rendu attend, puis reprend la tête (`settleReturns`) ; joué quand même, il ne revient pas. Parti de lui-même, ses titres déjà dans KaraFun y restent.
- **« JP est parti tout à l'heure. C'est toi ? »** : sur un autre navigateur, le prénom d'une personne partie ce soir de la même table ou d'« En solo » pose cette seule question à la place du refus (`takeBack`). L'ancien navigateur ne la gère plus. Ce qu'elle chante va toujours à sa liste, que ce navigateur ne montre pas (`handed`).
- **Refusé par le propriétaire** : faire reconnaître quelqu'un en lui demandant une chanson qu'il a déjà chantée. Ne pas le reproposer.
- **Même navigateur, un scan suffit** (demande du propriétaire du 31 décembre 2026 : « Il scanne le qr code et direct ça le connecte vu qu'il a déjà été connecté avant »). `whoArrives` dit qui arrive : sa personne de ce soir, sinon son prénom habituel. QR de table : `/api/state` donne `direct` (`ready`, `wait`, `later`) et la page envoie `POST /api/table/known/back` ; QR « En solo » et d'événement : dans leur ouverture (`arriveHere`, `nameArrival`).
  - La liste naît à l'inscription (`visit`, `joined`), encore sans soirée ni chanson : « Habitués » ne la montre pas, et « 2e soirée » se compte comme avant. « Retirer » la garde.
  - Déjà inscrit ce soir : sa place passe là où est le QR (`moveArrival`, `moveToTable` avec `by: 'self'`), jamais une deuxième personne. Suivent celles que ce téléphone est seul à gérer (jamais une reprise par code), si toutes ont la place ; sinon elles restent. Les personnes parties restent à leur table (`stay`). Une chanson en route vers KaraFun (duo, ou envoi) : il attend. Entre deux groupes « En solo » : il reste dans le sien. `movedFrom.self` distingue ce geste d'un déplacement par le bar : son ancien QR « En solo » le ramène.
  - Seulement un scan : `freshScan`, vieux de dix minutes au plus, page à l'écran. Une page rechargée, rouverte, restaurée ou lancée par son icône montre « Te revoilà ! », le prénom écrit et un bouton. La page d'un QR imprimé (`/q/`) transmet l'heure du scan (`kfScan`).
  - « Ce n'est pas toi ? » (`arrivals`, `undoArrival`, `POST /api/table/known/undo`) : jusqu'à la première chanson choisie ou le premier passage. Le téléphone est alors prêté pour la soirée (`lentPhones`, en mémoire) : rien d'automatique, aucun prénom écrit, et la personne suivante ne prend pas sa liste, sauf si elle donne le prénom habituel. Ses scans la suivent (`borrowers`) tant qu'elle est seule sur ce téléphone ; à deux, rien ne bouge seul et chacun redonne son prénom.
  - Une liste se partage (lien personnel, fiches réunies) : chaque téléphone garde son dernier prénom (`ownName`), sinon un scan inscrirait l'un sous le prénom de l'autre.
  - Jamais en soirée unique ou fictive, à la table d'essai, ni pour une place reprise par code (`handed`).
  - Retrouvé par sa clé sans personne ce soir : inscrit aussitôt (`knownJoin`).
  - Limites : un lien de table ouvert depuis un message ne se distingue pas d'un scan. Un redémarrage du serveur oublie « Ce n'est pas toi ? ».
- **L'icône d'un iPhone** a ses propres témoins : elle rejoint la liste de la personne qu'elle ouvre, ou la rejoindra à sa première chanson (`alsoPhone`). Une reprise par code ou par lien ne relie rien (`handed`) : un ami peut dépanner.
- **« Te retrouver aussi sur un autre téléphone ? »** (`lib/passkeys.js`, `/api/table/known/…`) : une clé WebAuthn gardée par le téléphone mène à une liste. Au choix de la personne, jamais nécessaire : une carte dans la page, jamais une fenêtre, dès sa première chanson choisie, après la proposition des notifications (au plus tard après son premier passage). Elle reste tant qu'il n'a pas répondu ; « Non merci » vaut pour ce téléphone (`kfKnown`), un petit lien reste. Fermer la fenêtre du téléphone n'est pas une réponse. Elle n'est proposée qu'à la personne à qui est la liste de ce téléphone (`listOwner`), sur une adresse HTTPS.
  - Reconnu, le navigateur rejoint sa liste, puis sa place de ce soir : où qu'elle soit s'il est présent, ici seulement s'il est parti. Une liste se partage (lien personnel, fiches réunies, téléphone prêté) : `keyPlace` ne rend une place que si c'est bien la personne de la clé, sinon seulement le prénom. Un navigateur qui gère déjà quelqu'un d'autre ne reçoit que la liste.
  - **Une clé, une personne** (demande du propriétaire du 30 décembre 2026 : JP dans un navigateur, Jean-Pierre dans l'autre, deux personnes). La création nomme toutes les clés du bar, 64 au plus (`keysToExclude`) : le téléphone qui en a déjà une refuse d'en faire une deuxième, et la carte dit « Ce téléphone est déjà connu ici ». Un gestionnaire de clés peut ignorer cette liste : la ligne « Déjà fait dans un autre navigateur ? On te retrouve » reste donc visible sur la carte, puis sous les chansons, tant que le bar a une autre clé (`known.others`).
  - Clé vérifiée sur la page d'une personne inscrite : même prénom, réunion directe ; autre prénom, « JP, c'est toi ? » (`sameOffers`, dix minutes, puis `POST /api/table/known/same`). Depuis cette page, la demande au téléphone ne nomme que les clés qui ne sont pas déjà les siennes, ou qui mènent ce soir à une autre fiche (`keysToFind`, `allowCredentials`) ; au-delà de 64, aucune liste. Oui : les listes sont réunies comme par le bar (`join`, défait par « Séparer »), et les deux fiches de ce soir n'en font qu'une (`makeOne`, `lib/one-person.js`) : le prénom et la place de cette page, les titres des deux, les passages additionnés, le dernier passage le plus récent, la plus ancienne attente. Jamais avant la meilleure des deux places. Non (`apart`) : plus rien ce soir.
  - **Un navigateur que sa clé a déjà fait reconnaître n'a plus rien à prouver** (`provenBack`) : un QR solo neuf (`openSoloInvitation`) ou un QR de table (`POST /api/table/known/back`, au scan seulement) y fait passer sa place, dans les deux sens. Jamais après une simple réunion faite au bar, ni par le QR de l'événement privé.
  - Téléphone prêté : la question porte parfois sur la personne à qui il l'a prêté. « Non » mène alors au prénom de sa clé : sa liste si c'est le même, sinon « JP, c'est toi ? ». Réinscrit sous un autre prénom là où sa clé sert à quelqu'un passé ailleurs (`lentHere`) : la ligne seule, pas de clé à créer.
  - Tant qu'une des deux a un titre dans KaraFun ou une voix dans une Battle, la réunion attend (`sameAs`, plusieurs fiches possibles, `settleSame`) : un titre rendu par KaraFun remettrait les compteurs d'avant. Un duo de l'une redevient un solo, comme à un départ.
  - Limites : qui dit « Oui » sans voir la ligne, avec un gestionnaire qui ignore la liste, reste deux personnes jusqu'à ce qu'il la touche. Les statistiques de la soirée comptent encore les deux inscriptions. Une réunion de ce soir ne se défait pas.
  - Cinq clés par personne. Une clé suit sa liste : réunie, elle mène aux deux ; effacée, elle part. « Séparer » laisse la clé à la liste qui l'a créée. Une clé suffit à garder une fiche sans chanson.
  - Visage ou code non exigés par le serveur (`userVerification: 'preferred'`) : hors de Safari, l'iPhone ne le certifie pas toujours. iOS 26.2 dit aussi à tort qu'il ne sait pas le faire : la page pose deux questions (`readKnown`).
- **Limite acceptée** : qui connaît le prénom d'une personne partie peut reprendre sa place de ce soir. Le bar le voit, et peut donner un QR de reprise.

### Alertes et version affichées au bar

- Les alertes du bar se ferment une à une ; l'avis de changement de nom KaraFun (après environ 2 minutes de refus du nom habituel) est aussi effacé côté serveur.
- La version affichée au bar vient de `build-info.json` (écrit par `PREPARER-KIT-BAR.ps1`, version de la publication et commit) ; depuis les sources, du dernier tag publié avant le commit (`git describe`, `readBuildInfo()` dans `server.js`), sinon de `package.json`.

### Réglages de KaraFun

Demande du gérant du 25 décembre 2026 : prévenir quand un réglage de sa fiche a été activé ou désactivé par erreur, pour tout ce que KaraFun transmet. La fiche est dans [GUIDE-BAR.md](GUIDE-BAR.md#les-réglages-de-karafun).

**Ce que KaraFun transmet** (relevé du même jour, KaraFun et KaraFun Stage 3.15.0, un réglage basculé à la fois) :

- `remote.PreferencesUpdateEvent` : `askOptions` est « Demander les options », `singerRotation` est « Rotation des chanteurs » (KaraFun Stage, et KaraFun avec KaraFun Pro : la liste se voit sur la fiche du gérant, jamais essayée ici faute de Pro ; un KaraFun sans Pro ne l'a pas). `remote.PermissionsUpdateEvent` : les droits de la file, et d'elle seule.
- Rien pour « Démarrer en pause », le double-clic, le QR code et la musique d'attente, dans les deux logiciels, ni pour la bannière défilante de KaraFun Stage : ils restent « à vérifier à l'œil ». « Démarrer en pause » ne se devine pas : un titre que le bar lance dans KaraFun donne les mêmes messages.
- Rotation activée, même un administrateur reçoit `manageQueue: false`, et KaraFun refuse un retrait (`Error` de type 3). L'ajout, la lecture et « Passer » marchent.
- Quand la rotation change, KaraFun Stage envoie en moins de 10 ms les préférences, puis sa file, puis les droits. Activée, elle met les titres qui attendent « Hors rotation » : la file reçue est vide, et le titre du lecteur ne reste que dans l'état. Désactivée, ils reviennent dans la file avec le même `queueId`.
- La liste au-dessus de la file de KaraFun Stage : « File d'attente » change seulement l'affichage, sans message ; seul « Désactiver la rotation des chanteurs », puis « Confirmer », coupe la rotation.
- Sans abonnement qui règle les permissions, tout participant reçoit tous les droits, comme un administrateur : aucune alerte n'est possible.

**Règles des alertes** (`KaraFunBridge#settingsIssues`, `kfSetting` dans `public/staff.html`) :

- Seulement sur une valeur reçue, strictement `true` ou `false`. Champ absent, KaraFun déconnecté, droits pas encore reçus : `null`, donc aucune alerte ; une alerte fermée le reste après la coupure.
- Une seule à la fois, la plus grave d'abord : rotation, administrateur, invités, « Demander les options ». Les suivantes sont rappelées dessous. Elle prévient ; elle n'arrête ni l'envoi, ni la soirée.
- Droits et préférences arrivent dans deux messages : `manageQueue` refusé seul ne dit rien pendant 2 s (`SETTINGS_SETTLE_MS`). Les droits reçus pendant la rotation (`rotated`) ne disent rien des invités, même une fois coupée, tant que KaraFun n'en a pas renvoyé.
- Les textes reprennent les mots de KaraFun et ne disent que des conséquences vérifiées.

**Titres « Hors rotation »** (`KaraFunBridge#_noteHidden`, `hiddenInKaraFun` dans `server.js`) : un titre absent de la file reçue passait pour joué ou passé, et son chanteur perdait sa chanson. Ceux qui attendaient quand la rotation a été activée restent suivis, sans verdict ni retrait annoncé, jusqu'à la première file reçue une fois la rotation désactivée. Ils ne retiennent pas l'envoi des suivants. Celui du lecteur reste le prochain. Une Battle qui attend suit la même règle (`syncBattle`) : elle n'est pas donnée pour terminée. Limite : après un redémarrage de l'application, ou « Reconnecter » pendant une coupure, rotation toujours activée, un titre « Hors rotation » passe pour passé. Vérifié sur KaraFun Stage le 25 décembre 2026, avec un titre puis une Battle qui attendaient ; ce que Stage en fait à la fin d'une chanson ne l'est pas.

**Rappel de début de soirée** (demande du gérant du même jour) : « Démarrer en pause » et « Afficher le QR Code sur l'écran » sont obligatoires et ne se voient pas dans les messages. Un bandeau gris, sous les alertes, les rappelle à chaque nouvelle soirée.

- `startReminder()` rend `journal.startedAt` tant que `settings.startReminderDone` n'a pas cette valeur ; « C'est bon » (`/api/staff/start-reminder/done`) l'écrit, et la sauvegarde la garde avec la soirée.
- La clé est le début de la soirée, pas son identifiant : une soirée découpée le matin garde le sien, et le rappel doit revenir.
- Ni `bootId`, ni la mémoire du navigateur : fermé sur un appareil, il l'est sur tous, rechargement et redémarrage compris.
- La page envoie le début qu'elle affichait : si une nouvelle soirée a commencé entre-temps, le serveur refuse (409) et le rappel reste.

### Battle

#### Proposer et voter

- La Battle se propose depuis la page client avec **jusqu'à trois titres** : trois créneaux numérotés toujours visibles, et un seul titre suffit pour « Lancer le vote », comme au serveur (demande du 18 décembre 2026 : trop de Battles partaient avec un seul titre, faute de savoir qu'on pouvait en proposer plusieurs ; le gérant veut montrer la possibilité, pas imposer trois titres).
- Un créneau vide ouvre le catalogue, champ de recherche vidé mais sans curseur, pour que le clavier du téléphone ne cache pas les pochettes (`browseForBattle`, `battlePickMode` ; retour du gérant du même jour) ; le titre touché remplit le créneau et rouvre la proposition (`chooseSong`), qui n'a plus sa propre recherche (même jour, suite : deux gestes avant de pouvoir taper) ; « Ton vote » est gardé d'une ouverture à l'autre (`battleVoteChoice`).
- Chaque personne inscrite et nommée dispose d'une voix, même sans chanson ; elle choisit un titre ou « Pas de Battle ».
- Une personne qui arrive ou donne son prénom pendant le vote vote aussi (lot L : `syncBattleElectorate()` appelle `BattleVote#admit` après chaque action et avant chaque vote ; personne n'est retiré, une personne partie garde son droit).
- Depuis v0.2.0, le vote dure un temps réglable (**15 minutes** par défaut depuis le 4 octobre 2026, de 1 à 120, compte à rebours visible) et se décide **avec les votants** : il faut au moins **5 votants** (réglable ; en dessous de ce nombre d'inscrits, la salle ne peut pas proposer de Battle et le bouton est masqué) et plus de voix pour la Battle que pour « Pas de Battle ».
- Les résultats par titre sont affichés en direct ; le titre le plus voté gagne, à égalité le premier proposé.
- Le vote se clôt dès que tout le monde a voté, et le bar peut le clore.
- La pause entre Battles (**30 minutes** par défaut depuis le 4 octobre 2026) part de la **fin de la Battle** (ou de la clôture d'un vote échoué).
- Le bar peut aussi lancer une Battle sans vote sur un titre du catalogue (`/api/staff/battle/launch`), sans délai pour lui mais avec la pause après.

#### Lancer et finir

- Le bouton Lecture du bar lance une Battle prête en tête de KaraFun (`remote.PlayRequest`), y compris une Battle créée dans KaraFun.
- Une Battle crue partie que KaraFun garde dans sa file, rien sur scène (état « lecture » sans titre à la fin du titre d'avant, qui fait passer la tête de la file pour la scène ; soirée du 17 décembre 2026, où « Lecture » répondait « La Battle est déjà en cours. » et le bar devait la lancer sur le PC), repasse en `queued` après `BATTLE_SETTLE_MS` (`BattleVote#automationHeldBack`, journal `battle.automation` « queued ») : « ▶ Lancer la Battle » la lance de nouveau depuis la page du bar.
- Le bar reçoit une alerte.
- Le logiciel tente l'ajout en mode Battle seulement si la télécommande l'autorise ; sur la vraie installation testée, **KaraFun a refusé la permission Battle**.
- L'application annonce immédiatement le refus et passe à l'organisation manuelle dans KaraFun.
- Ne pas relancer aveuglément l'ajout après une incertitude d'accusé de réception.
- Le bar laisse rejoindre les participants et démarre la Battle lui-même.
- La lecture automatique ne doit ni démarrer la Battle, ni lancer aussitôt le titre suivant après les résultats.
- Une Battle ajoutée directement dans KaraFun doit également entraîner cette pause.
- « Passer » : KaraFun annonce un instant le titre suivant en lecture (état 4), le charge (2), puis attend (3), relevé le 27 décembre 2026. À la fin naturelle : 1 et 4 ensemble, dans un ordre qui varie, puis 3 une seconde après. Un titre qui en suit un autre sans avoir été vu en 2 ou 3 n’est donc sur scène qu’après 3 s dans l’état 4 (`_startInDoubt`, karafun.js), sinon il comptait comme chanté.
- Reprise : KaraFun ignore « Lecture » reçue pendant le chargement du titre et le garde en pause (état 3, relevé le 25 décembre 2026). `syncBattle` la redemande une fois, après `BATTLE_SETTLE_MS`.

#### Droits des invités de KaraFun

- Le QR natif Battle de KaraFun peut donner accès à la télécommande : **tester les permissions KaraFun Pro depuis un téléphone invité avant de le montrer au public** ; le compte de l'application doit garder ses droits d'administration.
- Droits des invités encore ouverts (demande du 18 décembre 2026) : un administrateur reçoit tous les droits (`ADMIN_RIGHTS`, relevé du 6 novembre), si bien que la file ne voit ceux des invités que lorsqu'elle n'est pas administrateur. Le dernier relevé (`{ rights, seenAt }`) est gardé une fois administrateur, et oublié avec un autre code ; l'alerte dit alors de la fermer si c'est déjà fait.
  - Deux alertes rouges en tête de la page du bar : ce relevé (`guests` de `settingsIssues`) et `foreignSongs`. Même geste demandé : ne laisser coché que « Voir la file d'attente ».
  - `foreignSongs` (`noteForeignSongs` dans `server.js`) : titres apparus dans KaraFun sans passer par la file, hors Battle, copie de relance ⏮, essai du bar et titres déjà là à la première vue.
  - Les trois derniers, vidés en fin de soirée, journal `karafun.foreignSong` sans prénom.
- Pas de connexion témoin en invité pour lire leurs droits en continu (écartée le 25 décembre 2026) : ce serait un second participant dans KaraFun, avec ses propres coupures et reprises à tenir.

#### Mode Battle dans KaraFun

- Le mode Battle dépend du titre (journal KaraFun du 10 octobre) : `{ id: 1, caption: 'Battle' }` pour un titre à une voix guide, un numéro par voix pour un duo (« Sarà perché ti amo » : `{ id: 2, caption: 'Angela Brambati' }`, sa première voix).
- Un numéro inconnu du titre est accepté sans erreur mais KaraFun ajoute la chanson normale, sans option. C'était le cas, jusqu'au 25 décembre 2026, de tout titre à voix nommées jamais passé par la file : elle demandait toujours le numéro 1.
- KaraFun donne les modes de chaque titre dans `songMods`, joint à ses recherches et à ses listes (relevé le 25 décembre 2026).
  - Sous-type 1 : une voix ; 2 : toutes, que la file ne demande pas. « Les démons de minuit » : numéro 2, « Images » ; un duo peut commencer au numéro 1 comme au 2.
  - `catalogBattleMod` (`catalog.js`) garde le premier mode d'une voix ; `rememberBattleSongs` le range pour la Battle, sans l'envoyer aux téléphones.
  - Essayé sur KaraFun le même jour avec un titre à une voix, un duo et un titre à voix nommées : les trois sont partis en Battle du premier coup.
- `isBattleItem` reconnaît tout mode `data.battle.subtype` 1 ; `battleModFor(songTracks)` déduit le mode des voix guides nommées ; le pont garde le mode de chaque titre vu.
- `battleModForSong` choisit, dans l'ordre : le mode d'une vraie Battle vue dans KaraFun, celui du catalogue, celui déduit des voix, « Battle » ; `addBattle` l'envoie. Les modes du catalogue sont en mémoire : après un redémarrage, un titre pas encore recherché reprend les deux derniers choix.
- Copie normale attribuée (`switchPlainBattleCopy` dans `server.js`) : passée une fois en mode Battle par `KaraFunBridge#setBattleMode`, rien n'est retiré ; sans mode meilleur, refus de KaraFun ou sans réponse dans les 15 s, la demande échoue avec la consigne au bar (passer le titre en mode Battle dans KaraFun, ou le retirer et fermer la demande ; copie déjà lancée : la laisser finir), et la Battle faite dans KaraFun est confirmée.
  - Passée une fois en mode Battle par `KaraFunBridge#setBattleMode` : `remote.SetQueueItemOptionsRequest` avec le seul mode, droit « Gérer la file d'attente ».
  - Sa réponse arrive par `battle-mode-answer`, à part des réglages de titre.
  - `BattleVote#noteModeSwitch` garde la cible, journalisée en `battle.automation` « mode ».

#### Bouton « Rejoindre la Battle »

- `battleForPhone` (`server.js`, utilisé par `publicState` et par les réponses de `POST /api/table/battle/propose` et `/vote`) retire `automation` des vues des téléphones, que seule la page du bar lit, et ne garde que les électeurs et votants de la table (de la personne seule pour un groupe individuel).
- Elle y ajoute `joinUrl` (`battleJoinUrl()`, demande du 26 octobre 2026) : `https://www.karafun.fr/<CODE>`, le code télécommande saisi au bar, seulement pour un téléphone qui gère au moins une personne nommée et pas partie, et seulement tant qu'une Battle (`isBattleItem`) est sur scène ou en tête de la file de KaraFun une fois la scène libre (`upcoming[0]` sans titre en cours : pas pendant le titre d'avant, KaraFun montre alors son QR), ou au départ de la Battle, y compris KaraFun déconnecté (coupure, redémarrage de l'application : sa file n'est plus lue, le suivi garde son dernier état).
  - `null` avant (vote, envoi), après, en démo, sans code, pour un téléphone sans personne présente et nommée, et jamais dans l'état du bar.
  - *un téléphone qui gère au moins une personne nommée et pas partie* : `presentManaged(managed)` : ce sont les personnes dont `GET /api/state` a reçu la clé, personnelle ou de la table (`token`, `x-person-tokens`), et la seule personne qui propose ou vote pour les réponses de `propose` et `/vote`.
  - Une lecture de la table avec le seul secret de son QR, le même d'une soirée à l'autre, n'a pas le code.
  - *au départ de la Battle* : `battleStarting()` : suivi `playing`, `queued` qui patiente quand KaraFun la retire de sa file avant d'annoncer sa lecture, ou Battle que KaraFun nomme hors de sa file pendant son chargement et son annonce, y compris montée à la main, suivi `manual` ou `failed`.
  - Elle retient aussi « Lecture » et la lecture automatique du titre resté dans la file.
- La page des clients en fait le bouton « Rejoindre la Battle » (carte « Sur scène », nouvel onglet `target="_blank" rel="noopener"`, « À la fin de la Battle, appuie sur ← Retour pour revenir ici. ») ; quand le lien disparaît, page cachée : notification « Battle terminée » (si autorisée, et seulement si la page a vu la Battle sur scène, `stage.kind === 'battle'` : une Battle retirée avant son lancement n'est pas « terminée » ; étiquette propre à chaque Battle, `battle-end-<id>`) qui ramène sur la page, puis « Te revoilà ! » au retour d'une page cachée pendant la Battle (`renderBattleJoin`).
- KaraFun déconnecté (`karafun.ready === false`) : la page garde le bouton sans conclure à la fin.
- Sans notifications, le retour repose sur « ← Retour » et « Te revoilà ! » ; avec, le serveur envoie « Battle terminée » même page endormie (voir « Notifications du téléphone »).
- Le lien arrive une fois le titre d'avant terminé, jamais pendant (décision du gérant) ; la page du bar rappelle à l'étape « Battle prête dans KaraFun » (hors démo) de vérifier les permissions des invités avant.
- Pas de « rescanne le QR de ta table » : aucun QR imprimé, une table pleine refuse un nouveau navigateur ; le retour repose sur l'onglet d'origine.
- À vérifier au bar : droits des invités de la télécommande KaraFun (le lien est celui de la télécommande) ; affichage de la notification sur les téléphones ; délai entre le retrait de la Battle de la file de KaraFun et l'annonce de sa lecture (au-delà de 1,5 s, `BATTLE_SETTLE_MS`, le suivi conclut `after` : le bouton disparaît le temps que KaraFun l'annonce, sans notification).

### Lignes de la File du bar

Demande du 18 décembre 2026 : sur PC, même à 1920 px, « Premier passage » était réduit à « Pr », titres et interprètes coupés.

- À partir de 651 px, chaque passage occupe deux lignes de la grille de `.queue-item` : `.person-cell` (prénom, table, repères « inactif ») puis `.queue-tags`, sortie de la cellule du nom, dont les badges passent à la ligne (seul un badge plus large que la colonne prend les « … ») ; les autres cases couvrent les deux lignes, et `.song-cell` y met le titre (`.song-main`, deux lignes au plus) puis l'interprète, sans le « · » de `.song-sep`.
- Chanteur et titre ont des colonnes égales.
- Au téléphone (650 px et moins), rien ne change : badges cachés, « titre · interprète » sur une ligne.
- À toutes les largeurs, le nom n'est plus borné à 45 % (60 % avec ✎) : la table garde sa part (27 %).
- Mesuré en navigateur par `staff-idle-layout` (badges entiers et interprète sous le titre sur PC).

### Retours du premier essai réel (v0.4, 2 octobre 2026)

- Bouton Retour d'Android géré par l'historique du navigateur (onglets, sélections du catalogue, fenêtres ; second appui rapide pour quitter depuis l'écran de départ).
- « Pas prêt » (`Scheduler#deferPassage`, champ `deferral` de la personne, porté par le titre comme `presenceRetry`) : le passage laisse passer `remaining` chansons sans perdre son tour, puis devient `reservedNext` dans `_commit`, jamais juste après un passage où chante l'une de ses personnes (il attend alors le suivant).
  - Le report attend aussi l'invitée acceptée du duo (`_deferralWaitsFor` : invitation, duo ouvert, demande de duo, report remis depuis un état gardé par `_restoreDeferral`), et le passage annoncé n'attend pas le report d'un autre où l'une de ses personnes n'est que l'invitée (`_heldFor`).
  - `_forecast` et `select()` le respectent.
  - Un titre déjà dans KaraFun en est retiré (`pullFromKaraFun`, restauré par `restorePulled` avec `rollbackUnplayed(requeue)` ; même chemin pour une priorité du bar avant un titre chargé, voir plus haut).
- Un duo improvisé noté par le bar retire de KaraFun le titre suivant déjà chargé du partenaire et libère toute annonce le concernant.
- « Relancer depuis le début » : copie du titre en position 1 puis `NextRequest`, suivi transféré à la copie, refus si KaraFun la place ailleurs (**position 1 non vérifiée sur la vraie installation**).
- Demandes de duo sur le titre d'un autre (`song.duoRequests`, acceptation par l'auteur, direct à la même table ; deux envois par personne et par titre en dix minutes, `DUET_SENDS_MAX`, compte jamais sauvegardé, neuf à chaque ouverture d'un appel).
- Heure de fermeture (`settings.closingAt`, décalage par le bar ; depuis le 11 octobre, les ajouts ne sont plus jamais refusés : la fermeture arrête seulement les envois et les lancements, `CLOSING` ne reste que pour les propositions de Battle).
- Paroles et Spotify (« Battle, paroles et Spotify », plus haut).
- Pause Battle courte après refus (`rejectedCooldownMs`, 5 min).
- Recette : `test/defer-turn.test.js`, `test/lyrics-spotify.test.js`, `test/client-v04-ui.test.js`, `test/bar-feedback-v04-api.test.js` (faux KaraFun) et recette navigateur gstack du 2 octobre (`.gstack/qa-reports/`, local).

## Historique et limites constatées

### Accès « En solo » (v0.1.1)

La faille de v0.1.0 venait du QR commun partageable : avec un autre téléphone ou une navigation privée, on pouvait créer d'autres profils. Depuis v0.1.1, le bar remet à chaque personne seule une **invitation personnelle par QR, à usage unique, valable 30 minutes**. Le QR commun ne permet plus l'inscription. Une invitation consommée ou révoquée ne peut plus servir ; une panne d'écriture lors de l'inscription restaure sa validité. Un téléphone solo ne voit et ne gère que son propre chanteur. Le transfert par code reste possible si le téléphone est perdu ou déchargé.

### Battle sur le vrai KaraFun

L'essai sur KaraFun a fait apparaître un refus de permission pour l'ajout automatique en mode Battle. Le code local détecte ce refus, l'affiche au bar et garde la demande pour une Battle créée manuellement. Les tests avec le faux KaraFun couvrent le cas où l'ajout est autorisé et confirmé, ainsi que le refus, les accusés tardifs, les Battles natives et la pause après résultats. Ils ne prouvent pas qu'une installation KaraFun quelconque donnera les permissions nécessaires. Tester les droits du QR natif avant usage public reste indispensable.

### Essai au bar du 29 septembre (v0.2.0)

- Mesures reproductibles (`test/bar-rotation-feedback.test.js`, 25 soirées « table de 10, de 4, de 5, un solo, une chanson chacun et quelques duos ») : l'ancien ordonnanceur local donnait exactement le même ordre en mode personnes et en rotation des tables (165 reprises de table sur 594 passages, séries de 9 ; 100 reprises dans le seul tour des 20 solos).
- La différence ressentie au bar venait de l'ancien optimiseur, qui en mode personnes n'avait **aucune** contrainte de table, et du fait que l'ordre local décidait presque toujours du prochain (fenêtre de 2,5 s, plan invalidé à chaque fin de chanson).
- Le mode « grandes tables » était neutralisé par un tour strict des tables appliqué avant la pondération, et changer de mode effaçait le tour en cours.
- Après correction, en « Chacun son tour » : 74 reprises sur 594 (essentiellement des duos entre tables en fin de liste), 9 dans le tour des solos, série max 2 dans ce tour (depuis le 25 octobre, le tour des solos suit l'ordre d'ajout, tiré au hasard dans ces soirées : autant de reprises que cet ordre, 143 ; 63 ensuite, séries de 6 au plus) ; aucun « deuxième passage avant un premier » dans les trois modes.
- Le nom `FileKaraoke-XXXX` changeait à chaque reconnexion KCS : les droits d'administrateur donnés dans KaraFun étaient donc perdus.
- Il est désormais stable (`data/karafun-login.json`), et l'envoi automatique coupé faute de droits reprend seul à leur retour. Depuis le 25 décembre, KaraFun le rend aussitôt après un redémarrage (« Dialogue avec KaraFun », plus haut).
- **À vérifier sur la vraie installation** : que KaraFun rattache bien les droits au nom (et non à la seule connexion), et que `remote.PlayRequest` démarre une Battle en tête de file.

### Socket.IO

- Le serveur Socket.IO, qui servait le faux KaraFun, est passé à **2.5.1** pour corriger [GHSA-25hc-qcg6-38wj](https://github.com/advisories/GHSA-25hc-qcg6-38wj).
- Depuis l'issue #59, le faux KaraFun parle KCS et ce serveur est retiré ; le client partira à l'étape 2 du retrait de Socket.IO.
- Le client Socket.IO 2.x reste nécessaire à la compatibilité avec la télécommande historique de KaraFun ; une migration vers 4.x exige des essais de protocole, pas une mise à jour automatique des dépendances.
- Ne pas confondre absence d'alerte élevée et preuve de sécurité de l'exposition Internet.

Les alertes acceptées de cette famille sont listées dans [SECURITY.md](SECURITY.md).

## Développement, tests et livraison

### Avant de changer du code

- Lire `AGENTS.md` et `.codex/README.md` avant les changements.
- Le projet impose un parcours gstack adapté (`build-check` pour un bug, après un test ciblé qui échoue, gstack 1.98 ayant retiré `investigate` et gstack 1.103 renommé `verify` en `build-check` ; `qa` pour le navigateur ; `review` avant livraison ; `gstack-*` dans Codex) ; si une compétence ne fonctionne pas, consigner l'échec et la vérification équivalente sans prétendre l'avoir exécutée.
- Le hook Claude Code installe gstack s'il manque (`.claude/hooks/install-gstack.sh`, à la demande de l'utilisateur) et rappelle le parcours à chaque demande ; la porte gstack (`gstack-gate.js` et le hook git `pre-push`) refuse toute modification tant qu'aucune compétence n'a été lancée, puis tout envoi dont le dernier commit de chaque branche n'a pas exactement le contenu relu par `review` (les commits intermédiaires ne sont pas comparés ; détail des hooks dans `AGENTS.md`) ; le hook Codex de `.codex/hooks.json` donne la commande d'installation à Codex et doit être examiné puis approuvé après clonage.
- Pour les tables, duos, présences ou la file : ajouter des régressions ciblées, lancer `node test/run-offline.js`, vérifier l'interface touchée et compléter `RAPPORT-TEST.md`.
- Le plan du 8 novembre (`docs/designs/retours-2026-11-08.md`) se lit dans sa copie annotée, `.gstack/tmp/plan-lu.md`, que `node tools/lire-plan.js` refait en moins d'une seconde : chaque révision d'un bloc accepté y suit l'obligation qu'elle remplace.

### Essais

- Depuis les sources, installer avec `npm ci`, puis lancer `node test/run-offline.js`.
- Des simulations de six tables représentatives et de 60 clients sont dans la suite.
- `npm run demo` et `fake-karafun.js` servent aux essais qui modifient la file.
- **Ne pas utiliser la session KaraFun réelle pour les tests destructifs.**
- Consulter la section la plus récente de `RAPPORT-TEST.md`, en tête du fichier, avant une nouvelle publication.

### Rejeu d'une soirée exportée

`test/rejeu-soiree.js` (retours du 15 octobre) rejoue un export des statistiques avec le vrai ordonnanceur, en mode forcé (choix de l'ordonnanceur à chaque envoi réel, puis passage réel engagé) ou libre (`--libre` : l'ordonnanceur choisit, demandes, départs et durées réels) ; les attentes et l'équilibre sont mesurés par `evening-stats.js`.

- `--avant <révision|dossier>` donne le **bilan avant/après** exigé par `AGENTS.md` pour tout changement de la rotation : la même soirée rejouée par l'ancienne version (extraite à part par un index git temporaire, gardée dans `.git/karafun-rejeu`, les 5 plus récentes) et par la version de travail.
- Copie anonymisée de la soirée du 15 octobre (clés S01… et T1…, mêmes statistiques que l'export complet) : `test/fixtures/soiree-2026-10-15-anonyme.json`.
- Un export qui mêle plusieurs soirées est refusé avant tout rejeu : `--soiree liste` les montre, et `--soiree <k>` rejoue la k-ième, coupée comme au bar (`planSplit`).
- Sans option, le rapport prend les clés S01… et T1… dès que l'export a des prénoms ; `--prenoms` les montre, sortie gardée hors du dépôt et de la PR.
- Les deux côtés sont mesurés par l'`evening-stats.js` de la branche : le rejeu ne voit pas un changement de `computeStats`.
- Le test figé de `test/evening-stats.test.js` le juge, contre `test/fixtures/soiree-2026-10-15-resume.json`, écrit une fois par `test/figer-resume.js` avec l'`evening-stats.js` de 1c15d72 : un écart nomme le champ et ses deux valeurs, et un champ nouveau se range dans `NOUVEAUX_CHAMPS`.

### Workflows et release

- Le workflow « Tests » se lance sur `main` et les PR : sous Windows, il lance les tests hors ligne, teste le hook et le kit portable ; sous Linux, il vérifie les workflows, analyse le JavaScript (`npm run lint`), lance la même suite, dont la couverture doit atteindre 95 % des lignes, puis construit l'image Docker et la vérifie par `test/verifier-image.sh` et `test/verifier-deploiement.sh`.
- Le workflow « Release » se lance sur un tag `v*` ou manuellement depuis `main`, refait les tests, construit le ZIP et l'image (linux/amd64 et linux/arm64), puis publie le SHA-256 du ZIP et l'empreinte de l'image avec la release.

Pour reprendre ou publier, partir de la dernière branche et du dernier tag effectivement disponibles sur GitHub, relancer les tests, vérifier le kit Windows et la CI, puis télécharger **le ZIP de la release visée** pour le tester sur le PC cible. Ne pas remplacer silencieusement un ancien tag par un code différent. Sur un serveur Linux, la mise à jour suit la section 17 de `DEPLOIEMENT-SERVEUR.md` : sauvegarde, `KARAFUN_PLUS_VERSION` de `deploy/.env`, empreinte de l'image comparée aux notes de la release.

### Durcissement de novembre 2026

- Sur le modèle de RetroGemini, détail dans `SECURITY.md` : Dependabot (`.github/dependabot.yml` : npm, actions, images du `Dockerfile` et Caddy de `deploy/compose.yaml`, avec un délai avant adoption) et la fusion automatique des seuls correctifs mineurs, si GitHub a créé et signé chaque commit de la PR pour Dependabot, jamais Socket.IO et sa pile ni les actions GitHub.
  - Une PR qui ne change que des empreintes d'image du `Dockerfile` fusionne seule aussi (preuve par le diff, #57), et Node, Debian et Ubuntu ne montent que par la veille, d'un seul tenant (test W11).
  - Workflows « CodeQL », « Sécurité » (revue des dépendances, `npm audit`, Trivy sur le dépôt, l'image construite et l'image `latest` publiée, zizmor sur les workflows) et « OpenSSF Scorecard ».
- Règle de la dernière LTS (décision du 6 novembre 2026) : le workflow « Veille des versions » ouvre une issue quand un outil doit remonter. Depuis le 26 décembre 2026, il passe chaque jour et compare aussi KaraFun aux captures du guide (`scripts/guide-captures.json`).
- Depuis le 27 décembre 2026, Playwright, actionlint, Trivy et zizmor vivent dans `tools/navigateur`, `tools/images` et `tools/zizmor`, plus dans les workflows : Dependabot les monte et leurs correctifs fusionnent seuls (`SECURITY.md`, « Outils de la CI »).
- Toutes les actions sont épinglées par SHA, chaque job a ses droits au plus juste et un délai maximal, et « Tests OK » résume les trois jobs de « Tests ».
- La release se construit sans cache et joint un SBOM CycloneDX et des attestations de provenance (kit, SBOM, image).
- `test/workflows.test.js` garde ces règles dans la suite hors ligne.
- Jackson est passé de 2.19.2 à 2.22.4 (failles signalées par Trivy, bilan avant/après identique).
- Sur le VPS, `caddy` garde `NET_BIND_SERVICE` et `DAC_OVERRIDE` (lecture de son `Caddyfile`, que l'agent écrit en 0660), jamais `DAC_READ_SEARCH`.
- Retour à une version précédente depuis la page du bar : liste publiée par l'agent (`versions.json`), choix dans `target.json` écrit avant `request.json` ; tant qu'une soirée est en mémoire (jusqu'à « Nouvelle soirée »), rien avant `FULL_RESTORE_SINCE` (`night-state.js`, v3.9.0), qui ne reprendrait pas toute la file.
  - *qui ne reprendrait pas toute la file* : avant la v3.2.0 : priorités, prochain annoncé et historique des passages perdus.
  - En v3.2 et v3.3 : copie prête d'une relance ⏮ prise pour un titre déjà joué, derniers départs de table et sortie de file notée pendant une alerte de KaraFun ignorés.
  - Une v3.4 ignorerait la fin de soirée automatique et son bandeau.
  - Une v3.5 ne tiendrait plus le compte des solos et duos de la file du bar.

## Exploitation au bar et limites externes

### Ouvrir et fermer

- Sur le PC Windows sans outils de développement, télécharger la dernière release, décompresser le ZIP entièrement, puis ouvrir `KaraFun Plus.exe` dans `karaoke-bar`.
- Il tente de démarrer KaraFun et ouvre la page du bar ; si KaraFun n'est pas trouvé, l'ouvrir manuellement.
- Activer la Télécommande de KaraFun, saisir son code actuel dans la page du bar et vérifier l'état « connecté ».
- Si le code change, le ressaisir ; l'application ne peut pas le découvrir automatiquement.
- `DEMARRER.bat` aide à lire les erreurs de lancement.
- Arrêter via `ARRETER.bat` sur le PC (la page du bar n'a plus de bouton d'arrêt), puis sauvegarder **tout** `data/` après arrêt.
- L'arrêt de l'application ne ferme pas KaraFun et ne vide pas sa file native.
- Sur un serveur Linux, la file reste allumée : à chaque ouverture, ouvrir la page du bar par son lien et cliquer une fois sur « Reconnecter » ; arrêt par `docker compose stop app`, sauvegarde par `deploy/sauvegarde.sh` hors soirée (`DEPLOIEMENT-SERVEUR.md`).

### Accès des téléphones

- Pour un essai local, les téléphones sont sur le même Wi-Fi que le PC.
- Avec le kit Windows, pour la 4G/5G, il faut un **domaine HTTPS stable et un tunnel nommé** vers `http://127.0.0.1:3001` uniquement.
- Ne publier ni le port 3000 ni son lien de gestion ; sur un serveur Linux, depuis Internet, la page du bar ne passe que par Caddy, en HTTPS et derrière le mot de passe du bar ; l'administrateur garde le tunnel SSH vers `127.0.0.1:3000` (`DEPLOIEMENT-SERVEUR.md`).
- Employer ensuite le domaine HTTPS pour tous les QR clients, y compris sur le Wi-Fi ; sinon leurs accès passent en HTTP.
- Tester les parcours sur téléphone physique et les droits KaraFun Pro avant d'imprimer les QR définitifs.
- La procédure détaillée et les limites sont dans `GUIDE-BAR.md`.
- Pour les personnes seules, le bar génère une invitation individuelle depuis son interface : ne pas afficher un QR commun comme autorisation d'inscription, sauf le QR de l'événement privé quand le bar est privatisé.
- Les notifications exigent l'adresse HTTPS et l'autorisation du téléphone ; le serveur ou le PC doit joindre Internet (« Notifications du téléphone », plus haut).

### Ce qui ne se partage pas

Ne jamais copier dans un échange public `data/`, un journal brut, une clé de gérant, un code KaraFun, un lien QR personnel, `deploy/.env`, une archive de `deploy/sauvegardes/` ni les noms d'hôtes réels du déploiement.

## Déploiement serveur Linux (octobre 2026)

### Raison

Une coupure de courant sur le PC qui faisait tourner la file a arrêté une soirée. La file peut donc tourner sur un VPS Linux, sous Docker, derrière Caddy en HTTPS ; le kit Windows reste publié comme secours. KaraFun reste sur le PC du bar, piloté par sa Télécommande en ligne.

### Mode serveur

- `--server` ou `KARAOKE_MODE=server` (fixé dans l'image).
- La boucle locale n'y donne aucun droit : `GET /` répond 403 sans redirection, l'arrêt par HTTP n'existe pas, l'arrêt passe par SIGTERM.
- Les adresses des QR et de la page du bar viennent de `KARAOKE_PUBLIC_URL` et `KARAOKE_STAFF_URL`.
- La clé du bar est stable (`data/staff-key`, 0600), jamais écrite au journal, lue par `--print-staff-url` et renouvelée par `--rotate-staff-key`.
- L'adresse des téléphones est lue dans l'en-tête `X-Real-IP` posé par Caddy, crue seulement d'un proxy de `KARAOKE_TRUSTED_PROXIES`.
- Les sondes `/healthz` (deux ports) et `/readyz` (port du bar, 200 ou 503) répondent dans les deux modes ; le mode serveur ajoute des textes de la page du bar selon `app.mode`.
- Sans mode serveur, le kit Windows garde ses droits et ses textes.

Toute consigne sur le PC, les `.bat`, le Wi-Fi local ou une clé qui change a sa variante serveur : règle « Cohérence des deux modes » de `AGENTS.md`.

### Livrables

- Un manifeste unique, `livrable.json` (liste « commun » pour l'image et le kit, « windows » pour le kit seul), lu par `PREPARER-KIT-BAR.ps1` et `scripts/preparer-livrable.js`.
- L'image `ghcr.io/jpfroud/karafun-plus:vX.Y.Z` (linux/amd64 et linux/arm64) et `KIT-BAR-KARAFUN.zip` sortent de la même release ; le kit gagne `tools/diag-karafun.js` et `DEPLOIEMENT-SERVEUR.md`.
- Les fichiers du VPS sont dans `deploy/` (`compose.yaml`, `Caddyfile`, `.env.example`, `sauvegarde.sh`, `restauration.sh`) ; le guide pas à pas est `DEPLOIEMENT-SERVEUR.md`.

### Tunnel SSH

Le port du bar n'est publié que sur `127.0.0.1:3000` du VPS. L'administrateur y passe par un tunnel SSH quand Caddy tombe. Spotify se connecte depuis la page du bar en `https://` (demande du 26 décembre 2026) : `spotifyRedirect(req)` rend `KARAOKE_STAFF_URL`, ou l'ancienne `http://127.0.0.1:3000/spotify/callback` pour une page ouverte par le tunnel ; `Host` choisit entre les deux, sans jamais fournir une adresse.

### Mise à jour du serveur

- L'agent de l'hôte (`deploy/update-agent.py`, installé par `deploy/install-update-agent.sh`, hors du dépôt mis à jour) lit les demandes du dossier d'échange `maintenance`, créé dans `deploy/` par l'installation et monté dans le conteneur : `request.json` (identifiant et date, forme inchangée pour les anciennes versions), `target.json` (version choisie, écrite avant la demande par `server-update.js`), et y publie `status.json` et, chaque heure, `versions.json` (releases stables complètes à partir de la v3.1.2).
- La carte « Mise à jour » installe la dernière version ou une version de cette liste, avec la même sauvegarde, le même contrôle de démarrage et le même retour automatique ; une release marquée « Pre-release » n'est plus proposée.
- Conteneurs sans capacité Linux ni élévation de privilèges, Caddy épinglé par empreinte, image sans npm ni yarn.

### Mode hébergé (25 décembre 2026)

Un hébergeur peut faire tourner un exemplaire de l'application par bar (`lib/hosted.js`, [docs/MODE-HEBERGE.md](docs/MODE-HEBERGE.md)). Décisions à garder :

- éteint sans `KARAOKE_HOST_DIR` : un bar qui a son propre serveur ne voit aucun changement ;
- un seul fichier, déposé par l'hébergeur et relu en marche, plutôt que des variables : un message ou une heure de fin change sans redémarrage ;
- le nom du bar proposé cède la place au premier enregistrement du bar ;
- l'annonce de fin de service informe seulement : elle ne ferme ni ne vide la file ;
- limite de chansons atteinte (`allowanceHoldsHead`) : la chanson en cours finit, et un titre déjà dans KaraFun y garde sa place sans partir, ni seul ni par « Lecture ». Il part dès que la soirée est rouverte. Une relance de la chanson déjà comptée reste permise ;
- soirée fermée pendant que des téléphones sont ouverts : la page reconnaît trois réponses de l'hébergeur (docs/MODE-HEBERGE.md), jamais n'importe quel 403, et ne montre alors plus rien de la soirée ;
- le mot « hébergeur » n'est écrit nulle part où le bar le lit : personne ne sait que c'est son abonnement. Une seule ligne sous le titre dit l'état de la soirée, avec un seul lien ;
- message, lien de retour et fin de service ne sont envoyés qu'à la page du bar ;
- l'hébergeur met à jour, donc la carte « Mise à jour » et sa route sont fermées.

### Écran de salle (27 décembre 2026)

Un second écran, que toute la salle lit (`lib/room-screen.js`, `public/ecran.html`). Décisions à garder :

- éteint tant que le bar n'y touche pas : une seule ligne de plus dans « Plus » ;
- lecture seule, avec son propre accès : ni la clé du bar, ni celle d'une table. Il ne reçoit que ce qu'il montre ; les titres des passages suivants n'en font pas partie ;
- le code de quatre lettres ne donne rien par lui-même : c'est le bar qui l'accepte. Le témoin de l'écran est un cookie `HttpOnly`, dont le serveur ne garde que l'empreinte ;
- les heures sont celles de « La file » des téléphones, écrites à l'heure du bar : l'horloge d'un téléviseur est souvent fausse. En pause, l'ordre reste et les heures partent, car elles glisseraient ;
- « Éteindre » ne remontre pas de code tout seul : personne ne veut un code affiché devant la salle ;
- la page des chanteurs dit qu'un écran est allumé.

### Prochain karaoké (27 décembre 2026)

Le bar règle ses jours une fois, et chacun lit la prochaine date (`lib/next-evening.js`, `public/next-evening.js`). Décisions à garder :

- réglage du bar, pas de la soirée : dans son propre fichier, jamais remis à zéro. Absent de la démonstration et d'une soirée unique ;
- rien de réglé, rien d'affiché nulle part ; une date passée ne s'affiche jamais, même sur une page restée ouverte ;
- pendant une soirée, le chanteur lit la suivante, tout en bas de sa page. Rien ne s'ajoute au-dessus de la file ;
- l'heure annoncée est passée et le bar n'a pas ouvert : une heure sans date, plutôt que la semaine suivante ;
- un lien mort et un lien faux reçoivent la même réponse ;
- l'affiche n'a ni QR ni nom de logiciel : un QR sur une vitrine ouvrirait la file à la rue.

### Rapport d'état et assistance (26 décembre 2026)

Pour un hébergeur qui aide ses bars à distance (`lib/report.js`, `lib/assist.js`, [docs/MODE-HEBERGE.md](docs/MODE-HEBERGE.md)). Décisions à garder :

- l'assistance est du mode hébergé seulement. Le rapport existe aussi sur le serveur du bar depuis le suivi à distance (ci-dessous) ;
- `view` regarde, `act` agit : deux listes fermées, jamais « tout sauf ». L'état et le corps de chaque geste sont refaits à partir de champs connus ;
- ne se font jamais à la place du bar : nouvelle soirée, connexion à KaraFun, QR et liens, Spotify, mise à jour, options par défaut, exports. Un code ou une adresse resterait utilisable après l'aide ;
- le bar voit un bandeau qui ne se ferme pas ; la page de la personne qui aide dit toujours si elle regarde ou agit ;
- promesse faite au bar : il voit toujours quand on regarde sa page. Le bandeau et son lien d'arrêt restent visibles et cliquables, page défilée ou fenêtre ouverte ; une fenêtre rend le reste inerte, alors le bandeau y entre (`placeAssistBand`). Seule exception, les questions du navigateur (`confirm`), que la page ne peut pas couvrir ;
- un geste de l'assistance s'écrit au journal sans son contenu (`staff.assist`). Il n'ouvre ni ne prolonge une soirée ;
- le rapport ne contient que des nombres, des dates et des réglages. Préparer des tables n'ouvre pas une soirée ; la table d'essai ne compte pas.

### Suivi à distance d'un bar sur son serveur (26 décembre 2026)

Demande du propriétaire : voir de loin si une soirée va bien chez un bar qui a son propre serveur, sans entrer chez lui (`lib/remote-watch.js`). Décisions à garder :

- le bar accepte d'un geste et arrête d'un geste ; sans accord, aucune requête ne part. Jamais en mode PC ni chez un hébergeur ;
- des nombres et des états, le même objet que la lecture locale. Le relevé d'une soirée (`evening-record.js`) ne part jamais ;
- un seul ordre, installer une version publiée, au vrai calme : trois heures sans geste ni titre. L'application en juge ; la soirée peut être encore ouverte ;
- seul un `410` avec `liaison_coupee` défait l'accord : une panne du service ne le fait pas ;
- pas de variable dans `deploy/.env` : l'agent de mise à jour refuserait la version chez un bar qui ne l'a pas.

### Déconnecter KaraFun (26 décembre 2026)

Demande du propriétaire : il avait fini sa soirée et ne savait pas comment libérer son KaraFun. Décisions à garder :

- « Déconnecter KaraFun » est un choix, pas une panne : gardé avec le code (`data/last-karafun-code.json`), aucune reconnexion automatique, ni alerte ni rappel. Seuls « Reconnecter », « Connecter » ou un autre code donné au lancement le lèvent ;
- la file n'est ni vidée ni fermée, et rien n'est retiré de KaraFun ;
- chez un hébergeur, la fin d'une vraie soirée lâche KaraFun, sa réouverture le reprend. Un essai du téléphone n'est pas une soirée : le guide garde KaraFun ;
- le choix du bar l'emporte sur l'hébergeur, dans les deux sens ;
- une version plus ancienne ignore ce choix et se reconnecte.

### KaraFun fermé ou coupé en pleine soirée (26 décembre 2026)

La chanson qui attendait dans KaraFun disparaissait de la page du bar et des téléphones jusqu'à son retour. Décisions à garder :

- les pages gardent la dernière file lue dans KaraFun (`shownState`, server.js), sous le bandeau rouge ; dès son retour, c'est lui qui a raison ;
- affichage seulement : `analyze()`, qui sert à choisir le passage, à envoyer et à appeler les absents, dit toujours la file de KaraFun vide tant que le lien est coupé ;
- rien n'est gardé après « Déconnecter KaraFun », une soirée fermée chez l'hébergeur, un autre code ou une nouvelle soirée, ni après un redémarrage de l'application pendant la coupure.

**Faux retour** (relevé d'une vraie soirée). KaraFun parti, sa session rend encore à chaque reconnexion la dernière file et le dernier état, puis `AppLeftEvent` 1 à 20 ms plus tard (31 fois sur 31). Après un `AppLeftEvent` ou une fermeture 4220, le pont attend donc qu'une connexion tienne une seconde (`LEFT_TRIAL_MS`, karafun.js) avant de se dire prêt. Avant, un titre partait dans ce vide, et l'envoi automatique restait suspendu jusqu'à « J'ai vérifié la file KaraFun ». Une première connexion et une coupure du réseau restent sans attente. L'arrêt sur un envoi sans réponse, lui, reste voulu : rien n'est renvoyé sans l'avis du bar.

**Ajout « à la fin »** (mesuré le 1er janvier 2027, KaraFun pour Windows 3.15 et pour Mac 2.19). La place envoyée est un rang dans la file de KaraFun, titre en cours compris : 0 prend la scène, même en pleine chanson ; la longueur de la file met à la fin. Au-delà, Windows met à la fin aussi, mais KaraFun pour Mac répond et n'ajoute rien. Windows reçoit donc toujours 99999, sans renvoi ni déplacement : sa fin de file reste juste même si la file change pendant l'envoi. Un KaraFun pour Mac reçoit la vraie longueur de la file (`_endPlace`). Il se reconnaît (`_isMac`) à ses identifiants de titres en majuscules, en minuscules sur Windows, et, avant tout titre, à son pas de tempo de 1, contre 5 sur Windows. Sur Mac seulement : un titre mis dans KaraFun pendant l'envoi n'est pas doublé, le nôtre passe derrière lui (`_checkEndAdds`) ; si la file a raccourci et que rien n'arrive en 8 s, le titre repart une seule fois (`_endAddAnswer`), avant les 15 s qui font passer un envoi en « à vérifier ». Rien de tout cela pendant la « Rotation des chanteurs », qui cache des titres. Pas vérifié : un KaraFun pour Mac avec abonnement, donc avec plusieurs titres en attente.

### Lecture de KaraFun par une page du bar (27 décembre 2026)

KaraFun limite les lectures de sa page par adresse Internet : plusieurs bars derrière un même serveur pouvaient attendre l'heure pleine. Mesuré sur le vrai KaraFun le 27 décembre 2026 :

1. la page de la télécommande porte `Access-Control-Allow-Origin: *` : une page d'un autre site la lit en entier, sans témoin ni référent ;
2. un code faux ou une télécommande fermée redirige vers `/remote-error`, avec le même en-tête ;
3. le lien `wss:` lu depuis une connexion s'ouvre depuis une autre : son jeton n'est pas lié à l'adresse ;
4. chaque lecture par un navigateur est un nouvel appareil pour KaraFun, et un nom tenu par un autre appareil est refusé plus de quinze minutes ;
5. le même lien rouvert garde son nom tout de suite : l'appareil est dans le lien ;
6. un programme qui se fait passer pour un navigateur reçoit une page « Client Challenge ».

Décisions à garder :

- le serveur lit d'abord : lui seul rend à KaraFun son témoin d'appareil, donc son nom et ses droits d'un soir à l'autre ;
- la page du bar lit seulement quand le serveur voudrait lire et n'en a pas le droit ; une fois par demande, jamais en boucle, douze par heure au plus ;
- ne jamais déguiser l'application en navigateur, ni chercher à passer la page « Client Challenge » : c'est un refus ;
- la page du bar rend la page lue, pas son avis : `classifyDiscovery` est seul juge. Le lien ne part que chez KaraFun (`browserLink`) ;
- un cadre isolé lit, pas la page du bar : un `fetch` vers un autre site envoie toujours l'en-tête `Origin`, même sans référent. KaraFun apprendrait l'adresse de la page, et quel bar se sert de la file. La page qui tient la clé n'a pas non plus à pouvoir parler à un autre site ;
- rien sur le PC du bar : son navigateur a la même adresse que l'application ;
- un autre code saisi pendant une connexion qui marche garde la règle d'avant : la connexion reste, l'autre code attend une lecture du serveur.

### Guide « Premiers pas » (26 décembre 2026)

Huit écrans, de la première ouverture à la première chanson (`lib/first-steps.js`, `public/first-steps.js`). Décisions à garder :

- il s'ouvre seul quand rien n'a jamais servi : aucun code KaraFun, aucune personne, aucune soirée, seulement les tables de l'installation. Jamais ailleurs, ni pendant une soirée unique (`S.oneNight`) ;
- il ne relance jamais la connexion à KaraFun de lui-même : KaraFun limite les lectures par heure ;
- la table « Essai » est une table ordinaire, retirée avec sa chanson à la fin de l'étape. Elle ne laisse rien dans la soirée : ni « Derniers passages », ni « déjà chanté ». Ses lignes du journal portent `trial: true`, que les statistiques, l'export et le rapport ignorent ;
- un réglage que KaraFun ne transmet pas n'est jamais présenté comme une détection en attente : l'écran dit que c'est au bar de le confirmer, et le bouton affirme ce qui est vrai (« Oui, c'est coché »). Les réglages que KaraFun montre passent d'abord ;
- mode PC : la clé du bar change à chaque démarrage. Un téléphone n'a une clé durable que s'il touche « Mettre l'icône » (`lib/staff-phones.js`) ; un simple scan expire comme avant. Le QR du bar vise toujours l'adresse du Wi-Fi : l'adresse publique mène au port des clients, fermé au bar ;
- une table a toujours un nombre de places, sinon aucun téléphone ne s'inscrit : celui choisi pour les QR imprimés, 4 tant que le bar n'en a pas choisi (`seat()`, server.js). La Table 1 de l'installation, une table ajoutée d'un toucher et celles d'une nouvelle soirée l'ont donc d'office ; un nombre déjà réglé ne change pas (sauf à la toute première liste de QR imprimés : une table de la liste, vide et à 4 places, prend le nombre choisi), et « En solo » n'en a pas. Les tables se préparent d'abord en QR imprimés une seule fois (`lib/lasting-qr.js`) ; « Créer pour ce soir seulement » reste à côté, et seul pendant une soirée unique ;
- KaraFun sur Windows ou sur Mac : deviné d'après l'ordinateur qui montre la page, gardé à la première étape (`system`), changé d'un bouton sous chaque geste. Sur Mac, « Démarrer en pause » et « Demander les options » sont tous deux au bas du menu « Lecture », en haut de l'écran ;
- lancer la soirée (`launch`) : le choix entre « Lecture automatique » (le nom du bouton, partout) et lancer à la main règle `autoPlay` pour cette soirée seulement ; la lecture automatique reste coupée par défaut et à chaque remise à zéro. Le soir, `launchReminder` (server.js) affiche « Tout est prêt : lance … » tant que la première chanson attend ; un titre sur scène ou la croix le ferme pour la soirée (`settings.launchReminderDone`). Ce qui retient la lecture automatique (vidage, fermeture, Battle, « Je suis là ») le masque ; la table d'essai ne compte pas ;
- KaraFun Stage sur Mac ne montre rien sans compte : le guide y donne le texte, sans image des menus, et dit que les autres images viennent de Windows.

### Essais du mode serveur

`test/server-mode.test.js` et `test/server-mode-startup.test.js` (mode serveur, en bac à sable et en vrai processus), `test/health-routes.test.js`, `test/deploy-config.test.js` (`Dockerfile` et `deploy/`), `test/documentation.test.js` (guide et documents) ; hors de la suite, `test/verifier-image.sh` et `test/verifier-deploiement.sh` (job `image` de la CI).
