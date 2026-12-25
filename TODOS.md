# TODOS

Ce qui reste à faire, et pourquoi ce n'est pas encore fait. Une entrée finie s'efface : l'historique git la garde.

Chaque entrée dit quoi (**What**), pourquoi (**Why**), d'où elle vient et par où commencer (**Context**). La priorité va de P1, à faire dès que possible, à P4, si l'occasion se présente. « Le plan du 8 novembre » est [docs/designs/retours-2026-11-08.md](docs/designs/retours-2026-11-08.md).

**Elles attendent une décision du gérant**, car elles changent ce que voient les chanteurs ou le bar :

- [File d'attente : dire à chacun où il en est, sans montrer l'attente des autres](#file-dattente--dire-à-chacun-où-il-en-est-sans-montrer-lattente-des-autres) (P1)
- [Bilan de rotation : les attentes avant l'équilibre des passages](#bilan-de-rotation--les-attentes-avant-léquilibre-des-passages) (P2)
- [Replier le QR de la table après la première chanson](#replier-le-qr-de-la-table-après-la-première-chanson) (P2)
- [Contraste des boutons principaux](#contraste-des-boutons-principaux) (P3)
- [Contrôle du protocole KaraFun](#contrôle-du-protocole-karafun) (P3)
- [Accord au masculin dans d'autres messages de la page participant](#accord-au-masculin-dans-dautres-messages-de-la-page-participant) (P3)
- [Notifications sur un téléphone verrouillé (Web Push), après un comptage](#notifications-sur-un-téléphone-verrouillé-web-push-après-un-comptage) (P3)
- [Demandes d'une personne passée à une autre table](#demandes-dune-personne-passée-à-une-autre-table) (P3)
- [Étendre l'exclusion d'un appel : nouvelle place, refus « Duo ? » d'avant l'appel](#étendre-lexclusion-dun-appel--nouvelle-place-refus--duo---davant-lappel) (P3)
- [Mot de l'auteur d'un appel de duo : le couper, l'effacer, le corriger](#mot-de-lauteur-dun-appel-de-duo--le-couper-leffacer-le-corriger) (P3)
- [« Annuler » exact d'un déplacement de personnes entre tables](#-annuler--exact-dun-déplacement-de-personnes-entre-tables) (P3)
- [Découper ou rattacher une soirée à la main dans /stats](#découper-ou-rattacher-une-soirée-à-la-main-dans-stats) (P3)
- [Mise à jour du kit Windows sans gestes à la main](#mise-à-jour-du-kit-windows-sans-gestes-à-la-main) (P3)
- [Détail des solos et duos au toucher sur une grande tablette](#détail-des-solos-et-duos-au-toucher-sur-une-grande-tablette) (P3)
- [Notifications sur iPhone : la page en web app de l'écran d'accueil](#notifications-sur-iphone--la-page-en-web-app-de-lécran-daccueil) (P4)
- [« Chercher un autre duo » depuis le message de refus](#-chercher-un-autre-duo--depuis-le-message-de-refus) (P4)
- [Refus motivé des demandes « Duo ? »](#refus-motivé-des-demandes--duo--) (P4)

**Le gérant les a écartées** ; ne pas les reproposer sans demande de sa part :

- [Après l'inscription : « ＋ Chanson » au premier écran](#après-linscription----chanson--au-premier-écran)
- [Zones tactiles de 44 px et textes de 12 px au moins](#zones-tactiles-de-44-px-et-textes-de-12-px-au-moins)
- La phrase qui dit pourquoi un titre recule dans la file (dans [« dire à chacun où il en est »](#file-dattente--dire-à-chacun-où-il-en-est-sans-montrer-lattente-des-autres))

**Les autres peuvent se faire sans demander** : elles corrigent un cas rare, ou ne touchent que le code et ses outils. Un changement de rotation demande toujours son bilan avant/après (`AGENTS.md`).

## Page participant

### Replier le QR de la table après la première chanson

**What:** refermer la carte « Fais scanner ta table » dès que ce téléphone a ajouté sa première chanson, au lieu d'attendre ✕ ou le prochain chargement de la page. Le bouton « Faire scanner ma table » la rouvre, comme aujourd'hui.

**Why:** une fois la chanson choisie, la carte prend encore les deux tiers de l'écran d'un téléphone (443 px sur 664), au-dessus de la file et des demandes. Son texte a déjà servi : les autres ont scanné, ou scanneront avec le bouton.

**Context:** vu en refaisant le parcours d'un chanteur le 24 décembre 2026. Ce n'est pas la proposition écartée le 20 décembre, qui changeait le premier écran : ici, rien ne change avant la première chanson. `inviteOpen` dans `public/client.html` ; `GUIDE-BAR.md` décrit le comportement actuel.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P2
**Depends on:** L'accord du gérant.

### « Chercher un autre duo » depuis le message de refus

**What:** Dans le message « X ne chantera pas « titre » avec Y : « raison » », un bouton qui ouvre la demande de duo ouvert pour ce titre.

**Why:** Après un refus, l'invitant doit aujourd'hui repasser par le menu ⋯ du titre pour chercher un autre partenaire.

**Context:** Proposé et reporté par la relecture du 9 novembre 2026 (X5), pour garder la page aussi légère que possible (demande du gérant). Le flux existe déjà : bouton « Chercher un duo » du titre (`data-duet-open`) et sa confirmation.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Rien.

### Refus motivé des demandes « Duo ? »

**What:** Une étape « Que dire à {from} ? » au refus d'une demande « Duo ? » (quelqu'un qui demande à chanter sur le titre d'une personne), avec des réponses toutes faites propres à ce cas, choisies par le gérant.

**Why:** Après le plan du 8 novembre, « Refuser » ouvre l'étape de la raison pour une invitation, mais refuse d'un appui une demande « Duo ? », dans la même fenêtre. Les trois réponses de G4 parlent de la chanson proposée (« Je ne la connais pas bien », « Trop dur pour moi ») et ne vont pas à un titre que la personne a choisi elle-même.

**Context:** Reporté par la relecture design du 10 novembre 2026 (M14). Le bouton « Duo ? » s'appelle « Proposer un duo à {name} » (`public/client.html`), et la demande n° 1 du gérant parle de « la personne qui invite ». Points de départ : l'étape `decline` de la fenêtre `#attention` (lot B3), `declineWhy` et `DECLINE_TEXT_MAX` (B1), le message `joinRefused` (`public/client.html`), la ligne `duo.joinAnswered` (`lib/scheduler/duets.js`), et la règle du petit mot hors de la sauvegarde (F7, `snapshotNight`). Mêmes essais de fuite que le lot B4, et un code de raison qui ne change plus après la livraison.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Les réponses toutes faites, choisies par le gérant.

### Étendre l'exclusion d'un appel : nouvelle place, refus « Duo ? » d'avant l'appel

**What:** Qu'une personne écartée d'un appel (candidat refusé, invitation refusée, partenaire retiré ou remplacé) ne puisse pas y postuler de nouveau sous une nouvelle place, et qu'une personne dont l'auteur a refusé la demande « Duo ? » sur un titre ne soit pas prise d'office sur l'appel qu'il ouvre ensuite sur ce titre.

**Why:** `excludedIds` retient des identifiants de place (`_excludedFrom`, `lib/scheduler/duets.js`). Une nouvelle place pour la même personne (ajoutée de nouveau à une table, ou « Je pars » puis le QR d'un événement privé scanné de nouveau) a un autre identifiant : elle voit l'appel et peut y postuler. Un départ suivi d'un retour sur la même place garde l'exclusion. Par ailleurs, l'exclusion ne vaut que pour un refus sur un appel déjà ouvert (`answerDuetJoin`) : une demande « Duo ? » refusée avant l'appel ne laisse rien, et `openDuet` crée l'appel sans `excludedIds` ; la personne peut y postuler, et `_settleOpenCall` la prendre à l'envoi si l'auteur n'a pas choisi. Sans gravité dans les deux cas : l'auteur voit la candidature et peut la refuser de nouveau ; `GUIDE-BAR.md` le dit.

**Context:** Relecture de 281cf3b (audit des cas limites, revue transversale). Pistes : retenir aussi le prénom et la table de la personne écartée, au risque d'écarter un homonyme, ou le téléphone qui la gère, au risque d'écarter toute une table qui partage un téléphone ; retenir sur le titre les demandes « Duo ? » refusées (sauvegardées comme `excludedIds`) et les copier dans `excludedIds` à l'ouverture de l'appel, ou seulement les écarter du choix d'office.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Accord au masculin dans d'autres messages de la page participant

**What:** revoir, avec leur traduction, les messages où un prénom ou « tu » est suivi d'un masculin, notamment : « {name} est maintenant géré sur ce téléphone. » ; « {name} chantera seul. » et « tu chanteras seul. » (sans réponse, sans partenaire, sans choix avant le tour) ; « Chanter seul sur {title} » ; « Déjà inscrit ? » et ses variantes ; « Pas prêt », « Pas encore prêt ».

**Why:** à l'inscription, l'accord a été corrigé le 20 décembre 2026 (« {name} est inscrit. » donnait un masculin après n'importe quel prénom). Le même masculin reste dans ces messages, le plus visible juste après un prénom (« {name} chantera seul. »).

**Context:** le 20 décembre 2026, le gérant a fait corriger les textes de l'inscription (« Bienvenue, {name} ! », « {name} a rejoint la table. »). Le reste n'a pas été touché : il n'était pas demandé. Tournures sans accord possibles : « en solo », que la page emploie déjà, pour « seul » ; « Ce téléphone gère maintenant {name}. », sur le modèle de « Ce téléphone ne gère plus {name} ». `public/client.html`, `public/client-i18n.js`, essais `client-ui-coverage` et `client-i18n`.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Une demande du gérant.

### Mot de l'auteur d'un appel de duo : le couper, l'effacer, le corriger

**What:** trois compléments au mot facultatif qu'un chanteur écrit pour la salle en lançant un appel de duo : un réglage du bar pour couper ce champ un soir ; un bouton du bar pour effacer le mot d'un appel sans retirer le titre ; la correction du mot par son auteur sans fermer la demande.

**Why:** c'est le seul texte libre d'un appel, et toute la salle le lit (carte des duos ouverts, « La file », fiche du niveau). Aujourd'hui, un mot déplacé ne s'efface qu'avec le titre (« Retirer » dans la file du bar), et une faute de frappe se corrige en fermant la demande puis en la relançant, ce qui fait de nouveau sonner la salle.

**Context:** le gérant a demandé cette note libre le 20 décembre 2026 (« cherche une voix féminine »). Faite au plus simple : 80 caractères, texte brut (`shortText` de `lib/scheduler/common.js`, la règle du petit mot d'un refus), gardée avec l'appel (`song.duet.note`, puis `duet.call.note` pour la rendre à la réouverture), jamais écrite au journal de la soirée (`duo.openRequested` porte `note: true`). Les prénoms sont déjà un texte libre vu de toute la salle : le risque n'est pas nouveau. Relevé par la relecture du plan (seconde opinion, remarque 5).

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Une demande du gérant, ou un premier abus constaté un soir.

### Demandes d'une personne passée à une autre table

**What:** Sur la page d'une table, signaler les demandes (« Je suis là », invitations, votes) des personnes que ce téléphone gère et que le bar a déplacées vers une autre table.

**Why:** Après une scission, un téléphone qui gère des personnes des deux tables ne voit que les demandes de la page ouverte (plan du 8 novembre, C3) : la personne déplacée peut rater son « Je suis là ».

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (section 11). Le message de C3 le dit, et « Ouvrir sa page » ouvre la page de l'autre table dans un nouvel onglet. Il faudrait que la page lise aussi l'état de l'autre table, avec le jeton copié par `follow`, et mette ses demandes dans `pendingActions()` (`client.html`).

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Suivre un téléphone après plusieurs déplacements de table

**What:** Garder la liste des tables quittées par une personne, pas seulement son dernier déplacement (`movedFrom`), pour qu'un téléphone resté sur la première table la suive aussi après A → B → C.

**Why:** Dans le plan du 8 novembre (C3), ce téléphone oublie la personne et passe par le QR de reprise du bar.

**Context:** Cas accepté par la relecture n° 3 du 9 novembre 2026 (point 1.8) : deux déplacements de la même personne avant que son téléphone ne suive sont rares. `relocated` et `POST /api/table/person/follow` comparent `movedFrom.tableId` à la table présentée ; une liste courte des tables quittées, sauvegardée avec la soirée (`night-state.js`), suffirait. Les règles d'accès ne changent pas : jeton valable, accès de la table présentée tant qu'elle est ouverte, personnes parties ignorées. « En solo » n'est plus concerné depuis le 25 décembre 2026 : le cookie du téléphone prouve d'où il vient. Cette liste relève `FULL_RESTORE_SINCE`, donc bloque en pleine soirée le retour à la version précédente : à faire avec une version qui le relève déjà.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Rien.

### Suivi d'une personne déplacée : cas rares laissés par les relectures

**What:** Huit cas, avec une piste pour chacun.

1. Deux onglets de la même table : chacun garde sa copie des refus (`kfRefused`) et des jetons (`kfPeople`), et peut effacer ceux de l'autre. Piste : relire le stockage avant chaque écriture.
2. Un refus est attaché à la personne, pas au déplacement : une page fermée avant la décision, rouverte après un nouveau déplacement, refuse ce nouveau suivi. Piste : `/api/state` donnerait `movedFrom.at`, et le refus noterait ce déplacement.
3. Table quittée fermée, ou nouveau QR, pendant une saisie : la page suivie ne s'ouvre pas d'office (« Ouvrir sa page » reste). Piste : rappeler `openFollowed` à la fermeture de la fiche ou à la sortie du champ.
4. `tools/dans-le-depot.js` ne résout pas un lien symbolique pendant : rien n'est écrit dans le dépôt, mais `mkdir` échoue sur un `ENOENT` brut au lieu du refus. Piste : `fs.lstatSync` puis `readlinkSync`.
5. « Qui le garde ? » peut être posée alors que ce téléphone a déjà un soliste actif, ce que seul le serveur sait : le choix finit alors en QR de reprise pour chacun. Piste : `/api/state` le dirait.
6. Un refus 403 arrivé juste avant le nouveau QR n'est pas gardé : la page suivie ne s'ouvre pas. La question ne vibre qu'une fois par onglet, et un suivi réussi juste après le retour de la personne à cette table oublie son jeton. Piste : refus gardés à l'accès mort, clé de la question faite de ses personnes, suivi abandonné si la personne revient.
7. Une page chargée avant une mise à jour faite en pleine soirée ne suit pas un déplacement. L'installation se fait bar fermé (`GUIDE-BAR.md`) ; sinon, un en-tête annoncerait le suivi.
8. Cases sans essai : suivi vers une table en cours au nouveau QR (succès, 403, panne, mise à jour), suivi « En solo » pendant une mise à jour, suivi vers une table derrière un `SOLO_DEVICE_USED`.

**Why:** Chacun est rare et se rattrape (QR de reprise du bar, « Ouvrir sa page »). Aucun n'ouvre une page à une autre personne ni ne perd un titre.

**Context:** Relectures `review` du 30 novembre 2026 (PR #79). Les cas les plus gênants des mêmes relectures sont corrigés : second déplacement depuis « En solo », lien créé avant un déplacement, table au nom déjà pris, réponse 403 d'un relais prise pour un lien mort.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Notifications sur un téléphone verrouillé (Web Push), après un comptage

**What:** D'abord, compter par soirée les téléphones qui ont autorisé les notifications, sans prénom ni identifiant dans le journal, et montrer ce nombre dans les statistiques. Ensuite, si ce nombre le justifie, envoyer les demandes et les messages de duo par Web Push (clés du serveur, abonnement par téléphone, envoi par le serveur), pour qu'ils arrivent aussi téléphone verrouillé ou page fermée.

**Why:** Le service worker du plan du 8 novembre (F2a) n'affiche une notification que tant que la page vit en arrière-plan (Chrome Android, ordinateurs). Un iPhone n'en reçoit aucune : Safari ne les donne qu'aux web apps de l'écran d'accueil, et la page n'en est pas une (entrée « Notifications sur iPhone : la page en web app de l'écran d'accueil ») ; un téléphone verrouillé ne reçoit rien (F2b). Le gérant ne veut rater aucune demande.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (F2c) : infrastructure nouvelle (clés, abonnements, services de push des navigateurs), hors du rayon du plan. Le comptage dit d'abord si l'effort sert : sans téléphones qui autorisent, Web Push n'atteindrait personne. Points de départ : `public/sw.js` (F2a), `systemNotice` (`public/client.html`), et « La page des chanteurs » de `GUIDE-BAR.md`. Mode serveur seulement : en mode PC, la page des chanteurs est en HTTP sur le Wi-Fi du bar, où le navigateur refuse notifications et push ; le dire pour les deux modes (AGENTS.md).

**Effort:** L (humain) / M (Claude Code + gstack)
**Priority:** P3
**Depends on:** L'accord du gérant, puis le comptage.

### Notifications sur iPhone : la page en web app de l'écran d'accueil

**What:** Rendre la page des chanteurs installable sur l'écran d'accueil d'un iPhone (manifeste en `display: standalone`, icône), et y reprendre les personnes de ce téléphone, pour que les notifications du lot B y arrivent.

**Why:** Après le plan du 8 novembre (B4, B5), un iPhone ne reçoit aucune notification : Safari ne les donne qu'aux web apps de l'écran d'accueil, et la page n'en est pas une (ni manifeste ni `apple-mobile-web-app-capable`, `<head>` de `public/client.html`).

**Context:** Reporté par la relecture ingénierie du 10 novembre 2026. Une web app de l'écran d'accueil a son propre stockage, séparé de Safari : elle n'aurait ni les jetons des personnes (`kfPeople:…`) ni les réglages des notifications, à reprendre par le QR de reprise ou un code. Même installée, une page en arrière-plan s'arrête vite sur iPhone : l'entrée « Notifications sur un téléphone verrouillé (Web Push), après un comptage » décrit l'autre chemin. À vérifier sur un vrai iPhone, au bar.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Le choix fait pour « Notifications sur un téléphone verrouillé (Web Push) ».

### Une seule alerte par demande quand deux onglets de la même table sont ouverts

**What:** Quand un téléphone a deux onglets ouverts sur la même table (QR scanné deux fois), ne faire sonner qu'une fois une notification que les deux onglets montrent.

**Why:** Chaque notification porte `renotify` (`systemNotice`, `public/client.html`), pour qu'une demande qui revient sonne même quand la précédente est encore dans le volet. Mais les onglets ne partagent ni `announcedActions` ni `sessionStorage` : chacun montre chaque notification, et le téléphone sonne deux fois.

**Context:** Relectures de f33419d et de 0524e65. Réserver `renotify` aux retours vus par l'onglet ne suffit pas : il ne distingue pas un doublon d'un autre onglet d'une notification d'un tour précédent, et une présence ratée finit par retirer le titre (`presenceMaxSkips`) : d'où le choix de toujours alerter. Deux pistes :

- un `BroadcastChannel` par table qui laisse un seul onglet notifier, avec une relève quand Android gèle cet onglet en arrière-plan ;
- l'heure de la dernière notification de chaque étiquette dans `localStorage`, lue et écrite sous `navigator.locks.request(tag, …)` : deux onglets cachés, dont Chrome aligne les minuteurs, la liraient sinon en même temps.

Firefox et Safari ignorent `renotify` : y fermer la notification précédente avant d'en montrer une nouvelle la ferait sonner aussi.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Rien.

### Une seule notification par appel dans le volet de son auteur

**What:** Quand la fenêtre des candidats revient pour un nouveau candidat ou parce que le titre devient le prochain envoyé, remplacer sa notification précédente au lieu d'en ajouter une.

**Why:** Son étiquette suit `ring` (`requestsOf`, `public/client.html`) : l'auteur, le titre, l'heure du candidat le plus récent et `:next`. Chaque nouveau candidat et `:next` donnent donc une nouvelle notification, et les précédentes restent dans le volet tant qu'on ne les touche pas. Un appel de dix à quinze minutes avec cinq candidats peut en laisser six, davantage si un candidat retire sa candidature puis la renvoie (deux envois au plus en dix minutes, `DUET_SENDS_MAX`).

**Context:** Relecture de 0524e65 (audit des cas limites). Une étiquette de notification fixe par appel (`pick:<auteur>:<titre>`), avec `renotify`, remplacerait la notification en sonnant encore à chaque nouveau candidat, ce qui reste voulu. Seule l'étiquette change alors : la clé d'annonce (`announcedActions`) et celle de « Plus tard » (`item.key`), tirées de `ring` comme elle aujourd'hui, gardent le candidat le plus récent et `:next`, sans quoi un nouveau candidat ne serait plus annoncé et ne ferait plus revenir une fenêtre remise à plus tard. Sur Firefox et Safari, qui ignorent `renotify`, il faut d'abord fermer la notification précédente (`registration.getNotifications({ tag })`), sinon elle y est remplacée sans bruit.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Rien.

## Bar

### Contrôle du protocole KaraFun

**What:** À la connexion, vérifier la version de KaraFun et les messages de sa télécommande. Une version ou un message inconnus font passer la file en mode manuel (envoi et lecture automatiques coupés), avec un bandeau au bar qui dit pourquoi.

**Why:** La file suit un protocole que KaraFun ne documente pas (Socket.IO 2.x). Une mise à jour de KaraFun qui le change ferait des envois faux ou perdus en pleine soirée, sans que le bar le sache.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (F11). Points de départ : `karafun.js` (`KaraFunBridge` et la détection des réglages pris en charge), `karafun-state.js` (`analyzeState`), les essais `test/kcs-protocol.test.js` et `test/kcs-connection.test.js`, et la règle d'AGENTS.md sur Socket.IO 2.x. Essais sur le faux KaraFun (`fake-karafun.js`) ; jamais d'essai destructif sur la vraie télécommande sans avoir vérifié son code actuel (CLAUDE.md). Même règle dans les deux modes.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Duo défait pendant un envoi que KaraFun n'a pas confirmé

**What:** Quand le bar vérifie un envoi que KaraFun n'a pas confirmé et constate que le titre n'y est pas, rouvrir l'appel à toute la salle pour un duo défait pendant cette vérification (refus, retrait ou départ de l'invité), comme avant l'envoi.

**Why:** Tant que le bar n'a pas vérifié l'envoi, le titre compte comme en route vers KaraFun : un refus ou un départ de l'invité le laisse en solo, sans appel rouvert. Si KaraFun ne l'avait pas reçu, le titre revient dans la file en solo, alors qu'en « Duos uniquement » le gérant veut un nouvel appel (retours d'essai du 7 décembre 2026).

**Context:** Relevé par l'audit des cas limites de la relecture du 7 décembre 2026 (passe 12) et laissé en limite : il faut un envoi sans accusé de KaraFun (15 s) ou un redémarrage pendant l'envoi, puis un départ ou un refus de l'invité avant la vérification du bar, et un titre que KaraFun n'avait pas reçu. Points de départ : `recoveredPending`, `sendingEntryId()` et la route `POST /api/staff/reconcile-pending` de `server.js` ; `sendingRule`, `Scheduler#_mayReopen` et `leaveSentDuet` de `lib/scheduler/duets.js` (ce dernier ne rouvre jamais). Il faudrait garder le duo défait avec l'envoi (`pending.sel`, sauvegardé avec la soirée), puis le rouvrir quand la vérification trouve le titre absent, avec ses avis et sa ligne `duo.openReopened`.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### « Annuler » exact d'un déplacement de personnes entre tables

**What:** Un bouton « Annuler » de quelques secondes après un déplacement, qui rend l'état exact d'avant (tables, groupes et historique de rotation).

**Why:** Aujourd'hui, défaire un déplacement se fait par un déplacement en sens inverse. La table d'origine revient alors comme une table nouvelle pour la rotation : son historique de groupe n'est pas restauré.

**Context:** Proposé (X2) puis reporté par la relecture du 9 novembre 2026. Il faut un instantané pris avant le déplacement (`lastGroup`, `roundGroups`, `firstCycle`, `recentGroups`, `tableServeCounts`, `groupDepartures`, reçus des titres envoyés). Il ne doit être rendu que si rien n'a bougé depuis (aucun passage, aucun autre geste), sur le modèle de l'annulation des changements manuels (`canUndoManualChange`).

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** L'accord du gérant. Un aller-retour sans ce bouton ne fait perdre personne (bilan C6 du 30 novembre 2026, cas 5 : 18 indicateurs égaux).

### Mise à jour du kit Windows sans gestes à la main

**What:** Un script du kit, lancé depuis le dossier du kit neuf, qui arrête l'ancien kit (`ARRETER.bat`), copie son dossier `data` avant le premier lancement du kit neuf, remplace les raccourcis de `KaraFun Plus.exe` et garde l'ancien kit tel quel ; et le même script en sens inverse pour le retour arrière.

**Why:** En mode PC, installer une version ou revenir à la précédente demande cinq gestes PowerShell (plan du 8 novembre, « Ordre de travail »). Un raccourci oublié relance l'ancien kit le soir suivant, et un premier lancement du kit neuf avant la copie crée un `data` vide.

**Context:** Relevé par la relecture DX du 10 novembre 2026 (mise à jour et retour arrière). Le kit n'a aujourd'hui aucune procédure de mise à jour : « Mettre à jour » de `GUIDE-BAR.md` décrit les gestes à la main, et DEPLOIEMENT-SERVEUR (§19) refait un kit neuf depuis une archive du serveur. Le script reprendrait la vérification de `KIT-BAR-KARAFUN.zip.sha256` du §19 et ne toucherait jamais au `data` d'origine.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** L'accord du gérant.

### Détail des solos et duos au toucher sur une grande tablette

**What:** au-delà de 900 px (tablette tenue en largeur, écran tactile), ouvrir le détail des solos et duos d'une ligne de la File d'un toucher, comme le menu ⋯ des petits écrans.

**Why:** depuis le 1er décembre 2026, sous 900 px, le détail (heure et durée du dernier solo et du dernier duo) est en tête du menu ⋯ de la ligne ; au-delà, seul « S2 D1 » se voit au toucher, le détail restant dans l'infobulle de la souris.

**Context:** `public/staff.html`, `queueRow` (`stageInfo`, `stageBadge`) ; `public/app.css`, `.row-info` et le menu `.row-actions` (sous 900 px).

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Un bar qui utilise une tablette de plus de 900 px.

## Statistiques

### Découper ou rattacher une soirée à la main dans /stats

**What:** Dans la page des statistiques, « Séparer la soirée ici » et « Rattacher à la soirée précédente ».

**Why:** La réparation automatique ne coupe qu'aux frontières de 8 h du matin. Deux soirées le même jour, ou un après-midi privatisé suivi d'une soirée, restent dans un seul journal.

**Context:** Proposé et reporté par la relecture du 9 novembre 2026 (X4). La réparation automatique (`EveningJournal.repair`, lot A4 du plan) garde l'original dans `data/soirees-originales/` ; un outil manuel devra réutiliser ce découpage (lignes reportées, identifiants déterministes, écritures `.tmp` puis renommage) plutôt que d'en écrire un second. Risque : une chirurgie manuelle des archives, à réserver au bar. Il doit aussi rattacher une soirée découpée alors qu'elle était en cours : sa copie d'origine n'a pas la suite, et le retour à l'original (DEPLOIEMENT-SERVEUR, §18) ne la couvre pas.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** L'accord du gérant.

### Script d'export des indicateurs de résultat

**What:** Un script qui lit les exports des soirées et donne, soirée par soirée : la part des invitations de duo expirées sans réponse, le délai entre l'arrivée d'une personne et son premier titre demandé, le nombre de Battles proposées et de duos ouverts, et le nombre de « Pas prêt ».

**Why:** L'avant/après du plan du 8 novembre se mesure en pixels et en mots. Ces indicateurs disent si les pages servent mieux le bar : moins d'invitations perdues, un premier titre demandé plus tôt, plus de duos et de Battles.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (F10) ; la note finale au gérant les cite. Les événements existent déjà au journal : `duo.invited` et `duo.inviteExpired`, `person.joined` et `song.requested`, `battle.proposed`, `duo.openRequested`, `defer.requested`. Le script donne aussi le nombre d'invitations de duo par soirée (`duo.invited`) et sépare les duos ouverts selon leur bouton (`duo.openRequested`, champ `fromCatalog` : vrai pour « Qui veut chanter en duo avec moi ? », passé sous « Plus de choix » au jalon 2, faux pour « Chercher un duo », passé dans « ⋯ »), pour voir, avant et après le jalon 2, si ces replis font baisser les duos. Les paroles ouvertes n'ont pas de ligne au journal et ne se comptent pas : « Voir les paroles » reste visible dans la fiche d'un titre (E5). Comparer les mêmes indicateurs sur les soirées d'avant et d'après la livraison, sans prénom (clés S… de l'export). Outil d'essai hors de `livrable.json`, comme `test/rejeu-soiree.js`, avec son test dans `test/run-offline.js`.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Quelques soirées exportées.

### Outil du mainteneur pour les soirées d'origine

**What:** Une commande du mainteneur qui refait un export anonymisé d'une soirée d'origine gardée dans `data/soirees-originales/<id>/<g>/` (`exportEvening` sur ses fichiers, sortie hors du dépôt), et qui peut faire le retour à l'original décrit au §18 de DEPLOIEMENT-SERVEUR.

**Why:** Après l'installation de la v3.3.0, seule la copie d'origine garde une soirée mélangée entière, et aucune page ne l'exporte. L'export et le retour à l'original se font alors à la main, sur des fichiers qui portent les prénoms.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (lot A, export de la soirée fusionnée des 6 et 7 novembre). La réparation (A4) garde chaque copie d'origine par génération, avec `copie-complete`. Le retour à l'original ne vaut que pour une soirée close quand sa copie a été prise (`endedAt` dans le `meta.json` de la copie) : une soirée coupée pendant qu'elle était en cours n'a pas, dans sa copie, les lignes écrites après la coupure ; elle se rattache par « Rattacher à la soirée précédente » (X4, plus haut). L'outil réutilise `exportEvening`, et le découpage d'un tel export reste celui de `test/rejeu-soiree.js --soiree` : aucun second découpeur. Il n'écrit jamais de prénom dans le dépôt.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Une règle de bornage nouvelle repart des originaux

**What:** Si la règle de bornage change (règle v2 de `data/soirees/.bornage.json`), la réparation repart des copies d'origine de `data/soirees-originales/<id>/`, jamais des morceaux déjà découpés par la règle v1.

**Why:** Recouper des morceaux v1 empilerait des lignes reportées sur des lignes reportées. Une soirée remise d'origine à la main (DEPLOIEMENT-SERVEUR, §18, marquée `'ok'`) doit aussi être recoupée depuis son original.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (S10.3) : aucune règle v2 n'est prévue. L'index (`rule: 'v1'`) et `meta.split` (`from`, `part`, génération) disent déjà quelle règle a coupé chaque morceau (lot A4 du plan). Garder les identifiants des morceaux v1 quand leurs coupures ne changent pas, pour ne pas casser les liens des archives. L'outil manuel X4, plus haut, suit le même principe.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Essai à blanc de la réparation des soirées

**What:** Une commande d'aperçu en lecture seule, lancée avant le premier démarrage d'une version qui répare. Pour chaque soirée de `data/soirees`, `eveningBreaks` et `planSplit` donnent les coupures prévues, en une ligne sans prénom (« <id> : N morceaux, coupures à HH:MM (JJ/MM)… »), puis un bilan. Rien n'est écrit : ni copie, ni morceau, ni `.bornage.json`, ni sauvegarde de soirée.

- Sur le PC : dans le dossier du nouveau kit, par son `node`, après la copie de `data` et avant le premier lancement.
- Sur le serveur : `docker run --rm` de la nouvelle image, le volume des données monté en lecture seule sous son nom, `karafun-plus_karafun-data`. `docker compose` préfixe la clé `karafun-data` par le `name: karafun-plus` de `deploy/compose.yaml` ; `docker run` ne préfixe rien.
- L'aperçu dit combien de soirées il a lues : un volume mal nommé, que `docker run` crée vide, donne « 0 soirée lue », jamais un bilan propre.

**Why:** La réparation réécrit les journaux au premier démarrage, et ses morceaux deviennent la référence des statistiques. Un aperçu dirait d'avance quelles soirées seront coupées, et où ; une coupure douteuse se traiterait par `KARAOKE_REPAIR=off` avant le démarrage, plutôt que par un retour à l'original soirée par soirée (DEPLOIEMENT-SERVEUR, §18).

**Context:** Proposé le 10 novembre 2026 (M6, TEST-4) et reporté. La v3.3.0 a déjà réparé les soirées : l'aperçu ne servira de nouveau que pour une règle v2 ([entrée précédente](#une-règle-de-bornage-nouvelle-repart-des-originaux)). La migration n'est pas à sens unique : la copie de `data/soirees-originales/` et le retour à l'original gardent chaque soirée, et l'agent de mise à jour remet `data` si le démarrage échoue.

Ce doit être une commande à part, qui ne prend aucun port et sort avant `server.listen` : au démarrage, la première sauvegarde obligatoire (`saveNight({ required: true })`) échouerait sur un volume en lecture seule. `planSplit` étant pur, aucun second découpeur n'est nécessaire ; sur un export, `node test/rejeu-soiree.js <export> --soiree liste` montre déjà les coupures. Essais : aucun fichier écrit (disque en mémoire), et la commande dans `documentation.test.js`.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Une règle de bornage v2.

## Rotation

Tout changement de cette partie se juge sur une vraie soirée, avec un bilan avant/après (`AGENTS.md`).

### File d'attente : dire à chacun où il en est, sans montrer l'attente des autres

**What:** sur le téléphone de chacun : une carte « ton passage » avec une fourchette d'attente ; une liste en deux zones (les prochains, qui ne bougent plus ; « ensuite », dont l'ordre peut encore changer) ; quand son titre recule, une phrase générale (« une première chanson est passée devant », « quelqu'un qui attendait depuis plus longtemps a ajouté un titre ») ; l'attente estimée avant de demander un titre. Sur la page du bar seulement : la place de chacun (l'heure qui sert au tri) et l'effet d'un déplacement avant de le valider.

**Why:** demande du gérant du 19 décembre 2026 : que personne ne se demande pourquoi son titre recule, sans révéler qu'un geste du bar a avancé quelqu'un. L'attente de chacun affichée à tous, ou une pastille « placé par le bar », le montrerait.

**Context:** la v4.0.0 n'affiche que la règle en une phrase et, à côté de « 1re fois », « Pas encore chanté ce soir. » (`public/client.html`, `queueRule`, `queueLegendLine`). Une phrase sur l'avance en minutes d'une première chanson a été retirée le 19 décembre 2026 : le gérant ne la comprenait pas et n'en voyait pas l'intérêt. Les cinq propositions ont été envoyées au gérant le 19 décembre ; il ne les a pas encore validées. Mesure du 20 décembre 2026, sur trois soirées rejouées : dans la file d'attente, le prochain titre d'une personne recule au moins une fois dans 17 à 26 % des cas (18 à 30 % dans les modes par tours), surtout derrière une première chanson (44 à 52 % des reculs) ou derrière le titre ajouté tard par quelqu'un qui attendait depuis plus longtemps (23 à 31 %) ; avec une avance de 0 minute, 2 à 7 %. La phrase qui dit pourquoi un titre recule lui a été reproposée le même jour, avec ces mesures : il ne l'a pas retenue (de l'audit, seule la révision des textes a été acceptée).

**Effort:** L (humain) / M (Claude Code + gstack)
**Priority:** P1
**Depends on:** La validation du gérant.

### Bilan de rotation : les attentes avant l'équilibre des passages

**What:** `AGENTS.md` et `CLAUDE.md` jugent un changement de rotation sur l'indice de Jain et le nombre de passages de chacun. Réécrire la règle et le tableau de `test/rejeu-soiree.js` autour de l'attente entre la demande d'un titre et son passage : moyenne, neuf titres sur dix, plus longues attentes, doublements par quelqu'un qui a déjà chanté.

**Why:** demande du gérant du 19 décembre 2026 : le nombre de passages de chacun n'est pas le bon critère (quelqu'un présent quatre heures chante plus que quelqu'un arrivé depuis une heure), l'attente l'est. Dans la file d'attente, l'indice de Jain bouge sans rapport avec ce que vivent les clients.

**Context:** `AGENTS.md` (règle du bilan avant/après d'un changement de rotation), `CLAUDE.md`, `test/rejeu-soiree.js`.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P2
**Depends on:** L'accord du gérant sur le nouveau texte de la règle.

### Journal de soirée : le motif de chaque passage

**What:** écrire au journal, à chaque passage choisi, la liste ordonnée des candidats avec leur place et la règle qui a tranché ; l'ordre de la file à chaque changement ; l'auteur de chaque geste du bar (appareil, session) ; la réservation du prochain annoncé ; les titres abandonnés après une longue attente. Faire rejouer « Pas prêt » et « Vider toutes les chansons » par `test/rejeu-soiree.js`.

**Why:** analyse de la soirée du 18 décembre 2026 : le journal a suffi, mais seulement en rejouant la soirée, et 4 décisions sur 122 ne se rejouent pas. On ne peut pas répondre directement à « pourquoi j'ai reculé à 00:41 ? ».

**Context:** `evening-journal.js`, `lib/scheduler/rotation.js#_pick`, `test/rejeu-soiree.js`.

**Effort:** M (humain) / M (Claude Code + gstack)
**Priority:** P2
**Depends on:** Rien.

### File d'attente : tables qui se suivent quand une table domine la soirée

**What:** quand une table fait la moitié des chanteurs, ses membres se suivent encore : chercher une alternance qui ne fasse pas attendre les autres plus longtemps.

**Why:** depuis le 20 décembre 2026 (demande du gérant), les tables alternent d'office (`opts.lineTableTurn`, case « Alterner les tables ») : une chanson d'écart au plus, et seulement quand l'échange sépare vraiment deux passages d'une même table. Soirées rejouées, ligne « même table deux fois de suite » : 23 → 17 le 18 décembre, 10 → 6 le 19, pour un « vu deux fois » de plus chaque soir. Le 15 octobre (une table de huit sur seize chanteurs, 31 titres sur 56), rien ne change : 12 fois. Une tolérance plus large y séparait un ou deux passages pour 5 ou 6 doublements de plus, et les attentes de 45 minutes ou plus y passaient de 7 à 11.

**Context:** `lib/scheduler/line.js`, `_lineChoose` (`near`, `useful`), `LINE_TABLE_TURN_SONGS` dans `lib/scheduler/common.js`, `test/wait-line.test.js`. Bilan avant/après exigé.

**Effort:** M (humain) / M (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### File d'attente : plafond pour l'invité de plusieurs duos, prévision avec bonus

**What:** borner les montées sur scène d'une personne invitée dans plusieurs duos (les modes par tours la bornent à deux par tour, `roundAppearanceCap`) ; rendre la prévision lointaine indépendante de la durée estimée des passages quand quelqu'un a un bonus ou un malus.

**Why:** dans la file d'attente, seul l'espacement de trois chansons retient une invitée très demandée : elle peut chanter une chanson sur quatre. Les fins des passages à venir sont estimées à une durée de passage par tour ; avec un bonus ou un malus, le rang prévu d'une personne peut changer d'une place quand les chansons durent plus ou moins que prévu. L'ordre chanté, lui, suit toujours la règle.

**Context:** `lib/scheduler/line.js`, `_lineChoose` et `_lineEnd`. Mesurer d'abord sur une soirée rejouée combien de fois cela arrive.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Timefold : suivre la règle du duo invité et le réglage des nouveaux de suite

**What:** `QueueScore.java` et `FairSeed.java` reçoivent `physicalCount` (titres et duos confondus) : leur donner aussi les titres de chacun (un duo où l'on n'est qu'invité ne compte pas) et le réglage `firstRunMax`.

**Why:** dans les modes par tours, un duo où l'on n'est qu'invité ne fait plus perdre son premier passage, et « Nouveaux de suite au plus » est un réglage du bar. L'ordonnanceur (`rotation.js#_pick`) impose les deux règles et le plan Timefold ne départage que ce qu'elles permettent ; mais Timefold optimise encore l'ordre d'avant, son plan sert donc moins là où elles jouent.

**Context:** requête dans `lib/scheduler/solver.js` ; `solver/src/main/java/fr/karafun/plus/solver/QueueScore.java` et `FairSeed.java`. Bilan avant/après exigé (`bilan-timefold.yml`).

**Effort:** M (humain) / M (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

## Design

### Contraste des boutons principaux

**What:** Le texte blanc des boutons principaux (`.btn.primary` de `public/app.css` : « ＋ Chanson », « Commencer », « Personne seule : QR individuel », « Rejoindre la Battle », et les nouveaux « Déplacer » de Détails et « Envoyer » de l'étape du refus…) et du repère `.badge.live` du bar a un contraste de 3,0:1 sur `--accent` (#ff4fa3), sous les 4,5:1 demandés pour un texte de 16 px.

**Why:** C'est l'action principale de chaque écran, lue dans un bar sombre sur des téléphones souvent en luminosité basse ; le gérant veut une page qu'un enfant de 5 ans comprend.

**Context:** Mesuré par la phase design du 10 novembre 2026 (passe 6). La pastille d'onglet et les infos urgentes sont déjà passées au texte `var(--bg)`. Deux formes possibles : texte `var(--bg)` sur le même rose (6,3:1), ou un rose plus sombre sous le texte blanc. L'une ou l'autre change l'aspect de toutes les pages que les habitués connaissent : captures avant/après à montrer au gérant avant de choisir.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Le choix du gérant sur l'aspect.

## Développement et déploiement

### Découper `server.js` par domaine

**What:** sortir de `server.js` (9 200 lignes, 337 fonctions, 17 parties titrées) un domaine à la fois vers `lib/`, une PR par domaine, sans rien changer d'autre. Dans l'ordre : les vues (« vues », 700 lignes, presque sans effet), la fin de soirée, les réglages de titre, Spotify, puis les routes du bar et des chanteurs, enfin la synchronisation avec KaraFun, la plus liée au reste.

**Why:** c'est le plus gros fichier du dépôt, de loin. Tout changement y passe, deux branches s'y croisent toujours, et ses variables communes (`bridge`, `sched`, `pending`…) se lisent et se changent de partout.

**Context:** l'ordonnanceur a déjà été découpé ainsi (`lib/scheduler/`). Modèle à suivre : une fonction qui reçoit ce dont elle a besoin, comme `createBarIdentity({ file, disk, log })` (`lib/bar-identity.js`). Trois points à tenir :

- une trentaine d'essais chargent `server.js` dans un bac à sable, jusqu'à `main().catch(`, avec un disque et un KaraFun en mémoire. Un module extrait reçoit donc ce disque en paramètre au lieu d'appeler `require('fs')`, sinon l'essai écrirait pour de vrai ;
- quelques essais lisent un morceau du texte de `server.js` (`git grep -n "indexOf('function" -- test`) : déplacer leur repère avec le code ;
- un nouveau module entre dans `livrable.json`, `.dockerignore` et `SOURCES` de `test/coverage.js` (`kit-sources` le vérifie).

Preuve attendue de chaque PR : la suite entière verte, sans essai modifié hors de ces repères.

**Effort:** L (humain) / M (Claude Code + gstack)
**Priority:** P2
**Depends on:** Rien.

### Même police pour les mesures en navigateur, dans le conteneur et dans la CI

**What:** Donner aux mesures en navigateur (`staff-idle-layout`, `client-open-duo-layout`…) la même police partout : une police libre du dépôt, réservée aux essais, donnée à Chromium par un fichier fontconfig (`FONTCONFIG_FILE`).

**Why:** `app.css` écrit en `system-ui`. Un téléphone la rend en Roboto ou en San Francisco ; Chromium sous Linux prend ce que fontconfig trouve, qui change d'une machine à l'autre. Dans l'image de Playwright, c'est « WenQuanYi Zen Hei », une police chinoise de secours. Des mesures à quelques pixels de leur seuil peuvent donc être vertes ici et rouges là.

**Context:** Reporté le 10 novembre 2026, revu le 24 décembre : la CI et le poste ont maintenant la même version de Playwright, reste la police. Une police fixée change ce qui est mesuré : la comparer d'abord aux vrais téléphones du « Test sur place au bar », puis refaire les valeurs. D'ici là, la CI fait foi.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Nommer les réglages dans le refus de l'agent de mise à jour

**What:** Quand `deploy/.env` n'a pas les mêmes clés que le `deploy/.env.example` de la version visée, l'agent de mise à jour (`deploy/update-agent.py`) les nomme, jamais leur valeur : « Réglages à ajouter dans deploy/.env avant cette version : X, Y. » ; « deploy/.env contient KARAOKE_REPAIR, que cette version n'attend pas : garde la ligne, installe la version corrigée par « Installer cette version », puis retire la ligne une fois cette version en service (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »). ».

**Why:** Une clé en trop et une clé manquante donnent aujourd'hui le même refus, « Cette version nécessite un réglage du serveur avant son installation. » (`deploy/update-agent.py`). Pendant un dépannage par `KARAOKE_REPAIR`, il fait chercher un réglage manquant alors qu'il faut retirer une ligne, même vide.

**Context:** Reporté par la relecture DX du 10 novembre 2026 (N2). Le code de l'agent ne suit pas les mises à jour (DEPLOIEMENT-SERVEUR, §17) : le message n'arrive qu'après une réinstallation de l'agent par le mainteneur. En attendant, la carte « Mise à jour » dit, tant que `KARAOKE_REPAIR` est posée, de prévenir le mainteneur, qui suit « Couper la réparation » (DEPLOIEMENT-SERVEUR §18, étape 4 : la ligne retirée une fois la version corrigée en service ; plan du 8 novembre, A6). La règle reste : la dernière version exige les mêmes clés, une version choisie peut en avoir moins. Essais dans `test/update-agent.test.py` (cas « moins de réglages » et « plus de réglages »).

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Un autre changement de l'agent, pour ne demander qu'une réinstallation.

### Bilan C6 partiel pour chercher la cause d'un refus

**What:** Deux options de `test/bilan-deplacements.js`, `--cas <n>[,<n>]` et `--reglage chacun|tables|compromis[,…]`, qui ne refont qu'une partie du bilan C6. Leur récapitulatif commence par « Bilan partiel : ne vaut pas bilan C6. », et le bilan entier reprend ces résultats s'ils ont la même empreinte de reprise.

**Why:** Après la correction d'un défaut trouvé par un cas refusé, tout le bilan se refait : environ 40 min, 63 rejeux Timefold par soirée. Un bilan partiel donnerait en quelques minutes les tableaux du seul cas en cause, avant le bilan entier.

**Context:** Proposé par la relecture DX du 10 novembre 2026 (N12, M4) et reporté par sa critique : aucune étape acceptée du plan du 8 novembre n'en a besoin. La cause d'un refus se cherche avec `node test/rejeu-soiree.js <cas>-gestes.json --libre --solveur --gestes --cles --trace HH:MM` ; un tableau se refait à la main après `--ecrire <dossier>` ; un défaut corrigé fait refaire tout le bilan (C6, « Seuils et classement »), et l'empreinte de reprise ne garde que les cas dont rien n'a changé.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

## Écarté par le gérant

### Après l'inscription : « ＋ Chanson » au premier écran

**What:** après « Rejoindre la table », montrer « Mes chanteurs » et « ＋ Chanson » avant le QR de la table et les réglages de notification : QR replié, ou placé sous la fiche ; « Son et vibration » et « Activer les notifications » sur une ligne, ou sous la fiche.

**Why:** audit côté participant du 20 décembre 2026 (écran d'iPhone 13, 390x664) : après l'inscription, l'écran montre la scène (217 px), les deux réglages de notification, une ligne d'aide et la carte du QR (443 px) ; l'action principale, « ＋ Chanson », est sous le pli.

**Context:** le QR s'ouvre d'office à la première inscription d'un téléphone (`inviteOpen`, `public/client.html`), pour le faire scanner aux autres personnes de la table. Proposé au gérant le 20 décembre 2026 et écarté le jour même : de l'audit, il n'a retenu que la révision des textes. À ne pas reproposer sans demande de sa part.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Une nouvelle demande du gérant (proposition écartée le 20 décembre 2026).

### Zones tactiles de 44 px et textes de 12 px au moins

**What:** porter à 44 px les zones tactiles plus petites de la page participant (choix FR/EN, 40x34 ; « Son et vibration » et « Activer les notifications », hauts de 36 px ; ✎, 40x40 ; « Duo ? », 62x40 ; effacer la recherche, 38x38 ; pastilles du catalogue, hautes de 36 px ; ✕ des fiches, 38x36) et à 12 px les textes de 11 px (« 1re fois », « ta table », « Sur scène », « Ensuite »).

**Why:** audit du 20 décembre 2026 : sous 44 px, le repère d'Apple pour l'iPhone, un doigt rate plus souvent sa cible ; 11 px se lit mal dans une salle sombre.

**Context:** mesuré dans Chromium au gabarit d'un iPhone 13, pas sur un vrai iPhone. Les replis (`.client summary`) et les boutons principaux font déjà 44 px (`public/app.css`). Proposé au gérant le 20 décembre 2026 et écarté le jour même : de l'audit, il n'a retenu que la révision des textes. À ne pas reproposer sans demande de sa part.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Une nouvelle demande du gérant (proposition écartée le 20 décembre 2026).
