# TODOS

Travail reporté par les relectures de plan (gstack `autoplan`), avec son contexte. Les décisions viennent de `docs/designs/retours-2026-11-08.md`.

## Statistiques

### Découper ou rattacher une soirée à la main dans /stats

**What:** Dans la page des statistiques, « Séparer la soirée ici » et « Rattacher à la soirée précédente ».

**Why:** La réparation automatique ne coupe qu'aux frontières de 8 h du matin. Deux soirées le même jour, ou un après-midi privatisé suivi d'une soirée, restent dans un seul journal.

**Context:** Proposé et reporté par la relecture du 9 novembre 2026 (X4). La réparation automatique (`EveningJournal.repair`, lot A4 du plan) garde l'original dans `data/soirees-originales/` ; un outil manuel devra réutiliser ce découpage (lignes reportées, identifiants déterministes, écritures `.tmp` puis renommage) plutôt que d'en écrire un second. Risque : une chirurgie manuelle des archives, à réserver au bar. Il doit aussi rattacher une soirée découpée alors qu'elle était en cours : sa copie d'origine n'a pas la suite, et le retour à l'original (DEPLOIEMENT-SERVEUR, §18) ne la couvre pas.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot A du plan du 8 novembre 2026 (règle de bornage et réparation).

### Une règle de bornage nouvelle repart des originaux

**What:** Si la règle de bornage change (règle v2 de `data/soirees/.bornage.json`), la réparation repart des copies d'origine de `data/soirees-originales/<id>/`, jamais des morceaux déjà découpés par la règle v1.

**Why:** Recouper des morceaux v1 empilerait des lignes reportées sur des lignes reportées. Une soirée remise d'origine à la main (DEPLOIEMENT-SERVEUR, §18, marquée `'ok'`) doit aussi être recoupée depuis son original.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (S10.3) : aucune règle v2 n'est prévue. L'index (`rule: 'v1'`) et `meta.split` (`from`, `part`, génération) disent déjà quelle règle a coupé chaque morceau (lot A4 du plan). Garder les identifiants des morceaux v1 quand leurs coupures ne changent pas, pour ne pas casser les liens des archives. L'outil manuel X4, plus haut, suit le même principe.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot A du plan du 8 novembre 2026.

### Script d'export des indicateurs de résultat

**What:** Un script qui lit les exports des soirées et donne, soirée par soirée : la part des invitations de duo expirées sans réponse, le délai entre l'arrivée d'une personne et son premier titre demandé, le nombre de Battles proposées et de duos ouverts, et le nombre de « Pas prêt ».

**Why:** L'avant/après du plan du 8 novembre se mesure en pixels et en mots. Ces indicateurs disent si les pages servent mieux le bar : moins d'invitations perdues, un premier titre demandé plus tôt, plus de duos et de Battles.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (F10) ; la note finale au gérant les cite. Les événements existent déjà au journal : `duo.invited` et `duo.inviteExpired`, `person.joined` et `song.requested`, `battle.proposed`, `duo.openRequested`, `defer.requested`. Le script donne aussi le nombre d'invitations de duo par soirée (`duo.invited`) et sépare les duos ouverts selon leur bouton (`duo.openRequested`, champ `fromCatalog` : vrai pour « Qui veut chanter en duo avec moi ? », passé sous « Plus de choix » au jalon 2, faux pour « Chercher un duo », passé dans « ⋯ »), pour voir, avant et après le jalon 2, si ces replis font baisser les duos. Les paroles ouvertes n'ont pas de ligne au journal et ne se comptent pas : « Voir les paroles » reste visible dans la fiche d'un titre (E5). Comparer les mêmes indicateurs sur les soirées d'avant et d'après la livraison, sans prénom (clés S… de l'export). Outil d'essai hors de `livrable.json`, comme `test/rejeu-soiree.js`, avec son test dans `test/run-offline.js`.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lots B et E du plan du 8 novembre 2026, et quelques soirées exportées après la livraison.

### Outil du mainteneur pour les soirées d'origine

**What:** Une commande du mainteneur qui refait un export anonymisé d'une soirée d'origine gardée dans `data/soirees-originales/<id>/<g>/` (`exportEvening` sur ses fichiers, sortie hors du dépôt), et qui peut faire le retour à l'original décrit au §18 de DEPLOIEMENT-SERVEUR.

**Why:** Après l'installation de la v3.3.0, seule la copie d'origine garde une soirée mélangée entière, et aucune page ne l'exporte. L'export et le retour à l'original se font alors à la main, sur des fichiers qui portent les prénoms.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (lot A, export de la soirée fusionnée des 6 et 7 novembre). La réparation (A4) garde chaque copie d'origine par génération, avec `copie-complete`. Le retour à l'original ne vaut que pour une soirée close quand sa copie a été prise (`endedAt` dans le `meta.json` de la copie) : une soirée coupée pendant qu'elle était en cours n'a pas, dans sa copie, les lignes écrites après la coupure ; elle se rattache par « Rattacher à la soirée précédente » (X4, plus haut). L'outil réutilise `exportEvening`, et le découpage d'un tel export reste celui de `test/rejeu-soiree.js --soiree` : aucun second découpeur. Il n'écrit jamais de prénom dans le dépôt.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot A du plan du 8 novembre 2026 (réparation et copies d'origine).

### Essai à blanc de la réparation des soirées

**What:** Une commande d'aperçu en lecture seule, lancée avant le premier démarrage d'une version qui répare : pour chaque soirée de `data/soirees`, `eveningBreaks` et `planSplit` (lot A4) donnent les coupures prévues, en une ligne sans prénom, « <id> : N morceaux, coupures à HH:MM (JJ/MM)… », puis un bilan. Rien n'est écrit : ni copie, ni morceau, ni `.bornage.json`, ni sauvegarde de soirée. Sur le PC, dans le dossier du nouveau kit, par son `node`, après la copie de `data` et avant le premier lancement (étapes 3 et 5 de « Installer la v3.3.0 sur le PC ») ; sur le serveur, `docker run --rm` de la nouvelle image, le volume Docker des données monté en lecture seule, avant « Vérifier et mettre à jour » : `karafun-plus_karafun-data`, nom que `docker compose` donne à la clé `karafun-data` de `deploy/compose.yaml`, préfixée par son `name: karafun-plus` ; `docker run` ne préfixe rien. L'aperçu dit combien de soirées il a lues : un volume mal nommé, que `docker run` crée vide, donne « 0 soirée lue », jamais un bilan propre.

**Why:** La réparation réécrit les journaux au premier démarrage de la v3.3.0 : `eveningBreaks` et `planSplit` y voient pour la première fois l'historique réel du bar, et leurs morceaux deviennent la référence des statistiques. L'export des 6 et 7 novembre ne couvre qu'une soirée et peut ne jamais arriver. Un aperçu dirait d'avance au mainteneur quelles soirées seront coupées, et où ; une coupure douteuse se traiterait alors par `KARAOKE_REPAIR=off` avant le premier démarrage, plutôt que par un retour à l'original soirée par soirée (DEPLOIEMENT-SERVEUR, §18).

**Context:** Proposé par la relecture DX du 10 novembre 2026 (M6), en valeur `KARAOKE_REPAIR=essai`, et reporté : c'est un mode nouveau, hors du périmètre de la relecture. Repris par la relecture d'ingénierie, relance du 10 novembre 2026 (TEST-4), en commande d'aperçu, et reporté de nouveau. La migration n'est pas à sens unique : la copie de `data/soirees-originales/` et le retour à l'original (§18) gardent chaque soirée, une version d'avant la v3.3.0 lit les soirées découpées, et l'agent de mise à jour sauvegarde `data` avant l'installation et la remet si le démarrage échoue (`deploy/update-agent.py:348-357`, `:430-441`). La liste « Après la mise à jour » du jalon 1 lit déjà, dans les cinq premières minutes, une ligne « Réparation : » par soirée et le bilan des soirées closes. L'aperçu sort aussi du chemin d'installation : le serveur se met à jour en un clic depuis la page du bar, sans étape où lancer l'image à la main. Ce doit être une commande à part, qui ne prend aucun port et sort avant `server.listen` : `KARAOKE_REPAIR=essai` au démarrage échouerait sur un volume en lecture seule à la première sauvegarde obligatoire (`saveNight({ required: true })`, lot A3), avant la passe des soirées closes. Sur un export, `node test/rejeu-soiree.js <export> --soiree liste` montre déjà les coupures (lot A7). `planSplit` étant pur, l'aperçu ne demande aucun second découpeur. Mêmes règles que les `node -e` du §18 (identifiant vérifié par `validEveningId`, aucun prénom) ; essais : aucun fichier écrit (disque en mémoire), et la commande dans `documentation.test.js`. Sa valeur tient surtout avant la première installation d'une version qui répare : la v3.3.0, puis une règle v2 (« Une règle de bornage nouvelle repart des originaux », plus haut).

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot A du plan du 8 novembre 2026 (réparation, `eveningBreaks` et `planSplit`).

## Page participant

### « Chercher un autre duo » depuis le message de refus

**What:** Dans le message « X ne chantera pas « titre » avec Y : « raison » », un bouton qui ouvre la demande de duo ouvert pour ce titre.

**Why:** Après un refus, l'invitant doit aujourd'hui repasser par le menu ⋯ du titre pour chercher un autre partenaire.

**Context:** Proposé et reporté par la relecture du 9 novembre 2026 (X5), pour garder la page aussi légère que possible (demande du gérant). Le flux existe déjà : bouton « Chercher un duo » du titre (`data-duet-open`) et sa confirmation.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Lots B et E du plan du 8 novembre 2026.

### Suivre un téléphone après plusieurs déplacements de table

**What:** Garder la liste des tables quittées par une personne, pas seulement son dernier déplacement (`movedFrom`), pour qu'un téléphone resté sur la première table la suive aussi après A → B → C.

**Why:** Dans le plan du 8 novembre (C3), ce téléphone oublie la personne et passe par le QR de reprise du bar.

**Context:** Cas accepté par la relecture n° 3 du 9 novembre 2026 (point 1.8) : deux déplacements de la même personne avant que son téléphone ne suive sont rares. `relocated` et `POST /api/table/person/follow` comparent `movedFrom.tableId` à la table présentée ; une liste courte des tables quittées, sauvegardée avec la soirée (`night-state.js`), suffirait. Les règles d'accès ne changent pas : jeton valable, accès de la table présentée tant qu'elle est ouverte, personnes parties ignorées.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Lot C du plan du 8 novembre 2026.

### Notifications sur un téléphone verrouillé (Web Push), après un comptage

**What:** D'abord, compter par soirée les téléphones qui ont autorisé les notifications, sans prénom ni identifiant dans le journal, et montrer ce nombre dans les statistiques. Ensuite, si ce nombre le justifie, envoyer les demandes et les messages de duo par Web Push (clés du serveur, abonnement par téléphone, envoi par le serveur), pour qu'ils arrivent aussi téléphone verrouillé ou page fermée.

**Why:** Le service worker du plan du 8 novembre (F2a) n'affiche une notification que tant que la page vit en arrière-plan (Chrome Android, ordinateurs). Un iPhone n'en reçoit aucune : Safari ne les donne qu'aux web apps de l'écran d'accueil, et la page n'en est pas une (entrée « Notifications sur iPhone : la page en web app de l'écran d'accueil ») ; un téléphone verrouillé ne reçoit rien (F2b). Le gérant ne veut rater aucune demande.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (F2c) : infrastructure nouvelle (clés, abonnements, services de push des navigateurs), hors du rayon du plan. Le comptage dit d'abord si l'effort sert : sans téléphones qui autorisent, Web Push n'atteindrait personne. Points de départ : `public/sw.js` (F2a), `systemNotice` (`public/client.html:818-824`), `GUIDE-BAR.md:81` et `:97`. Mode serveur seulement : en mode PC, la page des chanteurs est en HTTP sur le Wi-Fi du bar, où le navigateur refuse notifications et push ; le dire pour les deux modes (AGENTS.md).

**Effort:** L (humain) / M (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot B du plan du 8 novembre 2026 (service worker, F2a), puis le comptage.

### Demandes d'une personne passée à une autre table

**What:** Sur la page d'une table, signaler les demandes (« Je suis là », invitations, votes) des personnes que ce téléphone gère et que le bar a déplacées vers une autre table.

**Why:** Après une scission, un téléphone qui gère des personnes des deux tables ne voit que les demandes de la page ouverte (plan du 8 novembre, C3) : la personne déplacée peut rater son « Je suis là ».

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (section 11). Le message de C3 le dit, et « Ouvrir sa page » ouvre la page de l'autre table dans un nouvel onglet. Il faudrait que la page lise aussi l'état de l'autre table, avec le jeton copié par `follow`, et mette ses demandes dans `pendingActions()` (`client.html`).

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot C du plan du 8 novembre 2026.

### Refus motivé des demandes « Duo ? »

**What:** Une étape « Que dire à {from} ? » au refus d'une demande « Duo ? » (quelqu'un qui demande à chanter sur le titre d'une personne), avec des réponses toutes faites propres à ce cas, choisies par le gérant.

**Why:** Après le plan du 8 novembre, « Refuser » ouvre l'étape de la raison pour une invitation, mais refuse d'un appui une demande « Duo ? », dans la même fenêtre. Les trois réponses de G4 parlent de la chanson proposée (« Je ne la connais pas bien », « Trop dur pour moi ») et ne vont pas à un titre que la personne a choisi elle-même.

**Context:** Reporté par la relecture design du 10 novembre 2026 (M14). Le bouton « Duo ? » s'appelle « Proposer un duo à {name} » (`public/client.html:737`, `:2361`), et la demande n° 1 du gérant parle de « la personne qui invite ». Points de départ : l'étape `decline` de la fenêtre `#attention` (lot B3), `declineWhy` et `DECLINE_TEXT_MAX` (B1), le message `joinRefused` (`public/client.html:1084`), la ligne `duo.joinAnswered` (`lib/scheduler/duets.js:847`), et la règle du petit mot hors de la sauvegarde (F7, `snapshotNight`). Mêmes essais de fuite que le lot B4, et un code de raison qui ne change plus après la livraison.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Lot B du plan du 8 novembre 2026, et les réponses toutes faites choisies par le gérant.

### Notifications sur iPhone : la page en web app de l'écran d'accueil

**What:** Rendre la page des chanteurs installable sur l'écran d'accueil d'un iPhone (manifeste en `display: standalone`, icône), et y reprendre les personnes de ce téléphone, pour que les notifications du lot B y arrivent.

**Why:** Après le plan du 8 novembre (B4, B5), un iPhone ne reçoit aucune notification : Safari ne les donne qu'aux web apps de l'écran d'accueil, et la page n'en est pas une (ni manifeste ni `apple-mobile-web-app-capable`, `public/client.html:3-9`).

**Context:** Reporté par la relecture ingénierie du 10 novembre 2026. Une web app de l'écran d'accueil a son propre stockage, séparé de Safari : elle n'aurait ni les jetons des personnes (`kfPeople:…`) ni les réglages des notifications, à reprendre par le QR de reprise ou un code. Même installée, une page en arrière-plan s'arrête vite sur iPhone : l'entrée « Notifications sur un téléphone verrouillé (Web Push), après un comptage » décrit l'autre chemin. À vérifier sur un vrai iPhone, au bar.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Lot B du plan du 8 novembre 2026 (service worker, décision 2a) ; l'entrée « Notifications sur un téléphone verrouillé (Web Push) ».

### Une seule alerte par demande quand deux onglets de la même table sont ouverts

**What:** Quand un téléphone a deux onglets ouverts sur la même table (QR scanné deux fois), ne faire sonner qu'une fois une notification que les deux onglets montrent.

**Why:** Chaque notification du téléphone porte `renotify` (`systemNotice`, `public/client.html`), pour qu'une notification qui revient sous son étiquette sonne même quand la précédente est encore dans le volet : par exemple une invitation, une demande « Duo ? » ou un vote Battle remis à plus tard, la fenêtre des candidats à son terme ou quand « Duos uniquement » s'allume, « Je suis là » redemandé après un manque ou au tour suivant, une demande renvoyée. Mais les onglets ne partagent ni `announcedActions` ni la mémoire de l'onglet (`sessionStorage`) : chacun montre chaque notification (demandes, messages de duo, annonces d'appel, Battle), à son arrivée comme à son retour, et le téléphone sonne deux fois. Avant `renotify`, la seconde notification remplaçait la première sans bruit.

**Context:** Relecture de f33419d (contrats d'API, audit des cas limites), complétée par celle de 0524e65. Réserver `renotify` aux retours vus par l'onglet ne suffit pas : il ne distingue pas un doublon d'un autre onglet d'une notification d'un tour précédent restée dans le volet. Or une présence ratée fait passer le titre après le suivant, avec une nouvelle demande, et le titre est retiré au troisième manque (réglable, `presenceMaxSkips`) : d'où le choix de toujours alerter. Pistes : un `BroadcastChannel` par table qui laisse un seul onglet notifier, avec une relève quand Android gèle cet onglet en arrière-plan ; ou l'heure de la dernière notification de chaque étiquette dans `localStorage`, lue, écrite et suivie de la notification sous `navigator.locks.request(tag, …)`, sans quoi deux onglets cachés, dont Chrome aligne les minuteurs, la liraient en même temps. Les renvois d'une même demande ont leur propre entrée (« Borner les renvois d'une candidature ou d'une demande « Duo ? » »). Firefox et Safari ignorent `renotify` : y fermer la notification précédente (`registration.getNotifications({ tag })`) avant d'en montrer une nouvelle la ferait sonner aussi.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Rien.

### Une seule notification par appel dans le volet de son auteur

**What:** Quand la fenêtre des candidats revient pour un nouveau candidat ou parce que le titre devient le prochain envoyé, remplacer sa notification précédente au lieu d'en ajouter une.

**Why:** Son étiquette suit `ring` (`requestsOf`, `public/client.html`) : l'auteur, le titre, l'heure du candidat le plus récent et `:next`. Chaque nouveau candidat et `:next` donnent donc une nouvelle notification, et les précédentes restent dans le volet tant qu'on ne les touche pas. Un appel de dix à quinze minutes avec cinq candidats peut en laisser six, davantage si un candidat retire sa candidature puis la renvoie, ce qui compte comme un nouveau candidat (entrée suivante).

**Context:** Relecture de 0524e65 (audit des cas limites). Une étiquette de notification fixe par appel (`pick:<auteur>:<titre>`), avec `renotify`, remplacerait la notification en sonnant encore à chaque nouveau candidat, ce qui reste voulu. Seule l'étiquette change alors : la clé d'annonce (`announcedActions`) et celle de « Plus tard » (`item.key`), tirées de `ring` comme elle aujourd'hui, gardent le candidat le plus récent et `:next`, sans quoi un nouveau candidat ne serait plus annoncé et ne ferait plus revenir une fenêtre remise à plus tard. Sur Firefox et Safari, qui ignorent `renotify`, il faut d'abord fermer la notification précédente (`registration.getNotifications({ tag })`), sinon elle y est remplacée sans bruit. Laissé hors de la PR des duos : ici, seul l'empilement gêne ; les renvois ont leur entrée.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P4
**Depends on:** Rien.

### Borner les renvois d'une candidature ou d'une demande « Duo ? »

**What:** Empêcher une personne de faire sonner sans fin le téléphone de l'auteur d'un titre en retirant puis en renvoyant sa candidature à un appel, ou sa demande « Duo ? ».

**Why:** Une candidature renvoyée prend une nouvelle heure (`requestDuetJoin`, `lib/scheduler/duets.js`) : pour le téléphone de l'auteur, c'est un nouveau candidat (`ring`, `public/client.html`), et la fenêtre revient en sonnant, même remise à plus tard. Une demande « Duo ? » retirée ou refusée puis renvoyée reprend son étiquette et sonne à chaque envoi (`renotify`). Rien ne borne ces renvois : `DUET_JOIN_MAX` ne compte que les demandes en attente au même moment. Le geste ordinaire, retirer sa candidature pour la renvoyer avec d'autres étoiles, ne sonne qu'une fois de plus ; répété exprès toutes les dix secondes, il fait sonner l'auteur pendant tout l'appel. Un candidat refusé par l'auteur, lui, ne peut plus postuler à cet appel (`excludedIds`, relecture de 8f516bb).

**Context:** Relecture de 8f516bb (audit des cas limites) pour les candidatures ; relecture de 0524e65 pour « Duo ? », dont le renvoi après un refus existe sur `main`. Pistes : garder l'heure de la première candidature d'une personne quand elle la renvoie au même appel (un changement d'étoiles ne sonne plus), ou un délai minimal entre deux envois d'une même personne sur un même titre. Une limite par étiquette côté téléphone ne suffit pas pour les candidatures, dont l'étiquette change à chaque renvoi.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Étendre l'exclusion d'un appel : nouvelle place, refus « Duo ? » d'avant l'appel

**What:** Qu'une personne écartée d'un appel (candidat refusé, invitation refusée, partenaire retiré ou remplacé) ne puisse pas y postuler de nouveau sous une nouvelle place, et qu'une personne dont l'auteur a refusé la demande « Duo ? » sur un titre ne soit pas prise d'office sur l'appel qu'il ouvre ensuite sur ce titre.

**Why:** `excludedIds` retient des identifiants de place (`_excludedFrom`, `lib/scheduler/duets.js`). Une nouvelle place pour la même personne (ajoutée de nouveau à une table, ou « Je pars » puis le QR d'un événement privé scanné de nouveau) a un autre identifiant : elle voit l'appel et peut y postuler. Un départ suivi d'un retour sur la même place garde l'exclusion. Par ailleurs, l'exclusion ne vaut que pour un refus sur un appel déjà ouvert (`answerDuetJoin`) : une demande « Duo ? » refusée avant l'appel ne laisse rien, et `openDuet` crée l'appel sans `excludedIds` ; la personne peut y postuler, et `_settleOpenCall` la prendre à l'envoi si l'auteur n'a pas choisi. Sans gravité dans les deux cas : l'auteur voit la candidature et peut la refuser de nouveau ; `GUIDE-BAR.md` le dit.

**Context:** Relecture de 281cf3b (audit des cas limites, revue transversale). Pistes : retenir aussi le prénom et la table de la personne écartée, au risque d'écarter un homonyme, ou le téléphone qui la gère, au risque d'écarter toute une table qui partage un téléphone ; retenir sur le titre les demandes « Duo ? » refusées (sauvegardées comme `excludedIds`) et les copier dans `excludedIds` à l'ouverture de l'appel, ou seulement les écarter du choix d'office.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Annoncer chaque demande « Je suis là », pas seulement chaque personne

**What:** Faire sonner et notifier la nouvelle demande « Je suis là » qui suit un manque, même quand le téléphone ne l'a pas vue s'effacer entre les deux demandes.

**Why:** Sans réponse une fois la scène libre (30 s par défaut), le titre laisse passer le suivant et revient juste après lui, avec une nouvelle demande (`skipUnconfirmed`, `lib/scheduler/presence.js`). Le titre suivant, déjà confirmé, part dans le même tour de boucle (`server.js`), et la personne redevient candidate dès qu'il démarre : sa demande ne s'efface que quelques secondes. Le téléphone annonce une demande que son dessin précédent n'avait pas (`announcedActions`, clé `presence:<id>`, `public/client.html`). S'il ne lit pas l'état pendant ces quelques secondes (toutes les 4 s, au plus une fois par minute dans Chrome après cinq minutes en arrière-plan), la nouvelle demande n'est pas annoncée : ni son, ni vibration, ni notification sur une page cachée, et le rappel de 20 s ne joue que sur une page visible. Au troisième manque, le titre est retiré (`presenceMaxSkips`).

**Context:** Revue transversale de la relecture de 0524e65. Comportement antérieur à la PR des duos : même clé et même mémoire des annonces sur `main`. Piste : envoyer au téléphone de quoi distinguer chaque demande (le titre et le nombre de manques, par exemple) et l'ajouter à la clé d'annonce, en gardant l'étiquette `presence:<id>` de la notification, pour que la nouvelle remplace l'ancienne en sonnant (`renotify`). Cela sépare la clé d'annonce de l'étiquette, toutes deux `item.ring || item.key` aujourd'hui. Essai : aucune lecture de l'état ne voit la demande s'effacer entre les deux demandes.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Après l'inscription : « ＋ Chanson » au premier écran

**What:** après « Rejoindre la table », montrer « Mes chanteurs » et « ＋ Chanson » avant le QR de la table et les réglages de notification : QR replié, ou placé sous la fiche ; « Son et vibration » et « Activer les notifications » sur une ligne, ou sous la fiche.

**Why:** audit côté participant du 20 décembre 2026 (écran d'iPhone 13, 390x664) : après l'inscription, l'écran montre la scène (217 px), les deux réglages de notification, une ligne d'aide et la carte du QR (443 px) ; l'action principale, « ＋ Chanson », est sous le pli.

**Context:** le QR s'ouvre d'office à la première inscription d'un téléphone (`inviteOpen`, `public/client.html`), pour le faire scanner aux autres personnes de la table. Proposé au gérant le 20 décembre 2026 et écarté le jour même : de l'audit, il n'a retenu que la révision des textes. À ne pas reproposer sans demande de sa part.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Une nouvelle demande du gérant (proposition écartée le 20 décembre 2026).

### Accord au masculin dans d'autres messages de la page participant

**What:** revoir, avec leur traduction, les messages où un prénom ou « tu » est suivi d'un masculin, notamment : « {name} est maintenant géré sur ce téléphone. » ; « {name} chantera seul. » et « tu chanteras seul. » (sans réponse, sans partenaire, sans choix avant le tour) ; « Chanter seul sur {title} » ; « Déjà inscrit ? » et ses variantes ; « Pas prêt », « Pas encore prêt ».

**Why:** à l'inscription, l'accord a été corrigé le 20 décembre 2026 (« {name} est inscrit. » donnait un masculin après n'importe quel prénom). Le même masculin reste dans ces messages, le plus visible juste après un prénom (« {name} chantera seul. »).

**Context:** le 20 décembre 2026, le gérant a demandé de corriger trois textes relevés par l'audit côté participant, après les six acceptés le même jour. Fait : « Bienvenue à {table} ! » devient « Bienvenue à ta table ! » (le nom de la table reste en en-tête ; l'ancienne phrase se lisait mal, que la table s'appelle « Table 1 » ou porte un autre nom) ; « {name} est inscrit. » devient « Bienvenue, {name} ! », et les deux messages jumeaux « {name} est ajouté à la table. » deviennent « {name} a rejoint la table. » ; « Nouvelle position dans sa liste » devient « Nouvelle position » (le titre de la fenêtre dit déjà de qui). Le reste n'a pas été touché : il n'était pas demandé. Tournures sans accord possibles : « en solo », que la page emploie déjà, pour « seul » ; « Ce téléphone gère maintenant {name}. », sur le modèle de « Ce téléphone ne gère plus {name} ». Relevé au passage le même jour : `#capacityNotice` (« Table complète… » sous « Ajouter une personne sans téléphone ») ne s'affiche jamais, son bloc étant masqué quand la table est complète ; seul `#headcountNotice` le dit, au téléphone qui arrive. `public/client.html`, `public/client-i18n.js`, essais `client-ui-coverage` et `client-i18n`.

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

### Zones tactiles de 44 px et textes de 12 px au moins

**What:** porter à 44 px les zones tactiles plus petites de la page participant (choix FR/EN, 40x34 ; « Son et vibration » et « Activer les notifications », hauts de 36 px ; ✎, 40x40 ; « Duo ? », 62x40 ; effacer la recherche, 38x38 ; pastilles du catalogue, hautes de 36 px ; ✕ des fiches, 38x36) et à 12 px les textes de 11 px (« 1re fois », « ta table », « Sur scène », « Ensuite »).

**Why:** audit du 20 décembre 2026 : sous 44 px, le repère d'Apple pour l'iPhone, un doigt rate plus souvent sa cible ; 11 px se lit mal dans une salle sombre.

**Context:** mesuré dans Chromium au gabarit d'un iPhone 13, pas sur un vrai iPhone. Les replis (`.client summary`) et les boutons principaux font déjà 44 px (`public/app.css`). Proposé au gérant le 20 décembre 2026 et écarté le jour même : de l'audit, il n'a retenu que la révision des textes. À ne pas reproposer sans demande de sa part.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Une nouvelle demande du gérant (proposition écartée le 20 décembre 2026).

## Bar

### Règles d'une soirée ouverte au démarrage : notées avant la reprise de la sauvegarde

**What:** Au démarrage, noter les règles d'une soirée neuve (`evening.started.rules`) après la reprise de la sauvegarde, ou écrire les écarts en `settings.changed`.

**Why:** `startNight` appelle `journal.open({ resume, rules: journalRules() })` avant `restoreNight` : une soirée ouverte au démarrage note les réglages d'origine du programme, pas ceux que la sauvegarde restaure ensuite. Après « Supprimer toutes les tables » suivi d'un arrêt avant la sauvegarde de la soirée neuve, les réglages gardés du bar s'appliquent alors que le journal annonce ceux d'origine : le rejeu (`test/rejeu-soiree.js`) et les statistiques liraient les mauvaises règles.

**Context:** Vu le 20 décembre 2026 en remettant les options par défaut à la nouvelle soirée automatique ; antérieur à ce changement. Après une clôture automatique, les règles notées sont désormais justes, sauf l'envoi automatique quand il est suspendu ou laissé coupé (`clearEvening`, `closedSave`). Cas rare : arrêt entre la clôture et la sauvegarde de la soirée neuve.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** rien.

### Duo défait pendant un envoi que KaraFun n'a pas confirmé

**What:** Quand le bar vérifie un envoi que KaraFun n'a pas confirmé et constate que le titre n'y est pas, rouvrir l'appel à toute la salle pour un duo défait pendant cette vérification (refus, retrait ou départ de l'invité), comme avant l'envoi.

**Why:** Tant que le bar n'a pas vérifié l'envoi, le titre compte comme en route vers KaraFun : un refus ou un départ de l'invité le laisse en solo, sans appel rouvert. Si KaraFun ne l'avait pas reçu, le titre revient dans la file en solo, alors qu'en « Duos uniquement » le gérant veut un nouvel appel (retours d'essai du 7 décembre 2026).

**Context:** Relevé par l'audit des cas limites de la relecture du 7 décembre 2026 (passe 12) et laissé en limite : il faut un envoi sans accusé de KaraFun (15 s) ou un redémarrage pendant l'envoi, puis un départ ou un refus de l'invité avant la vérification du bar, et un titre que KaraFun n'avait pas reçu. Points de départ : `recoveredPending`, `sendingEntryId()` et la route `POST /api/staff/reconcile-pending` de `server.js` ; `sendingRule`, `Scheduler#_mayReopen` et `leaveSentDuet` de `lib/scheduler/duets.js` (ce dernier ne rouvre jamais). Il faudrait garder le duo défait avec l'envoi (`pending.sel`, sauvegardé avec la soirée), puis le rouvrir quand la vérification trouve le titre absent, avec ses avis et sa ligne `duo.openReopened`.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** —

### « Annuler » exact d'un déplacement de personnes entre tables

**What:** Un bouton « Annuler » de quelques secondes après un déplacement, qui rend l'état exact d'avant (tables, groupes et historique de rotation).

**Why:** Aujourd'hui, défaire un déplacement se fait par un déplacement en sens inverse. La table d'origine revient alors comme une table nouvelle pour la rotation : son historique de groupe n'est pas restauré.

**Context:** Proposé (X2) puis reporté par la relecture du 9 novembre 2026. Il faut un instantané pris avant le déplacement (`lastGroup`, `roundGroups`, `firstCycle`, `recentGroups`, `tableServeCounts`, `groupDepartures`, reçus des titres envoyés). Il ne doit être rendu que si rien n'a bougé depuis (aucun passage, aucun autre geste), sur le modèle de l'annulation des changements manuels (`canUndoManualChange`).

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot C du plan du 8 novembre 2026. Revient dans le lot C avant la livraison si l'aller-retour du bilan C6 (cas 5) est refusé dans l'un des trois réglages, sans défaut du code en cause. Bilan du 30 novembre 2026 : cas 5 dans les seuils dans les trois réglages (18 indicateurs égaux, personne n'y perd) : X2 reste reporté.

### Déplacements de table : cas restants des relectures du jalon 2

**What:** Cinq cas laissés par les relectures `review` du 30 novembre : (1) une personne déplacée deux fois depuis « En solo » (vers une table, puis cette table fusionnée ailleurs) qui rescanne son QR obtient une seconde place, car `movedSoloPerson` ne regarde que le dernier `movedFrom` ; (2) sa clé personnelle ouverte sur un autre téléphone après un déplacement répond 409 PERSON_MOVED, et la page montre « … est maintenant à Table N. » avec un « Réessayer » inutile ; (3) un lien ou un QR de reprise créé avant un déplacement ne vaut plus après (« a expiré ou a déjà servi ») ; (4) « Table N » en double quand le formulaire crée le numéro N alors qu'une table renommée porte ce nom, et `tables-create` saute des numéros à la limite sans le dire ; (5) une page de téléphone chargée avant une mise à jour faite en pleine soirée ne suit pas un déplacement.

**Why:** Chacun peut faire perdre une personne à un téléphone ou créer une seconde fiche. Le bar le rattrape (QR de reprise, « Table partie »), mais la page ne dit pas toujours quoi faire.

**Context:** Relevés après la correction des défauts bloquants des mêmes relectures (PR #79). Pistes : (1) retrouver la personne par ce qui l'identifie (téléphone actuel « En solo », clé vivante), avec un essai de deux déplacements ; (2) un message qui finit par « Demande au bar un QR de reprise. » et « Réessayer » caché, comme pour SOLO_KEY_REVOKED ; (3) accepter le lien d'une personne partie de cette table (même instance) et répondre par la nouvelle table ; (4) comparer le nom affiché (`nameKey`) à la création et rendre le nombre de tables créées ; (5) l'installation se fait bar fermé (GUIDE-BAR), sinon un en-tête qui annonce le suivi.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P2
**Depends on:** Rien.

### Suivi d'une personne déplacée : cas rares laissés par les relectures

**What:** (1) Deux onglets de la même table ouverts en même temps : chacun garde sa copie des refus (`kfRefused`), comme des jetons (`kfPeople`), et peut effacer ceux de l'autre. (2) Un refus est attaché à la personne, pas au déplacement : une page fermée avant que le refus soit tranché, rouverte après un nouveau déplacement de la même personne, refuse ce nouveau suivi. (3) Table quittée fermée ou nouveau QR pendant une saisie : la page suivie ne s'ouvre pas d'office (« Ouvrir sa page » reste). (4) `tools/dans-le-depot.js` ne résout pas un lien symbolique pendant : rien n'est écrit dans le dépôt, mais `mkdir` échoue sur un ENOENT brut au lieu du refus ; le bilan C6 normalise « lien/.. » comme du texte (vérification et écriture concordent) et ne revérifie pas avant d'écrire. (5) « Qui le garde ? » peut être posée alors que ce téléphone a déjà un soliste actif, ce que seul le serveur sait (après un SOLO_DEVICE_USED aussi : l'une des personnes en attente peut être ce soliste) : le choix finit alors en QR de reprise pour chacun. (6) Les boutons de « Qui le garde ? » ne passent pas à la ligne : quatre prénoms longs font déborder la barre d'infos de 320 à 390 px de large (la page défile de côté). (7) À traiter en premier : un 403 sans code sur `/api/state` (défi ou règle d'un proxy, y compris le tunnel Cloudflare du kit PC décrit dans GUIDE-BAR) compte comme un accès mort : relevés arrêtés, « Lien périmé », jetons des suivis en attente ou en cours oubliés. (9) Cases sans essai : suivi vers une table en cours au nouveau QR (succès, 403, panne, mise à jour), suivi « En solo » en cours pendant une mise à jour, suivi vers une table derrière un SOLO_DEVICE_USED. (10) Un refus 403 arrivé juste avant le nouveau QR reste non gardé (la page suivie ne s'ouvre pas, « Ouvrir sa page » reste) ; la question ne vibre qu'une fois par onglet ; un suivi réussi juste après le retour de la personne à cette table oublie son jeton. (8) Le plan (C3, lignes 813 et 817) dit encore qu'une page reste après un refus et que la question ne vient que pour des départs lus dans un même état : à remettre d'accord avec le code (refus gardés, question posée d'un relevé à l'autre).

**Why:** Chacun est rare et se rattrape (QR de reprise du bar, « Ouvrir sa page »). Aucun n'ouvre une page à une autre personne ni ne perd un titre.

**Context:** Relectures `review` du 30 novembre (PR #79) sur les jetons des suivis refusés. Pistes : (1) relire le stockage avant chaque écriture ; (2) `/api/state` donnerait `movedFrom.at`, et le refus noterait ce déplacement ; (3) rappeler `openFollowed` à la fermeture de la fiche ou à la sortie du champ ; (4) `fs.lstatSync` puis `readlinkSync` pour un lien pendant ; (5) `/api/state` dirait si ce navigateur a un soliste actif ; (6) `flex-wrap: wrap` sur la rangée des boutons de la question, mesuré avec quatre prénoms longs ; (7) accès mort sur `TABLE_ACCESS` seulement, tout autre 403 en « Hors ligne » avec relevés repris ; (8) `document-release` ; (9) essais à écrire ; (10) refus gardés à l'accès mort, clé de la question faite de ses personnes, suivi en cours abandonné si la personne revient.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Liste de « Détails » redessinée même quand une case a le focus

**What:** La liste des personnes de « Détails » se redessine à chaque état, même quand une de ses cases a le focus, puis rend le focus à la case de la même personne (`data-move-pick`).

**Why:** Trouvé par `/qa` le 30 novembre 2026 (ISSUE-001, faible, UX). `patch()` de `staff.html` ne réécrit pas un conteneur dont un `<input>` a le focus, une garde faite pour les champs de saisie ; une case cochée en est un. Tant qu'elle garde le focus, la liste ne suit plus : un titre ajouté ou envoyé ne change pas le compteur, et une personne partie ou déplacée ailleurs reste cochable (le serveur refuse alors le déplacement avec un message clair). C4 veut la liste redessinée à chaque état (2 s).

**Context:** Pour reproduire : « Détails » d'une table, toucher une case (le focus y reste), ajouter un titre pour cette personne depuis son téléphone : la ligne ne change pas pendant deux rafraîchissements, puis se met à jour dès que le focus quitte la liste. Dans le parcours courant, toucher « Déplacer » sort le focus de la liste et la liste suit. Rapport : `.gstack/qa-reports/run-20261130T110700Z/`.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot C du plan du 8 novembre 2026.

### Contrôle du protocole KaraFun

**What:** À la connexion, vérifier la version de KaraFun et les messages de sa télécommande. Une version ou un message inconnus font passer la file en mode manuel (envoi et lecture automatiques coupés), avec un bandeau au bar qui dit pourquoi.

**Why:** La file suit un protocole que KaraFun ne documente pas (Socket.IO 2.x). Une mise à jour de KaraFun qui le change ferait des envois faux ou perdus en pleine soirée, sans que le bar le sache.

**Context:** Reporté par la relecture CEO du 9 novembre 2026 (F11). Points de départ : `karafun.js` (`KaraFunBridge` et la détection des réglages pris en charge), `karafun-state.js` (`analyzeState`), les essais `test/kcs-protocol.test.js` et `test/kcs-connection.test.js`, et la règle d'AGENTS.md sur Socket.IO 2.x. Essais sur le faux KaraFun (`fake-karafun.js`) ; jamais d'essai destructif sur la vraie télécommande sans avoir vérifié son code actuel (CLAUDE.md). Même règle dans les deux modes.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** rien dans le plan du 8 novembre 2026.

### Mise à jour du kit Windows sans gestes à la main

**What:** Un script du kit, lancé depuis le dossier du kit neuf, qui arrête l'ancien kit (`ARRETER.bat`), copie son dossier `data` avant le premier lancement du kit neuf, remplace les raccourcis de `KaraFun Plus.exe` et garde l'ancien kit tel quel ; et le même script en sens inverse pour le retour arrière.

**Why:** En mode PC, installer une version ou revenir à la précédente demande cinq gestes PowerShell (plan du 8 novembre, « Ordre de travail »). Un raccourci oublié relance l'ancien kit le soir suivant, et un premier lancement du kit neuf avant la copie crée un `data` vide.

**Context:** Relevé par la relecture DX du 10 novembre 2026 (mise à jour et retour arrière). Le kit n'a aujourd'hui aucune procédure de mise à jour : `KIT-BAR-LISEZMOI.txt` dit seulement de sauvegarder `data`, et DEPLOIEMENT-SERVEUR (§19) refait un kit neuf depuis une archive du serveur. Le script reprendrait la vérification de `KIT-BAR-KARAFUN.zip.sha256` du §19 et ne toucherait jamais au `data` d'origine.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot A du plan du 8 novembre 2026 (installation de la v3.3.0).

## Design

### Un `DESIGN.md` tiré d'`app.css`

**What:** Écrire `DESIGN.md` avec `/design-consultation`, à partir d'`app.css`, du `<style>` de `client.html` et du thème clair de `stats.html` : variables de `:root` et leurs rôles, composants (`.btn` et ses variantes, `.badge`, `.pill`, `.staff-alert` et ses formes, `.disclosure`, `.link-btn`, `.switch`, `.tab-badge`, `.cover`), cibles de 44 px, grille de 12 colonnes du bar.

**Why:** La relecture design du plan du 8 novembre a jugé ses classes contre `app.css`, faute de `DESIGN.md`. Les plans suivants pourront citer les jetons par leur nom, et une relecture vérifier un écart au lieu de le chercher.

**Context:** Reporté par la phase design d'autoplan du 10 novembre 2026 (P5.8) : le gérant ne veut plus de questions, et le plan est figé. D'ici là, la règle transversale « Vocabulaire visuel » du plan tient lieu de garde. Y entrent les formes ajoutées par les lots A à E : `staff-alert info`, `song-more`, la règle commune `a.btn`, les titres de repli de 44 px.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lots D et E du plan du 8 novembre 2026 (les formes nouvelles d'abord).

### Contraste des boutons principaux

**What:** Le texte blanc des boutons principaux (`.btn.primary`, app.css:24 : « ＋ Chanson », « Commencer », « Personne seule : QR individuel », « Rejoindre la Battle », et les nouveaux « Déplacer » de Détails et « Envoyer » de l'étape du refus…) et du repère `.badge.live` du bar (app.css:221) a un contraste de 3,0:1 sur `--accent` (#ff4fa3), sous les 4,5:1 demandés pour un texte de 16 px.

**Why:** C'est l'action principale de chaque écran, lue dans un bar sombre sur des téléphones souvent en luminosité basse ; le gérant veut une page qu'un enfant de 5 ans comprend.

**Context:** Mesuré par la phase design du 10 novembre 2026 (passe 6). Le plan figé ne change que la pastille d'onglet et les infos urgentes, passées au texte `var(--bg)` (règle « Contraste »). Deux formes possibles : texte `var(--bg)` sur le même rose (6,3:1), ou un rose plus sombre sous le texte blanc. L'une ou l'autre change l'aspect de toutes les pages que les habitués connaissent : captures avant/après à montrer au gérant avant de choisir.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Jalon 2 livré ; choix du gérant sur l'aspect.

## Sécurité

### Politique de sécurité complète des pages (CSP)

**What:** Ajouter `script-src` par empreinte, `style-src` et `img-src` à la politique de contenu des pages du bar, des tables, des statistiques et de l'impression.

**Why:** Seul `esc()` protège aujourd'hui des prénoms hostiles : un oubli exécuterait du script dans la page du bar, qui tient la clé. `base-uri 'none'` (plan du 8 novembre, règle « En-têtes de sécurité ») ne bloque que le détournement par `<base>`.

**Context:** Reporté par la relecture CEO du 9 novembre 2026, section 3 (S3.9). `server.js` pose les en-têtes dans `SECURITY_HEADERS` (`server.js:281`), par `send()`. Chaque page n'a qu'un script en ligne (`client.html` charge aussi `/client-i18n.js`) ; `print.html` a une poignée d'événement en ligne à retirer (`onclick`). Recenser les styles en ligne et l'origine des pochettes (`coverUrl`, `server.js`) avant de fixer `style-src` et `img-src`. Tester les deux modes.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** règles « Textes venus des clients ou du bar » et « En-têtes de sécurité » du plan du 8 novembre 2026.

### La clé du bar hors du journal du serveur, en mode PC

**What:** En mode PC, écrire au journal du serveur (`journal/serveur-<date>.log`) l'empreinte de la clé du bar, comme le mode serveur (`staffKeyFingerprint`, `server.js:6237`), et garder la clé en clair à la seule console de `DEMARRER.bat`.

**Why:** `appLog` écrit la même ligne à la console et au journal (`server.js:619-623`) : la ligne « Clé du bar (autre appareil) » y met la clé en clair (`server.js:6338`). Ce journal sort maintenant du PC (DEPLOIEMENT-SERVEUR, §18, « Envoyer une soirée au développeur ») : sans le filtre `grep -v 'Clé du bar'`, la clé de la file qui tourne partirait avec.

**Context:** Relevé par la relecture d'ingénierie du 10 novembre 2026 (L5). En mode PC, la clé est tirée à chaque démarrage (`server.js:289`) : la ligne d'un journal ancien ne sert plus après un redémarrage, et ce PC obtient de toute façon la page du bar par `GET /`. GUIDE-BAR dit déjà de ne jamais envoyer cette ligne (`GUIDE-BAR.md:263`). Une écriture à la seule console, à côté d'`appLog`, suffit ; texte du mode PC changé avec son test (AGENTS.md). Le lanceur `KaraFun Plus.exe` n'a pas de fenêtre (`launcher/KaraFunPlus.cs:28-29`) : un autre appareil passe déjà par le QR « Accès du bar depuis un téléphone ».

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** rien dans le plan du 8 novembre 2026 ; le filtre du §18 (lot A6) reste.

## Déploiement

### Nommer les réglages dans le refus de l'agent de mise à jour

**What:** Quand `deploy/.env` n'a pas les mêmes clés que le `deploy/.env.example` de la version visée, l'agent de mise à jour (`deploy/update-agent.py`) les nomme, jamais leur valeur : « Réglages à ajouter dans deploy/.env avant cette version : X, Y. » ; « deploy/.env contient KARAOKE_REPAIR, que cette version n'attend pas : garde la ligne, installe la version corrigée par « Installer cette version », puis retire la ligne une fois cette version en service (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »). ».

**Why:** Une clé en trop et une clé manquante donnent aujourd'hui le même refus, « Cette version nécessite un réglage du serveur avant son installation. » (deploy/update-agent.py:288-289). Pendant un dépannage par `KARAOKE_REPAIR`, il fait chercher un réglage manquant alors qu'il faut retirer une ligne, même vide.

**Context:** Reporté par la relecture DX du 10 novembre 2026 (N2). Le code de l'agent ne suit pas les mises à jour (DEPLOIEMENT-SERVEUR.md:620-622) : le message n'arrive qu'après une réinstallation de l'agent par le mainteneur. En attendant, la carte « Mise à jour » dit, tant que `KARAOKE_REPAIR` est posée, de prévenir le mainteneur, qui suit « Couper la réparation » (DEPLOIEMENT-SERVEUR §18, étape 4 : la ligne retirée une fois la version corrigée en service ; plan du 8 novembre, A6). La règle reste : la dernière version exige les mêmes clés, une version choisie peut en avoir moins. Essais dans `test/update-agent.test.py` (cas « moins de réglages » et « plus de réglages »).

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot A du plan du 8 novembre 2026 (`KARAOKE_REPAIR`).

### Arrêt imprévu de la file écrit au journal du serveur

**What:** Un gestionnaire `uncaughtException` et `unhandledRejection` dans `server.js`, qui écrit au journal du serveur « Arrêt imprévu : <nom>[, code <code>] » et la pile sans le message (chemins depuis le dossier de l'application), puis arrête le processus en code 1, comme Node le fait aujourd'hui.

**Why:** `server.js` n'en a aucun : il ne rattrape que l'échec de `main()` (`server.js:6371`) et les erreurs d'écoute (`:6358-6368`). Une exception qui sort d'un rappel (`setImmediate`, minuterie, événement du pont KaraFun) arrête la file. Lancée par `KaraFun Plus.exe`, sans fenêtre (`launcher/KaraFunPlus.cs:28-29`), elle s'arrête alors sans trace : sa sortie d'erreur n'est lue par personne, et le bar ne voit que « Connexion perdue ».

**Context:** Relevé par la relecture d'ingénierie du 10 novembre 2026 (registre des modes de défaillance). Le lot A garde ses propres rappels : garde de la fin de soirée, passe des soirées closes gardée en entier, et, depuis la relecture d'ingénierie (relance du 10 novembre), les deux rappels de démarrage, port du bar et port des clients, qui écrivent « Impossible de démarrer : … » puis sortent par `process.exit(1)` (plan du 8 novembre, A3, « Ordre du démarrage »). Restent les autres rappels : `sync()` est déjà relancé par `setImmediate` à chaque changement du pont (`server.js:992`), et les minuteries de 2 s, de 3 s et de la minute tournent hors de tout `try/catch`. Ne jamais continuer après l'exception, l'état étant inconnu : écrire la ligne, puis sortir ; en mode serveur, Docker relance `app` (`restart: unless-stopped`, `deploy/compose.yaml:61`). Essai en vrai processus : une copie retouchée lève dans un rappel ; la ligne est au journal, sans le message, et le code de sortie vaut 1.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot A du plan du 8 novembre 2026 (forme des piles du journal du serveur).

## Développement

### Suite hors ligne sous 10 minutes

**What:** Lancer les fichiers de `node test/run-offline.js` en deux groupes en parallèle, dans `run-offline.js` lui-même : les fichiers purs et les bacs à sable `vm` d'un côté, les démos et les vrais processus de l'autre, sur leurs plages de ports réservées, pour que la suite repasse sous 10 minutes.

**Why:** La suite a duré 7 min 52 s le 10 novembre. `build-check` (`verify` avant gstack 1.103) coupe sa commande à 600 s (`gstack-checks run`), et une commande au premier plan du terminal de travail s'arrête à 10 min. Les lots A à E ajoutent des essais en bac à sable et en vrai processus. Dans la CI de `main` à 1c15d72, le 6 novembre, le job `linux` a pris 9 min 27 s, dont 8 min 21 s de suite sous couverture (limite 40 min), et le job Windows 12 min, dont 9 min 23 s (limite 90 min).

**Context:** Reporté par la relecture DX du 10 novembre 2026. En attendant, la suite se lance en arrière-plan, et `gstack-checks run --timeout 1200` de `build-check` aussi (plan, « Vérifications rapides »). Le plan du 8 novembre relève la durée de la suite et de chaque fichier nouveau à la fin de chaque lot, et, depuis la relecture d'ingénierie (relance du 10 novembre 2026), il fixe des plafonds : si, à la fin d'un lot, la suite passe 15 min dans le conteneur, le job `linux` 30 min ou le job Windows 60 min, ce travail passe avant le lot suivant, et, si c'est à la fin du jalon 2, il devient la première entrée de ce fichier, en P1. `run()` lance les fichiers l'un après l'autre et s'arrête au premier échec (`test/run-offline.js:12-27`) ; chaque démo a déjà son port (3100 à 3127). La couverture de la CI (`test/coverage.js`) relance la même suite et en profite. La règle « Rien à côté » reste à tenir : les essais du vrai solveur à budget de temps (`timefold-integration.test.js:445`, 15 s) ne tournent pas en même temps que l'autre groupe.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Fin du jalon 2 du plan du 8 novembre 2026 (durée mesurée après les lots B à E), sauf plafond dépassé plus tôt.

### Même police pour les mesures en navigateur, dans le conteneur et dans la CI

**What:** Donner aux mesures en navigateur de `staff-idle-layout` et de `client-open-duo-layout` la même police dans le conteneur de travail et dans la CI : une police fixée pour ces seuls essais, par exemple par un fichier fontconfig du dépôt donné à Chromium (`FONTCONFIG_FILE`), vers une police installée des deux côtés, choisie après comparaison avec les vrais téléphones du « Test sur place au bar ».

**Why:** `app.css:17` écrit en `system-ui`. Le conteneur de travail la rend en Inter (règle fontconfig du conteneur), avec Playwright 1.63.0 et Chromium 153 ; la CI a Playwright 1.56.1 et son Chromium 141 sur Ubuntu 24.04 (ci.yml:79, :105-106), et une police de `system-ui` que le jalon 1 relève ; `--with-deps` n'y installe pas Inter (sortie du job `linux` de `main`, le 6 novembre). Des mesures du plan sont à quelques pixels de leur seuil (carte « Sur scène » : 145 px pour 150) : un critère peut être vert dans l'un et rouge dans l'autre. La même version de Playwright aux deux endroits n'est pas possible : le conteneur de travail garde la sienne, sans `playwright install`.

**Context:** Reporté par la relecture DX du 10 novembre 2026 (passe 6). Le relevé de la police dans le job `linux` (`fc-match system-ui`) entre au jalon 1 (relecture ingénierie du 10 novembre 2026, M5). Depuis la relance de la relecture d'ingénierie, chaque critère absolu écrit sa mesure aux deux endroits (« Mesure : … »), et le compte rendu note « à confirmer par la CI » ceux qui sont à moins de 23 px de leur seuil dans le conteneur ; reste la même police aux deux endroits. En attendant, la CI fait foi (plan du 8 novembre, D6). Une police fixée change ce qui est mesuré : la comparer d'abord aux vrais téléphones, puis refaire les valeurs des sondes de la phase design.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lots D et E du plan du 8 novembre 2026 (critères absolus de D6 et d'E8), et la police relevée dans la CI au jalon 1.

### Bilan C6 partiel pour chercher la cause d'un refus

**What:** Deux options de `test/bilan-deplacements.js`, `--cas <n>[,<n>]` et `--reglage chacun|tables|compromis[,…]`, qui ne refont qu'une partie du bilan C6. Leur récapitulatif commence par « Bilan partiel : ne vaut pas bilan C6. », et le bilan entier reprend ces résultats s'ils ont la même empreinte de reprise.

**Why:** Après la correction d'un défaut trouvé par un cas refusé, tout le bilan se refait : environ 40 min, 63 rejeux Timefold par soirée. Un bilan partiel donnerait en quelques minutes les tableaux du seul cas en cause, avant le bilan entier.

**Context:** Proposé par la relecture DX du 10 novembre 2026 (N12, M4) et reporté par sa critique : aucune étape acceptée du plan du 8 novembre n'en a besoin. La cause d'un refus se cherche avec `node test/rejeu-soiree.js <cas>-gestes.json --libre --solveur --gestes --cles --trace HH:MM` ; un tableau se refait à la main après `--ecrire <dossier>` ; un défaut corrigé fait refaire tout le bilan (C6, « Seuils et classement »), et l'empreinte de reprise ne garde que les cas dont rien n'a changé.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot C du plan du 8 novembre 2026 (`test/bilan-deplacements.js`).

### Une seule écriture durable pour les fichiers de données

**What:** Une fonction commune d'écriture durable (`.tmp` propre au processus, synchronisé, renommé, puis dossier synchronisé hors de Windows ; sous Windows, renommage refusé par `EPERM`, `EBUSY` ou `EACCES` refait trois fois, après 10, 50 puis 200 ms), employée par la sauvegarde de soirée (`night-state.js`), la mise à jour (`server-update.js`) et la réparation des journaux (`evening-journal.js`).

**Why:** Le plan du 8 novembre ajoute une troisième copie de ce schéma. `NightStateStore.save` synchronise son fichier sans son dossier (night-state.js:842-853), alors que `writeChoice` synchronise les deux (server-update.js:208-229) : un agent copie celle qu'il voit en premier. Seule la réparation refait un renommage refusé sous Windows (lot A4, « Ordre d'écriture ») : la sauvegarde de soirée, qui renomme à chaque passe où la soirée change, lève encore au premier verrou d'un antivirus ou d'un dossier synchronisé, et `saveNight` coupe alors l'envoi automatique (server.js:592-608).

**Context:** Relevé par la relecture d'ingénierie du 10 novembre 2026 (étape 0) ; le nouvel essai du renommage sous Windows vient de sa relance du même jour (EDGE-5). Sans la synchronisation du dossier, une coupure de courant peut perdre le dernier renommage de la sauvegarde de soirée ; la reprise retombe alors sur l'autre génération, d'où la priorité basse. Avec le lot A, le disque en mémoire des essais (`test/evening-stats-routes.test.js`) reçoit `openSync`, `fsyncSync` et `closeSync`, et `EveningJournal` reçoit `platform` et `sleep` : la fonction commune les reçoit de même. Garder les codes et les textes d'erreur de chaque appelant ; essais : les trois appelants, chacun avec une synchronisation en échec et, sous `platform: 'win32'`, un renommage refusé deux fois puis accepté.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot A du plan du 8 novembre 2026 (écritures synchronisées de la réparation).

### Essai automatique du suivi d'une personne déplacée dans un vrai navigateur

**What:** Un essai en vrai navigateur (Playwright) sur une démo : le bar déplace deux personnes d'un même téléphone vers une autre table par `POST /api/staff/people/move`, et la page de leur ancienne table, ouverte avec leurs jetons, suit seule jusqu'à la nouvelle (adresse, jetons sous la nouvelle clé, personnes gérées) ; puis le même geste vers « En solo », avec « Qui le garde ? ».

**Why:** Dans le plan du 8 novembre (C6), la page et le serveur s'essaient chacun de leur côté, l'autre étant simulé ; le parcours entier n'est joué qu'au `qa` du jalon 2, une fois, sans garde contre une régression ensuite.

**Context:** Reporté par la relecture ingénierie du 10 novembre 2026. En attendant, les formes exactes de `relocated` et de la réponse de `follow` sont essayées des deux côtés (C6). Un tel fichier s'ignore sans Playwright, comme les six de la règle « Rien d'ignoré en silence », qu'il faudrait alors compléter, et prend un port de démo libre (3100 à 3127 sont pris, `test/run-offline.js:60-77`). Modèle : `test/staff-idle-layout.test.js` (démo sur un port fixe, état lu par la page).

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Lot C du plan du 8 novembre 2026.

### `npm test` lance la suite hors ligne

**What:** Faire de `npm test` l'entrée de la suite (`node test/run-offline.js`), ou d'un groupe rapide qui finit par la commande de la suite entière et le dit (« Essais rapides seulement : la suite entière est node test/run-offline.js »).

**Why:** `npm test` ne lance que `test/scheduler.test.js` (package.json:10) : 16 essais en 0,2 s, « 16 tests OK », sur 136 fichiers d'essai. Un agent ou un développeur qui tape la commande habituelle croit la recette passée.

**Context:** Relevé par `/devex-review` du 30 novembre 2026 (jalon 2), antérieur à la branche. La suite entière dure 8 à 9 min (506 s le 30 novembre) : `npm test` vers elle doit garder le conseil de CONTRIBUTING (arrière-plan, sortie dans un fichier) ; la CI lance `node test/coverage.js`, pas `npm test`.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P2
**Depends on:** Rien.

### Vérification du poste avant la suite, et fichiers ignorés comptés à la fin

**What:** Une vérification du poste en une commande (par exemple `node test/run-offline.js --verifier-poste`) : Node 26, le Java du jar du solveur, Playwright et Chromium, avec pour chaque manque la commande qui l'installe (celles de `.github/workflows/ci.yml:105-106`, Playwright 1.65.0) ; et une dernière ligne de la suite qui compte les fichiers ignorés (« … OK, 6 fichiers ignorés : Playwright ou Chromium absent »).

**Why:** Sans Playwright, un fichier de mesures en navigateur sort en code 0 avec une ligne « ignoré (Playwright ou Chromium absent) » (essayé le 30 novembre sur `staff-qr-layout`) et la suite finit en « OK » ; CONTRIBUTING renvoie à une ligne `node -e` de ci.yml pour le savoir avant, et aucun document ne dit comment installer Playwright. Avec Java 21, le vrai Timefold s'arrête sur `UnsupportedClassVersionError` (69 > 65) et « L'optimiseur de file s'est arrêté », sans dire qu'il faut Java 25 (constaté pendant le jalon 2). Avec Node 22, `npm ci` n'émet qu'un avertissement `EBADENGINE` et la démo tourne : rien n'arrête avant la suite.

**Context:** Relevé par `/devex-review` du 30 novembre 2026 (jalon 2), antérieur à la branche. La règle « Rien d'ignoré en silence » (`test/playwright-skip.test.js`) garde la ligne « ignoré » et l'annotation de la CI ; la CI échoue déjà avant la suite si Playwright manque. Aucun fichier `.node-version` ni `.nvmrc` : en ajouter un (26) aide les gestionnaires de versions.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P2
**Depends on:** Rien.

### Options de `server.js` : aide, et refus d'une option inconnue

**What:** `node server.js --help` qui liste `--demo`, `--code`, `--port`, `--public-port`, `--no-open`, `--solver`, `--server`, `--print-staff-url` et `--rotate-staff-key` ; une option inconnue refusée en code 2 avant le démarrage, comme `tools/captures-avant-apres.js` ; et, lancé depuis les sources, le message du port déjà pris qui cite `--port`.

**Why:** `arg()` (server.js:70) ignore toute option inconnue : `node server.js --help`, ou `--dmeo`, démarre le mode PC. `--port`, `--no-open` et `--solver` ne sont écrits que dans le code. Port pris : « Le port 3700 est déjà utilisé : le programme tourne peut-être déjà dans une autre fenêtre. », code 1, sur la sortie standard, sans la commande qui contourne (essayé le 30 novembre).

**Context:** Relevé par `/devex-review` du 30 novembre 2026 (jalon 2), antérieur à la branche. Les lanceurs du kit (`.bat`) et l'image passent des options connues : les garder, avec `test/startup-port.test.js` et les essais du mode PC (AGENTS.md, « Cohérence des deux modes ») ; le texte du bar ne cite pas `--port`, réservé au lancement depuis les sources.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Erreurs d'usage des outils de bilan sur la sortie d'erreur

**What:** `test/rejeu-soiree.js` et `test/bilan-deplacements.js` écrivent leurs erreurs d'usage (option inconnue, argument manquant) sur la sortie d'erreur, avec ce qui manque nommé (« export.json attendu ») avant l'usage.

**Why:** Aujourd'hui ces erreurs vont sur la sortie standard, en code 2 : avec `--json > bilan.json`, l'usage finit dans le fichier ; sans argument, `rejeu-soiree` n'affiche que l'usage. Les erreurs de lecture (`Export de soirée introuvable ou illisible : … (ENOENT)`, `--avant : « … » n'est ni un dossier ni une révision git de ce dépôt.`) vont déjà sur la sortie d'erreur, en code 1, comme celles de `tools/captures-avant-apres.js` (code 2 et « rien n'est écrit »).

**Context:** Relevé par `/devex-review` du 30 novembre 2026 (jalon 2), antérieur à la branche. `main()` reçoit déjà `printError` (test/rejeu-soiree.js:2566) ; garder les codes 0, 1 et 2 et adapter les essais qui lisent la sortie.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### Version affichée depuis les sources

**What:** Relever la version de `package.json` à chaque publication (étape de `.github/RELEASE.md`), ou afficher « développement, après vX.Y.Z » quand la page et la console ne viennent pas d'un kit publié.

**Why:** `package.json` dit 3.2.0 alors que v3.4.0 est publiée (18 novembre) : la démo, la page du bar et les captures du jalon 2 affichent « v3.2.0 · <commit> » (server.js:41-44 lit `package.json` hors kit).

**Context:** Relevé par `/devex-review` du 30 novembre 2026 (jalon 2), antérieur à la branche. Le kit et l'image lisent leur propre version publiée ; seule la copie de travail est en cause. `FULL_RESTORE_SINCE` et la mise à jour comparent des versions : vérifier qu'aucun essai ne compte sur 3.2.0.

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

## Rotation

Deux règles demandées le 30 novembre 2026, retirées de la livraison suivante, puis reprises le 1er décembre à la demande du gérant : un duo où l'on n'est qu'invité ne fait plus perdre son premier passage, et la protection des habitués face aux arrivées devient le réglage du bar « Nouveaux de suite au plus » (0 par défaut, comme avant). Bilan de la soirée du 27 novembre dans la PR.

### Timefold : suivre la règle du duo invité et le réglage des nouveaux de suite

**What:** `QueueScore.java` et `FairSeed.java` reçoivent `physicalCount` (titres et duos confondus) : leur donner aussi les titres de chacun (un duo où l'on n'est qu'invité ne compte pas) et le réglage `firstRunMax`.

**Why:** l'ordonnanceur (`rotation.js#_pick`) impose les deux règles et le plan Timefold ne départage que ce qu'elles permettent ; mais Timefold optimise encore l'ordre d'avant, son plan sert donc moins là où elles jouent.

**Context:** requête dans `lib/scheduler/solver.js` ; `solver/src/main/java/fr/karafun/plus/solver/QueueScore.java` et `FairSeed.java`. Bilan avant/après exigé (`bilan-timefold.yml`).

**Effort:** M (humain) / M (Claude Code + gstack)
**Priority:** P3
**Depends on:** Rien.

### File d'attente : dire à chacun où il en est, sans montrer l'attente des autres

**What:** sur le téléphone de chacun : une carte « ton passage » avec une fourchette d'attente ; une liste en deux zones (les prochains, qui ne bougent plus ; « ensuite », dont l'ordre peut encore changer) ; quand son titre recule, une phrase générale (« une première chanson est passée devant », « quelqu'un qui attendait depuis plus longtemps a ajouté un titre ») ; l'attente estimée avant de demander un titre. Sur la page du bar seulement : la place de chacun (l'heure qui sert au tri) et l'effet d'un déplacement avant de le valider.

**Why:** demande du gérant du 19 décembre 2026 : que personne ne se demande pourquoi son titre recule, sans révéler qu'un geste du bar a avancé quelqu'un. L'attente de chacun affichée à tous, ou une pastille « placé par le bar », le montrerait.

**Context:** la v3.10.0 n'affiche que la règle en une phrase et, à côté de « 1re fois », « Pas encore chanté ce soir. » (`public/client.html`, `queueRule`, `queueLegendLine`). Une phrase sur l'avance en minutes d'une première chanson a été retirée le 19 décembre 2026 : le gérant ne la comprenait pas et n'en voyait pas l'intérêt. Les cinq propositions ont été envoyées au gérant le 19 décembre ; il ne les a pas encore validées. Mesure du 20 décembre 2026, sur trois soirées rejouées : dans la file d'attente, le prochain titre d'une personne recule au moins une fois dans 17 à 26 % des cas (18 à 30 % dans les modes par tours), surtout derrière une première chanson (44 à 52 % des reculs) ou derrière le titre ajouté tard par quelqu'un qui attendait depuis plus longtemps (23 à 31 %) ; avec une avance de 0 minute, 2 à 7 %. La phrase qui dit pourquoi un titre recule lui a été reproposée le même jour, avec ces mesures : il ne l'a pas retenue (de l'audit, seule la révision des textes a été acceptée).

**Effort:** L (humain) / M (Claude Code + gstack)
**Priority:** P1
**Depends on:** La validation du gérant.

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

### Journal de soirée : le motif de chaque passage

**What:** écrire au journal, à chaque passage choisi, la liste ordonnée des candidats avec leur place et la règle qui a tranché ; l'ordre de la file à chaque changement ; l'auteur de chaque geste du bar (appareil, session) ; la réservation du prochain annoncé ; les titres abandonnés après une longue attente. Faire rejouer « Pas prêt » et « Vider toutes les chansons » par `test/rejeu-soiree.js`.

**Why:** analyse de la soirée du 18 décembre 2026 : le journal a suffi, mais seulement en rejouant la soirée, et 4 décisions sur 122 ne se rejouent pas. On ne peut pas répondre directement à « pourquoi j'ai reculé à 00:41 ? ».

**Context:** `evening-journal.js`, `lib/scheduler/rotation.js#_pick`, `test/rejeu-soiree.js`.

**Effort:** M (humain) / M (Claude Code + gstack)
**Priority:** P2
**Depends on:** Rien.

### Bilan de rotation : les attentes avant l'équilibre des passages

**What:** `AGENTS.md` et `CLAUDE.md` jugent un changement de rotation sur l'indice de Jain et le nombre de passages de chacun. Réécrire la règle et le tableau de `test/rejeu-soiree.js` autour de l'attente entre la demande d'un titre et son passage : moyenne, neuf titres sur dix, plus longues attentes, doublements par quelqu'un qui a déjà chanté.

**Why:** demande du gérant du 19 décembre 2026 : le nombre de passages de chacun n'est pas le bon critère (quelqu'un présent quatre heures chante plus que quelqu'un arrivé depuis une heure), l'attente l'est. Dans la file d'attente, l'indice de Jain bouge sans rapport avec ce que vivent les clients.

**Context:** `AGENTS.md` (règle du bilan avant/après d'un changement de rotation), `CLAUDE.md`, `test/rejeu-soiree.js`.

**Effort:** M (humain) / S (Claude Code + gstack)
**Priority:** P2
**Depends on:** L'accord du gérant sur le nouveau texte de la règle.

### Détail des solos et duos au toucher sur une grande tablette

**What:** au-delà de 900 px (tablette tenue en largeur, écran tactile), ouvrir le détail des solos et duos d'une ligne de la File d'un toucher, comme le menu ⋯ des petits écrans.

**Why:** depuis le 1er décembre 2026, sous 900 px, le détail (heure et durée du dernier solo et du dernier duo) est en tête du menu ⋯ de la ligne ; au-delà, seul « S2 D1 » se voit au toucher, le détail restant dans l'infobulle de la souris.

**Context:** `public/staff.html`, `queueRow` (`stageInfo`, `stageBadge`) ; `public/app.css`, `.row-info` et le menu `.row-actions` (sous 900 px).

**Effort:** S (humain) / S (Claude Code + gstack)
**Priority:** P3
**Depends on:** Un bar qui utilise une tablette de plus de 900 px.
