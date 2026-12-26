# Démarrer la file karaoké et l'utiliser au bar

Ce guide décrit la file avec le kit Windows. Si elle tourne sur un serveur Linux, lis d'abord [DEPLOIEMENT-SERVEUR.md](DEPLOIEMENT-SERVEUR.md) : démarrage, arrêt, accès des gérants, Spotify et sauvegardes y diffèrent.

## L'essentiel en une page

**La toute première fois**, la page du bar ouvre seule « Premiers pas » : sept étapes, avec les images de KaraFun, jusqu'à la première chanson lancée. Ensuite, il se retrouve dans « Plus ».

**Avant l'ouverture**

1. Double-clique sur `KaraFun Plus.exe` : la page du bar s'ouvre. Sur un serveur Linux, la file est déjà allumée : ouvre la page du bar par son lien.
2. Dans KaraFun, active la **Télécommande**. La page du bar doit dire « KaraFun connecté » ; sinon, saisis le code affiché par KaraFun dans « Plus » → « KaraFun ».
3. En haut de la page, le **rappel de début de soirée** donne deux réglages de KaraFun à vérifier à l'œil. Puis touche « Oui, c’est vérifié ».
4. Crée les tables dans « Accueil », ou imprime leurs QR depuis « Plus » → « Accès et QR ».

**Quand les clients arrivent**

- **Une table** : touche sa tuile dans « Accueil » et montre le QR. Le premier téléphone inscrit l'affiche ensuite aux autres.
- **Une personne seule** : touche « Personne seule : QR individuel ». Un QR par personne.
- **Un bar privatisé** : « Accueil » → « Événement privé », un seul QR pour tout le monde.

**Pendant la soirée**

- La file se range seule : **la personne qui attend depuis le plus longtemps chante**. Il n'y a rien à régler.
- « Scène » montre qui chante et qui vient ensuite. « Lecture » lance le titre ; l'interrupteur « Lecture automatique » les enchaîne sans toi. Il est coupé à chaque nouvelle soirée : quand la première chanson attend, « Tout est prêt : lance … » s'affiche en haut de tous les écrans, avec le bouton et la case.
- « Priorité », sur une ligne de la « File », fait passer quelqu'un tout de suite. Les autres gardent leur ordre.
- Quelqu'un s'en va : « Repères » → « Parti ». Une table s'en va : « Accueil » → « Détails » → « Table partie ».
- Téléphone perdu ou déchargé : « Donner un chanteur à un autre téléphone », en bas d'« Accueil ».

**À la fermeture**

- « Plus » → « Fermeture du bar » : choisis l'heure, puis « Valider l’heure ». La file s'arrête d'elle-même à temps.
- Rien d'autre à faire : la soirée se clôt seule le matin, avec ses statistiques.

**Si ça coince**

| La page du bar dit | Fais ceci |
| --- | --- |
| « Ce code KaraFun ne répond pas » | Recopie les chiffres affichés par KaraFun, et vérifie que sa Télécommande est activée. |
| « KaraFun fermé ou code changé » | Lance KaraFun, active sa Télécommande, puis clique **une fois** sur « Reconnecter ». |
| « KaraFun limite les essais jusqu'à 20:00 » | Attends l'heure affichée et pilote depuis KaraFun d'ici là. Relancer la file ne sert à rien. |
| « KaraFun déconnecté par toi » | Rien d'anormal : quelqu'un a touché « Déconnecter KaraFun ». « Plus » → « KaraFun » → « Reconnecter » reprend, sans retaper le code. |
| « Message de KaraFun illisible » | Pilote depuis KaraFun, puis touche le « Reconnecter » de l'alerte. |
| Un réglage de KaraFun à corriger (« Rotation des chanteurs », administrateur, invités, « Demander les options ») | Clique dans KaraFun là où l'alerte le dit : elle part seule. Tous les réglages : [Les réglages de KaraFun](#les-réglages-de-karafun). |
| « Sauvegarde impossible » | Garde le programme ouvert et libère de la place sur le disque. |

Un téléphone affiche « Lien périmé » : fais-lui scanner de nouveau le QR de sa table, ou donne un nouveau QR à une personne seule. Le détail de chaque alerte est dans [Sauvegarde et reprise après incident](#sauvegarde-et-reprise-après-incident).

## Sommaire

**Tous les soirs**

- [Démarrage en un clic et essai à la maison](#démarrage-en-un-clic-et-essai-à-la-maison), avec [les réglages de KaraFun](#les-réglages-de-karafun) et [le nom et le logo du bar](#nom-et-logo-du-bar)
- [Accueillir les clients](#accueillir-les-clients) : tables, personnes seules, événement privé, déplacements
- [L'ordre de passage](#lordre-de-passage) : la règle, les gestes du bar, les bonus
- [Présence](#présence) : « Je suis là » et « Pas prêt »
- [Duos](#duos)
- [Battle KaraFun](#battle-karafun)
- [Le jour de la soirée et remise à zéro](#le-jour-de-la-soirée-et-remise-à-zéro) : heure de fermeture, fin de soirée
- [Statistiques de la soirée](#statistiques-de-la-soirée)

**Les pages et les réglages**

- [La page des chanteurs](#la-page-des-chanteurs) et [la page du bar](#la-page-du-bar)
- [Réglages de titre](#réglages-de-titre) et [Spotify pendant les silences](#spotify-pendant-les-silences)

**Installer, publier, mettre à jour, dépanner**

- [Test sur place au bar](#test-sur-place-au-bar)
- [Publier les pages clients sur Internet](#publier-les-pages-clients-sur-internet)
- [Mettre à jour](#mettre-à-jour)
- [Se faire suivre à distance](#se-faire-suivre-à-distance), sur ton propre serveur
- [Sauvegarde et reprise après incident](#sauvegarde-et-reprise-après-incident)

## Démarrage en un clic et essai à la maison

### Le guide « Premiers pas »

Il s'ouvre seul sur une installation neuve, jamais sur un bar qui a déjà servi. Pour le rouvrir : « Plus » → « Premiers pas ».

1. **Où est KaraFun ?** Sur cet ordinateur ou un autre, KaraFun ou KaraFun Stage.
2. **Allumer la Télécommande**, puis recopier son code.
3. **Régler KaraFun**, un geste par écran. Ce que KaraFun transmet se coche seul (« vu dans KaraFun ») ; le reste, KaraFun ne le dit pas : tu le confirmes toi-même (« Oui, c’est coché »).
4. **Essayer avec un téléphone** : une table « Essai » est créée, le téléphone choisit une chanson, « Lecture » la lance. La table et sa chanson disparaissent ensuite. Si KaraFun n'a rien lancé après quelques secondes, l'écran dit quoi faire.
5. **Lancer la soirée** : KaraFun attend (« Démarrer en pause »), c'est la file qui donne le départ. Deux choix, qui règlent vraiment l'application pour cette soirée :
   - « Ça s'enchaîne tout seul » (conseillé) : quelques secondes après chaque chanson, la suivante part. Le délai est de 8 secondes, réglable dans « Plus » → « Règles de la soirée » → « Délais » ;
   - « Je lance chaque chanson » : touche « Lecture » quand le chanteur a le micro.

   Ça se change à tout moment sur l'écran « Scène », avec « Lecture automatique ».
6. **La page du bar sur votre téléphone** : un QR privé à scanner, puis une icône à poser sur l'écran d'accueil. L'étape se coche seule quand le téléphone ouvre la page. Voir « La page du bar sur un téléphone », juste après.
7. **Accueillir les clients** : tables (leur nombre et leurs places), personnes seules, soirée privée ; plusieurs choix possibles, avec leurs QR.
8. **C'est prêt** : ce qu'il faut faire chaque soir.

Chaque soir, la lecture automatique repart coupée. Quand la première chanson attend et que personne n'est sur scène, la page du bar affiche « Tout est prêt : lance … ». Touche « Lecture », ou coche « Enchaîner tout seul » : les chansons partent alors toutes seules, celle-ci comprise. Le message disparaît au premier titre lancé ; la croix le ferme pour toute la soirée.

La croix le ferme : il reprend au même endroit, même sur un autre appareil. « Passer le guide » l'arrête pour de bon. L'essai compte comme un passage dans les statistiques de la soirée.

### La page du bar sur un téléphone

« Plus » → « Premiers pas » → « La page du bar sur un téléphone » montre un QR privé : scanne-le avec le téléphone du bar, jamais devant les clients. Avec la file sur un PC, le téléphone doit être sur le même Wi-Fi que lui.

Le téléphone propose alors, une seule fois par QR, « Mettre l'icône » : la page du bar s'ouvre ensuite d'un toucher, les soirs suivants aussi. Le même bouton de « Plus », touché sur le téléphone, montre de nouveau les gestes.

- Sur un PC, le QR change à chaque démarrage. Seul un téléphone où tu as touché « Mettre l'icône » garde son accès.
- Téléphone perdu, ou employé parti : « Plus » → « Accès et QR » → « Accès du bar depuis un téléphone » → « Les oublier », puis redémarre la file. Tant qu'elle n'a pas redémarré, une page restée ouverte marche encore et aucune icône ne peut être posée.
- L'icône n'ouvre plus rien ? L'adresse du PC sur le Wi-Fi a changé : retire l'icône, scanne le QR de nouveau et repose-la.

### Lancer la file

1. Sur le PC du bar, décompresse **entièrement** `KIT-BAR-KARAFUN.zip`, puis double-clique sur `KaraFun Plus.exe` dans le dossier `karaoke-bar`. Le kit contient Node.js et les dépendances : ni Node.js ni outil de développement ne sont à installer.

   KaraFun reste à installer séparément. Le lanceur le démarre s'il le trouve aux emplacements Windows habituels ou au chemin indiqué par `KARAFUN_EXE`. Sinon, lance KaraFun manuellement. `DEMARRER.bat` reste disponible en secours pour afficher les messages techniques.

   Sur un serveur Linux, rien n'est à lancer : la file reste allumée. Lance alors KaraFun lui-même, jamais `KaraFun Plus.exe`, qui ouvrirait une seconde file (DEPLOIEMENT-SERVEUR.md, section 14).

2. Active la **Télécommande** dans KaraFun et lis le code affiché. La file réutilise le dernier code KaraFun enregistré sur ce PC : vérifie qu'il est toujours le bon et que la page du bar indique « KaraFun connecté ». Au premier lancement, saisis le code actuel dans « Plus » → « KaraFun » et clique sur « Connecter ».

   Si le code change pendant la soirée, saisis le nouveau au même endroit et clique sur « Changer le code ». Le programme ne détecte pas automatiquement un nouveau code KaraFun.

3. Si la file tourne déjà, `KaraFun Plus.exe` ouvre simplement la page du bar. Sur le PC, `http://localhost:3000/` permet aussi de la retrouver. Ne lance pas deux soirées sur le même port.

   Si la page affiche « KaraFun fermé ou code changé : essais arrêtés » (la file a cessé d'essayer pendant la fermeture), clique sur « Reconnecter » une fois la Télécommande de KaraFun activée.

   Sur un serveur Linux, ouvre la page du bar par son lien complet (DEPLOIEMENT-SERVEUR.md, section 13).

4. Crée les tables une par une, choisis leur nom et leur effectif, puis montre leur QR en grand (écran « Accueil », toucher la table) ou imprime-les depuis « Plus » → « Accès et QR ». L'effectif proposé est de 4 personnes par table. Renommer une table ne change pas son QR.

   Le groupe **« En solo »** est prêt dès le démarrage ; chacune des personnes venues seules garde son propre tour. Pour accueillir une nouvelle personne seule, touche **« Personne seule : QR individuel »** en haut de l'écran « Accueil » (ou la tuile « En solo ») et montre-lui ce QR. Hors événement privé (voir plus bas), il n'y a pas de QR commun « En solo » à afficher ni à imprimer : chaque personne seule reçoit son propre QR.

5. Pour un essai limité au réseau domestique, choisis l'adresse locale de ce PC dans « Configurer l'adresse des QR », puis scanne un QR avec un téléphone sur le même Wi-Fi. Certains réseaux invités bloquent les échanges entre appareils. Sur un serveur Linux, l'adresse des QR est fixée par `KARAOKE_PUBLIC_URL` et ne se change pas depuis la page du bar.

### Les réglages de KaraFun

À faire une fois sur le PC du bar, puis à revoir après une mise à jour de KaraFun.

- **Surveillé par la page du bar** : KaraFun transmet ce réglage à la file. Changé par erreur, il s'affiche en haut de la page, avec l'endroit où cliquer. L'alerte part seule une fois le réglage corrigé.
- **À vérifier à l'œil** : KaraFun n'en dit rien. Aucune alerte ne peut te prévenir.
- **Rappelé à chaque soirée** : à vérifier à l'œil aussi, et la page du bar t'y fait penser au début de chaque nouvelle soirée.

Sur Mac, les menus sont tout en haut de l'écran, pas dans la fenêtre de KaraFun.

**Indispensables**

| Dans KaraFun | Ce qu'il faut | Qui le vérifie |
| --- | --- | --- |
| Menu « Lecture », tout en bas : « Démarrer en pause » | coché | rappelé à chaque soirée |
| Menu « Options » (sur Mac : menu « Lecture »), dernière ligne : « Demander les options » | coché | surveillé par la page du bar |
| Au-dessus de la file de KaraFun, dans la liste : la « Rotation des chanteurs » | désactivée : la liste propose « Activer la rotation des chanteurs » | surveillé par la page du bar |
| « Télécommande », en haut : l'interrupteur | activé | surveillé par la page du bar |
| « Télécommande », « Lien » : « Afficher le QR Code sur l'écran » | décoché | rappelé à chaque soirée |
| « Télécommande », « Participants » : `FileKaraoke-…` (le numéro varie) | coché : il est administrateur | surveillé par la page du bar |
| « Télécommande », « Permissions » | « Voir la file d'attente » cochée, toutes les autres décochées | surveillé par la page du bar tant que `FileKaraoke-…` n'est pas administrateur, puis à vérifier à l'œil |

**Secondaires**, dans « Réglages », en haut à droite de KaraFun

| Dans KaraFun | Ce qu'il faut | Qui le vérifie |
| --- | --- | --- |
| « File d'attente » : « Au double-clic de l'élément » | « Ajouter à la file d'attente » | à vérifier à l'œil |
| « Bannière défilante » | affichée, 1 chanteur, message « Demandez un code au bar pour chanter » | à vérifier à l'œil |
| « Musique d'attente » (dans KaraFun Stage : bouton rond en haut, à droite de « Télécommande ») | désactivée | à vérifier à l'œil |

**Avec un KaraFun sans « Pro »**, la « Rotation des chanteurs » n'existe pas, et « Participants », « Permissions » et « Bannière défilante » ne se règlent pas : passe ces quatre lignes, la file marche sans elles.

**À imprimer.** « Plus » → « Premiers pas », puis « Fiche KaraFun » ou « Fiche KaraFun Stage » : ces réglages sur une feuille A4 recto verso, avec des images. La fiche s'ouvre sans Internet sur le PC du bar ; sur un téléphone, elle se partage aussi.

Une alerte de réglage n'arrête ni l'envoi des titres, ni la soirée. S'il y a plusieurs réglages à corriger, la page montre le plus grave et rappelle les suivants dessous (« Ensuite : … »). Fermée avec **×**, une alerte revient si le réglage est corrigé puis changé de nouveau.

**« Voir où ».** Chaque alerte qui demande un geste dans KaraFun, et le rappel de début de soirée, ont ce bouton. Il montre l'endroit exact sur une image de KaraFun, ou de KaraFun Stage. Les images viennent de Windows.

**Le rappel de début de soirée.** « Démarrer en pause » coché, « Afficher le QR Code sur l'écran » décoché : KaraFun ne transmet pas ces deux réglages. À chaque nouvelle soirée, un bandeau gris en haut de la page te demande donc de les vérifier. Ce n'est pas une alerte : la file ne sait pas s'ils sont bons. Touche « Oui, c’est vérifié » : il se ferme sur tous les appareils du bar jusqu'à la soirée suivante, même si tu recharges la page ou relances le programme.

**La « Rotation des chanteurs ».** La file décide déjà de l'ordre : les deux se contredisent. Tant que la rotation est activée, KaraFun refuse aussi de retirer un titre de sa file, même demandé par un administrateur.

- **Pour la désactiver** : ouvre la liste au-dessus de la file de KaraFun, choisis « Désactiver la rotation des chanteurs », puis « Confirmer ». KaraFun prévient qu'il supprime ses groupes de chanteurs : la file ne s'en sert pas.
- **« File d'attente », dans la même liste, ne suffit pas** : KaraFun change seulement d'affichage, et la rotation reste activée. Si la liste propose encore « Désactiver la rotation des chanteurs », elle l'est toujours.
- **Activée en pleine soirée**, elle met les titres qui attendaient dans un groupe « Hors rotation ». La file ne les compte pas comme passés, le journal les nomme, et ils reviennent quand tu la désactives.
- Elle existe dans KaraFun Stage et dans KaraFun avec « Pro ». Un KaraFun sans « Pro » n'a pas cette liste.

**Les « Permissions » des invités.** KaraFun ne donne à la file que ses propres droits.

- `FileKaraoke-…` pas encore administrateur : ce sont ceux des invités. La page nomme ceux qui sont en trop.
- `FileKaraoke-…` administrateur : il a tous les droits, et la file ne voit plus ceux des invités. Le dernier relevé reste affiché, avec son heure, jusqu'à ce que tu fermes l'alerte.
- Toutes les permissions cochées, ou un abonnement qui ne permet pas de les régler : la file reçoit la même chose qu'un administrateur, donc **aucune alerte**. Seul un essai avec un téléphone invité le montre ([Avant de montrer le QR KaraFun à la salle](#avant-de-montrer-le-qr-karafun-à-la-salle)).

### Nom et logo du bar

Ouvre « Plus » → « Nom et logo du bar » : saisis le nom (40 caractères au plus), choisis un logo, puis touche « Enregistrer ». L'aperçu montre l'en-tête tel que le voit un client.

Les clients les voient sans que l'en-tête de leur page prenne plus de place (seul un nom de table très long passe sur trois lignes, pour rester entier) :

- **en haut de leur page** : le logo remplace le micro 🎤, le nom du bar se place au-dessus de celui de la table ; le nom sert aussi de titre à l'onglet du navigateur ;
- **à leur arrivée**, dans la fenêtre qui demande leur prénom ;
- **sur l'écran d'accueil de leur téléphone**, chez qui y pose la page : le logo sert d'icône, entier et sur son fond (sans logo, le micro), et le nom s'écrit dessous. Un téléphone n'y montre qu'une douzaine de lettres : au-delà, le nom perd son article (« Comptoir du Port » pour « Le Comptoir du Port ») et le téléphone coupe la suite. Règle-les avant la soirée : une icône déjà posée ne change pas, il faut la retirer puis la remettre ;
- **sur les QR imprimés** : réimprime ceux d'avant si tu veux qu'ils les portent, les anciens restent valables.

L'icône de la page du bar prend aussi le logo, et s'appelle toujours « Page du bar ». Un logo enregistré avec une version plus ancienne sert aussi : ouvre la page du bar une fois après la mise à jour, elle prépare l'icône toute seule.

Une image du PC ou du téléphone convient : la page la réduit et la pose sur un fond uni. Pour un logo sans fond, choisis « Clair » ou « Sombre » selon ce qui se lit le mieux. Pour les enlever, « Retirer le logo » ou un nom vide, puis « Enregistrer » : la page des clients redevient celle d'origine.

Le nom et le logo ne font pas partie de la soirée : ils restent d'un soir à l'autre, après « Supprimer toutes les tables », la nouvelle soirée du matin et « Remettre les options par défaut ». Ils sont gardés dans `data/bar.json`.

### Arrêter la file

Pour arrêter l'application, double-clique sur `ARRETER.bat` **sur le PC du bar** (ou ferme la fenêtre du programme). La page du bar n'a pas de bouton pour cela : un appui par erreur depuis un téléphone couperait la soirée sans pouvoir revenir.

La soirée est enregistrée en continu. L'arrêt sauvegarde la soirée ; il ne ferme pas KaraFun et ne vide pas sa file native.

Avec le kit Windows, la clé privée de la page du bar change au prochain démarrage : retrouve le nouvel accès sur `http://localhost:3000/` depuis ce PC.

Sur un serveur Linux, la file reste allumée : rien à arrêter en fin de soirée. Pour l'arrêter quand même, `docker compose stop app` ; la clé ne change pas (DEPLOIEMENT-SERVEUR.md, sections 13 et 18).

## Accueillir les clients

### Rejoindre une table

Les clients rejoignent leur table avec leur téléphone. Par défaut, un téléphone peut inscrire plusieurs personnes de sa table.

**Un prénom par téléphone.** L'interrupteur **« Un prénom par téléphone aux tables »** (« Plus » → « Règles de la soirée », coupé par défaut ; la nouvelle soirée automatique du matin le remet coupé, comme toutes les options) impose un prénom par téléphone : chaque téléphone gère seulement la personne qu'il a inscrite ou récupérée.

Pour quelqu'un sans téléphone, sans réseau ou sans batterie, le téléphone d'un proche demande l'accord du bar : une alerte 📱 s'affiche en haut de la page du bar (« le téléphone d'Alice demande à inscrire aussi Zoé, sans téléphone »), avec le nombre de personnes que ce téléphone pourra gérer au plus (une de plus par défaut, 20 au maximum ; c'est le bar qui choisit). « Accepter » : le téléphone inscrit Zoé tout seul. « Refuser » : le téléphone l'affiche. Une reprise par QR, lien ou code compte aussi : un téléphone qui gère déjà quelqu'un demande d'abord l'accord du bar, sans perdre le code ni le lien.

Couper l'interrupteur efface les demandes en attente ; les accords déjà donnés resservent si on le rallume.

Règle active ou non, « Repères » liste en tête les **téléphones qui gèrent plusieurs personnes** (un par ligne, avec la table), et « 📱 avec … » suit leur prénom dans « Repères », dans la file et sur la carte de la scène : quand l'une d'elles passe, vérifie que c'est bien elle qui chante.

Limite : un autre navigateur ou un onglet de navigation privée compte comme un autre téléphone, et une place « En solo » n'entre pas dans cette liste ; l'effectif de la table et « Je suis là » restent les garde-fous.

**Changer de téléphone.** Pour changer de téléphone, le téléphone qui gère la personne touche « Changer de téléphone » : il affiche un **QR code de transfert** avec les étapes, et des boutons pour envoyer le même **lien** par WhatsApp, SMS, e-mail ou le copier. Le nouveau téléphone scanne le QR (ou ouvre le lien) et touche « Récupérer … ». Le QR et le lien valent **30 minutes et une seule fois**.

En secours, la même fenêtre donne un **code à 4 chiffres** : sur la page de la table, toucher « Voir toute la table », puis « C'est moi » à côté du prénom, et saisir ce code (dix minutes, cinq essais). Le premier moyen utilisé annule l'autre, et marquer la personne partie annule les deux : réactivée, il lui faut un nouveau QR.

Si l'ancien téléphone est perdu, éteint ou déchargé, le bar obtient le même QR, le lien et le code dans « Donner un chanteur à un autre téléphone », en bas d'« Accueil », à déplier (chercher le prénom), ou « Repères » → « Transférer ». Un lien envoyé en message ne marche hors du Wi-Fi du bar que si les QR utilisent l'adresse HTTPS publique.

La reprise **retire aussitôt l'accès de l'ancien téléphone** pour cette personne, tout en lui laissant les autres qu'il gère. Le QR de la table ne donne pas à lui seul le droit de modifier les chansons des autres.

**Faire scanner sa table.** Juste après sa première inscription, un téléphone de table affiche la carte « Fais scanner ta table » : le QR de la table en grand, et « Partager le lien » pour l'envoyer par message. Les autres personnes de la table le scannent avec leur téléphone pour s'inscrire elles-mêmes et choisir leurs chansons : le bar n'a plus à montrer le QR à chacun. ✕ la replie en une ligne, le lien « Faire scanner ma table », en haut de « Ma table » ; elle l'est aussi à la prochaine ouverture de la page.

Un nouveau téléphone qui scanne une table déjà commencée voit d'abord « Bienvenue à ta table ! » (le nom de la table reste en haut de la page) et le bouton « Rejoindre la table », puis le lien « Déjà inscrit par un autre téléphone ? ».

La page d'un téléphone ne montre que ses propres chanteurs (« Mes chanteurs »). « Voir toute la table (N) », suivi de l'effectif de toute la table quand des inscrits sont partis (« 5 présentes · 7 inscrites à la table »), ouvre la liste de toute la table : le nombre de titres prêts de chacun (« 2 titres prêts »), « géré par ce téléphone » le cas échéant, et « C'est moi » pour reprendre une personne gérée ailleurs (avec le code à 4 chiffres).

Pour inscrire quelqu'un sans téléphone : déplie « Ajouter une personne sans téléphone », une ligne sous les fiches ; le bouton devient « Demander au bar » quand le téléphone gère déjà ce que le bar permet, et la réponse s'affiche sur sa page.

**Français ou anglais.** La page des chanteurs s'affiche **en français si le téléphone est réglé en français, en anglais dans tous les autres cas**. Le bouton **FR / EN** en haut de la page change la langue à tout moment, sans recharger ; ce choix est gardé sur le téléphone pour les visites suivantes. La page du bar reste en français. Les noms des playlists et des styles du catalogue restent tels que KaraFun les fournit.

**QR qui a trop circulé.** Si le QR d'une seule table a circulé hors du groupe, marque-la « Table partie » puis recrée-la : cela retire aussi les accès personnels déjà remis.

### Personnes seules : le groupe « En solo »

Le groupe **« En solo »** sert aux clients venus seuls. Il n'a **pas de nombre de places** : chaque QR individuel crée une place, et une seule. Un QR jamais ouvert expire au bout de **30 minutes** ; le bar peut annuler une invitation pas encore ouverte. Remets chaque QR à la personne accueillie. Chaque téléphone ne gère qu'une personne du groupe et ne voit pas les listes personnelles des autres.

**Le QR individuel compte dès qu'il est ouvert.** La personne apparaît aussitôt au bar, sous un prénom provisoire (« Solo 3 ») et avec la mention « prénom à saisir ». Son téléphone affiche une fenêtre qui ne se ferme pas : « Bienvenue ! Quel est ton prénom ? », avec « Valider » et le bouton FR / EN. Tant que le prénom manque, rien d'autre n'est possible : ni titre, ni duo, ni vote Battle. Elle peut prendre son temps : les 30 minutes ne comptent que jusqu'à l'ouverture du QR.

Un prénom déjà pris est refusé : « Ce prénom est déjà inscrit. Si c’est toi, touche « Déjà inscrit ? J’ai un code » ; sinon ajoute l’initiale de ton nom (ex. Marie L.). » Une personne qui tape son propre prénom sur un nouveau téléphone reprend ainsi son profil par le code au lieu de s'inscrire deux fois.

Quand la personne de ce prénom ne peut pas être reprise depuis ce téléphone (marquée partie, ou dans un autre groupe « En solo »), le téléphone ne parle pas du code : « Ce prénom est déjà inscrit. Ajoute l’initiale de ton nom (ex. Marie L.). Si c’est bien toi, demande au bar. » (une personne partie se réactive dans « Repères »).

Pendant la reprise par code, le titre de la fenêtre devient « Récupérer mes chansons » ; « Retour » rend « Bienvenue ! Quel est ton prénom ? ».

Une ouverture abandonnée reste au bar avec « prénom à saisir » : marque-la partie dans « Repères » (bouton « Parti » sur sa ligne).

**Le QR individuel est la clé de la soirée.** Il reste la clé personnelle de ce chanteur jusqu'à la fin de la soirée, et la page le garde dans son adresse : rouvrir l'onglet, l'historique ou un favori ramène au même chanteur.

Ouvert sur un autre téléphone ou dans un autre navigateur, il ne crée jamais une deuxième place : la page demande « C'est bien toi, Léa ? » et propose « Récupérer mes chansons ». Un toucher suffit, et l'ancien téléphone perd l'accès.

Si ce navigateur a déjà un autre chanteur avec un prénom (par exemple créé en scannant le QR de l'événement privé), marque d'abord ce doublon parti dans « Repères » : sinon la reprise est refusée (« Ce téléphone a déjà un prénom inscrit. »). Une place encore sans prénom ni titre (« Solo 3 ») ne bloque pas : la page propose « C'est bien toi, Léa ? » avant de demander un prénom, et cette place provisoire disparaît à la reprise. De même, un QR individuel neuf s'ouvre sur ce navigateur et remplace un « Solo 3 » venu du QR de l'événement privé.

Un « Solo 3 » ouvert par un autre QR individuel, lui, n'est jamais remplacé : un deuxième QR individuel ouvert sur le même navigateur est refusé (« Ce téléphone a déjà un prénom inscrit. »), et le premier QR reste valable pour son vrai propriétaire. Si son QR personnel a été ouvert depuis dans un autre navigateur (QR donné à un ami, essayé par le bar), c'est ce dernier qui gère ce « Solo 3 » ; l'ancien navigateur en est libéré tout de suite, et un QR individuel neuf lui donne sa propre place, même si l'ami a déjà donné son prénom : chaque papier finit par servir.

De même, si quelqu'un reprend son profil (code, QR de reprise) sur un navigateur qui avait ouvert par erreur le QR individuel d'une autre personne, ce « Solo 3 » reste : son vrai propriétaire le retrouve en scannant son papier.

Le téléphone d'une personne marquée partie qui ouvre un QR individuel neuf lit « Cette personne a été marquée partie. Demande au bar de la réactiver. » : réactive-la, ou donne-lui un QR de reprise. Un ancien téléphone de cette personne (elle était passée sur un autre) lit « Ce téléphone a déjà un prénom inscrit. ». Si le prénom n'avait pas encore été donné, la reprise se fait sans question.

Marquer une personne partie tue sa clé pour de bon : tant qu'elle est partie, sur n'importe quel téléphone, la page dit « Cette personne a été marquée partie. Demande au bar de la réactiver. » ; réactivée, son téléphone retrouve ses droits, mais son QR individuel ne la retrouve plus (« Ce QR personnel n’est plus valable. Demande au bar un QR de reprise. ») : si elle a perdu sa page, donne-lui un QR de reprise. La clé ne sert pas non plus à la soirée suivante.

Ouverte depuis l'appareil photo d'Instagram, de Snapchat ou d'une autre application, la page conseille « Pour retrouver cette page plus tard, ouvre-la dans ton navigateur : menu ⋯ → « Ouvrir dans le navigateur » (Safari ou Chrome). ». Après une reprise par code ou par « QR de reprise », l'adresse ne garde plus la clé : la page conseille alors « Pour retrouver cette page, rescanne le même QR depuis la même application, ou demande au bar un QR de reprise. ».

**Liste « Solistes » de l'Accueil.** Sous « Personne seule : QR individuel », chaque soliste a sa ligne, les plus récemment actifs en haut (à la minute près, les « Actif à l'instant » par prénom) ; une recherche apparaît au-delà de 8 personnes. Une personne a perdu sa page et son QR : touche « QR de reprise » sur sa ligne et fais-le scanner par son téléphone.

Chaque ligne dit quand son téléphone a servi pour la dernière fois (page affichée à l'écran ou action) : « Actif à l'instant », « Actif il y a 12 min », puis « Sans nouvelles depuis 25 min », en orange dès 20 minutes et en rouge dès 45 minutes, comptées au changement de minute (l'orange arrive donc 20 à 21 minutes après la dernière activité, le rouge 45 à 46 minutes après). « Pas revenu depuis l'ouverture du QR (21:10) » : la personne n'est jamais revenue sur sa page.

Sur le PC, la souris posée sur cette mention donne l'heure exacte : « Dernière activité sur son téléphone à 21:42 » (« il y a moins de 3 min » pour « Actif à l'instant ») ; toutes ces mentions avancent ensemble, au changement de minute. Une page laissée en arrière-plan ne compte pas.

Ces repères aident à décider qui marquer parti. On les retrouve dans « Repères », dans l'alerte « … n'a pas répondu à « Je suis là » », et sur la ligne de la File d'un soliste sans nouvelles depuis 45 minutes, en version courte, la durée d'abord pour rester lisible au téléphone : « inactif 1 h 05 », « inactif depuis 21:04 » s'il n'est jamais revenu après l'ouverture du QR, « Marie : inactif 52 min » pour un duo ; la phrase complète apparaît au survol.

Le prénom reste entier : si la colonne est trop étroite, la durée passe à la ligne en dessous (le prénom, seul sur sa ligne, en prend alors toute la largeur ; seul un prénom plus long que la colonne finit par « … »), et sur PC les badges de la ligne (« À venir », « Premier passage »…) aussi. Au téléphone, où ces badges sont cachés, le nom d'un chanteur actif prend lui aussi toute la place que sa table lui laisse, et la table s'affiche entière quand le nom lui en laisse la place.

La tuile « En solo » résume : « 12 solistes · 2 sans nouvelles ». Une place « Solo N » encore sans prénom n'y compte pas (ni parmi les solistes, ni parmi les « sans nouvelles »), ni dans le nombre en titre de la liste « Solistes » (elle y garde sa ligne « prénom à saisir »), ni dans la courbe des personnes présentes des statistiques.

Ces repères ne concernent que les solistes : à une table, un téléphone gère aussi des amis sans téléphone, l'indication tromperait.

### Événement privé

**Événement privé (bar privatisé).** Dans « Accueil », sous les solistes, déplie « Événement privé » (son titre dit « · activé » quand il l'est) ; une fois activé, il passe en tête d'« Accueil », déplié. Son interrupteur « Événement privé : un seul QR pour tout le monde » affiche un QR unique : chaque personne le scanne avec son téléphone et gère ses propres chansons. Le panneau propose « Copier le lien », « Imprimer » (une grande carte « Événement privé » en tête de la page d'impression) et « Renouveler le QR ».

Chaque nouveau navigateur qui scanne ce QR crée un nouveau chanteur « En solo », avec la même fenêtre de prénom qu'un QR individuel ; chacun garde son propre tour. Le navigateur, c'est l'application qui ouvre la page : Safari, Chrome, ou le scanner d'Instagram ou de Snapchat. Sur un même téléphone, chacun compte à part.

**Demande de scanner avec l'appareil photo du téléphone**, pas depuis Instagram ou Snapchat. Dans ces applications, la page d'une personne inscrite par ce QR (même marquée partie) conseille « Pour retrouver cette page, rescanne le QR de l'événement depuis la même application. » : son adresse ne garde pas le QR de l'événement, donc l'ouvrir dans Safari ou Chrome n'inscrit personne (« demande au bar un QR individuel »), et un scan depuis une autre application crée un deuxième chanteur.

Une personne venue par un QR individuel garde l'autre conseil (« ouvre-la dans ton navigateur : menu ⋯ → « Ouvrir dans le navigateur » (Safari ou Chrome) ») : son adresse garde sa clé.

**Événement privé : page perdue.** La personne rescanne le QR. Dans le même navigateur, elle retrouve son chanteur. Dans un autre navigateur, elle devient **toujours un nouveau chanteur** : pas de reprise par prénom, et un prénom déjà pris est refusé (le téléphone propose « Déjà inscrit ? J’ai un code » quand ce profil peut être repris d'ici, sinon d'ajouter une initiale ou de voir le bar).

Pour lui rendre ses chansons : touche « QR de reprise » sur la ligne de son ancien profil (liste « Solistes ») et fais scanner ce QR par le navigateur qu'elle utilise maintenant. Si ce navigateur n'a encore qu'un « Solo 3 » sans prénom (elle vient de rescanner), rien d'autre à faire : sa page propose « Récupérer mes chansons » avant de demander un prénom, et le « Solo 3 » disparaît sans laisser de trace.

Avec un code à 4 chiffres (« Donner un chanteur à un autre téléphone »), c'est pareil : dans la fenêtre de prénom de son nouveau navigateur, elle touche « Déjà inscrit ? J’ai un code », puis « Je suis … », et saisit le code ; la fenêtre se ferme sur son profil et le « Solo 3 » disparaît.

Si elle a déjà donné un prénom à ce nouveau chanteur, marque d'abord ce doublon parti dans « Repères » : tant qu'il est présent, la reprise est refusée (« Ce téléphone a déjà un prénom inscrit. »), car un navigateur ne gère jamais deux personnes présentes. Ensuite la reprise passe : ses chansons reviennent et le doublon reste parti. Réactivé plus tard, le doublon revient sans téléphone ; pour le confier à quelqu'un, touche « QR de reprise » sur sa ligne. Si elle préfère garder le nouveau profil, marque plutôt l'ancien parti (sa dernière activité aide à le repérer).

Une place « Solo N » de l'événement encore sans prénom ni titre que tu marques « Parti » dans « Repères » disparaît sans trace, comme quand l'invité la quitte lui-même : il n'y a rien à réactiver, et s'il est encore là, il rescanne le QR de l'événement pour retrouver une nouvelle place. La confirmation dit « Retirer la place « Solo N » ? » (si l'invité a donné son prénom entre-temps, rien ne change et le bar lit « Cette place vient de recevoir un prénom : vérifie avant de la marquer partie. »), et sa page affiche « Ta place sans prénom a été retirée. Rescanne le QR de l’événement pour en avoir une nouvelle, ou demande au bar. ».

Une personne marquée partie qui rescanne le QR de l'événement dans son navigateur lit « Cette personne a été marquée partie. Demande au bar de la réactiver. » (même message si elle rouvre sa page) : touche « Réactiver » sur sa ligne dans « Repères ».

**Événement privé : renouveler, arrêter.** « Renouveler le QR » (après confirmation) : l'ancien QR, affiché ou imprimé, ne marche plus ; les personnes déjà inscrites gardent leur accès. Une personne inscrite avec un prénom qui rescanne l'ancien QR dans le même navigateur retrouve sa page (même si elle l'avait perdue), y compris mode coupé ; l'ancien QR ne crée plus personne.

Les places « Solo N » ouvertes par l'ancien QR et encore sans prénom disparaissent, sans trace (leur page affiche « Ta place sans prénom a été retirée. Rescanne le QR de l’événement pour en avoir une nouvelle, ou demande au bar. », même rechargée ; l'invité scanne alors le nouveau QR, l'ancien répond « Ce QR d'événement n'est plus actif. Demande au bar. »). Pense à réimprimer le nouveau.

Sans rien renouveler, une place « Solo N » de l'événement restée sans prénom ni titre, dont la page n'est jamais revenue et sans aucune action, disparaît aussi sans trace dix minutes après son ouverture, à l'inscription suivante (un QR scanné puis abandonné, ou un script qui scannerait en boucle) ; le téléphone qui revient après coup rescanne le QR de l'événement. Une page vue à l'écran, même quelques secondes, garde sa place, et une place à qui tu viens de donner un code de reprise aussi.

Pour arrêter, décoche l'interrupteur. Les personnes déjà inscrites gardent leur page et leurs chansons ; seules les nouvelles inscriptions sont refusées, et le téléphone affiche « Ce QR d'événement n'est plus actif. Demande au bar. ». Le recocher réactive le même QR, même déjà imprimé.

**Limites.** Contre un QR qui circulerait trop, l'inscription est limitée :

- 30 inscriptions par minute au plus depuis une même adresse (une adresse IPv4, ou un même réseau IPv6 /64 ; tout un Wi-Fi qui sort par une seule adresse publique y tient ; par le tunnel Cloudflare, l'adresse est celle que Cloudflare transmet ; sur un serveur Linux, celle que Caddy transmet ; avec un autre tunnel, seule la limite du bar s'applique) ;
- 120 par minute pour tout le bar ;
- 200 personnes au plus venues par l'événement privé avec un prénom (les personnes présentes qui ont donné leur prénom ; les personnes marquées parties libèrent leur place ; une place encore sans prénom n'y compte pas, mais son prénom est refusé une fois les 200 atteints, même si elle a été ouverte avant) ;
- 400 fiches au plus venues par l'événement, nommées ou non, quel que soit leur âge (les personnes que tu marques parties n'y comptent pas).

Une personne de l'événement qui se retire elle-même sans passer par toi (aucune page ne le propose : c'est un script) disparaît si elle n'avait rien demandé, chanté ni voté, et son prénom redevient libre ; sinon elle reste marquée partie et garde sa fiche parmi les 400, même après un redémarrage, jusqu'à ce que tu renouvelles le QR ou que tu la réactives puis la marques partie (une personne marquée partie perd sa photo). « Renouveler le QR » libère d'un coup les fiches des personnes parties d'elles-mêmes : si l'événement est complet à cause d'elles, le nouveau QR fait de nouveau entrer des invités (décocher puis recocher l'interrupteur ne libère rien).

Quand beaucoup d'invités arrivent dans la même minute, le téléphone affiche « Inscription en cours… » et « Beaucoup d'arrivées en même temps : nouvel essai dans un instant… », et réessaie seul pendant 5 minutes environ (après le délai annoncé par l'application, sinon toutes les 15 à 20 secondes) ; ensuite il propose « Réessayer ».

Une fois les 200 (ou les 400 fiches) atteints, le téléphone affiche « L'événement est complet par ce QR : demande au bar un QR individuel. », sans nouvel essai automatique, à l'ouverture du QR ou dans la fenêtre de prénom : donne des QR individuels (scanné dans le même navigateur, il remplace la place sans prénom), ou marque partis ceux qui sont rentrés.

Ces 200 viennent d'une mesure : chaque ajout de titre, prénom ou photo fait recalculer toute la file, et avec trois titres par personne l'application se fige environ 0,2 s à 200 chanteurs, 0,3 s à 250 et 0,7 s à 400, pour tous les téléphones et la page du bar ; les chanteurs des QR individuels et des tables comptent aussi, pas les places sans prénom, qui n'ont aucun titre.

Le mode reste actif après un redémarrage de l'application ; « Supprimer toutes les tables » le coupe et efface son QR. Les QR individuels et les tables restent utilisables en même temps.

### Nom affiché

**Nom affiché.** Un soliste n'est nommé que par son prénom, partout : écran de KaraFun, file et scène des téléphones, page du bar et statistiques (« Léa »). Une personne de table a son prénom suivi de sa table (« Max · Table 4 ») ; un duo soliste + table ne montre que la table (« Léa & Max · Table 4 »). Le téléphone d'un soliste affiche son prénom en en-tête. Le nom du groupe ne reste que dans ses écrans de gestion (tuile de l'Accueil, fiche du groupe, Repères, carte « Tables » des statistiques) ; retrouve les solistes dans la liste « Solistes » de l'Accueil.

Le prénom « Battle collective » est refusé, comme tout prénom contenant « · » ; deux solistes ne peuvent pas porter le même prénom, même dans deux groupes individuels différents (le téléphone propose la reprise par code si c'est la même personne, sinon d’ajouter une initiale).

Une personne qui n'a pas encore donné son prénom n'est jamais proposée comme partenaire de duo. Deux personnes de ce groupe sont traitées comme venant de groupes distincts : une invitation en duo demande une acceptation.

Si un soliste change de téléphone, son ancien téléphone affiche « Changer de téléphone » (QR code et lien de transfert) ; s'il l'a perdu, il rescanne son QR individuel sur le nouveau téléphone, ou le bar touche « QR de reprise » sur sa ligne de la liste « Solistes ». Le nouveau téléphone scanne ce QR de reprise et touche « Récupérer mes chansons ». Le QR de reprise ne sert qu'une fois, pendant 30 minutes, et ne permet pas de s'inscrire ; le QR individuel, lui, reste valable toute la soirée. Marquer la personne partie annule l'un et l'autre, même si elle est réactivée ensuite.

Le code à quatre chiffres reste possible en secours ; si la page du nouveau téléphone demande un prénom, il touche d'abord « Déjà inscrit ? J’ai un code ». Le transfert révoque l'ancien accès.

**Passer de l'adresse Wi-Fi à un domaine HTTPS change l'identité du navigateur pour cette application** : une personne déjà inscrite devra également reprendre son profil par QR de transfert ou par code. Les invitations non utilisées et les profils survivent à un redémarrage de l'application.

### Déplacer des personnes, regrouper ou séparer des tables

Une erreur d'accueil se répare sans rien perdre : « Accueil » → « Détails » → « Déplacer vers… ». Coche les personnes à déplacer (un toucher sur le prénom coche sa case), choisis une autre table, « En solo » ou « Nouvelle table », puis touche « Déplacer ». Chaque personne garde ses titres (ceux déjà dans KaraFun compris), ses passages et son bonus personnel ; elle prend le bonus de sa nouvelle table, et la confirmation le dit.

- **Deux tables qui n'en font qu'une** : coche toutes les personnes de l'une et déplace-les vers l'autre. Les personnes parties de la table vidée la suivent. Coche « Fermer Table 4 une fois vide » pour révoquer son QR ; sans elle, la table reste ouverte et son QR imprimé reste valable.
- **Une table à séparer** : coche celles qui partent, puis « Nouvelle table » (son numéro est dans la confirmation). Juste après, « Montrer le QR » de la ligne de résultat montre le QR de la nouvelle table, pour ceux qui y arriveront. La séparation est refusée tant qu'un duo de la table est dans KaraFun : refais-la après lui.
- **Une personne mise « En solo » par erreur** : « Détails » d'« En solo », coche-la, choisis sa table. **Deux solistes qui sont en fait de la même table** : coche-les tous les deux, puis « Nouvelle table » (ou leur vraie table).
- **Vers « En solo »**, un téléphone ne garde qu'une personne : un téléphone qui gère plusieurs de ces personnes demande laquelle il garde, et les autres, marquées « sans téléphone » dans « Solistes », reçoivent leur « QR de reprise ». Les personnes d'une table qui passent en solo se cochent ensemble et partent d'un seul geste : en deux gestes, un téléphone partagé peut suivre la première et refuser la seconde.

Les téléphones suivent tout seuls, sans rescanner : la page s'ouvre sur la nouvelle table, ou, si le téléphone gère encore quelqu'un à l'ancienne, un message propose « Ouvrir sa page ». La fenêtre « Détails » montre aussi les titres de chacun (« 4 titres, dont 1 dans KaraFun ») ; les tuiles d'Accueil, les confirmations de départ et le message de fin donnent le même total (« 5 titres en file »).

## L'ordre de passage

### Comment la file est calculée

**File d'attente (mode d'origine depuis la v4.0.0).** Une seule file : **la personne qui attend depuis le plus longtemps chante**. Rien à activer : c'est le réglage de départ de toutes les soirées (« Plus » → « Règles de la soirée » → « Ordre de passage » → « File d’attente (recommandé) »).

- **Depuis quand on attend.** Depuis la fin de son dernier titre, qu'on ait déjà un titre en liste ou qu'on le choisisse plus tard : personne n'a besoin de remplir sa liste d'avance, et en préparer cinq n'avance à rien. Pour une première chanson, depuis sa demande.

- **Avance d'une première chanson** (réglage « Avance d’une première chanson », 45 minutes au départ, de 0 à 120). Une première chanson de la soirée, ou un retour après une longue pause, passe comme après 45 minutes d'attente, pas plus : devant ceux qui ont quitté la scène depuis moins de 45 minutes, derrière les autres. Quelqu'un qui attend depuis plus longtemps que l'avance n'est donc plus doublé par une demande faite après la sienne. À 0 : dans l'ordre des demandes, sans avance. À 120 : une arrivée passe presque toujours la première.

- **Après avoir chanté, on prend la dernière place.** Personne ne chante deux fois pendant l'attente d'un autre, sauf le prochain annoncé (il ne bouge plus), tes gestes (« Priorité », déplacements, « Pas prêt »), l'espacement (trois chansons au moins entre deux montées sur scène d'une même personne, invitée d'un duo comprise, tant que quelqu'un de plus reposé peut chanter) et les bonus.

- **Tes gestes.** « Priorité » et les déplacements marchent comme dans les autres modes : seule la ligne que tu déplaces bouge, les autres gardent l'ordre affiché jusqu'au prochain changement réel de la file (un titre ajouté par un client, par exemple), puis reprennent leurs places. L'espacement tient toujours : une personne qui vient de quitter la scène laisse passer une ligne plus reposée, même dans l'ordre gardé.

- **Invité d'un duo.** Le duo est le titre de son auteur : l'invité garde sa place pour son propre titre, qui attend seulement l'espacement.

- **Table qui arrive en nombre.** Ses premières chansons, demandées en même temps, auraient la même place et se suivraient toutes. Quand la table vient de chanter, le premier passage d'une autre table passe avant le sien s'il tient dans l'avance : les tables alternent. Seule l'avance est rendue, jamais une attente réelle : personne ne passe ainsi devant quelqu'un qui attend depuis qu'il a quitté la scène, et un habitué qui a chanté depuis la demande n'est pas intercalé.

- **Alterner les tables** (case cochée au départ, sous l'avance). Quand une table vient de chanter et que la personne suivante est de la même table, la première personne d'une autre table passe entre les deux, si son attente a commencé au plus une chanson après ; la personne retardée chante juste après elle. Rien ne bouge quand cela ne ferait que déplacer deux passages de suite d'une même table. Le prix : la personne retardée voit parfois quelqu'un chanter deux fois pendant son attente.

  Soirées des 18 et 19 décembre 2026 rejouées : 23 → 17 et 10 → 6 passages de suite d'une même table, pour un cas de plus de « vu deux fois » chaque soir, et des attentes déplacées de quelques minutes (les membres d'une grande table attendent un peu plus, ceux des petites tables un peu moins). Quand une table fait la moitié des chanteurs, la case ne change presque rien. Décochée : seule l'attente compte.

- **Premiers passages d'abord** (case décochée au départ). Cochée, une personne qui n'a pas encore chanté ce soir passe avant celles qui ont déjà chanté, comme dans les modes par tours, au lieu de passer comme après l'avance ; un duo avec quelqu'un qui a déjà chanté n'est pas un premier passage.

  Une exception, la même que « Intercaler une table qui arrive en nombre » des modes par tours : juste après un passage de sa propre table, une personne d'une autre table qui attendait déjà passe entre les deux, et une table arrivée d'un coup alterne donc avec ceux qui attendaient.

  À garder pour un soir calme : un soir d'affluence, chaque arrivée retarde ceux qui attendent déjà (soirée du 18 décembre 2026 rejouée avec la case cochée : 11 personnes au lieu de 6 restent une heure sans monter sur scène, et la plus longue attente passe de 90 à 110 minutes).

- **Bonus et malus.** Un niveau vaut 10 minutes d'avance ou de retard (voir « Bonus et malus » plus bas).

- **Ce que ce mode ne fait pas.** Il n'y a plus de tours : chacun attend à peu près autant entre deux de ses titres, donc une table de dix chante cinq fois plus souvent qu'une table de deux, et deux personnes d'une même table se suivent encore quand personne d'une autre table n'attend depuis presque aussi longtemps.

  Une arrivée ne passe plus d'office la première (sauf case « Premiers passages d’abord ») : un soir chargé, son premier titre peut attendre jusqu'à trois quarts d'heure, comme celui de tout le monde. « Nouveaux de suite au plus », « Intercaler une table qui arrive en nombre » et « Un duo où l'on est invité ne fait pas perdre son premier titre » n'y servent plus et sont masqués ; l'optimisation approfondie n'y est pas utilisée (plus bas).

- **Sur les téléphones.** Au-dessus de la file : « Ordre de la file : qui attend depuis le plus longtemps chante d’abord ; à attente presque égale, les tables alternent. Le bar peut adapter l’ordre. » ; à côté de « 1re fois » : « Pas encore chanté ce soir. » La phrase suit les deux cases : sans l'alternance, elle s'arrête à « chante d’abord » ; avec « Premiers passages d’abord », elle commence par « les premières chansons de la soirée d’abord » et « 1re fois » redevient « passe en priorité ». L'avance d'une première chanson n'y est pas expliquée, et l'attente de chacun n'est pas affichée : un passage que tu avances ne se lit pas sur les téléphones.

- **Revenir à un mode par tours.** Au même endroit, choisis « Chacun son tour », « Tables à tour de rôle » ou « Compromis » : la file est recalculée aussitôt, sans toucher au prochain annoncé ni aux titres déjà dans KaraFun. Ton choix vaut pour la soirée : la nouvelle soirée automatique du matin remet les options par défaut (refais-le le soir suivant si tu le veux encore). « Remettre les options par défaut » (« Plus » → « Fin de soirée ») ramène la file d'attente, ses 45 minutes d'avance, « Alterner les tables » cochée et « Premiers passages d’abord » décochée.

Pourquoi ce mode (soirée du 18 décembre 2026, 40 inscrits) : dans les modes par tours, les premiers passages passaient toujours d'abord, sans limite, et l'attente de quelqu'un repartait de zéro quand sa liste avait été vide ; des habitués ont attendu plus d'une heure et demie pendant que d'autres chantaient deux ou trois fois, et l'ordre ne s'expliquait à personne.

### Modes par tours

**Modes par tours** (« Chacun son tour », « Tables à tour de rôle », « Compromis » : les modes d'avant la v4.0). Les mêmes règles s'appliquent dans ces trois modes, dans cet ordre ; seul le mode choisit la priorité entre les règles 3 et 4 :

1. **Les premiers passages d'abord** : tant qu'une personne prête n'a encore chanté aucun de ses titres, personne ne revient au micro, pas même en duo. Un duo où l'on est invité ne compte pas : la personne reste « nouvelle » tant qu'elle n'a pas chanté un de ses titres (règle 2). La file des téléphones marque ces premiers passages « 1re fois », pour que la salle comprenne pourquoi ils passent devant.

   **Réglage « Nouveaux de suite au plus »** (« Ordre de passage », 0 par défaut) : quand des personnes arrivent, de plusieurs tables ou non, au plus ce nombre de premiers passages de suite ; ensuite une personne qui a déjà chanté et n'a pas encore chanté dans le tour passe avant le suivant. Si elle a déjà chanté dans le tour (des arrivées rejoignent le tour en cours), elle passe après ce nombre de premiers passages de suite de personnes arrivées après le début de son attente (la fin de son dernier titre, ou sa demande si sa liste était vide), la plus ancienne attente d'abord, sans faire voir à quiconque un passage en double et après l'espacement (règle 6) : ce passage compte pour le tour suivant, comme un habitué intercalé (« Table qui arrive en nombre », plus bas).

   À 1 : un nouveau, un habitué, un nouveau… À 0 : les nouveaux passent tous d'abord (demande du 1er décembre 2026 : six ou sept arrivées passaient devant tout le monde).

   « Recul maximal » (« Équité : réglages avancés ») ne règle pas cela : il ne fait que départager deux passages à égalité.

2. **Chacun chante une fois par tour** : quelqu'un qui a déjà chanté dans le tour (y compris comme invité d'un duo) attend que les autres aient chanté.

   **Exception, le premier titre** (demandes des 30 novembre et 1er décembre 2026 : un nouveau invité en duo voyait son propre titre partir en fin de tour, comme si le duo était son premier titre) : tant qu'une personne n'a chanté aucun de ses titres, un duo où elle n'était qu'invitée ne compte pas comme son passage. Son premier titre reste un premier passage (règle 1), garde son tour et son attente, qui court depuis sa demande, et ne suit pas le duo : deux chansons au moins passent entre les deux quand un passage dont personne n'a encore chanté dans le tour peut partir, sinon une seule, puis selon l'espacement (règle 6).

   Cette chanson, chantée par une personne qui a déjà chanté dans le tour, compte pour son tour suivant, comme un habitué intercalé (« Table qui arrive en nombre », plus bas), sauf une priorité ou un ordre du bar, le premier titre de quelqu'un, et un duo dont l'invitée n'a encore chanté ni un de ses titres, ni dans le tour. Pendant ce répit, elle ne remonte pas en invitée du duo d'un habitué. Le duo d'un autre nouveau, lui, peut passer : invitée deux fois, elle atteint alors le plafond de deux passages du tour (plus bas) et son titre part au tour suivant. Si seul l'auteur du duo attend, son titre à elle passe d'abord : il n'enchaîne pas.

   Un duo où elle n'est qu'invitée ne la présente pas de nouveau : il n'a pas la priorité des premiers passages (règle 1). Doublé par deux arrivées de suite, ce premier titre n'attend plus que toutes les tables nouvelles soient passées. Une fois un de ses titres chanté, un duo où l'on est invité compte comme avant.

   Case « Un duo où l'on est invité ne fait pas perdre son premier titre » (« Ordre de passage », cochée par défaut) : décochée, le duo compte comme son passage dès le premier, comme avant (rejouée sur la soirée du 27 novembre, la règle cochée équilibre mieux les passages mais allonge l'attente des autres : neuf titres sur dix en moins de 113 min au lieu de 96).

   **Personne ne monte sur scène plus de deux fois par tour**, quel que soit son rôle : si tout le monde invite la même personne, les duos au-delà attendent le tour suivant, et celles et ceux qui n'ont pas pu chanter à cause de ce plafond passent en tête du tour suivant, toutes et tous, dès que l'espacement le permet.

3. **Patience : personne ne voit quelqu'un chanter deux fois pendant sa propre attente**, quand un autre passage permis l'évite. Qui a chanté avant vous au tour d'avant passe encore avant vous (retour du 12 octobre : avec deux tables de quatre et un soliste, le soliste repassait devant une chanteuse qui avait chanté avant lui).

   Retirer son dernier titre puis en choisir un autre sans qu'aucun passage ait eu lieu entre-temps est un échange : la place dans le tour est gardée.

   Une personne avec un bonus peut chanter deux fois pendant l'attente des autres, sans enchaîner deux de ses titres tant qu'une autre personne peut encore chanter dans le tour (en fin de tour, il peut ne rester qu'elle), et une personne avec un malus attend plus longtemps : c'est leur rôle.

   Si, entre le retrait et le nouveau choix, la personne est marquée « Parti » puis réactivée, ou si le bar touche « Vider toutes les chansons », son attente recommence. Un titre retiré faute de « Je suis là » n'est pas un échange : l'attente de la personne repart de zéro, donc d'autres peuvent passer avant elle sans que cela compte comme un double. Elle n'est pas renvoyée en fin de tour pour autant : si elle n'a pas encore chanté dans ce tour, son titre suivant est en général annoncé aussitôt, avec une nouvelle demande « Je suis là » (si elle n'a encore jamais chanté, après les premiers passages qui attendaient déjà) ; « Marquer parti » arrête ces annonces.

   Une personne qui a chanté en avance (intercalée quand une table arrive en nombre, voir plus bas) laisse passer son tour suivant pour ses propres titres ; invitée d'un duo, elle ne fait pas attendre la personne qui l'invite si celle-ci n'a pas encore chanté dans le tour.

4. **Rotation des tables : la même table ne reprend pas le micro** quand une autre table peut chanter sans enfreindre les règles 1 et 2. Dans une table, les chanteurs passent chacun leur tour : personne ne rechante pendant qu'un autre chanteur de sa table attend.

5. **Mode choisi dans « Plus » → « Règles de la soirée » → « Ordre de passage »** : il choisit laquelle des règles 3 et 4 l'emporte, puis à quel moment du tour passent les grandes tables (ordre du premier tour et des arrivées). Le mode ne change pas combien de fois chacun chante (une fois par tour, bonus et malus à part), seulement l'ordre dans le tour :

   - **Chacun son tour** : la patience d'abord, puis, à égalité, la personne qui attend depuis le plus longtemps : depuis la fin de son dernier passage sur scène, ou depuis sa demande si sa liste était vide (retours des 23 et 24 octobre : une personne qui redemandait un titre tard passait devant d'autres qui attendaient depuis bien plus longtemps).

     C'est l'« attente sans monter sur scène » des statistiques : une demande faite pendant la chanson de quelqu'un passe avant son titre suivant, même si ce chanteur l'a redemandé pendant sa chanson, une demande faite pendant que le titre suivant est déjà envoyé à KaraFun compte d'avant ce titre. La part des tables et la règle des tables ne départagent qu'ensuite. Une personne avec un malus passe après les autres ; avec un bonus, elle peut chanter plus souvent.

     Dès le deuxième tour, chacun repasse dans l'ordre du tour précédent ; quand les tables n'ont pas le même nombre de titres prêts, la même table peut chanter deux fois de suite au changement de tour.

     Pour les premiers passages, les tables tournent : premier de chaque table (décision du 26 octobre). Chaque table, et chaque personne « En solo », fait passer une personne, les tables dans l'ordre où leur prochain titre a été ajouté ; dans une table, ses chanteurs passent dans l'ordre d'ajout de leurs titres.

     Quand toutes les tables qui attendent encore un premier passage sont passées, un nouveau cycle commence ; une table qui arrive rejoint le cycle en cours, y compris une table partie puis rouverte avec le même numéro, même si le titre qui fermait le cycle ressort ensuite de KaraFun sans avoir été chanté. « Vider toutes les chansons » fait repartir ce cycle de zéro.

     Ainsi la première personne à ajouter un titre n'est jamais dépassée (retour du 25 octobre : au démarrage, elle reculait à chaque ajout des autres), et une table dont les chanteurs ajoutent à la suite ne garde plus le micro.

     Exemple : S1 (en solo), A1, B1, A2, C1, A3, B2, A4, C2, B3, C3 et S2 (en solo) ajoutent dans cet ordre ; ils passent S1 A1 B1 C1 S2, puis A2 B2 C2, puis A3 B3 C3, puis A4. Un duo entre deux tables fait passer les deux tables dans le cycle. Cet ordre se répète aux tours suivants.

   - **Tables à tour de rôle** : la rotation des tables d'abord, coûte que coûte ; la patience départage ensuite les passages des autres tables. Entre premiers passages de tables à part égale, le premier titre ajouté passe d'abord (dans une table aussi) ; entre les autres, la personne qui attend depuis le plus longtemps (mesurée comme en « Chacun son tour »). Les tables passent à tour de rôle quel que soit leur nombre de chanteurs : les petites tables passent tôt dans le tour, puis la grande table enchaîne en fin de tour ses chanteurs restants (règles 1 et 2).

   - **Compromis** : la rotation des tables d'abord, la patience ensuite, comme « Tables à tour de rôle » ; mais une grande table passe un peu plus tôt dans le tour (sa part suit la racine de sa taille : une table de 4 compte comme 2 solistes, une table de 9 comme 3).

     Taille d'une table : les inscrits que le bar n'a pas marqués « Parti » (une personne partie sans être marquée compte encore) qui ont un titre en attente, prêt ou non, ou ont déjà chanté un de leurs titres ce soir. Ne comptent pas : les places déclarées, ni un prénom qui n'a aucun titre en attente et n'a encore chanté aucun de ses titres (une invitée de duo compte seulement pour ses propres titres).

6. **Au moins trois autres chansons avant qu'une personne remonte sur scène**, quand un autre passage du tour le permet sans redonner le micro à la table qui vient de chanter. Un premier passage en duo avec quelqu'un qui vient de chanter attend ainsi trois chansons au plus après le dernier passage de cette personne : un autre duo avec elle, dû avant lui (deux passages par tour au plus), peut passer d'abord, et l'attente compte alors depuis ce duo-là. À égalité, la personne qui attend depuis le plus longtemps passe d'abord.

**Table qui arrive en nombre (modes par tours).** Si une table de huit s'inscrit d'un coup en cours de soirée, l'option « Intercaler une table qui arrive en nombre » (active par défaut) laisse les habitués chanter **une fois chacun** entre ses nouveaux chanteurs, au lieu de faire attendre toute la salle huit chansons. Personne ne chante deux fois pendant l'attente d'un nouveau.

En « Chacun son tour », tant qu'un nouveau d'une autre table attend aussi son premier passage, les tables tournent (premier de chaque table) sans habitué intercalé : le nouveau passe juste après le premier chanteur de la grande table, puis les habitués s'intercalent de nouveau entre ses chanteurs restants.

Un habitué intercalé ainsi chante **en avance sur le tour suivant** : il y passe après tous ceux qui attendaient (soirée du 10 octobre : un soliste repassait devant une chanteuse de table qui attendait depuis plus longtemps). De même, un prochain annoncé automatiquement en fin de tour, puis rattrapé par une arrivée, garde sa place mais compte pour le tour suivant.

Dans les deux cas, ce retard ne vaut que pour ses propres titres : invité dans le duo d'une personne qui n'a pas encore chanté dans le tour, il ne la fait pas attendre (soirée du 15 octobre : un duo dont l'invitée avait chanté en avance était passé en dernier de son tour, après 72 min d'attente). Si la personne qui invite a déjà chanté dans le tour, ou chante elle-même en avance, son duo compte comme un passage en avance.

Ne comptent jamais en avance : une priorité ou un déplacement fait par le bar, un passage comme invité d'un duo, un duo qui présente un nouveau chanteur. « Vider toutes les chansons » termine le tour en cours : un passage pris en avance reste dû une seule fois.

Sans cette option, les nouveaux chantent tous d'abord, d'affilée, sauf avec le réglage « Nouveaux de suite au plus » (règle 1) ; en « Chacun son tour », cet ordre se répète ensuite à chaque tour tant que chacun garde un titre prêt (la patience interdit de les intercaler plus tard sans faire voir un double).

Changer de mode recalcule les passages encore prévus sans remettre à zéro le tour en cours et sans déplacer les titres déjà chargés dans KaraFun ni le prochain annoncé.

### Optimisation de la file et bouton « Refaire l'ordre »

**Dans la file d'attente**, l'ordre vient des places de chacun et il n'y a rien à optimiser : aucun calcul approfondi n'est lancé, même installé, et l'indicateur affiche « File d’attente » (« Ordre modifié par le bar » tant qu'un de tes changements est en vigueur). « Refaire l'ordre » y annule seulement tes changements, comme plus bas, puis répond « Ordre refait : chacun reprend sa place dans la file d’attente. » Tout ce qui suit vaut pour les modes par tours.

L'ordre affiché est calculé **immédiatement** par les règles des tours : la file n'attend jamais le calcul approfondi. Après un changement réel (titre ajouté ou retiré, duo accepté, duo noté par le bar, réglage, bonus), l'optimiseur de la file cherche en arrière-plan un meilleur ordre pour les **mêmes règles**, après une seconde de regroupement des changements rapprochés : **3 secondes** pour moins de 20 titres prêts, **8 secondes** de 20 à 59 et **15 secondes** au-delà.

Au-dessus de la file, l'indicateur affiche « ⏳ Calcul de la file en cours », puis « Ordre optimisé » s'il a trouvé mieux (moins de reprises de table, de retours trop rapprochés ou une part plus juste entre tables) ou « Ordre vérifié » s'il n'y avait rien à améliorer ; dans ce cas l'ordre affiché ne bouge pas.

**Optimisation continue.** Tant que la file ne change pas, la recherche continue sur les mêmes données : plus elle a de temps, plus elle trouve de bonnes rotations. Elle repart chaque fois du meilleur ordre connu, pendant 10, 20 puis 30 secondes, en explorant d'autres pistes. L'indicateur affiche alors « 🔄 Optimisation continue » ; un nouvel ordre n'est affiché **que s'il est meilleur**. Le prochain chanteur annoncé et les titres déjà dans KaraFun ne bougent jamais.

Après plusieurs recherches sans gain, les pauses entre deux recherches s'allongent (jusqu'à deux minutes) pour ne pas occuper le PC inutilement. Le passage normal des chansons (annonce, envoi, fin) ne remet pas le calcul à zéro ; un vrai changement interrompt la recherche en cours et en relance une sur la nouvelle file.

Une ligne placée à la main par le bar (« Priorité », déplacement) et les lignes au-dessus d'elle ne sont jamais déplacées par cette recherche : elle ne range que les titres d'après.

« **Refaire l'ordre** » relance tout le calcul avec le budget maximal (30 secondes) sans attendre, puis l'optimisation continue reprend.

Tant que des changements du bar (déplacements, priorités) sont en vigueur, le bouton le dit : « Annuler mes 2 changements et recalculer », et sa confirmation nomme chacun d'eux. Il les annule alors comme « Annuler tous les changements manuels », « Priorité » comprise : un « Pas prêt » levé par un déplacement revient, le prochain annoncé d'avant une priorité aussi ; le prochain choisi par le calcul et les titres déjà dans KaraFun restent. Le journal note « Le bar a annulé … changement(s) manuel(s) dans la file », puis « Le bar relance le calcul de la file ».

Il n'est pas utile pour « rafraîchir » la file, qui se recalcule seule. À utiliser si l'ordre paraît aberrant ou pour revenir à l'ordre calculé après des déplacements manuels.

Le prochain chanteur annoncé garde sa place ; les autres rangs et horaires restent des estimations qui peuvent bouger après un changement réel.

### Bonus et malus (réservé au bar)

Dans les détails d'une table (« Accueil » → « Détails » → « Bonus table ») ou dans « Repères » (« Bonus »), le bar peut favoriser ou défavoriser discrètement une table ou une personne, par exemple selon sa consommation. Les clients ne voient jamais ce réglage, et il n'apparaît pas dans le journal public.

**Dans la file d'attente**, un niveau vaut **10 minutes** d'avance (bonus) ou de retard (malus) sur sa place, à chacun de ses titres : avec +3, la personne passe comme après 30 minutes d'attente de plus ; avec −2, comme après 20 minutes de moins. Les niveaux de la personne et de sa table s'ajoutent, sans dépasser 3 dans un sens ni dans l'autre (+3 à une table à −3 : comme les autres). L'espacement reste dû : même avec +3, trois chansons au moins entre deux de ses passages tant que quelqu'un d'autre peut chanter. Le menu et la phrase sous le réglage l'écrivent en minutes.

La suite décrit les modes par tours. Niveaux : **+1** un peu plus souvent, **+2** une fois et demie plus de passages, **+3** deux fois plus ; **−1** un peu moins souvent, **−2** environ deux tours sur trois, **−3** un tour sur deux. Le bonus d'une table fait aussi passer ses chanteurs plus tôt dans chaque tour.

Les passages en plus sont **étalés** : avec +3 et dix personnes, environ un passage toutes les cinq chansons, au lieu de deux passages rapprochés suivis d'une longue attente ; s'il ne reste personne d'autre à faire chanter, la personne repasse quand même.

Ainsi, un bonus posé avant la fin du premier tour peut faire chanter deux fois de suite, en fin de ce tour, la dernière du cycle des tables : son passage en plus ne peut venir qu'après les premiers passages des autres, qui ont alors tous chanté dans le tour. Avec des arrivées ou plusieurs bonus en même temps, le rythme reste moins régulier.

Sous le réglage, une phrase rappelle ce que fait le niveau choisi, en tenant compte du bonus de la table (les deux se multiplient : +3 à une table à −3 revient à passer comme les autres). Dans « Repères », la ligne d'une personne avec un bonus porte une courte étiquette (« Bonus +3 · table +1 », la phrase au survol), et la phrase du bonus d'une table s'écrit une fois, sous son nom.

Un bonus ne passe pas devant les premiers passages des nouveaux arrivés, et ne change pas un passage déjà dû : une personne qui a chanté en avance (passage intercalé pendant l'arrivée d'une table) rend d'abord ce passage, et son bonus ne se voit qu'ensuite. Les premiers passages restent protégés : même avec un malus, chacun chante une fois avant que quiconque revienne.

Un bonus ou un malus ne change que les titres de la personne : invitée dans un duo, elle ne fait pas attendre la personne qui l'invite.

Face à « la plus ancienne attente d'abord », une personne avec un bonus attend plus vite (avec +3, deux fois plus vite) : sans cela, toute personne de sa table qui attendait depuis plus longtemps passait devant elle et ses passages en plus se serraient en fin de tour. Le duo d'une personne avec un bonus emmène son invitée : il n'attend plus la fin du tour parce que l'invitée a chanté il y a peu.

Remets le niveau sur « Aucun » pour annuler.

### Lire la file et la scène

**Scène.** L'écran « Scène » affiche en grand qui chante (photo ou initiale, prénom, et table pour une personne de table) avec son **repère** : l'indice noté par le bar pour la reconnaître (« t-shirt rouge »), à relire au moment voulu ; il n'y a rien à vérifier. Le repère se modifie directement sur la carte et s'enregistre seul. Un titre ajouté directement dans KaraFun indique « Ajouté dans KaraFun : pas de fiche ». La carte « Ensuite » montre de même le passage suivant et son repère.

Dans la file, un prénom souligné en pointillé porte un repère privé : il s'affiche au survol de la souris, ou en touchant le prénom sur téléphone. L'écran « **Repères** » montre d'abord la personne sur scène, puis les personnes par table, une ligne compacte par personne avec son repère.

En haut de la page, la **version installée** (par exemple « v4.0.0 · 51a9360 ») permet de vérifier le kit déployé.

**Lignes de la File.** Sur ordinateur et tablette, chaque passage tient sur deux lignes : le prénom et la table, avec dessous tous ses badges (« Premier passage », « 📱 avec … », « Pas prêt »…), qui passent à la ligne plutôt que d'être coupés ; le titre (deux lignes au plus, la souris posée dessus le donne en entier), avec l'interprète dessous. Au téléphone, la ligne garde le prénom, la table et le titre, sans les badges.

**Solos et duos déjà chantés.** Sur chaque ligne de la File, « S2 D1 » donne les solos et les duos déjà chantés ce soir par son chanteur (invitée de duo comprise ; « S2 D1 / S0 D3 » pour un duo) ; la souris posée dessus, ou sur le prénom, détaille chaque chanteur, l'heure de son dernier solo et de son dernier duo et le temps écoulé depuis (« dernier à 21:40, il y a 35 min »), pour repérer d'un coup d'œil une attente trop longue.

Au téléphone ou à la tablette (moins de 900 px de large, sans souris), touche ⋯ au bout de la ligne : le même détail s'affiche sous elle, sur toute sa largeur, jusqu'à ce que le menu se referme. Rien ne s'affiche pour qui n'a encore rien chanté (la ligne porte alors « Premier passage »). Après une mise à jour en pleine soirée, ce compte se relit dans l'historique de scène (60 passages au plus, moins si le bar l'a vidé).

**Prochain confirmé.** Quand un chanteur est annoncé comme suivant pendant le titre en cours, « Prochain confirmé » fixe sa place face aux nouvelles inscriptions et aux changements de rotation. L'envoi physique à KaraFun peut attendre le délai réglé dans « Envoi de la suivante » (« Plus » → « Règles de la soirée » → « Délais »). Cette place peut encore changer si le bar intervient, si la personne devient indisponible ou si sa chanson est retirée. Le repère « Protégé contre les nouveaux », visible en rotation par personne, signifie seulement qu'un nouvel inscrit ne peut plus se glisser devant durant l'attente ; ce n'est pas une place fixe.

**Derniers passages.** Sur l'écran « Scène », « Derniers passages » (repliés) liste les dix derniers passages avec l'heure, le titre, la personne, sa table, sa photo et son repère privé. Le passage en cours est encadré « 🎤 En cours » ; les passages terminés sont grisés « passé ». « Vider » efface cette liste (le passage en cours reste affiché ; les fiches ne changent pas).

« Repère » ouvre l'écran Repères sur cette personne ; « Marquer parti » retire une personne qui n'était pas là.

### Barre de lecture du titre sur scène

Sur l'écran « Scène », sous le titre en cours : une barre fine et « 1:42 / 3:57 · reste 2:15 ». KaraFun ne donne ni la position ni la durée du titre à sa télécommande : l'application compte le temps depuis le début du titre (pauses de KaraFun non comptées, tempo réglé en direct pris en compte) et prend la durée dans le catalogue de KaraFun. Sans durée connue (titre ajouté directement dans KaraFun et jamais cherché depuis l'application) ou pendant une Battle : « 1:42 écoulées », sans barre. « Relancer depuis le début » repart de zéro ; un retour en arrière fait dans KaraFun lui-même n'est pas vu.

Les téléphones voient la même barre sous « Sur scène », avec « reste 2 min », puis « Bientôt fini » sous 30 secondes, ou « En pause ». Sans durée connue ou pendant une Battle, ils n'affichent rien.

Ce reste ne change pas les heures estimées de la file. À l'approche de la fermeture, la fin du titre en cours en tient compte (durée du catalogue, tempo compris) ; une durée envoyée par un téléphone peut seulement avancer cette fin, jamais faire retirer le titre de quelqu'un d'autre.

### Changer l'ordre : « Priorité » et déplacements

« Priorité » place la chanson choisie en tête des passages encore prévus, même si son chanteur a aussi été invité dans un duo. **Seule cette ligne bouge** : les autres gardent exactement l'ordre affiché, sans nouveau calcul, jusqu'au prochain changement réel de la file. Il en va de même pour un glisser-déposer.

**Un geste du bar passe avant le calcul** : la ligne placée (repère « Placé par le bar ») et celles au-dessus d'elle gardent leur ordre jusqu'à l'envoi de son titre à KaraFun. Un titre ajouté par quelqu'un d'autre, une nouvelle arrivée, un duo, un changement de mode de rotation ou le calcul approfondi ne passent jamais devant, et elle avance d'une place à chaque passage parti au-dessus (4e, puis 3e…). Plusieurs déplacements se cumulent.

Les chansons déjà chargées dans KaraFun (le titre suivant y part, par défaut, 45 secondes après le début du titre en cours) ou en cours d'envoi restent devant, sans être retirées : le message après « Priorité » dit combien ; le bouton disparaît sur le premier passage encore déplaçable.

**Annuler un geste.** Sous la file, « Changements manuels de la file » affiche les priorités et déplacements : « Annuler ce changement » défait la dernière intervention, puis permet d'annuler la précédente, même après d'autres changements de la file ou de KaraFun : la ligne retrouve le calcul (ou la place de son déplacement précédent) et les autres interventions restent en place ; si rien n'a changé depuis, l'ordre d'avant revient exactement. Le message affiché après l'annulation dit lequel des deux s'est produit.

« Annuler tous les changements manuels » les défait toutes en une fois ; il ne lance pas un nouveau calcul de rotation et ne touche jamais aux titres déjà dans KaraFun.

Une intervention dont le titre est parti vers KaraFun, ou dont la personne a vidé sa liste ou est partie, quitte la liste.

La suite décrit les cas particuliers. Elle sert surtout à comprendre une ligne qui surprend : dans une soirée ordinaire, « Priorité » et « Annuler ce changement » suffisent.

#### Faire passer quelqu'un avant un titre déjà chargé dans KaraFun

**Un titre de la file déjà chargé dans KaraFun** (pas encore commencé) fait exception : « Priorité » (même sur le premier passage) ouvre la question « Faire passer Léa avant « titre » ? », avec trois choix.

- **Avant « titre »** : le titre sort de KaraFun (la ligne affiche « Sort de KaraFun »), Léa part dès que KaraFun l'a vraiment retiré, et le titre retiré repasse juste après elle, sans perdre son tour (repère « Après la priorité » ; ce n'est pas un « Pas prêt » de la personne, son téléphone ne le lui reproche pas, son « Je suis là » tient).
- **Juste après « titre »** : comme avant, Léa passe juste après ce titre, et le message le dit (pas proposé sur le premier passage, qui y est déjà).
- **Annuler** (ou Échap, ou Retour) : rien ne change.

La question n'est posée que si le retrait est possible pour cette ligne ; sinon « Priorité » fait directement passer Léa juste après le titre chargé. Il n'est pas possible, et rien n'est retiré, quand rien ne partirait ensuite vers KaraFun : envoi automatique coupé (par toi, après une sauvegarde impossible ou parce que KaraFun refuse l'ajout de titres), Battle qui retient les envois (une Battle qui attend seulement une place laisse passer Léa d'abord), envoi interrompu à vérifier dans KaraFun. Il ne l'est pas non plus quand un réglage de KaraFun interdit les retraits (« Rotation des chanteurs » activée, `FileKaraoke-…` pas administrateur).

Rien n'est retiré ni avancé, et le message dit pourquoi, dans ces cas :

- le titre commence pendant ta réponse ;
- KaraFun est déconnecté ou refuse ;
- un titre part déjà vers KaraFun ;
- d'autres titres attendent dans KaraFun ;
- la fermeture empêcherait ensuite le titre retiré de passer ;
- une même personne chante dans les deux passages ;
- Léa est sur scène en ce moment (elle chanterait deux fois de suite) ;
- Léa ne pourrait pas partir juste après (avec « Je suis là » obligatoire, elle n'a pas encore confirmé sa présence, y compris après un titre passé faute de réponse ; revenue confirmer, elle peut passer avant le titre chargé : pour un duo, la réponse de l'un des deux suffit ; sans retrait, elle a tout le titre chargé pour répondre) ;
- le titre est déjà sur le lecteur de KaraFun (titre précédent fini).

Un « Pas prêt » déjà en cours sur un autre passage où chante Léa, ou l'invitée de son duo (le duo d'une autre personne, ou le propre titre de l'invitée), n'empêche pas le retrait : Léa part d'abord, le titre retiré juste après ; le duo repoussé garde son report, celui du titre de l'invitée prend fin quand elle monte sur scène.

Une Battle chargée n'est jamais retirée ainsi. Si KaraFun ne retire pas le titre en 45 secondes, le journal le signale : retire-le dans KaraFun, ou lance-le, Léa passera juste après.

#### Plusieurs priorités à la suite

Une nouvelle « Priorité » passe devant une priorité que tu avais déjà donnée : celle-ci reste juste derrière, toujours prioritaire (le « Pas prêt » de l'invitée d'un duo ne la retient pas plus qu'avant) ; de même pour une personne passée faute de « Je suis là » qui était annoncée, et pour un titre retiré de KaraFun redevenu le prochain annoncé, même après une autre priorité ou un redémarrage.

Si la prochaine annoncée était une ligne de la file, elle retrouve le calcul, mais ce qu'elle gardait derrière elle reste derrière la nouvelle priorité.

Ces lignes gardées (la prochaine annoncée, celles qu'elle garde derrière elle, un titre retiré de KaraFun qui attend sa priorité, une personne passée faute de « Je suis là » qui repasse juste après le prochain passage) gardent leur ordre : une ligne que tu glisses entre elles se place juste après elles, seule « Priorité » passe devant ; si elle y est déjà, rien ne change.

Une ligne gardée que tu glisses juste après elles y reste gardée, en dernier (sauf si une personne passée faute de « Je suis là » les termine : elle passe avant ta ligne) ; plus bas, elle prend la place que tu lui donnes.

La prochaine annoncée elle-même, glissée plus bas, cède sa place comme si elle prenait fin et devient une ligne placée là où tu la poses. Si tu annules ce déplacement, même après d'autres changements de la file, elle retrouve sa place d'avant parmi les lignes gardées (en tête pour la prochaine annoncée), si elle peut encore partir ; avec « Refaire l'ordre », sa place calculée.

#### Quand une place donnée par le bar prend fin

La ligne placée part avant celles que tu gardais au-dessus d'elle (une personne passée faute de « Je suis là » qui repasse juste après le prochain passage, par exemple) : celles-ci retrouvent alors le calcul, et la file le montre déjà. Ta place prend fin parce que sa personne chante avant, en invitée d'un duo par exemple : elles retrouvent le calcul au départ de ce duo vers KaraFun, comme sa ligne. Jusque-là, le duo peut encore être annulé, et la file les montre à leur place.

Une ligne placée reprend le calcul si la personne vide sa liste, part, si son titre est retiré faute de « Je suis là », si tu l'annules ou avec « Refaire l'ordre » ; un titre changé ou réordonné par la personne garde la place.

Les lignes au-dessus, que tu n'as pas placées toi-même, ne font chanter personne deux fois de suite : une personne qui monte sur scène en invitée d'un duo, ou que tu notes en duo improvisé, quitte l'ordre gardé pour son propre titre, qui attend alors les règles habituelles (espacement, premiers passages des autres) ; un duo formé sur une de ces lignes avec quelqu'un qui a déjà chanté repasse par le calcul. La ligne placée avance alors d'une place.

Si la personne d'une ligne que tu as placée monte sur scène avant elle, quelle qu'en soit la raison (invitée d'un duo plus haut dans la file, au départ de ce duo vers KaraFun ; duo improvisé que tu notes ; priorité donnée à un duo où elle est invitée), ta place prend fin : sa ligne retrouve le calcul, au lieu de la faire chanter deux fois à peu d'intervalle.

Le journal du bar le dit (« Léa chante avant la place donnée par le bar : sa ligne retrouve le calcul »), ce changement disparaît des « Changements manuels de la file » et tes autres changements restent. Tant que le duo n'est pas parti vers KaraFun, la place tient (il peut encore être annulé).

Si la personne ne monte finalement pas sur scène (le duo ressort de KaraFun sans être chanté : « Pas prêt », priorité donnée avant lui, absent à « Je suis là », fermeture ; elle ne chante plus le duo déjà chargé : « Je ne chante plus ce duo », ou « Chanter seul » de l'auteur ; ou tu annules ou corriges le duo improvisé noté par erreur), ta place revient, et le journal le dit (« Léa n’a finalement pas chanté : la place donnée par le bar revient ») ; une priorité reprend la tête devant ce qu'elle gardait derrière elle (une priorité plus ancienne, une personne passée faute de « Je suis là »), et le titre retiré pour elle l'attend de nouveau (« … : sa priorité revient »).

Après « Refaire l'ordre », « Annuler tous les changements manuels » ou « Vider toutes les chansons », plus rien ne revient.

Seule compte la personne de la ligne : l'invitée d'un duo que tu as placé peut chanter ailleurs avant lui sans que ta place change.

#### Priorité, « Pas prêt » et « Je suis là »

Une priorité reste la prochaine sauf si la personne elle-même dit « Pas prêt » ou ne répond pas à « Je suis là ».

Une annonce qui prend sa place pendant l'envoi d'un passage (priorité qui prend fin ou glissée plus bas à ce moment) ne passe pas juste après lui si l'une de ses personnes y chante : une personne passée faute de « Je suis là » attend de nouveau un passage devant elle, un titre retiré de KaraFun passe dès le passage suivant (après les annonces déjà gardées), les autres retrouvent le calcul.

Si la personne de la priorité a déjà un « Pas prêt » en cours sur un autre passage (un duo où elle est invitée), son téléphone ne propose que « Je suis prêt » et « Encore une chanson », qui portent sur ce report-là : la priorité tient.

Sur un duo, l'invitée qui touche « Pas prêt » le repousse aussi, comme l'auteur, et la priorité prend fin. Seul un « Pas prêt » déjà en cours sur un autre passage ne la retient pas : celui du propre titre de l'invitée, ou celui du duo d'une autre personne où chante l'une des deux. Le duo part alors d'abord, comme la file l'annonce, et « Encore une chanson » sur le téléphone de l'invitée prolonge ce report-là, pas le duo.

#### Ce que devient le titre retiré pour une priorité

Si la priorité ne tient plus (tu l'annules, « Refaire l'ordre », son titre est retiré, Léa part, dit « Pas prêt » ou ne répond pas à « Je suis là »), le titre retiré reprend sa place, sans laisser passer quelqu'un d'autre devant lui : il redevient le prochain annoncé (« Prochain confirmé »), et ce qui était annoncé juste après lui quand il était chargé le suit de nouveau, tel quel (une autre priorité que tu avais donnée, une personne passée faute de « Je suis là »).

Un duo formé sur ce titre annoncé garde sa place, sauf si l'invitée vient de chanter : il passe alors dès le passage suivant. Une priorité que tu donnes pendant qu'il sort encore de KaraFun, après avoir annulé celle de Léa, passe juste après lui, comme le message le disait.

Si tu donnes « Priorité » à quelqu'un d'autre pendant que la priorité de Léa tient encore, cette nouvelle priorité passe d'abord, puis Léa, puis le titre retiré.

Si la priorité de Léa prend fin pendant qu'elle attend ainsi (« Pas prêt », son titre retiré, Léa part), le titre retiré prend sa place, juste après la nouvelle ; si le passage de Léa revient de KaraFun sans être chanté (« Pas prêt » sur son titre chargé, absente à l'appel, titre passé dans KaraFun) ou en est retiré pour une autre priorité, le titre retiré reste le prochain, ou suit cette autre priorité : il ne passe jamais derrière une nouvelle table.

Si son chanteur change l'ordre de sa liste pendant qu'il attend, ou si lui ou toi retirez ce titre alors qu'il en a un autre, ou s'il le remplace par un autre, le titre désormais en tête de sa liste garde cette place ; une ligne que tu glisses juste après la priorité se place après lui et les autres lignes gardées ; si tu le déplaces toi-même plus bas, sa place est celle que tu lui donnes ; si la priorité prend fin ensuite, « Annuler » ce déplacement ou « Refaire l'ordre » lui rend la tête.

Si tu glisses plus bas la priorité elle-même, le titre retiré reprend la tête, comme si elle avait pris fin, et elle devient une ligne placée à l'endroit choisi, au plus haut juste après les lignes gardées ; « Annuler » lui rend la tête, le titre retiré juste derrière elle.

Si un titre passé faute de « Je suis là » attendait déjà son tour, il passe juste après Léa, puis le titre retiré, même si tu as donné une autre priorité depuis : la file le montre ainsi.

Un duo retiré ainsi dont l'invitée rejoint entre-temps le duo de Léa (elle ne chante pas deux fois de suite) passe dès le passage suivant, qu'une autre priorité ait été donnée depuis ou non ; si c'est la personne du titre retiré elle-même qui chante avant (en invitée d'un duo), son titre retrouve le calcul, comme une personne qui vient de chanter.

Une personne passée faute de « Je suis là » dont l'invitée du duo a son propre « Pas prêt » n'est pas annoncée tant que ce report la retient : le titre retiré passe d'abord ; et jamais juste après le titre de cette invitée (elle ne chante pas deux fois de suite).

Un duo que tu avais toi-même mis en priorité malgré le « Pas prêt » de son invitée, chargé puis retiré ainsi pour une autre priorité (même donnée pendant son envoi), repasse juste après elle : ce « Pas prêt », auquel tu étais passé outre, ne revient pas ; si tu avais annulé la priorité du duo avant que KaraFun le reçoive, il revient, même si tu avais déplacé le duo avant de lui donner la priorité.

Si l'invitée de son duo vient de chanter ou part vers KaraFun, le titre retiré passe dès le passage suivant, après les annonces déjà gardées, et « Annuler » le geste qui a fini la priorité lui rend sa place juste derrière elle. Ce passage de l'invitée ressort de KaraFun sans être chanté, ou elle quitte ce duo déjà chargé : il reprend la tête. Il en va de même s'il est gardé derrière une nouvelle priorité où chante cette invitée.

Si son chanteur vient lui-même de chanter, le titre retiré retrouve le calcul ; ce passage où il chantait en invité ressort de KaraFun sans être chanté, ou il quitte ce duo déjà chargé : son titre retrouve sa place. Ce report n'empêche pas son chanteur de chanter en invité d'un autre duo annoncé : son propre titre retrouve alors le calcul.

### Retirer des titres

Pour retirer plusieurs titres, coche-les dans la file (ou « Tout sélectionner ») puis touche « Retirer la sélection ». Un titre suivant de la liste d'une personne peut être retiré seul, par la sélection ou par « ⋯ » → « Retirer » sur sa ligne « Titre suivant ». Les chanteurs restent inscrits.

Un titre déjà dans KaraFun n'est annoncé comme retiré qu'une fois sorti de sa file. Si KaraFun refuse, le message dit pourquoi et où cliquer, et le titre reste à chanter. Un retrait que la file fait d'elle-même (personne partie, vidage) attend et part seul une fois le réglage corrigé.

Pour effacer toutes les chansons sans fermer les tables, utilise « Plus » → « Fin de soirée » → « Vider toutes les chansons » et confirme. Le titre sur scène continue, mais les autres titres présents dans KaraFun doivent disparaître avant que l’envoi automatique reprenne. Les chanteurs, QR, droits des téléphones et passages déjà effectués restent en place ; chacun peut ensuite choisir de nouveaux titres. Vérifie la file dans KaraFun si un retrait tarde.

Si KaraFun n’est pas connecté au moment du vidage, la file de l’application est vidée tout de suite et la bannière l’indique : les titres restés dans KaraFun seront retirés dès sa connexion, avant tout nouvel envoi.

Le bouton « Arrêter le vidage » de cette bannière (après confirmation) arrête l’attente, par exemple si KaraFun reste fermé ou refuse de retirer un titre : la file ne retire plus les titres ajoutés directement dans KaraFun (lance-les ou retire-les toi-même), ceux envoyés par la file en sont quand même retirés, et l’envoi automatique garde son réglage. Cette bannière ne se ferme pas avec la croix tant que le vidage attend. « Supprimer toutes les tables » arrête aussi un vidage resté en attente ; vérifie alors la file de KaraFun.

### Plusieurs titres, titres en double, titres trop longs

**Préparer sa liste.** Chaque chanteur peut préparer plusieurs titres et les réordonner tant qu'ils ne sont pas partis dans KaraFun. Un duo dans la même table est prêt directement, même si le partenaire est géré par un autre téléphone de cette table : son titre personnel reste intact et son propre tour n'est pas consommé. Pour un duo entre tables, le partenaire accepte sur sa page ; sans réponse avant le tour de l'auteur, le titre part en solo (voir « Invitation de duo sans réponse » plus bas). La file distingue les titres déjà envoyés à KaraFun des titres encore prévus.

**Titres en double.** Quand quelqu'un choisit un titre déjà prévu dans la file, ou chanté depuis moins de 45 minutes (réglage « Titre déjà chanté : alerter pendant … minutes après son passage », dans « Plus » → « Règles de la soirée » → « Délais », 0 pour couper cette partie), sa page l'en avertit avant et après l'ajout, avec la place et l'heure de l'autre passage. Rien n'est bloqué : la personne garde ou change son titre. Les versions d'un même morceau (« (Live) », accents, majuscules) comptent comme le même titre ; deux artistes différents, non.

Dans la file du bar, un repère orange signale chaque ligne concernée : « Doublon n°3 », « Aussi n°12 » ou « Chanté 21:32 », au début du titre. Si ce repère (avec « trop long », le cas échéant) ne laisse pas la place au titre, le titre passe sur la ligne en dessous et y prend toute la largeur ; l'interprète n'a que la place qui reste. Les titres lancés directement dans KaraFun ou en Battle comptent aussi comme chantés.

**Durée maximale des titres.** Dans « Plus » → « Règles de la soirée » → « Durée et réglages des titres », « Limiter la durée des chansons » est coupé par défaut. À l'activation, la limite proposée est 5:00 ; change-la avec « Durée maximale » (minutes et secondes, de 2:00 à 15:00), enregistrée seule comme les autres réglages. Dès lors, un client ne peut plus ajouter un titre plus long, ni le proposer en duo ou en Battle : son téléphone l'affiche grisé « 6:12 · trop long » dans le catalogue et la recherche, et la fiche explique « Ce titre dure 6:12 : le bar limite les chansons à 5:00. »

La durée retenue est celle du catalogue KaraFun ; un titre de durée inconnue est accepté. Le bar n'est jamais limité (Battle lancée par le bar, « Relancer »), ni les titres déjà dans KaraFun.

**Les titres déjà dans la file au moment de l'activation restent** : dans la File, chacun porte le repère orange « trop long » au début de son titre (sa durée et la limite dans l'infobulle ; le titre passe dessous s'il ne tient pas à côté, voir « Titres en double »), et sous l'interrupteur « Retirer les N titres trop longs » les enlève en un geste après confirmation (seulement ceux qui ne sont pas encore dans KaraFun ni en cours d'envoi) ; chaque personne concernée est prévenue sur son téléphone.

La limite reste après un redémarrage ; la nouvelle soirée automatique du matin la coupe, avec les autres options remises par défaut.

## Présence

### « Je suis là » obligatoire

L'option « Je suis là » obligatoire demande une confirmation **uniquement au prochain passage après la personne sur scène**, ou au premier passage si rien ne joue ; elle ne sollicite pas toute la file à l'avance. Tant que chacun confirme à temps, elle ne change pas l'ordre de passage : premiers passages, tables qui tournent et tours restent ceux annoncés, comme sans elle. Pour un duo, **la réponse de l'un des deux suffit**.

Elle **ne bloque plus la soirée** : si personne n'a répondu une fois la scène libre (délai réglable, 30 secondes par défaut, compté depuis la fin du titre en cours), le passage suivant chante d'abord et ce titre revient **juste après lui**, avec une nouvelle demande. « Priorité » sur ce titre le remet en tête : la demande « Je suis là » revient à cette personne et son titre part dès qu'elle confirme ; sans réponse, la priorité prend fin et le titre laisse de nouveau passer le suivant.

Au bout de 3 réponses manquées (réglable), le titre est retiré de la liste de la personne et une alerte orange demande au bar de vérifier si elle est encore là. « Toujours là » ferme seulement l'alerte ; il ne confirme pas sa présence et ne change rien à la file. Ses titres suivants restent dans sa liste, et le suivant est en général déjà annoncé, avec une nouvelle demande « Je suis là ».

Le message après « Toujours là » nomme la personne (et sa table pour une personne de table) et donne son prochain passage dans la file, son titre ou un duo, en disant s'il redemandera « Je suis là » ou si sa présence est déjà confirmée ; s'il ne lui reste aucun titre à son nom, elle doit en rechoisir un sur son téléphone (le bar ne peut pas le faire). Si l'alerte était déjà fermée (autre appareil), il le dit, avec la même suite ou le passage déjà parti dans KaraFun.

Seul le téléphone qui la gère peut répondre (ou celui de son partenaire, pour un duo) ; si ce téléphone est perdu ou déchargé, un autre téléphone doit d'abord la reprendre : à une table, « Voir toute la table » puis « C'est moi » (voir « Rejoindre une table ») ; pour un soliste, son QR individuel ou un « QR de reprise » de l'Accueil, sur un téléphone où aucun autre soliste n'est inscrit (voir plus haut). Sans réponse, ce titre est sauté puis retiré de la même façon. « Marquer parti » retire ses titres restants et arrête ces annonces. Dans la file, la ligne concernée porte le repère « Absent ×1 », « ×2 »…

La demande s'affiche en grand sur le téléphone, avec son et vibration, tant que la page est ouverte. Page réduite ou téléphone verrouillé, elle arrive en notification si la personne les a activées (voir « Notifications du téléphone »).

Si une personne doit partir, le bar peut toucher « Priorité » : son titre avance parmi les titres non encore envoyés à KaraFun. Pour un départ réel, « Repères » → « Parti » sur sa ligne retire ses titres restants tout en conservant sa fiche.

Si elle revient, le bar touche « Réactiver » ; son historique est conservé et son téléphone retrouve ses droits. Réactivé, un soliste venu par un QR individuel ne peut plus s'en servir (le message du bar le rappelle) : s'il a perdu sa page, donne-lui un QR de reprise. Si la table est pleine, ajuste d'abord son effectif.

### « Pas prêt »

Quand son titre est le prochain (ou déjà chargé dans KaraFun), un client qui part aux toilettes ou fumer touche « Pas prêt : repousser d'une chanson ». Son passage laisse passer une chanson **sans perdre son tour** : il devient ensuite le prochain annoncé, sauf juste après un passage où l'une de ses personnes vient de chanter (il attend alors une chanson de plus). Il peut ajouter « Encore une chanson » (cinq chansons au plus pour un même titre, sur toute la soirée) ou revenir avec « Je suis prêt ».

Avec « Je suis là » obligatoire, un passage repoussé n'est pas compté comme absent ; une seule fenêtre propose alors « Je suis là » ou « Pas prêt ».

Un titre déjà chargé dans KaraFun en est retiré puis reprend sa place (si KaraFun est déconnecté ou refuse les retraits, rien ne change et le client est invité à réessayer ou à te demander). Si KaraFun ne retire pas le titre en 45 secondes, le journal le signale : retire-le dans KaraFun, ou lance-le si la personne est revenue. Déplacer ce passage dans la file du bar lève son report.

« Pas prêt » n'est proposé (et accepté) que si un autre titre prêt peut chanter avant : sinon la fenêtre « Je suis là » l'explique (« Personne d'autre n'attend pour chanter »).

Si plus personne d'autre ne peut chanter une fois la scène libre (deux « Pas prêt » croisés, l'autre chanteur parti), le passage que la file montre en tête part quand même : un report déjà au bout d'abord (le titre retiré pour une priorité en premier), puis un titre passé faute de « Je suis là », sinon le premier de la file. Ce qui le retient prend fin, le « Pas prêt » de l'invitée de son duo compris ; il devient le prochain annoncé et le journal le note (« Personne d'autre ne peut chanter : le passage repoussé de … part maintenant », ou « … passe maintenant » quand il n'était pas lui-même repoussé) ; avec « Je suis là » obligatoire, sa confirmation est alors demandée, sans qu'il ait été compté absent pendant son « Pas prêt ».

Dans la file du bar, la ligne porte le repère « Pas prêt ».

« Pas prêt » est proposé dans l'info « passe juste après la chanson en cours » et dans la demande « Je suis là ». Quand une personne a au moins deux titres, « Changer l'ordre », dans le « ⋯ » d'un titre, change leur ordre sans perdre sa place dans la file.

## Duos

### Inviter, demander, répondre

**Demandes de duo.** Dans « La file », un client qui aime un titre prévu par quelqu'un d'autre touche « Duo ? » pour lui proposer de le chanter ensemble ; la même proposition apparaît quand il choisit un titre déjà prévu dans la file. L'auteur du titre accepte ou refuse depuis son téléphone (à la même table, le duo est direct). Il garde son passage ; le demandeur garde ses propres titres, comme pour une invitation de duo, et un « Pas prêt » en cours sur ce titre l'attend lui aussi.

**Une demande refusée peut être renvoyée une fois**, comme une demande annulée. Au troisième envoi, le téléphone répond « Tu as déjà envoyé plusieurs fois cette demande. Laisse un peu de temps avant de la renvoyer. » : personne ne fait sonner sans fin le téléphone de quelqu'un. La limite vaut dix minutes, pour cette personne et ce titre seulement : les autres peuvent toujours demander ce duo, et elle peut en proposer un sur un autre titre.

**Une demande ne retient jamais le titre** : s'il part dans KaraFun avant la réponse, il part en solo, la demande expire, le demandeur est prévenu (« La demande de duo … a expiré : … est parti dans KaraFun ») et le journal du bar le note. Il en va de même si l'auteur retire ou remplace ce titre.

Accepté, ce titre déjà annoncé repasse par les règles de la file, comme une invitation acceptée (une « Priorité » du bar ou une place que tu as donnée tient) : la personne qui vient de chanter ne remonte pas aussitôt sur scène. Si l'invité a lui-même un « Pas prêt » en cours sur son propre titre, le duo attend la fin de ce report et la file annonce le passage suivant.

Quand un téléphone gère plusieurs personnes, il faut toucher le prénom de celle qui chante : aucun prénom n'est choisi d'office.

**Invitation de duo sans réponse.** Une invitation de duo vers une autre table (ou entre deux personnes « En solo ») **ne retient jamais le titre** : il garde sa place normale dans la file, comme un solo.

Dans la File du bar, la ligne porte le repère « Invitation en attente » (au survol : à qui, et si l'invitation a été vue), et l'écran Scène la liste dans « Demandes de duo en attente » (« Chloé invite Emma à chanter … en duo · pas encore vue par Emma », puis « vue ») ; sur les téléphones, « invitation de duo en attente ».

Tant que l'invitation attend, « Je suis là » et « Pas prêt » ne concernent que l'auteur du titre ; si l'invité accepte pendant un « Pas prêt », le report l'attend lui aussi, comme pour un duo, de même s'il accepte pendant que le report est levé et que celui-ci revient (titre ressorti de KaraFun sans être chanté, déplacement du bar annulé).

Si l'invité accepte avant, le titre devient un duo et suit les règles habituelles des duos : il peut attendre un peu si l'invité vient de chanter, même s'il était annoncé comme prochain (une « Priorité » du bar tient).

Quand son tour vient et que le titre part dans KaraFun, **il part en solo**, au nom de l'auteur seul : l'invitation expire, l'invité est prévenu (« L'invitation de duo de … a expiré »), l'auteur aussi (« … n'a pas répondu à temps : … chante en solo »), et le journal du bar le note.

Si l'auteur remplace ce titre ou si le bar le retire, même pendant l'envoi, l'invité apprend seulement l'annulation du duo : rien n'expire. Pendant l'envoi, l'invitation disparaît du téléphone de l'invité et ne peut plus être acceptée.

L'auteur lit sous son titre « Sans réponse avant ton tour, tu chanteras seul » (dès l'envoi de l'invitation, à côté du bouton « Envoyer l'invitation ») ; l'invité lit dans la fenêtre de l'invitation « Réponds avant le tour de … » (l'auteur du titre), et sa fiche ne montre plus que « … propose un duo sur « … ». », avec « Accepter » et « Refuser ». Les statistiques comptent ces invitations « sans réponse », à part des refus.

**Demande vue ou pas encore vue.** Une demande ou une invitation de duo est « vue » quand sa fenêtre s'est affichée sur le téléphone qui gère la personne, page ouverte. Le demandeur lit sous sa demande « Mel l'a vue » ou « Mel ne l'a pas encore vue : va lui en parler ! » ; une invitation en attente affiche « invitation pas encore vue ». Sur « Scène », la liste des demandes en attente marque en orange « pas encore vue par … » : c'est le moment d'aller prévenir la personne. Un téléphone verrouillé ou une page fermée ne reçoit rien.

**Seul le téléphone qui gère une personne peut répondre pour elle.** Les autres téléphones de la table ne montrent que leurs propres chanteurs. Pour répondre depuis un autre téléphone, il faut d'abord reprendre la personne : « Voir toute la table », puis « C'est moi » à côté de son prénom. Le code à 4 chiffres vient du téléphone qui la gère, ou du bar (« Donner un chanteur à un autre téléphone », en bas d'« Accueil », à déplier). Le 2 octobre, Mel voyait la demande de JP sur un téléphone qui ne la gérait pas, sans aucun bouton.

### Refus de duo motivé

Sur le téléphone de l'invitée, **« Refuser » une invitation de duo** ouvre « Que dire à {prénom} ? » : trois réponses toutes faites, qui envoient d'un appui (🤔 Je ne la connais pas bien, 😅 Trop dur pour moi, 🙏 Pas cette fois, merci !), un **petit mot** de 80 caractères au plus avec « Envoyer », et **« Refuser sans rien dire »**, qui refuse comme avant. « Retour » revient à l'invitation, sans perdre le petit mot commencé. L'invitant lit la réponse et le petit mot dans la barre en haut de sa page (et en notification, page cachée). L'invitant est aussi prévenu quand l'invitée **accepte** (« … accepte de chanter … avec … »).

Une demande « **Duo ?** », où quelqu'un propose de chanter sur le titre d'une personne, se refuse toujours d'un appui, sans raison, avec le message d'avant (« {prénom} préfère chanter « {titre} » sans {personne}. ») : les trois réponses parlent de la chanson proposée, pas d'un titre qu'on a choisi soi-même.

Le journal de la page du bar cite la réponse toute faite (« Léa décline le duo (« Trop dur pour moi ») : Max chantera en solo ») et dit seulement « avec un petit mot » : **le bar ne lit jamais un petit mot**, il ne peut donc pas le modérer. Le petit mot n'entre ni dans la sauvegarde, ni dans les journaux, ni dans les statistiques : un redémarrage de la file le perd (la réponse toute faite reste).

### Duo ouvert : « Qui veut chanter en duo avec moi ? »

Un client qui veut chanter un titre en duo sans savoir avec qui le propose à toute la salle : dans la fiche d'un titre du catalogue (« Qui veut chanter en duo avec moi ? », sous « Plus de choix », aussi dans le choix du partenaire), ou sur un titre de sa liste pas encore envoyé (« Chercher un duo », dans le « ⋯ » du titre). Le téléphone demande d'abord confirmation (« Lancer l'appel ») avant de prévenir la salle.

Dans cette fiche, l'auteur peut écrire **un mot pour la salle**, facultatif, de 80 caractères au plus, pour dire ce qu'il cherche (« je cherche une voix féminine ») : ce mot se lit entre guillemets partout où l'on peut postuler (carte des duos ouverts, « La file », fiche du niveau), sous le titre de son auteur dans « Ma table », et dans « Demandes de duo en attente » sur ta page, avec l'artiste du titre.

C'est le seul texte libre d'un appel : il s'affiche tel qu'il est écrit (une balise reste du texte), ne se corrige pas (l'auteur ferme la demande et la relance) et ne s'efface pas seul ; s'il ne convient pas, retire le titre de la file. Le journal de la soirée note seulement qu'un mot a été écrit, pas son texte.

L'auteur ne dit pas s'il connaît la chanson : ce sont les candidats qui le disent, et il choisit parmi eux. Une personne peut chercher un partenaire sur plusieurs de ses titres à la fois, un appel par titre, et jamais avant d'avoir donné son prénom.

Comme pour une Battle, le titre annoncé à la salle est toujours celui du catalogue KaraFun reçu par la file, jamais un texte envoyé par un téléphone : un titre choisi dans ce catalogue prend son texte dès l'ajout, et la file le garde avec la soirée, si bien que « Chercher un duo » marche aussi après un redémarrage. Un titre qu'elle n'a pas reçu du catalogue est refusé sans rien changer (« Retrouve ce titre dans le catalogue avant de chercher un duo. ») : par exemple un titre ajouté depuis une page du catalogue ouverte avant un redémarrage ; le client recherche alors ce titre dans le catalogue avant de chercher un duo.

Toutes les personnes présentes et nommées, sauf l'auteur, voient en haut de leur page une carte qui ne bloque rien et qui réunit tous les duos ouverts de la salle : un seul appel s'y lit en entier (« Léa · Table 1 cherche un partenaire pour « … » (artiste) », puis le mot de l'auteur et le nombre de candidats ; l'artiste suit le titre parce que deux titres peuvent porter le même nom) ; plusieurs tiennent chacun sur une ligne courte (prénom, titre et artiste, mot de l'auteur, nombre de candidats) dans une liste qui défile, chacun avec son bouton « Postuler ».

Chaque nouvel appel fait vibrer et sonner le téléphone, avec une notification si la page n'est pas à l'écran et les notifications actives (au plus une fois toutes les cinq minutes pour une même personne, et jamais sur le téléphone qui gère aussi l'auteur).

La carte passe après ce qui presse pour ce téléphone (son passage imminent, une Battle lancée) puis après ses propres messages (titre retiré, duo formé, invitation expirée…). Deux messages s'affichent au plus (un seul dans une fenêtre de moins de 600 px de haut) : les autres attendent derrière « +N autres messages », que l'on touche pour les afficher, mais la vibration, le son et la notification d'un nouvel appel arrivent quand même.

« × » masque la carte sur ce téléphone jusqu'au prochain appel (un appel qui part ne la fait pas revenir) ; si l'un des appels est absent de « La file » (en « Duos uniquement »), « × » la range seulement derrière « +N », d'où l'on postule encore.

Dans « La file », la ligne porte « duo ouvert », le mot de l'auteur et un bouton « Postuler ». Un client qui choisit le même titre dans le catalogue peut postuler, l'ajouter quand même ou choisir un autre titre.

**Postuler, puis l'auteur choisit.** « Postuler » demande à quel point on connaît la chanson, en étoiles : ★☆☆ « Un peu », ★★☆ « Moyen », ★★★ « Beaucoup ». Un téléphone qui gère plusieurs personnes fait d'abord toucher le prénom de celle qui chante ; une personne déjà invitée d'un autre duo lit avant de postuler que ce duo pourra attendre le tour suivant (deux passages au plus par tour).

Tout le monde peut postuler, de n'importe quelle table, celle de l'auteur comprise, cinq candidatures au plus par titre ; la carte affiche alors « Candidature envoyée » avec ses étoiles, et « Me retirer » la retire (« Retirer Bob » sur un téléphone qui gère plusieurs personnes). Qui s'est retiré peut postuler de nouveau une fois, puis dix minutes plus tard, comme pour une demande « Duo ? » ; un appel rouvert ou relancé repart de zéro pour tout le monde.

**L'auteur choisit** : son téléphone ouvre une fenêtre avec les candidats (prénom, table, étoiles), du niveau le plus haut au plus bas puis par ordre d'arrivée, avec « Choisir » pour chacun et « Plus tard ».

Un appel dure souvent plusieurs minutes : remise à plus tard, la fenêtre ne revient qu'à l'arrivée d'un nouveau candidat, ou une fois quand le titre devient le prochain envoyé à KaraFun (le choix d'office approche) ; la fiche de l'auteur dans « Ma table » garde les candidats avec « Choisir » et « Refuser », et la pastille de l'onglet les compte.

« Refuser » demande confirmation, en nommant le candidat avec sa table, comme la liste (deux personnes de tables différentes peuvent porter le même prénom), et met le focus sur « Annuler » : refusé, il ne voit plus l'appel et ne peut plus y postuler. Si la candidature disparaît pendant que la confirmation est ouverte (retirée, choisie d'office, appel fermé, titre parti), la confirmation se ferme : « Cette candidature n’est plus en attente. » ; si la gestion de l'auteur passe entre-temps sur un autre téléphone, elle se ferme sans ce message, puisque la candidature y attend peut-être encore.

Le choisi devient l'invité : l'auteur dépense son tour, l'invité garde ses propres titres et son tour. Seul le choisi est prévenu : les autres candidats ne reçoivent pas de message, la carte ne leur montre simplement plus ce titre. Comme pour une invitation acceptée, un titre annoncé comme prochain repasse par les règles de la file (une « Priorité » du bar tient) et un « Pas prêt » en cours attend aussi l'invité.

**Le prochain passage attend la réponse.** Quand un titre qui cherche un partenaire est le prochain passage et qu'une chanson joue, il n'est envoyé à KaraFun qu'une fois le partenaire choisi, au plus tard 30 s avant la fin de la chanson en cours ; avant, il partait 45 s après le début de la chanson, avant que quiconque ait pu répondre. Quand KaraFun ne donne pas la durée de la chanson en cours, sa fin estimée ne dépasse jamais la durée moyenne d'un passage depuis son début : l'attente ne glisse pas avec l'estimation.

Même chose pour une invitation ou une demande « Duo ? » sans réponse sur le prochain passage. Rien ne change sur scène, ni l'ordre ni les tours, et une scène libre n'attend jamais.

**Sans choix de l'auteur à l'envoi, le candidat qui connaît le mieux la chanson est pris** (à égalité, le premier arrivé), mais seulement si la file prendrait ce duo d'elle-même à ce moment-là, comme si l'auteur l'avait choisi, « Je suis là » obligatoire compris : un candidat qui a déjà chanté dans le tour alors que d'autres attendent encore le leur, qui vient de chanter, qui ferait passer sa table avant son tour, qui a demandé « Pas prêt » ou chante dans un passage repoussé, qui est peut-être parti (« Je suis là » manqués) ou dont le titre est passé faute de « Je suis là » n'est pas pris d'office.

Sur un titre que le bar garde à sa place (« Priorité », ligne que tu as placée, annoncée ou non, titre revenu de KaraFun), il suffit d'un candidat présent et prêt qui ne vient pas de chanter et n'a pas atteint le plafond de passages du tour (s'il chante aussi dans un passage repoussé par « Pas prêt », seulement sur un titre déjà annoncé, comme si l'auteur l'avait choisi) ; une ligne de l'ordre gardé que tu n'as pas placée toi-même (au-dessus de ton geste) ne prend en plus qu'un candidat avec qui elle garde sa place, comme si l'auteur l'avait choisi.

Quand la file ne prendrait pas d'elle-même le titre de l'auteur à cette place (nouvelle table arrivée depuis l'annonce, « Ordre optimisé » perdu ou changé depuis), le candidat est jugé seul : présent et prêt, il ne chante dans aucun passage repoussé par « Pas prêt », ne vient pas de chanter, n'a pas atteint le plafond du tour, n'y a pas déjà chanté alors que l'auteur non, et n'a pas déjà chanté un de ses titres quand l'auteur passe pour la première fois.

L'auteur et le choisi sont prévenus (pas les autres candidats), et le passage annoncé garde sa place, comptée comme avant (un passage pris avant son tour reste une avance sur le tour suivant) ; seul le titre qui part est complété d'office, les autres appels attendent leur tour.

**Sans candidat qui convienne, le titre part en solo** au nom de l'auteur seul : la demande se ferme à l'accusé de KaraFun, l'auteur est prévenu (« Personne n'a rejoint le duo de … », ou « Aucun candidat ne pouvait chanter tout de suite » quand il en avait), ses candidats aussi (leur candidature est close), et le journal du bar le note. Pendant l'envoi, plus personne ne peut postuler ni être choisi.

**Annuler, des deux côtés.** Le candidat retire sa candidature (« Me retirer » sur la carte des duos ouverts, « Retirer Bob » quand son téléphone gère plusieurs personnes).

Avant l'envoi, l'invité qui se retire (« Je ne chante plus ce duo ») ou que tu marques parti rouvre l'appel : l'auteur est prévenu et toute la salle peut postuler de nouveau, sauf celui qui s'est retiré.

L'auteur d'un duo prévu, ou d'une invitation encore sans réponse, peut « Changer de partenaire » dans le « ⋯ » du titre : après une confirmation qui nomme l'ancien partenaire et les personnes déjà écartées de l'appel (avec leur table, et alors l'ancien partenaire aussi), le duo s'ouvre à toute la salle sauf à eux ; l'ancien partenaire est prévenu, et l'auteur choisit parmi les candidats (en « Duos uniquement » aussi). D'un duo né d'un appel, il peut aussi « Chanter seul » (le titre redevient son solo).

Qui a refusé, s'est retiré ou a été remplacé ne voit plus cet appel et ne peut plus y postuler, pas plus qu'un candidat que l'auteur a refusé ; un candidat qui retire lui-même sa candidature peut la renvoyer, par exemple avec d'autres étoiles.

L'exclusion suit la place de la personne : réinscrite sous une nouvelle place (ajoutée de nouveau à une table, ou partie puis revenue par le QR d'un événement privé), elle peut postuler de nouveau, et l'auteur la refuser de nouveau. De même, refuser une demande « Duo ? » avant d'ouvrir l'appel n'écarte pas cette personne de l'appel : elle peut y postuler, et le choix d'office la prendre si l'auteur ne la refuse pas de nouveau.

Un titre qui n'a pas été pris dans le catalogue KaraFun ne s'annonce jamais à toute la salle : « Changer de partenaire » y est refusé (« Retrouve ce titre dans le catalogue avant de chercher un duo. »).

Une fois le duo dans KaraFun, rien ne se rouvre : le titre reste à sa place en solo au nom de l'auteur, comme une invitation acceptée puis quittée ; marqué parti pendant que le duo sort de KaraFun (« Priorité », « Pas prêt », absent à l'appel), l'invité n'est plus sur le titre quand celui-ci revient, en solo, dans la liste de son auteur.

En « Duos uniquement », le titre ne part jamais sans partenaire et personne n'est choisi d'office : il attend hors de la file le choix de l'auteur, et un appel rouvert y attend de nouveau ; « Chanter seul » n'y est pas proposé, et seul un invité de la même table ne peut pas se retirer lui-même.

L'auteur peut aussi « Fermer la demande » (le titre reste en solo, hors « Duos uniquement ») ou retirer le titre ; son départ ferme la demande, et ses candidats sont prévenus que leur candidature est close ; un invité qui part en même temps que l'auteur (table partie) ne rouvre pas l'appel.

Dans la File du bar, la ligne porte « Duo ouvert » tant que personne n'est choisi, et « Demandes de duo en attente » (Scène) liste les duos ouverts ; leurs candidatures y paraissent parmi les demandes de duo, comme candidatures (« Bruno ★★★ postule pour chanter « … » avec Alice », les étoiles lues « connaît : beaucoup »).

Les statistiques comptent les duos ouverts, les candidatures, les duos formés (dont ceux choisis d'office), les appels rouverts et les titres partis sans partenaire. Un appel, ses candidatures et un duo né d'un appel survivent à un redémarrage de l'application.

### Quitter un duo, ou en noter un après coup

**Se retirer d'un duo.** L'invitée d'un duo accepté peut changer d'avis : « Je ne chante plus ce duo » (sur sa fiche), avec confirmation. Avant l'envoi à KaraFun, le titre redevient le solo de son auteur, sans rien changer aux tours. Un « Pas prêt » en cours sur ce titre n'attend plus l'invitée, de même quand l'auteur annule le duo (« Annuler duo », « Chanter seul ») ou que tu la marques partie : son propre titre garde sa place, et son téléphone ne peut plus lever ni prolonger le report de l'auteur.

**Déjà chargé dans KaraFun**, le titre garde sa place et devient le solo de son auteur ; l'invitée récupère le passage que le duo lui avait compté, et ce que ce passage faisait attendre parce qu'elle y chantait reprend sa place (un titre retiré de KaraFun, le sien compris, un « Pas prêt » arrivé au bout), comme si elle l'avait quitté avant l'envoi. KaraFun n'a pas de commande pour renommer un titre : **son écran affiche encore les deux noms**, annonce simplement l'auteur seul (le journal du bar le rappelle).

L'auteur d'un duo déjà chargé peut aussi « Chanter seul ». Plus possible une fois le titre sur scène ou en train de sortir de KaraFun. Au bar, « Marquer parti » sur l'invitée d'un duo déjà chargé garde de même le titre de son auteur, au lieu de le retirer de KaraFun.

**Duo improvisé.** Si deux personnes chantent spontanément ensemble sur scène, le bar peut sélectionner le second chanteur sur l'écran « Scène » puis toucher « Noter le duo ». La liste commence par « Choisir… » et garde le choix fait pendant les rafraîchissements ; la confirmation nomme le partenaire. Les personnes de la même table sont proposées d’abord, puis les « Autres personnes » (les autres tables et les solistes, sous leur seul prénom ; pour un soliste sur scène, toutes les personnes sont dans ce groupe).

**Duo noté par erreur** : « Annuler ce duo » ou « Changer de partenaire », sur Scène pendant la chanson, puis dans « Derniers passages » tant que le partenaire n'a pas rechanté (ensuite : « Trop tard : … a déjà rechanté »). Le partenaire retiré retrouve exactement son tour ; son titre retiré de KaraFun y reste s'il y est encore, sinon il revient en tête de sa liste (sans priorité automatique). Les derniers passages montrent le partenaire noté.

Cette correction tient compte de sa présence au micro sans supprimer sa chanson personnelle prévue plus tard. Si cette personne était le prochain passage annoncé, l'annonce est libérée et la file choisit un autre suivant.

**Si son propre titre était déjà chargé dans KaraFun, il en est retiré automatiquement et reprend sa place dans la file** (un duo d’une autre personne où elle est invitée garde sa place ; si KaraFun refuse les retraits, son titre y reste et le message le dit) : elle ne rechante pas juste après le duo et repasse plus tard, avec l'espacement habituel (trois autres chansons si possible). Le duo compte comme son passage du tour : quand son titre revient dans la file, elle ne repasse pas en tête. Si KaraFun retire ensuite le titre du duo sans qu'il ait été chanté, le duo noté est annulé avec lui.

### Duos uniquement

Dans « Plus » → « Règles de la soirée », « Duos uniquement » (coupé par défaut) réserve la soirée aux duos quand il y a beaucoup de monde : plus de personnes passent par heure. Les clients ne peuvent plus ajouter de solo ; la fiche d'un titre ne propose que « Chanter en duo », qui reste son bouton principal, et « Qui veut chanter en duo avec moi ? », sous « Plus de choix » ; une info d'une ligne en haut des téléphones l'annonce (« Ce soir, le bar ne prend que des duos. »).

Un duo accepté ne redevient pas un solo, ni par son auteur (« Annuler duo » disparaît : il garde son duo, change de partenaire ou retire le titre), ni par une invitée de la même table. Une invitation encore en attente peut être annulée.

Un duo ouvert sans partenaire ne part pas : il garde sa place hors de la file affichée (« Demandes de duo en attente » précise « Duos uniquement : le titre attend un volontaire hors de la file ») et repasse dans la file dès que quelqu'un le rejoint ; son auteur ne peut pas fermer la demande, seulement retirer le titre (le téléphone le prévient avant de transformer un solo de sa liste en duo ouvert). Ses titres suivants attendent derrière lui, duos acceptés compris, et ne sont pas non plus dans la file : la même ligne les liste, et « Retirer » enlève le duo ouvert ou l'un d'eux (ses autres titres et sa place restent) ; retirer le duo ouvert remet le titre suivant dans la file, où « Priorité » et les déplacements s'appliquent.

Une « Priorité » donnée à ce titre attend, et le journal du bar le dit (« Priorité de Léa en attente ») : il n'est plus annoncé comme prochain, mais la priorité reste dans les changements manuels, annulable, et le duo repasse en tête dès que quelqu'un le rejoint (après le prochain déjà annoncé). De même, la place donnée par le bar à ce titre reste la sienne, même si le bar fait d'autres gestes entre-temps. Les titres déjà choisis restent.

Une invitation refusée, ou un duo quitté avant l'envoi par une personne d'une autre table (ou marquée partie), ne laisse pas l'auteur seul sur son titre : le duo s'ouvre à toute la salle, sauf à qui a refusé ou s'est retiré, l'auteur est prévenu (« … : le duo est ouvert à toute la salle ») et choisit parmi les candidats ; son titre attend hors de la file.

Restent en solo : une invitation encore sans réponse quand le titre part (elle expire ; refusée ou laissée pendant l'envoi, elle ne rouvre rien), une invitation que l'auteur annule, un titre qui n'a pas été pris dans le catalogue KaraFun (il ne peut pas être annoncé à toute la salle) et un duo déjà chargé dans KaraFun si l'un des deux manque (« Chanter seul », « Je ne chante plus ce duo »).

Le bar garde tous ses gestes. Tant que l'option est active, l'écran « Scène » affiche « Duos uniquement » (toucher pour la régler). « Nouvelle soirée » la remet à « non ».

## Battle KaraFun

### Le vote de la salle

Pour une battle, un client explique à sa table que **toute la salle chante, chaque téléphone servant de micro**, puis propose jusqu'à trois titres du catalogue (la page du téléphone montre trois créneaux numérotés ; un seul titre suffit pour ouvrir le vote).

Chaque personne inscrite dispose d'une voix, même sans chanson et même si son téléphone gère plusieurs personnes : elle choisit un des titres ou « Pas de Battle ». Une personne qui arrive pendant le vote, ou qui donne son prénom pendant le vote, vote aussi : la question apparaît sur son téléphone sans recharger la page. Une personne qui n'a pas encore donné son prénom ne vote pas. Il faut donc inscrire aussi les non-chanteurs qui veulent voter ; le seuil porte sur les personnes inscrites, pas sur un décompte automatique de toute la salle.

Le vote dure **quinze minutes par défaut** (réglable de 1 à 120 minutes) avec un compte à rebours visible, et **se décide avec les personnes qui ont voté** : il faut au moins **5 votants** (réglable dans « Votants minimum », « Plus » → « Battle KaraFun » → « Avant de montrer le QR KaraFun : vérifications, réglages et notifications ») et plus de voix pour la Battle, tous titres confondus, que pour « Pas de Battle ». Tant que la salle compte moins d'inscrits que ce minimum, les téléphones ne proposent pas de Battle ; le bar peut toujours en lancer une lui-même.

Les résultats s'affichent en direct sur chaque téléphone et au bar : chacun voit quel titre mène, ce qui évite d'éparpiller les voix et les égalités. Le titre qui reçoit le plus de voix est retenu (en cas d'égalité, le premier proposé). Le vote se termine plus tôt si tout le monde a voté, et le bar peut le clore à tout moment (« Clore le vote maintenant »).

Quand le vote aboutit, le bar reçoit la demande et le titre retenu dans « Battle KaraFun ». Une pause de **trente minutes par défaut** (réglable au bar, « Délai après une Battle ») empêche ensuite une nouvelle proposition ; elle part **de la fin de la Battle**. Quand la Battle **n'a pas eu lieu** (vote refusé, pas assez de votants, ou Battle écartée par le bar avec « Ne pas lancer cette fois »), la pause est bien plus courte : **cinq minutes par défaut** (réglage « Après un refus »), comptées depuis la clôture du vote ou la décision du bar.

Pour écourter une pause en cours, le bouton **« Autoriser une nouvelle Battle maintenant »**, affiché sous le temps restant dans le panneau « Battle KaraFun », la lève aussitôt : les téléphones peuvent reproposer une Battle tout de suite. Il n'apparaît qu'une fois la Battle terminée et le prochain titre relancé.

Chaque créneau vide de la proposition ouvre le catalogue, sans clavier pour laisser voir les pochettes : le client parcourt les sélections, le top ou les nouveautés, ou touche le champ de recherche pour taper un titre ; le titre touché remplit le créneau et le ramène à sa proposition. Depuis la fiche d'un titre du catalogue, « Proposer en Battle » l'ajoute aussi.

Pendant le vote, chaque personne inscrite qui n'a pas voté reçoit la question en grand sur le téléphone qui la gère (voir « Demandes impossibles à rater »). Une Battle décidée, lancée par le bar ou écartée s'annonce en haut de chaque téléphone ; le résultat reste ensuite dans la rubrique Battle du client.

Si la page d'un client était ouverte pendant un redémarrage de la file, il doit rechercher à nouveau ses titres avant de proposer une Battle : la liste de titres du catalogue vérifiés par le serveur est renouvelée au démarrage.

### Avant de montrer le QR KaraFun à la salle

Dans KaraFun, avec un abonnement **Pro**, clique sur « Télécommande » et vérifie deux onglets ([Les réglages de KaraFun](#les-réglages-de-karafun)) :

- « Permissions » : seule « Voir la file d'attente » est cochée. Les invités ne doivent pouvoir ni ajouter de titre, ni modifier la file, ni commander la lecture ;
- « Participants » : le compte de la file, indiqué dans le panneau Battle du bar (`FileKaraoke-…`), est coché. Vérifie qu'il peut toujours gérer les titres.

Ce nom est **fixe** : il est conservé dans `data\karafun-login.json` et réutilisé à chaque reconnexion et redémarrage. Ce fichier garde aussi ce qui fait reconnaître la file par KaraFun, comme un téléphone qui revient : après un redémarrage ou une mise à jour, il lui rend son nom aussitôt et la soirée continue.

Si KaraFun refuse quand même ce nom, il refuse aussi toutes les commandes de la file. Elle garde alors ses titres, redemande le même nom pendant environ **deux minutes**, puis en prend un autre, l'annonce dans une alerte et reprend ses envois seule ; si l'envoi de titres échoue ensuite, redonne les droits d'administrateur à ce nouveau nom. En attendant, lance et passe les titres dans KaraFun. Cela peut arriver une dernière fois à la mise à jour qui apporte ce changement, si KaraFun reste ouvert : fais-la hors soirée. Comme toutes les alertes du bar, celle du nouveau nom se ferme avec **×** ; elle revient si le problème se reproduit.

Une alerte apparaît aussi si les droits d'ajout, de lecture ou de Battle disparaissent après une reconnexion ; l'envoi automatique coupé pour cette raison reprend seul quand les droits reviennent.

Deux alertes **rouges**, en tête de la page du bar, signalent des invités qui ont encore des droits.

- La première vient de KaraFun lui-même, tant que le compte de la file n'est pas administrateur : « Les invités de la télécommande KaraFun peuvent encore ajouter des titres… », avec l'heure du relevé.
- La seconde vient d'un titre arrivé dans KaraFun **sans passer par la file** (ni Battle, ni relance ⏮) : si ce n'est pas le bar qui l'a ajouté, un invité peut encore ajouter des titres.

Dans les deux cas, ne laisse coché que « Voir la file d'attente » dans « Permissions ». Ces alertes ne remplacent pas l'essai : quand le compte de la file est administrateur et que personne n'ajoute de titre, KaraFun ne montre pas les droits des invités.

Teste réellement ces droits depuis un téléphone invité en scannant le QR KaraFun. L'[aide officielle de KaraFun pour Windows](https://www.karafun.fr/help/windows_404.html) précise que les invités peuvent normalement ajouter des chansons et que la gestion des autorisations est réservée à Pro. Un essai à la maison avec **Premium** ne valide donc pas cette protection. Si les droits ne peuvent pas être réglés et vérifiés, n'affiche pas le QR KaraFun et choisis « Ne pas lancer cette fois ».

### Lancer la Battle

Après ce contrôle, laisse l’**envoi automatique** actif. Si KaraFun accorde à cette télécommande le droit d'ajouter une Battle, le titre choisi par la salle est ajouté comme prochaine chanson libre en **mode Battle** ; un passage déjà annoncé à une personne reste devant.

Le bar attend que la page confirme « Battle prête dans KaraFun », vérifie le QR et les permissions, laisse les téléphones rejoindre, puis lance la Battle avec **« ▶ Lancer la Battle »** sur l'écran « Scène » de la page du bar (ou dans KaraFun).

Dès que la Battle est en tête de la file de KaraFun, une fois le titre d'avant terminé (KaraFun montre alors son QR), ou sur scène, les téléphones affichent sous « Sur scène » un bouton **« Rejoindre la Battle »** : il ouvre la télécommande KaraFun (www.karafun.fr suivi du code de la télécommande saisi au bar) dans un nouvel onglet, avec la consigne « À la fin de la Battle, appuie sur ← Retour pour revenir ici. ».

Seuls les téléphones qui gèrent une personne inscrite avec son prénom, pas marquée partie, reçoivent ce bouton : une page ouverte avec le seul QR de la table (le même d'une soirée à l'autre), sans personne inscrite, ne voit jamais le code. C'est le lien de la télécommande : les droits des invités se vérifient comme pour le QR KaraFun, **avant** la fin du titre d'avant, quand les téléphones reçoivent le bouton (l'étape « Battle prête dans KaraFun » du bar le rappelle). Une coupure de KaraFun pendant la Battle ne retire pas le bouton.

Le bouton disparaît à la fin de la Battle ; un téléphone resté en arrière-plan reçoit alors la notification « Battle terminée », qui ramène sur la page (s'il a activé les notifications, voir « Notifications du téléphone » ci-dessous ; sinon, le retour se fait par « ← Retour »), et affiche « Te revoilà ! » au retour. L'arrivée du bouton « Rejoindre la Battle » est notifiée de la même façon : « Karaoké : la Battle commence ». Il n'apparaît jamais avant que la Battle soit dans KaraFun, ni pendant le titre d'avant, ni en démo.

Après les résultats, la file reste en pause : félicite les gagnants, puis touche « ▶ Lancer le prochain titre » au bar (un titre lancé directement dans KaraFun reprend aussi la file). Une Battle créée directement dans KaraFun est également reconnue : elle se lance aussi depuis la page du bar et déclenche la même pause.

### Battle sans vote

Dans le panneau « Battle KaraFun », « Lancer une Battle sans vote » permet au bar de chercher un titre et de le programmer directement : il est ajouté en mode Battle après le prochain passage annoncé, comme après un vote réussi. Le délai entre Battles ne s'applique pas à cette décision du bar, mais il redémarre à la fin de cette Battle. Un vote en cours est alors remplacé.

Lors de l'essai local du 28 septembre 2026, KaraFun a explicitement refusé la commande d'ajout Battle de la télécommande et annonçait que le type Battle n'était pas autorisé. L'application signale désormais immédiatement ce refus, sans prétendre que l'ajout a réussi. Dans cette situation, le bar doit organiser la Battle manuellement dans KaraFun ou fermer la demande ; les droits du compte et l'abonnement Pro restent à vérifier sur place.

Seuls certains titres sont [compatibles avec le mode Battle](https://www.karafun.fr/help/windows_582.html), et le mode Battle d'un **duo** se fait sur une de ses voix : KaraFun le code autrement que pour un titre à une voix. Le 10 octobre, « Sarà perché ti amo » (un duo) est ainsi arrivé deux fois en **chanson normale** : l'application demandait le mode des titres à une voix, que KaraFun ignore sur ce titre sans rien dire.

Depuis le 25 décembre 2026, l'application demande le mode que le catalogue de KaraFun donne au titre choisi : un titre à une voix, un duo ou un titre dont les voix portent un nom (« Les démons de minuit ») part directement en Battle, sur sa première voix, même s'il n'est jamais passé par la file.

Si KaraFun ajoute malgré tout le titre choisi en chanson normale pendant l'attente de sa confirmation, et qu'il reste ainsi plus d'une seconde et demie, l'application le **passe elle-même en mode Battle** sur la première voix du duo (droit « Gérer la file d'attente »), comme tu l'as fait à la main ce soir-là, et la Battle est confirmée dès que KaraFun l'accepte ; le panneau Battle le dit pendant ce temps (« … sur la voix « Angela Brambati » »).

Rien n'est jamais retiré de KaraFun d'office. Si KaraFun refuse ou ne suit pas dans les 15 secondes, ou pour un titre à une voix qu'il refuse en Battle, la demande attend le bar avec la consigne : passe le titre en mode Battle dans KaraFun (la page reconnaît alors la Battle et la suite reprend comme d'habitude), ou retire-le et touche « Ne pas lancer cette fois » sur l'écran « Scène », puis lance au besoin une Battle sans vote sur un autre titre depuis « Plus » (elle est refusée tant que la demande reste ouverte).

Si la copie normale a déjà été lancée, laisse-la finir ou passe au titre suivant, puis touche « Ne pas lancer cette fois ». Une copie vue après les 15 secondes d'attente (coupure de KaraFun, redémarrage) n'est pas modifiée : la page demande de vérifier la file. Une Battle créée ou passée en mode Battle directement dans KaraFun, duo compris, est toujours reconnue.

La raison de chaque échec figure dans les notes du bar et dans le journal de la soirée. KaraFun peut démarrer un titre selon ses propres réglages : vérifie avant le service « Démarrer en pause » et l'action du double-clic ([Les réglages de KaraFun](#les-réglages-de-karafun)).

## La page des chanteurs

Les onglets « Ma table », « La file » et « Catalogue » sont en bas de l'écran, à portée de pouce.

Chaque titre porte sa vignette : l'image du catalogue KaraFun quand il y en a une, sinon une pastille colorée avec l'initiale. Sa durée s'affiche après l'artiste (« 3:57 ») dans le catalogue, la recherche, la fiche du titre et la liste des titres de chacun ; rien ne s'affiche quand la durée n'est pas connue.

Chaque titre, titres déjà prêts dans la file compris, n'a qu'un bouton « ⋯ » : il déplie ses actions en toutes lettres, sous le titre (« ♪ Paroles », « Réglages », « Changer l'ordre », « Chercher un duo » ou « Fermer la demande », « Annuler duo », « Retirer » en dernier) ; un seul « ⋯ » est déplié à la fois, et un titre qui n'a qu'une action la garde à sa place. ✎ (renommer) reste.

Sous le prénom, la position est en gras (« 3e dans la file · vers 23:40 », « Sur scène »). Les lecteurs d'écran lisent l'intitulé complet de chaque bouton, avec le titre.

La fiche d'un titre du catalogue montre « Ajouter à sa liste », puis « Chanter en duo » et « Voir les paroles » ; « Remplacer sa prochaine chanson », « Qui veut chanter en duo avec moi ? » et « Proposer en Battle » sont sous « Plus de choix ». Sur un téléphone qui ne gère qu'une personne, la page dit « ma » : « Ma liste » sur sa fiche, « Ajouter à ma liste », « Remplacer ma prochaine chanson ».

« ＋ Chanson », « ＋ Duo » (ou « Chanter en duo ») et « Choisir une chanson » rouvrent le catalogue là où on l'a quitté (résultats de la dernière recherche, titres d'une sélection, Nouveautés), avec le champ de recherche vidé : la recherche suivante se tape tout de suite, sans toucher ×. Les boutons « Playlists », « Styles »… sous le champ ramènent aux sélections. L'onglet « Catalogue » retrouve, lui, l'écran quitté avec le texte tapé. Seules les images reçues du catalogue KaraFun sont affichées, jamais une adresse envoyée par un téléphone.

**Demandes impossibles à rater.** Sur le téléphone d'un chanteur, ce qui attend une réponse s'affiche **en grand, par-dessus la page**, avec un son et une vibration : « Je suis là » (avec « Pas prêt » quand c'est possible), invitation de duo, demande de duo sur un de ses titres, vote Battle.

Une seule demande à la fois, dans cet ordre (une demande de duo sur le titre dont la présence est demandée passe juste avant « Je suis là », car la confirmation peut faire partir le titre ; si elle expire, après « Plus tard » ou faute de réponse, l'auteur du titre en est prévenu), avec le prénom concerné en tête et un compteur « 1 / 3 » : un téléphone qui gère toute une table répond pour chacun tour à tour.

« Plus tard (1 min) » existe pour les duos et la Battle, jamais pour « Je suis là » ; pour les candidats d'un duo ouvert, « Plus tard » tient jusqu'à l'arrivée d'un nouveau candidat ou jusqu'à ce que le titre soit le prochain envoyé à KaraFun, page rechargée comprise ; en « Duos uniquement », où personne n'est choisi d'office, c'est « Plus tard (10 min) », et la fenêtre remise à plus tard revient dès que tu allumes ce mode ; une fenêtre déjà affichée ne sonne pas de nouveau quand tu l'allumes ou le coupes.

Après la réponse, le client retrouve exactement ce qu'il faisait (catalogue, fiche d'un titre). Le bouton Retour ne ferme pas une demande. Tant qu'une demande attend, le son revient toutes les 20 secondes si la page est affichée ; page cachée, le titre de l'onglet clignote « Réponse attendue », et la page continue de se mettre à jour.

Une pastille sur l'onglet « Ma table » compte les demandes qui attendent, celles remises à plus tard comprises. Le son et la vibration sont **actifs par défaut** ; « 🔔 Son et vibration » en haut de « Ma table » les coupe. Un iPhone ne vibre pas pour une page. Les deux exigent la page à l'écran : le reste du temps, ce sont les notifications qui préviennent.

**Notifications du téléphone.** Elles arrivent page fermée et téléphone verrouillé compris. La page les propose d'elle-même, une fois par soirée, à qui a quelque chose à chanter : « On te prévient quand c'est à toi ? ». « Activer les notifications », en haut de « Ma table », fait la même chose à tout moment. Une première notification, « Notifications activées », le confirme aussitôt, et le téléphone s'en souvient d'une soirée à l'autre.

| Téléphone | Ce que fait la personne |
|---|---|
| **Android**, avec Chrome | « Installer l'application », puis elle accepte et active les notifications. « Juste les notifications » suffit à qui ne veut rien installer. |
| **Android**, sans ce bouton (autre navigateur, application déjà là) | « Activer les notifications », rien à installer |
| **iPhone ou iPad** (iOS 17.2 ou plus récent), avec Safari, Chrome, Firefox ou Edge | trois gestes, que la page montre : Partager, « Sur l'écran d'accueil », puis ouvrir l'icône, qui propose les notifications. Apple n'accorde aux sites ni bouton d'installation, ni notification dans le navigateur. |
| **iPhone ou iPad**, avec Brave, Opera, ou une page ouverte dans Instagram, Snapchat… | « Continuer dans Safari » : ces applications ne savent pas poser l'icône. Sa place et ses chansons l'y suivent, sans nouvelle inscription, puis viennent les trois gestes. Brave demande d'abord la permission d'ouvrir Safari. |

**L'application au nom et au logo de ton bar** (« Karaoké » et un micro si tu n'en as pas réglé). C'est la page elle-même, avec son icône sur le téléphone : gratuite, sans compte, et elle se supprime comme les autres. Elle ouvre directement la place de la personne, sans rescanner. Si tu la changes de table en cours de soirée, l'application le dit et montre « Ouvrir ma place ».

- **Un autre soir** : elle ouvre l'application, touche « Scanner un QR », vise le QR de sa table et s'inscrit. Tous les QR du bar conviennent : table, personne seule, événement privé, reprise. Scanner avec l'appareil photo marche aussi : l'application retrouve ensuite la place. Le même bouton est en bas de « Ma table ».
- **Dans un autre bar** qui utilise ce programme : le même bouton montre l'adresse de cet autre bar et l'ouvre dans le navigateur, où il propose sa propre application. Un bar, une icône.
- **Caméra refusée** : la page propose de prendre le QR en photo. L'image de la caméra et les photos ne quittent pas le téléphone.

Notifications et installation exigent l'**adresse HTTPS** publique (serveur, ou PC avec un tunnel). Une page ouverte en `http://` par le Wi-Fi du PC du bar n'y a pas droit, quel que soit le navigateur : elle ne propose ni l'une ni l'autre.

- **Ce qui est notifié** : « Je suis là », le passage juste après la chanson en cours, les demandes de duo et les candidatures, le vote Battle, « Rejoindre la Battle » et la fin de la Battle, les messages de duo (refusé, accepté, annulé, sans réponse…), un titre retiré de la liste.
- **Une seule fois.** Tant que la page est à l'écran, elle prévient elle-même et rien ne s'y ajoute. Une demande vue puis laissée sans réponse est rappelée une fois, une minute plus tard. « Plus tard » vaut aussi pour la notification.
- **Pas après la soirée.** Les appels à toute la salle (duos ouverts, Battle) s'arrêtent une heure après la dernière ouverture de la page : quelqu'un rentré chez lui n'est plus dérangé. La fin de la soirée arrête tout.

Les autres messages (déplacement à une autre table, heure de fermeture) restent dans la barre en haut de l'écran, pour que les notifications restent rares.

**Infos en haut de l'écran.** Une barre de couleur sous l'en-tête, au-dessus des fenêtres, annonce : Battle lancée ou décidée, Battle écartée, « passe juste après la chanson en cours », ou « chante la prochaine chanson » si rien ne joue (avec « Pas prêt » si possible ; plus d'avis une fois sur scène), heure de fermeture, et les messages du serveur : duo refusé (avec sa raison et le petit mot, voir « Refus de duo motivé »), duo accepté, annulé, quitté, ajouté par quelqu'un de la table, demande acceptée, refusée ou expirée, titre retiré faute de présence ou à la fermeture.

Deux infos au plus, une seule dans une fenêtre de moins de 600 px de haut (petit téléphone, téléphone tenu en largeur), puis « +N », qui les déplie toutes ; dépliées, elles défilent dans une hauteur bornée et « Replier les messages » les referme ; × les ferme, et elles ne reviennent pas au rechargement de la page. Les messages sont gardés une demi-heure et ne s'affichent que sur le téléphone qui gère la personne.

**Paroles.** « Voir les paroles » (fiche d'un titre) et « ♪ Paroles » (dans le « ⋯ » d'un titre des listes des chanteurs) affichent les paroles publiées sur la page du titre chez KaraFun, avec un lien vers cette page. L'ordinateur qui fait tourner la file doit avoir accès à Internet ; si KaraFun ne publie pas de paroles pour ce titre, la page le dit et propose la recherche KaraFun. Pour ne pas surcharger le site de KaraFun, l'application lit au plus deux pages à la fois et limite chaque table à 20 demandes de paroles par minute.

**Bouton Retour des téléphones.** Sur Android, le bouton Retour revient à l'écran précédent (fenêtre ouverte, liste d'une sélection, onglet) au lieu de quitter la page. Sur l'écran de départ, un premier appui affiche « Appuie encore sur Retour pour quitter le karaoké ». Les recherches de titres (catalogue, Battle, page du bar) ont un bouton **×** pour les vider d'un geste.

## La page du bar

Sur un téléphone, la page du bar a **cinq écrans** en bas, à portée de pouce :

- **Scène** : qui chante, son repère, Lecture / Passer / Relancer, l'interrupteur « Lecture automatique » juste dessous, duo improvisé, Battle à décider, demandes de duo en attente, puis « Ensuite » ;
- **File** : son badge donne le nombre de titres ; « ⋯ » sur une ligne pour Priorité, Réglages ou Retirer, « Sélectionner » pour en retirer plusieurs ;
- **Accueil** : « Personne seule : QR individuel », « Nouvelle table » et les tuiles des tables, liste « Solistes », puis, repliés, « Événement privé », en tête et déplié une fois activé, et « Donner un chanteur à un autre téléphone » ; son badge compte les invitations individuelles en attente ;
- **Repères** : les personnes par table, avec leur repère et « Parti » ;
- **Plus** : Battle, Fermeture du bar, KaraFun avec l'envoi automatique, Spotify, Règles de la soirée, Accès et QR, Nom et logo du bar, Statistiques et journal, Mise à jour sur un serveur, puis Fin de soirée ; un point orange signale une Battle demandée ou un problème KaraFun ou Spotify.

L'écran ouvert est gardé dans l'adresse ; le bouton Retour d'Android ferme d'abord une fenêtre ou un menu « ⋯ » ouvert (Échap aussi), puis revient à l'écran précédent, et le rafraîchissement ne change jamais d'écran.

Le nom « Comptoir » est réservé au groupe « En solo » : une nouvelle table doit en prendre un autre.

Sur un grand écran (PC), toutes les cartes restent visibles : deux par rangée au-delà de 1100 px de large, l'une sous l'autre de 900 à 1100 px.

Le haut de la page reste visible sur chaque écran : l'état de KaraFun (le toucher ouvre ses réglages) et les alertes urgentes (« Je suis là » attendu, Battle demandée, KaraFun déconnecté avec un bouton « Reconnecter », réglage de KaraFun à corriger, envoi à vérifier). Dessous, au début de la soirée, le rappel des réglages à vérifier à l'œil.

**Accueil.** Toucher une table affiche son QR en grand dans la page, avec son nom et une phrase pour les clients : le montrer à ceux qui arrivent ou qui l'ont perdu. Chaque téléphone montre aussi ce QR juste après sa première inscription (« Fais scanner ta table »), puis garde le lien « Faire scanner ma table », replié en une ligne : les clients se le passent eux-mêmes.

« Détails » ouvre le nom affiché, le nombre de places, le bonus, la liste des personnes de la table avec « Déplacer vers… », et « Table partie ».

Pour donner un chanteur à un autre téléphone (changement de téléphone, ami de la table), cherche son prénom puis fais scanner le QR par le nouveau téléphone : **l'ancien téléphone perd seulement ce chanteur** et garde les autres.

**Tout s'enregistre seul.** Chaque réglage (règles, Battle, Spotify, nom et places d'une table, repères) s'enregistre sans bouton : après une courte pause de frappe, en quittant le champ ou sur Entrée ; une case à cocher tout de suite. Deux exceptions : l'heure de fermeture attend « Valider l’heure », le nom et le logo du bar attendent « Enregistrer ». À côté du champ s'affiche « Enregistrement… », puis « Enregistré ✓ », ou « Non enregistré : raison · Réessayer ».

Une valeur hors limites n'est jamais envoyée : la plage autorisée s'affiche (par exemple « Durée du vote (1 à 120 min) »). Le rafraîchissement de la page n'efface jamais une valeur en cours de saisie ou pas encore enregistrée.

Le Client ID Spotify s'enregistre en quittant le champ ; le changer alors que Spotify est connecté demande confirmation, car il faut se reconnecter. « Connecter » (code KaraFun), « Ajouter la table » et « Utiliser » (adresse des QR) restent des boutons.

## Son et musique

### Réglages de titre

**Ce qui se règle.** La **tonalité** (en demi-tons, de −6 à +6 sur le KaraFun du bar ; 0 = originale), le **tempo** (par pas de 5 %, de −50 % à +50 %), la **voix guide** (la voix du chanteur original) et les **chœurs** : Coupé, 25, 50, 75 ou 100. **Chaque voix guide a son propre réglage**, sans réglage commun : un titre à une voix montre « Voix guide », un titre à plusieurs voix « Voix 1 », « Voix 2 » (et « Voix 3 »… si KaraFun en annonce plus), en solo comme en duo.

Avant l'envoi à KaraFun, les pistes du titre ne sont pas encore connues : la fiche montre « Voix 1 » et « Voix 2 » (« si le titre en a deux »), la seconde n'étant appliquée que si le titre a bien deux voix. Un titre réglé porte un petit badge, par exemple « ♯ +2 · tempo −10 % » ou « voix 1 50 · voix 2 25 ».

**Qui peut quoi.**

- **Les chanteurs**, depuis le téléphone qui les gère : bouton « Réglages » (icône à curseurs) sur chacun de leurs titres à venir, tant que le titre n'a pas commencé. Pour un duo, **seul l'auteur du titre** règle ; le partenaire voit le badge sans pouvoir le changer. Chaque changement s'enregistre seul (« Enregistré ✓ ») et le rafraîchissement de la page ne l'efface pas. Avant l'envoi à KaraFun, les chœurs portent la mention « si le titre en a » ; une fois le titre chargé, seules les pistes qu'il possède sont proposées.

- **Le bar** : « File » → « ⋯ » → « Réglages » sur tout titre à venir, même déjà chargé dans KaraFun (même fiche, enregistrée toute seule). Sur « Scène », « Réglages en direct » règle le **titre en cours** : chaque appui part tout de suite, les valeurs affichées sont celles de KaraFun. « Appliqué par KaraFun ✓ » confirme ; sans retour de KaraFun en 8 secondes, la page reprend sa valeur et affiche « KaraFun n'a pas confirmé ce réglage ».

  Les boutons sont désactivés, avec la raison, si KaraFun refuse le droit « Personnaliser la chanson en cours », refuse un réglage (réponse d'erreur), ou si la télécommande est une ancienne version qui ne connaît pas ces réglages (les téléphones n'affichent alors pas le bouton). Un réglage resté sans réponse 8 secondes affiche seulement un avis : les boutons restent actifs pour réessayer.

**Interrupteur.** « Plus » → « Règles de la soirée » → « Durée et réglages des titres », puis « Les chanteurs peuvent régler leurs titres (tonalité, tempo, guide, chœurs) ». Il est activé par défaut et s'enregistre seul ; la nouvelle soirée automatique du matin le réactive, comme toutes les options. Coupé, le bouton disparaît des téléphones en quelques secondes et leurs demandes sont refusées ; les réglages déjà faits restent appliqués, et le bar garde ses propres réglages. La ligne sous l'interrupteur dit ce que KaraFun a accepté, refusé ou laissé sans réponse depuis la dernière connexion (une reconnexion repart de zéro), et les droits qui lui manquent.

**Comment c'est appliqué.** Les réglages partent avec le titre lors de son ajout à KaraFun. Pour un titre déjà chargé, ils remplacent ceux du titre dans KaraFun (droit « Gérer la file d'attente »), avec le même nom affiché et le même mode Battle. Si KaraFun les a ignorés, ils sont envoyés une seule fois quand KaraFun a chargé le titre (prêt à lancer) ou au début de la lecture (droit « Personnaliser la chanson en cours ») ; jamais sur l'annonce du titre, avant son chargement. Chaque voix guide reçoit son propre réglage : en duo, la seconde voix ne suit plus la première (une sauvegarde d'une ancienne version reprend la seconde voix d'un duo au même réglage que la première, comme avant). La relance ⏮ garde les réglages du titre.

**Chaque titre repart de zéro.** Un réglage ne suit jamais le titre suivant : quand KaraFun charge un titre, la file vérifie une fois que la tonalité et le tempo sont à 0 et chaque voix guide du titre coupée, sauf ce que ce titre règle lui-même ; les chœurs reviennent à la valeur habituelle du KaraFun seulement si le titre précédent les avait changés. Seul ce qui diffère est envoyé : un KaraFun qui remet déjà tout à zéro ne reçoit rien de plus.

Un titre ajouté directement dans KaraFun garde ses propres réglages de KaraFun. Un titre déjà en pleine chanson quand l'application redémarre ou que KaraFun se reconnecte n'est jamais remis à zéro : seuls ses propres réglages sont rattrapés. Une coupure pendant qu'un titre attend « Lecture » (déjà chargé) ne le remet pas à zéro une deuxième fois : ce que tu as réglé dans KaraFun entre-temps est gardé.

La valeur habituelle des chœurs, relevée sur le KaraFun du bar, est gardée dans la sauvegarde de la soirée et reprise au redémarrage ; si KaraFun remet ensuite un titre à une autre valeur au chargement (valeur changée dans KaraFun), c'est celle-ci qui est gardée. Relevée après un démarrage de l'application (même entre deux titres), une coupure de KaraFun ou un nouveau code, elle sert pour la soirée mais reste provisoire jusqu'à ce que KaraFun la confirme (un titre remis à une autre valeur au chargement) : gardée comme provisoire dans la sauvegarde, reprise au redémarrage, elle n'est jamais remplacée par un réglage en direct que KaraFun garderait d'un titre au suivant, seulement par une telle remise.

« Nouvelle soirée » oublie une valeur provisoire, pas une valeur confirmée par KaraFun. Après « Nouvelle soirée » ou un nouveau code, la valeur est relevée de nouveau au titre suivant si les chœurs n'ont pas changé depuis le démarrage de l'application ; s'ils ont changé (par la file, par les réglages d'un titre ou dans KaraFun, même pendant une coupure), les chœurs que KaraFun garde d'un titre ne sont jamais relevés : seule une remise par KaraFun au chargement, ou un redémarrage de l'application, redonne la valeur.

Sans le droit « Personnaliser la chanson en cours », le journal le signale (« Le réglage du titre précédent est peut-être resté sur … ») : règle le titre dans KaraFun. Un appui sur « Réglages en direct » au moment où le titre change est refusé (« Le titre a changé : réglage non envoyé. ») au lieu de régler le nouveau titre.

**Vérifié hors service, et pas encore au bar.** Les tests hors ligne vérifient les commandes envoyées, les bornes, les droits, les deux pages et les délais (le faux KaraFun de la démo, lui, répond à chaque commande) : une commande sans réponse ne coupe plus la connexion et ne bloque rien : seule une réponse d'erreur de KaraFun désactive la fonction, jusqu'à la connexion suivante. **Rien n'a été essayé sur le vrai KaraFun du bar** : ces commandes viennent de KaraFun Web. Avant une soirée, fais l'essai décrit dans « À vérifier au bar, hors service », sans clients.

### Relancer un titre depuis le début

Sur l'écran « Scène », « ⏮ Relancer depuis le début » recommence le titre en cours pour des chanteurs qui n'étaient pas prêts. Le passage n'est compté qu'une fois et l'historique de scène ne change pas.

La télécommande KaraFun n'a pas de commande vérifiée pour revenir au début d'un titre : l'application ajoute une copie du titre juste après lui, puis « Suivant ». Si KaraFun ne place pas cette copie juste après le titre en cours, ou si la relance n'aboutit pas (Suivant refusé, copie arrivée en retard), l'application retire la copie, laisse le titre en cours continuer et l'annonce dans le journal ; utilise alors le bouton de KaraFun. Si Suivant a bien eu lieu mais que la lecture ne démarre pas, la copie reste prête : lance la lecture dans KaraFun.

Tant qu'elle n'est pas lancée, « Vider toutes les chansons », « Parti », « Table partie » et « Supprimer toutes les tables » la retirent comme un titre à venir, même après un redémarrage de l'application, et elle se règle comme lui. Si l'invité d'un duo part (« Parti », « Table partie »), la copie reste au nom de son auteur seul ; KaraFun affiche encore les deux noms.

Pendant la relance elle-même (« ⏮ Relance en cours… »), ces gestes laissent la copie : c'est le titre en cours qui continue ; si la relance n'aboutit pas, la copie part ensuite avec la file pendant un vidage, ou si la personne qui a choisi le titre est partie : un duo est alors annulé, et son invité l'apprend, comme pour un titre à venir. Si KaraFun la lance quand même avant son retrait, elle continue : c'est la relance, sa durée comptée depuis son lancement.

Si l'application s'arrête net après que la copie s'est placée derrière le titre, elle est reprise au redémarrage comme une copie prête, et les gestes faits pendant la relance s'y appliquent alors (vidage, départs, remise à zéro). Arrêtée plus tôt, ou avant que KaraFun ait fait « Suivant », vérifie sa file : une copie peut y rester derrière le titre.

Après une relance ratée, le bouton revient au bout d'une minute (une copie tardive de KaraFun ne pourrait pas être distinguée d'une nouvelle). **À vérifier une première fois sur la vraie installation**, hors service.

### Spotify pendant les silences

Panneau « Spotify pendant les silences » : quand **la file est vide** (rien en lecture, rien de chargé dans KaraFun, aucun titre prêt à partir) depuis le délai réglé (3 secondes par défaut, de 0 à 300), l'application relance Spotify. Elle ne le relance **jamais entre deux chansons**, même pendant l'attente avant le lancement automatique, ni pendant l'attente d'un « Je suis là ».

Exception, la **Battle** : quand le titre d'avant est fini et que la Battle attend dans KaraFun que tu la lances, puis quand elle est finie et que le titre suivant attend « ▶ Lancer le prochain titre », Spotify reprend après le même délai, sans suspendre la lecture automatique (ces deux lancements restent à toi). « ▶ Lancer la Battle » et « ▶ Lancer le prochain titre » le coupent avant que KaraFun démarre ; une Battle lancée dans KaraFun le coupe dès qu'elle est détectée. L'heure de fermeture compte comme une file vide.

Quand Spotify reprend ainsi en fin de file, **la lecture automatique est suspendue** (l'interrupteur « Lecture automatique » de l'écran Scène se décoche, avec un avis) : le titre suivant attend que le bar touche « Lecture », le temps de redonner le micro ; elle se rétablit dès qu'un titre démarre, quel que soit le lancement (« Lecture », KaraFun, Battle).

Avant de lancer un titre (lecture automatique ou bouton « Lecture »), l'application coupe Spotify puis attend le silence réglé (« Couper Spotify … s avant de lancer un titre », 2 secondes par défaut, de 0 à 10) : la salle entend la transition au lieu d'un fondu.

Si un titre démarre directement dans KaraFun, Spotify est mis en pause dès qu'il est détecté, même s'il succède à un autre titre sans pause entre les deux (pendant l'alerte « Message de KaraFun illisible », seulement à la fin de l'alerte, voir plus bas).

Elle lit d'abord l'état réel de Spotify : elle ne relance pas une musique déjà en cours, et n'agit qu'une fois par silence (si tu coupes la musique toi-même, elle ne la relance pas avant le prochain titre). Les boutons « ▶ Spotify » et « ⏸ Spotify » du panneau comptent comme ce choix : l'automatisme ne les défait pas avant le prochain titre ou le prochain silence. Pendant l'attente de la Battle, un geste fait juste après la fin du titre d'avant vaut pour toute l'attente.

Spotify est piloté par Internet (Spotify Connect) : il peut jouer sur ce PC, sur celui de KaraFun ou sur une enceinte. Il faut un compte **Spotify Premium**.

**Le connecter, une seule fois.** « Plus », « Spotify pendant les silences », « Connecter Spotify » :

1. Ouvre [la page « Create app » de Spotify](https://developer.spotify.com/dashboard/create) et connecte-toi avec le compte Spotify Premium du bar. Écris un nom et une description, puis coche « Web API ».
2. Colle dans « Redirect URIs » l'adresse affichée par la page du bar (bouton « Copier »), puis « Add » et « Save ».
3. Copie le « Client ID » que Spotify affiche, colle-le dans la page du bar, puis « Se connecter à Spotify ».

Choisis ensuite l'appareil qui joue la musique (ouvre Spotify dessus, puis « Vérifier Spotify » pour le voir dans la liste). Avec le kit Windows, fais-le sur le PC qui fait tourner l'application : ailleurs, la page le demande. Sur un serveur, n'importe quel appareil convient, depuis la page du bar en `https://`. L'identifiant et le jeton restent dans `data\spotify.json` ; le jeton n'est jamais envoyé à la page.

**Avant de t'en servir**, sache que [le règlement de Spotify](https://developer.spotify.com/policy) réserve ses comptes à un usage personnel : il n'autorise ni la diffusion dans un lieu public comme un bar, ni les outils destinés aux entreprises. L'application le permet techniquement ; le choix et ses suites sont les tiens.

**Spotify connecté : la pastille.** L'application vérifie Spotify toutes les minutes (liste des appareils et lecteur), après la connexion, après un choix d'appareil et sur « Vérifier Spotify ». La pastille du panneau, la même sur l'écran Scène dès que Spotify est configuré (la toucher ouvre le panneau), dit où on en est en quelques mots :

- « Spotify · PC du bar » (vert) ;
- « Spotify : aucun appareil » (orange, « Spotify connecté, aucun appareil : ouvre Spotify sur PC du bar ») ;
- « Spotify injoignable » (rouge, « Spotify injoignable, nouvel essai à 23:42 » : réseau ou Spotify en panne, l'application réessaie seule, 30 secondes puis de plus en plus longtemps, jusqu'à 5 minutes) ;
- « Spotify refuse la demande » (rouge : Spotify a répondu mais refuse, par exemple compte sans Premium ; la phrase donne sa raison, sans promesse de nouvel essai) ;
- « Spotify non connecté » (rouge : Spotify a refusé le jeton, touche « Reconnecter Spotify » ; avec le kit Windows, sur le PC du bar).

Une vérification réussie efface l'ancienne erreur.

La phrase complète s'affiche sous le titre du panneau, avec le dernier état lu du lecteur : « En lecture à 21:04 : Get Lucky — Daft Punk sur PC du bar », ou « En pause à … ». Cet état ne s'affiche que quand Spotify est vérifié et prêt, pastille verte ; un jeton refusé ou un autre Client ID l'efface.

**L'appareil choisi est repris seul** : Spotify change parfois l'identifiant d'un appareil (Spotify relancé, PC redémarré) ; l'application reprend alors l'appareil du même nom, l'enregistre (journal : « Appareil Spotify retrouvé : PC du bar ») et la musique repart, sans resélection dans la liste. La liste garde toujours l'appareil choisi, même absent (« PC du bar (introuvable) »).

Si la relance de fin de file a échoué (trois essais) puis que Spotify revient, elle repart d'elle-même pendant le même silence, sauf si tu as coupé la musique toi-même ; au plus une fois toutes les 10 minutes pendant un même silence (le silence suivant repart de zéro), et jamais quand seule la commande de lecture échoue chez Spotify (panne de son côté) alors que la liste des appareils et le lecteur répondent : touche alors « ▶ Spotify ». Une panne de tout Spotify (lecteur compris) ou un Spotify resté sans appareil, elle, est reprise dès son retour.

La pause d'un titre qui démarre, si elle a échoué, est reprise de la même façon (au plus une fois toutes les 10 minutes), même quand seule la commande de pause échoue : Spotify ne joue pas toute la chanson par-dessus le chanteur.

## Le jour de la soirée et remise à zéro

Double-clique sur `KaraFun Plus.exe`, active la Télécommande de KaraFun et vérifie son code, le tunnel, la connexion du bar et une inscription en 4G/5G. Garde le PC, KaraFun, la file et le tunnel en marche.

Si le code KaraFun change, saisis le nouveau code dans « Plus » → « KaraFun » et clique sur « Changer le code » : les QR des tables restent les mêmes tant que leur domaine et leurs secrets ne changent pas. Sur un serveur Linux, suis plutôt la section 14 de DEPLOIEMENT-SERVEUR.md.

### Heure de fermeture

Dans « Plus » → « Fermeture du bar », choisis l'heure puis touche **« Valider l’heure »** : elle n'est annoncée qu'à ce moment (« Annoncée aux clients : 02:00 ✓ »). Tant qu'elle n'est pas validée, la page affiche « Heure pas encore validée » : faire tourner la roue de l'iPhone, refermer le sélecteur, quitter le champ ou appuyer sur Entrée n'annoncent rien, et le rafraîchissement de la page garde l'heure choisie. « Annuler » remet l'heure déjà annoncée (un sélecteur vidé puis refermé aussi).

Pendant l'envoi (« Enregistrement… », une fraction de seconde en temps normal), l'heure est déjà partie : « Annuler », les décalages et « Retirer » attendent la réponse.

Une fois l'heure fixée, l'écran Scène rappelle « Fermeture 02:00 » avec un bouton « +15 min ». Les téléphones affichent l'heure et le nombre de titres qui passeront encore ; les titres au-delà portent le repère « Après la fermeture » et, dans la file du bar, séparés par une ligne « Fermeture à … ».

Un titre compte s'il peut commencer au moins une demi-chanson avant l'heure (estimation sur la durée moyenne mesurée des titres, plus le temps mesuré entre deux titres, une dizaine de secondes, compté à chaque passage, et sur la durée du titre en cours donnée par le catalogue de KaraFun). Le temps entre deux titres se lit dans « Plus » → « KaraFun » → « Diagnostic KaraFun ».

Les clients peuvent **toujours ajouter des titres**, même quand la file est complète jusqu'à la fermeture ou que l'heure est passée : c'est la rotation qui décide qui passe encore avant l'heure (quelqu'un qui arrive et n'a pas encore chanté peut passer devant un second titre). Leur téléphone l'explique.

« +10 min », « +15 min », « +30 min » décalent l'heure pour une dernière chanson réclamée ; « Retirer » supprime l'annonce. « Nouvelle soirée » efface l'heure, et une heure oubliée cesse de compter six heures après. Réordonne ou retire les derniers titres dans la file comme d'habitude (« Priorité », glisser-déposer, « Retirer »).

**À l'heure de fermeture, la file s'arrête d'elle-même** : un titre qui ne passerait plus à moitié avant l'heure n'est ni envoyé à KaraFun ni lancé automatiquement (un titre en cours qui déborde repousse l'estimation). Un titre déjà chargé dans KaraFun qui commencerait trop tard en est retiré et revient dans la liste de son chanteur ; si KaraFun refuse le retrait, une alerte le signale et le titre n'est pas lancé automatiquement tant qu'il passerait après l'heure. Le titre en cours finit normalement.

Il n'y a plus de demande « Je suis là », ni de nouvelle proposition de Battle depuis les téléphones, ni de Battle envoyée. Spotify reprend quand la scène est libre, même si sa relance automatique est coupée (une pause faite au bar reste respectée) ; la lecture automatique, elle, reste active. Le journal le signale une fois.

« Lecture » lance quand même un titre si tu le décides, et un décalage de l'heure (« +10 min »…) relance la file d'elle-même : un titre retiré revient, un titre encore chargé n'est plus retiré. L'estimation est refaite en continu : un titre écarté revient aussi si une chanson finit plus tôt que prévu et qu'il tient de nouveau avant l'heure.

### Options par défaut

Chaque nouvelle soirée automatique repart des **options par défaut** : délais, cases cochées, ordre de passage, Battle, « Je suis là », durée et réglages des titres, « Un prénom par téléphone », « Nouvelle soirée automatique le matin » et automatismes Spotify. Ce sont les **réglages d'usine**, ceux de l'installation, tant que tu n'as rien enregistré.

Dans « Plus » → « Fin de soirée », le bloc des options par défaut dit lesquelles s'appliquent (« les tiennes », avec leur date et les réglages qui diffèrent de l'usine, ou « les réglages d'usine ») et quels réglages de ce soir en diffèrent. Ses boutons demandent une confirmation :

- **« Enregistrer comme options par défaut »** fait des réglages de ce soir les options par défaut des soirées suivantes ; grisé quand ils le sont déjà. L'envoi et la lecture automatiques, « Duos uniquement » et l'heure de fermeture n'en font jamais partie : ils repartent à chaque nouvelle soirée.
- **« Remettre les options par défaut »** y revient tout de suite, utile si quelqu'un a changé des réglages sans le dire (détails plus bas).
- **« Revenir aux réglages d'usine »**, sous les boutons, n'apparaît que si tu as enregistré tes propres options par défaut : il les efface et remet les réglages d'usine, ce soir et aux soirées suivantes. C'est le recours le jour où l'on a trop touché.

Tes options par défaut sont gardées dans `data/default-options.json`, avec seulement les réglages qui diffèrent de l'usine : un réglage d'usine changé par une mise à jour s'applique pour les autres. Si ce fichier est illisible, les réglages d'usine s'appliquent et le bloc le dit : enregistre de nouveau tes options par défaut, ou reviens aux réglages d'usine. Quiconque a la clé du bar peut changer les options par défaut de toutes les soirées.

Avec « Remettre les options par défaut », sont gardés : le nom et le logo du bar, le code et la connexion KaraFun, la connexion et l'appareil Spotify, l'adresse des QR, l'événement privé, les tables, les bonus et la file.

La confirmation dit lesquelles s'appliquent et nomme les réglages de ce soir qui y reviennent, puis ce qui change aussi tout de suite : envoi automatique à KaraFun rallumé, lecture automatique coupée, solos de nouveau permis, heure de fermeture retirée.

Quand la file est complète jusqu'à l'heure de fermeture, les titres prévus après elle (retenus une fois l'heure passée) partent alors vers KaraFun si l'envoi automatique est actif ou rallumé (la confirmation en donne le nombre) : vide la file d'abord si la soirée est finie.

Pour les statistiques, ce retrait fait en fin de soirée (après le début du dernier titre) n'en est pas un : l'heure de fermeture de la soirée reste ; si l'on chante encore ensuite, la soirée n'a plus d'heure de fermeture, comme dans la file.

L'envoi automatique ne se rallume pas si quelque chose l'interdit encore (sauvegarde impossible, envoi interrompu à vérifier dans KaraFun, KaraFun qui refuse l'ajout de titres) : la confirmation et le message en donnent la raison ; si les réglages Spotify ne peuvent pas être écrits, le reste est remis et le message l'indique.

La nouvelle soirée automatique du matin fait la même remise (plus bas).

### Clore la soirée à la main

À la fin de la soirée, « Supprimer toutes les tables » dans « Plus » → « Fin de soirée » prépare une **nouvelle soirée** : tables ordinaires, chanteurs, titres prévus et anciens QR sont effacés. Le groupe « En solo » repart aussitôt avec un nouvel accès ; il n'y a toujours pas de QR « En solo » à afficher ni à imprimer. Les QR individuels de la soirée ne servent plus. L'événement privé est coupé et son QR effacé : un QR d'événement imprimé ne sert plus.

Cette action ne peut pas être annulée, mais la soirée qui se termine est d'abord **close et archivée** avec ses statistiques (voir « Statistiques de la soirée ») ; l'historique de scène et le partage entre tables repartent de zéro.

Le titre déjà sur scène continue dans KaraFun. La file demande le retrait de ses autres titres déjà chargés et affiche une alerte jusqu'à ce que KaraFun confirme leur disparition. Vérifie la file **dans KaraFun** et retire manuellement tout titre restant, notamment ceux ajoutés directement dans KaraFun. S'il restait des titres envoyés, réactive l'envoi automatique après avoir vérifié les retraits.

Ce bouton garde tes réglages, sauf la lecture automatique (coupée), l'heure de fermeture (retirée) et « Duos uniquement » (coupé) : pour tout remettre, « Remettre les options par défaut » est juste à côté.

Pour un essai destructif, utilise la simulation locale plutôt que la session KaraFun réelle.

### Fin de soirée automatique, le matin

Tu n'as plus besoin de « Supprimer toutes les tables » à la fermeture : à partir de 8 h, au premier instant où aucun titre n'a commencé depuis trois heures, la file clôt seule la soirée et en ouvre une nouvelle, par le même chemin que ce bouton. Une soirée dont le dernier titre a commencé avant 5 h est donc close à 8 h. Un événement en journée, commencé à partir de 4 h du matin, garde sa file toute la journée : il est clos le lendemain matin (« Événement en journée », plus bas). La soirée close est archivée avec ses statistiques ; les QR des tables et celui de l'événement privé ne servent plus, même imprimés.

**Toutes les options reviennent aussi aux options par défaut**, comme avec « Remettre les options par défaut » : délais, ordre de passage, Battle, « Je suis là », durée et réglages des titres, « Un prénom par téléphone », automatismes Spotify ; « Duos uniquement » est coupé et l'heure de fermeture retirée. Un réglage changé un soir ne vaut donc que pour ce soir-là, sauf si tu l'enregistres comme option par défaut (« Options par défaut », plus haut).

La lecture automatique est coupée. L'envoi automatique est rallumé, sauf dans deux cas : il reste des titres de la soirée close dans KaraFun ou en route (il est suspendu, le bandeau le dit) ; quelque chose l'interdit encore (sauvegarde impossible, envoi interrompu à vérifier dans KaraFun, KaraFun qui refuse l'ajout de titres), il reste alors coupé, les notes du bar en donnent la raison, et il reprend seul quand KaraFun redonne le droit d'ajouter des titres.

Un PC éteint à la fermeture clôt la soirée à son premier démarrage après ce matin-là ; resté allumé, il la clôt dès 8 h, après trois heures sans titre. La veille du PC, même toute la nuit, ne gêne pas la fin de soirée. Les anciennes soirées mélangées sont réparées au démarrage (« Soirées mélangées », plus bas).

Elle attend quand la file ne peut pas encore la faire sans risque : une mise à jour en cours (mode serveur), un message de KaraFun illisible, un titre envoyé que KaraFun n'a pas encore confirmé, une relance de titre en cours, ou une sauvegarde impossible. Elle a lieu dès la fin de l'empêchement ; au-delà de 2 h, une alerte le dit (« Fin de soirée en retard ou impossible », plus bas).

**Le bandeau.** En haut de chaque onglet, juste sous l'alerte KaraFun, un bandeau dit ce qui s'est passé :

- après la remise à zéro : « Nouvelle soirée automatique à 09:56. Soirée du vendredi 6 novembre archivée : 37 titres, 18 chanteurs. Les QR de tables de cette soirée ne servent plus. Options remises par défaut. », avec « Voir les statistiques » (la soirée archivée, dans un nouvel onglet) et « OK », qui le ferme sur tous les appareils. S'il a suspendu l'envoi automatique, il le dit et ne se ferme pas tant que l'envoi n'est pas réactivé : « Envoi automatique » remplace « OK » et mène à l'interrupteur. Vérifie la file de KaraFun, retire ce qui reste de la veille, puis réactive l'envoi. Il rappelle aussi la lecture automatique coupée, à rallumer sur l'écran Scène ;
- après un découpage (ci-dessous) : « Soirée du vendredi 6 novembre archivée à part : … 4 personnes de cette soirée-là sont encore inscrites, avec 6 titres en attente. », avec « Retirer les personnes de la soirée précédente » et « Les garder ».

Le bandeau disparaît aussi tout seul 24 h après, ou à la remise à zéro suivante.

**Soirée reprise après le matin : le découpage.** Quand la soirée a continué après le matin (une mise à jour installée pendant une soirée que l'ancienne version n'avait pas close, ou un retard qui a duré jusqu'au soir), la file ne remet rien à zéro : elle archive à part le morceau d'avant le matin et la soirée en cours continue.

Les personnes de la veille encore inscrites, sans activité depuis, portent le repère « soirée précédente » dans la File, dans « Repères » et dans « Solistes ». « Retirer les personnes de la soirée précédente » ouvre une fenêtre qui les liste toutes, cochées : décoche celles qui sont encore là, puis « Retirer ces 4 personnes ». Une personne décochée reste inscrite, avec ses titres ; « Réactiver » rend une personne retirée par erreur, mais ni ses titres ni le QR personnel d'un soliste. « Les garder » ferme le bandeau sans retirer personne.

Tant que des personnes d'avant la coupure ont des titres, l'envoi automatique reste suspendu, et la lecture automatique aussi si l'un de leurs titres était déjà dans KaraFun : réactive-les une fois la file vérifiée.

**L'interrupteur « Nouvelle soirée automatique le matin »** (« Plus » → « Fin de soirée ») est allumé par défaut. Coupé, rien ne se clôt seul : fais « Supprimer toutes les tables » à la fermeture, comme avant ; la phrase sous ce bouton le rappelle.

**Événement en journée ou de plus d'une nuit.** Rien à régler dans ces deux cas :

- un événement commencé à partir de 4 h du matin (première table ouverte, première inscription ou première chanson), par exemple de 6 h à 14 h, n'est clos que le lendemain matin, pauses comprises ;
- un événement qui passe la nuit, par exemple du samedi 14 h au dimanche 14 h, n'est pas clos par une pause de deux heures : il faut trois heures sans titre après 8 h, ou juste avant.

Coupe l'interrupteur avant un karaoké commencé avant 4 h du matin, ou la veille, et qui reprend après une pause de trois heures ou plus passé 8 h (une nuit de sommeil, des tables préparées la veille), car il se clôturerait pendant cette pause, et quand le karaoké continue après 8 h alors que KaraFun est déconnecté de la file (alerte KaraFun) ou qu'un message de KaraFun reste illisible (alerte « Message de KaraFun illisible ») : la file ne voit pas les titres lancés dans KaraFun pendant ce temps. La fin de soirée attend la fin de l'alerte d'un message illisible, puis ne compte que les titres vus.

« Remettre les options par défaut » le remet comme dans tes options par défaut (allumé d'usine).

**Téléphones de la veille.** Un téléphone resté sur la page de la soirée close, ou qui la rouvre (ancien QR, favori, icône de l'écran d'accueil), lit « Ce lien ne sert plus : la soirée est terminée ou son QR a changé. Scanne le QR de ta table, ou demande un nouveau QR au bar. », avec la pastille « Lien périmé ». Un soliste ou un invité de l'événement privé demande un nouveau QR au bar. Un téléphone déjà inscrit ailleurs ce soir va droit à sa place ; l'application installée propose « Scanner un QR ».

### Fin de soirée en retard ou impossible

Une alerte du bar, sans « × », le dit ; elle part dès que la fin de soirée a lieu :

- « Nouvelle soirée automatique en retard depuis 09:55 : une mise à jour est en cours… » : attends la fin de la mise à jour ; si elle dure, préviens le mainteneur ;
- « … un message de KaraFun est illisible (alerte KaraFun)… » : utilise « Reconnecter » de l'alerte KaraFun ; la fin de soirée reprend seule à la fin de l'alerte ;
- « … KaraFun n'a pas confirmé le dernier titre envoyé… » ou « … KaraFun n'a pas fini de relancer le titre en cours… » : vérifie la file, puis « Supprimer toutes les tables » si la soirée précédente est encore là ;
- « … la sauvegarde est impossible (alerte « Sauvegarde impossible »)… » : libère de la place sur le disque, ou préviens le mainteneur ; la nouvelle soirée commencera seule dès que la sauvegarde remarchera ;
- « Fin de soirée automatique en panne. », « Au démarrage, la soirée précédente n'a pas pu être séparée de celle-ci… » ou « La soirée précédente n'a pas été close : la séparation automatique des soirées est coupée… » : vérifie la file, puis « Supprimer toutes les tables » si la soirée précédente est encore là, réactive l'envoi automatique une fois la file vérifiée, et préviens le mainteneur. Pour la panne, tu peux aussi couper « Nouvelle soirée automatique le matin » en attendant le correctif : l'alerte part, et « Supprimer toutes les tables » clôt la soirée à la fermeture.

Le bouton de l'alerte (« Fin de soirée » ou « Mise à jour ») mène au panneau où agir.

## Statistiques de la soirée

Réservées au bar, jamais montrées aux clients : page du bar → onglet « Plus » → « Statistiques et journal » → « Statistiques des soirées » (ou `/stats?key=<clé du bar>`). La soirée en cours se met à jour toutes les 15 secondes ; le menu « Soirée » ouvre aussi chaque soirée archivée (toutes sont gardées). Le menu « Repère » met en avant une table ou une personne et affiche son détail (titres demandés, attentes, passages).

- **Chiffres clés** : attente moyenne par titre, chansons par heure, équité de la rotation (indice de 0 à 1 ; 1 = tout le monde au même rythme par heure de présence, avec la valeur corrigée des bonus et malus ; seuls comptent ceux qui ont chanté ou avaient un titre en attente pendant leur présence au karaoké, avant l'heure de fermeture : un titre ajouté après elle ne fait pas baisser l'indice ; de même pour le nombre de chanteurs), part de temps mort, chanteurs, duos, Battles.

- **Repères automatiques** : quelques phrases sur ce qui ressort (table qui a attendu plus que la moyenne, cause principale des temps morts, plus longue attente, personnes qui n'ont jamais chanté…).

- **Graphiques** : déroulé de la soirée (qui a chanté quand, temps morts), attente de chaque chanteur, rythme de passage par heure de présence comparé à la part attendue, file d'attente au fil de la soirée, répartition des attentes, causes des temps morts, chansons par heure, comparaison des tables, duos et Battles.

  Le déroulé ne dessine que les passages, avec 15 minutes de marge avant le premier et après le dernier : pas d'heures vides de l'après-midi (application lancée tôt) ni du lendemain. Quand la soirée a été close plus tard, la note sous le graphique le dit : « Dernier passage à 03:17 · fin du karaoké à 03:30 · soirée close dans l’application à 12:54 » (la fin du karaoké n'apparaît que si elle suit le dernier passage d'au moins une minute ; la clôture dans l'application est la nouvelle soirée automatique du matin, ou « Supprimer toutes les tables » : un arrêt de l'application ne clôt pas la soirée, elle reprend au redémarrage).

  La file d'attente au fil de la soirée ne montre que les relevés du karaoké, pas la nuit après la fermeture. En direct, l'axe va jusqu'à maintenant tant que le karaoké n'est pas fini et que le dernier passage a moins de 3 heures (sinon « soirée encore ouverte », précédé de la fin du karaoké quand elle est connue). Un titre dont KaraFun n'a pas noté la fin (KaraFun coupé ou PC éteint pendant le titre) n'est plus « en cours » 20 minutes après son début.

  Les heures de l'axe s'espacent selon la largeur de l'écran ; quand un graphique couvre plus de 20 heures, le jour précède l'heure (« dim. 14:00 »). Survole ou touche une marque pour lire ses valeurs ; « Tableau » donne les mêmes chiffres sans graphique. Le tableau « Tous les chanteurs » se trie en touchant ses en-têtes. Le thème clair ou sombre se choisit en haut de la page.

- **Attentes** : deux lectures. L'attente **par titre** (chiffres clés, graphiques, plus longue attente) suit la rotation : elle part de la fin du passage précédent de la personne avec un de ses titres, ou du moment où elle a eu un titre en liste, sans compter le temps où elle n'avait aucun titre ; changer, remplacer ou remonter un titre sans qu'un passage parte entre-temps ne la relance pas (un départ, « Vider toutes les chansons » ou un titre retiré faute de « Je suis là », si), et chanter en invité d'un duo ne la remet pas à zéro, puisque la rotation ne compte pas ce passage comme son tour.

  La fiche de chaque personne et le tableau « Tous les chanteurs » donnent aussi la plus longue attente **sans monter sur scène**, invité compris : quelqu'un qui n'a chanté qu'en invité y a son attente, depuis l'acceptation du duo. Soirée du 15 octobre : le titre « L'aventurier » a attendu 81 min, mais sa chanteuse était montée sur scène en invitée 45 min après son passage précédent ; le repère « Plus longue attente » le précise.

  L'attente **nette**, dans le fichier téléchargé, retire les « Pas prêt » de la personne.

- **Présence** : de l'inscription au départ signalé (« Marquer parti ») ; sans départ signalé, jusqu'au dernier signe d'activité du téléphone plus 30 minutes.

  Elle ne compte que pendant le karaoké : de la **connexion de la télécommande KaraFun** à la **fermeture du bar**.

  - **Début** : la connexion qui suit le dernier arrêt d'au moins 30 minutes de KaraFun ou de l'ordinateur qui fait tourner la file, survenu alors qu'aucun titre n'attendait, avant le premier titre ; au plus tard, le premier titre. Après « Supprimer toutes les tables » la nuit, KaraFun encore connecté, l'arrêt de la nuit sépare la soirée suivante. Une coupure pendant que des titres attendent ne déplace pas l'ouverture, un essai retiré avant n'empêche rien.
  - **Fin** : l'heure de fermeture, ou la fin du dernier titre s'il finit après. Sans heure de fermeture, la clôture de la soirée dans l'application (« Supprimer toutes les tables », souvent le lendemain) : règle l'heure pour que la plage s'arrête avec le karaoké. Plus tôt si KaraFun est coupé pendant ou après le dernier titre sans revenir dans les 30 minutes, ou si l'application est arrêtée pendant au moins 30 minutes à partir du début du dernier titre (ordinateur éteint, par exemple).

  L'heure de fermeture retenue est celle en vigueur au début du dernier titre, avec les changements faits avant qu'elle passe (avancée, « + 10 min », retrait ; une heure réglée alors qu'elle était déjà passée compte depuis son réglage), même si aucun titre n'a dû être retenu ; une fois passée, seule une prolongation dans les 30 minutes rouvre la soirée : un retrait ou un changement plus tard (le lendemain par exemple) ne change rien, et « Options par défaut » fait après le début du dernier titre ne retire pas l'heure de la soirée.

  Les attentes et le premier passage comptent aussi au plus tôt depuis la connexion de KaraFun, et les redémarrages signalés sont ceux du karaoké (pas l'arrêt de la nuit). La fiche d'une personne le dit : « arrivée 15:41 (comptée dès 20:19) · fin du karaoké 03:17 ». Une page laissée ouverte en arrière-plan ne donne aucun signe d'activité. Le haut de la page affiche cette plage (« 20:19 – 03:17 »). Marquer partis ceux qui s'en vont rend les rythmes plus justes.

- **Titres les plus joués** : en bas de la page, les titres chantés sur **toutes les soirées enregistrées**, celle en cours comprise, du plus joué au moins joué, avec leur artiste, leur nombre de passages, le nombre de soirées où ils ont été chantés et la date de la dernière (le jour où la soirée a ouvert, même pour un titre chanté après minuit). Les 20 premiers d'abord ; « Tout afficher » déroule la suite, les titres les plus rares à la fin, et la phrase du haut dit combien n'ont été joués qu'une fois.

  Un passage est un titre commencé sur scène, qu'il vienne de la file, d'une Battle ou de KaraFun directement, sauf un faux départ : coupé avant 30 secondes et avant la moitié du titre. Deux titres du même nom par deux artistes restent deux lignes. Cette carte ne dépend pas du menu « Soirée » et ne suit pas la mise à jour de 15 secondes : « Actualiser » la recompte. Aucun prénom n'y figure. Une soirée dont le journal ne se lit plus n'est pas comptée, et la phrase du haut le dit.

- **Télécharger** : fichier JSON de la soirée pour l'analyser ou le transmettre à un développeur. Les prénoms y sont remplacés par S01, S02… et les tables par T1, T2…, sauf si « inclure les prénoms » est coché (pour ton usage seulement). Il ne contient ni photo, ni note privée, ni code, ni clé.

Le journal de chaque soirée est écrit dans `data/soirees/<date_heure_code>/` : `journal.jsonl` (les événements, sans prénom), `meta.json` (prénoms et tables) et `summary.json` (résumé écrit à la clôture). Il continue après un redémarrage. Si le disque refuse l'écriture, la file continue et la page des statistiques le signale.

Les prénoms et heures de présence sont des données personnelles : garde ce dossier privé comme le reste de `data`, et informe les clients par une affiche.

### Soirées mélangées : la réparation au démarrage

Quand « Supprimer toutes les tables » a été oublié, une soirée peut mêler plusieurs nuits, le vendredi et le samedi par exemple, et ses statistiques avec. À chaque démarrage, la file répare ces soirées : elle découpe chacune en une soirée par nuit, coupée le matin, au premier instant à partir de 8 h où aucun titre n'a commencé depuis trois heures ; une journée commencée à partir de 4 h du matin est coupée le lendemain.

Elle revoit d'abord la soirée en cours, avant d'ouvrir la page du bar, puis, une à une, les soirées closes qu'elle n'a pas encore vérifiées ; une soirée vérifiée n'est plus relue. Le premier démarrage peut donc durer un peu plus : un second lancement pendant ce temps ne crée pas de seconde file (`DEMARRER.bat` affiche « La file karaoké démarre déjà : la page du bar s’ouvrira dans un instant. »). `ARRETER.bat` l'arrête comme d'habitude, et les soirées pas encore revues le sont au démarrage suivant.

Dans le menu « Soirée » des statistiques, chaque soirée est nommée par l'ouverture de son karaoké (« ven. 6 nov. · 20:40 »), et le fichier téléchargé porte la même date et la même heure (`soiree-2026-11-06_2040_ab12.json`).

Une soirée découpée y porte « · séparée » : une fois choisie, la ligne sous le titre de la page dit « séparée automatiquement (original conservé) », et, pour une nuit close par la réparation, « soirée close automatiquement à HH:MM », l'heure de sa coupure.

Une soirée que la réparation n'a pas pu découper porte « · à vérifier », et sa ligne dit « réparation à refaire au prochain démarrage » (la file réessaie seule) ou « réparation impossible : préviens le mainteneur ». Le journal du bar le note aussi : « Soirée du ven. 6 nov. · 20:40 : réparation impossible pour l’instant, réessayée au prochain démarrage. », ou « … : réparation impossible, à vérifier : préviens le mainteneur. ».

Si c'est la soirée en cours, elle s'ouvre telle quelle, l'envoi automatique est coupé, et le journal du bar dit : « Au démarrage, la soirée précédente n’a pas pu être séparée de celle-ci : elle est peut-être encore là. Envoi automatique coupé : vérifie la file, puis « Supprimer toutes les tables » si la soirée précédente est encore là. Préviens le mainteneur. »

L'original de chaque soirée découpée reste dans `data/soirees-originales/`, avec ses prénoms : sur le PC aussi, rien ne l'efface tout seul. Garde ce dossier privé comme le reste de `data`. Une fois le découpage vérifié dans les statistiques, aucune soirée marquée « · à vérifier » dans le menu et chaque nuit seule dans la liste, supprime-le, file arrêtée (`ARRETER.bat`). Sur un serveur Linux, la section 20 de DEPLOIEMENT-SERVEUR.md dit comment le supprimer.

La réparation ne sert pas qu'une fois : elle revoit chaque soirée close ensuite. Un karaoké tenu exprès sur deux jours, avec, après 8 h, trois heures sans titre, puis de nouveau des titres ou des inscriptions, est donc découpé au démarrage qui suit sa clôture, ou dès un démarrage pendant l'événement (PC rallumé, mise à jour du serveur). Pour le remettre entier, le mainteneur fait « Revenir à l'original d'une soirée découpée » (DEPLOIEMENT-SERVEUR.md, section 18), qui le note `'ok'` : la réparation ne le recoupe plus. Ce retour ne vaut que pour une soirée close quand sa copie a été prise : découpé pendant l'événement, le karaoké reste découpé.

**Couper la réparation sur le PC** (dépannage, seulement à la demande du mainteneur) :

1. Bar fermé, lance `ARRETER.bat`. Si la file tourne encore, `DEMARRER.bat` ouvre seulement la page du bar (« La file karaoké tourne déjà : ouverture de la page du bar. … »), et la variable ne sert à rien.
2. Ouvre une invite dans le dossier `karaoke-bar` (clic droit dans le dossier, « Ouvrir dans le Terminal »). Dans l'invite de commandes, tape `set KARAOKE_REPAIR=off`, puis `DEMARRER.bat`. Dans PowerShell, que ce Terminal ouvre par défaut sous Windows 11, tape `$env:KARAOKE_REPAIR = 'off'`, puis `.\DEMARRER.bat` : `set` n'y crée qu'une variable de PowerShell, que le kit ne voit pas.
3. La fenêtre affiche « Réparation des soirées : coupée (KARAOKE_REPAIR=off). La remise à zéro du matin reste. Pour la rallumer, retire KARAOKE_REPAIR (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »). ». Sinon, la variable n'est pas prise : `ARRETER.bat`, puis l'étape 2 de nouveau.
4. Cette fenêtre reste ouverte toute la soirée : la fermer arrête la file. La variable ne vaut que pour elle, et `KaraFun Plus.exe` relance la file avec la réparation : tant que le mainteneur le demande, refais les étapes 1 à 3 à chaque ouverture du bar.
5. Pour rallumer la réparation : `ARRETER.bat`, puis `KaraFun Plus.exe`, comme d'habitude. `journal\serveur-<date>.log` a alors la ligne « Réparation des soirées : active. ».

Sur un serveur Linux, la variable se pose dans `deploy/.env` (DEPLOIEMENT-SERVEUR.md, section 18, « Couper la réparation »).

## Test sur place au bar

1. Prévois un PC Windows sur lequel KaraFun et cette application tourneront toute la soirée. Utilise une connexion Internet stable et empêche la mise en veille automatique du PC pendant le service.

   Chaque téléphone dont la page est ouverte relit la file toutes les 4 secondes par l'adresse HTTPS publique : pour un événement privé de plusieurs centaines d'invités, compte jusqu'à environ 5 Mbit/s en envoi depuis l'ordinateur qui fait tourner la file par centaine de pages ouvertes. Sur un serveur Linux, le PC du bar ne fait tourner que KaraFun : ce débit et la limite horaire de KaraFun sont comptés sur le serveur.

2. Vérifie que le téléphone d'un gérant, sur le Wi-Fi de gestion, peut ouvrir `http://<adresse-locale-du-PC>:3000/`. Depuis « Accès du bar depuis un téléphone », scanne le **QR privé des gérants** pour accéder directement à la page du bar. Ne l'affiche pas aux clients. Si le réseau invité isole les appareils, garde les gérants sur un réseau qui peut joindre l'ordinateur qui fait tourner la file.

   Sur un serveur Linux, les gérants ouvrent la page du bar par son lien et le mot de passe du bar, en Wi-Fi comme en 4G/5G (DEPLOIEMENT-SERVEUR.md, section 13).

3. Crée une table d'essai et scanne son QR depuis un téléphone en Wi-Fi local. Active « Un prénom par téléphone aux tables », inscris un chanteur avec un téléphone, puis un deuxième, sans téléphone, par « Demander au bar » : accepte l'alerte 📱 de la page du bar avec 2 personnes au plus, et vérifie que le téléphone l'inscrit tout seul et que « Repères » liste ce téléphone. Remets ensuite l'interrupteur comme le bar le veut ce soir-là.

   Ajoute un titre, puis reprends un chanteur sur un autre téléphone en scannant le QR « Changer de téléphone » du premier téléphone (essaie aussi le lien envoyé par message et le code à 4 chiffres du bar). Vérifie que ce deuxième téléphone ne peut pas modifier le chanteur qu'il ne gère pas.

   Essaie aussi « En solo » : dès l'ouverture du QR individuel, la personne doit apparaître au bar avec « prénom à saisir », et le téléphone doit demander le prénom. Valide le prénom, puis ouvre le même QR sur un second téléphone : il doit demander « C'est bien toi, … ? » et proposer « Récupérer mes chansons » pour la même personne, sans créer de deuxième profil (sans prénom validé, la reprise se fait sans question).

   Si le bar doit être privatisé, essaie l'événement privé avec deux téléphones : deux chanteurs différents, et chaque navigateur qui rescanne retrouve le sien. Vérifie dans les participants de la télécommande KaraFun que le nom `FileKaraoke-…` reste le même après « Reconnecter ».

4. Refus de duo motivé, **clavier ouvert**, sur un vrai iPhone (Safari) et un vrai Android (Chrome) : invite un téléphone en duo, touche « Refuser », puis le champ du petit mot ; le champ et « Envoyer » doivent rester visibles au-dessus du clavier. Ouvre aussi « Détails » d'une table sur un vrai téléphone : le clavier ne s'ouvre pas, et la liste des personnes reste visible.

5. Fais aussi un essai avec le téléphone en données mobiles, Wi-Fi coupé, **après** avoir configuré l'adresse HTTPS publique ci-dessous. Teste catalogue, vote, présence, file et rafraîchissement en direct. Imprime les QR définitifs seulement après cette vérification.

### À vérifier au bar, hors service

À faire une fois, sans clients, avec le vrai KaraFun du bar et sa file vide (la démo ne remplace pas cet essai) :

1. **Relance ⏮** : lance un titre d'essai, puis « ⏮ Relancer depuis le début » ; le titre doit recommencer une seule fois, sans copie restée dans la file de KaraFun.
2. **Droits rattachés au nom** : après « Reconnecter », le participant `FileKaraoke-…` doit garder ses droits d'administrateur dans la télécommande KaraFun.
3. **Réglages de titre** (`FileKaraoke-…` administrateur, « Rotation des chanteurs » coupée) :
   - sur un téléphone d'essai, règle un titre avec chœurs : tonalité +2 et voix guide 50, attends « Enregistré ✓ » ; une fois le titre envoyé, vérifie dans la file de KaraFun la tonalité et la voix guide du titre ;
   - titre déjà chargé : change son tempo depuis « File » → « ⋯ » → « Réglages » ; dans KaraFun, le tempo change et **le nom du chanteur affiché reste le même** ;
   - lance le titre : « Réglages en direct » (écran « Scène ») doit montrer les mêmes valeurs ; touche « + » sur la tonalité, KaraFun doit changer de tonalité et la page afficher « Appliqué par KaraFun ✓ » ;
   - lis la ligne sous l'interrupteur (« Plus ») : « KaraFun a accepté : … », ou un refus. Un refus ne coupe pas la file : note la version de KaraFun et coupe l'interrupteur si les téléphones ne doivent plus proposer les réglages ;
   - coupe l'interrupteur : le bouton « Réglages » doit disparaître du téléphone d'essai en quelques secondes. Remets-le ensuite si tout fonctionne.
   - mets la voix guide à 25 en direct, puis vérifie que le titre suivant démarre en tonalité 0 et voix guide coupée.
   - sur un titre à deux voix guides (souvent un duo), règle « Voix 2 » seule à 50 en direct : seule la seconde voix doit changer dans KaraFun ; le titre suivant doit démarrer avec ses deux voix coupées.
4. **Réglages de KaraFun** ([la liste](#les-réglages-de-karafun)) : décoche « Demander les options », l'alerte paraît en haut de la page du bar ; recoche-la, l'alerte part. Fais de même avec la « Rotation des chanteurs », sauf si tu as des groupes de chanteurs dans KaraFun : la couper les supprime.
5. **Barre de lecture** : pendant le titre d'essai, la barre de l'écran « Scène » avance ; mets KaraFun en pause : « En pause », la barre s'arrête ; à la fin du titre, la barre est pleine à quelques secondes près (sinon, note l'écart).

## Publier les pages clients sur Internet

Une adresse `192.168...` fonctionne seulement sur le réseau local. Pour les clients en 4G/5G, il faut une adresse HTTPS stable pointant **uniquement vers le port clients 3001**. La séparation existe déjà dans l'application : le port 3000 sert au bar, tandis que le serveur 3001 refuse les pages et commandes du bar, même si quelqu'un connaît une clé de gérant.

Avec le kit Windows, le port 3001 écoute sur `127.0.0.1`, et le domaine et le tunnel publics restent à configurer : l'application ne les déploie pas. N'ouvre ni 3000 ni 3001 comme ports entrants sur la box. Sur un serveur Linux, Caddy sert le domaine (voir « Sur un serveur Linux (VPS) » plus bas).

Une fois le domaine prêt, utilise **son adresse HTTPS pour tous les QR clients, y compris ceux scannés sur le Wi-Fi du bar**. L'adresse locale en HTTP sert aux essais contrôlés : sur un réseau clients, elle transporterait les jetons de chanteur et le cookie du groupe « En solo » sans chiffrement. Ne publie ni le lien du bar ni son port 3000 par le tunnel.

Pour un premier essai sans domaine, [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/#quick-tunnels-development) peut fournir une adresse temporaire avec `cloudflared tunnel --url http://127.0.0.1:3001`. Elle change et ne convient pas aux QR imprimés. Pour l'usage réel, il faut un domaine et un [Cloudflare Tunnel nommé](https://developers.cloudflare.com/tunnel/get-started/) :

1. Dans Cloudflare, crée un tunnel géré dans le tableau de bord et installe `cloudflared` sur le PC. Sous Windows, Cloudflare fournit une commande d'installation comme service, `cloudflared.exe service install <TUNNEL_TOKEN>`, à lancer dans une invite administrateur. Le jeton est secret : ne le place ni dans un QR ni dans le dossier du projet.

2. Ajoute une application publiée, par exemple `chant.votredomaine.fr`, avec pour **Service URL** `http://127.0.0.1:3001`. La [documentation des routes Cloudflare](https://developers.cloudflare.com/tunnel/concepts/routing/) confirme qu'un nom public peut pointer vers un service local. Ne configure aucune route vers le port 3000.

3. Vérifie que le tunnel est actif, puis ouvre `https://chant.votredomaine.fr` depuis un téléphone en données mobiles. Sur la page du bar, saisis cette adresse dans « Adresse publique HTTPS » et clique sur « Utiliser ». Les QR des tables encoderont alors ce nom.

4. Recommence l'essai de la section précédente en données mobiles, notamment catalogue, ajout de titre, reprise, vote, présence et rafraîchissement de la file.

   Si la connexion échoue malgré un tunnel actif, vérifie l'adresse du service local : [Cloudflare précise qu'un tunnel sain ne valide pas à lui seul l'origine](https://developers.cloudflare.com/tunnel/troubleshooting/https-origins/). Vérifie aussi les sorties réseau ; Cloudflare documente le [port sortant 7844 en TCP/UDP](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/). Aucune ouverture de port entrant n'est nécessaire.

Les QR des tables donnent accès aux pages clients. Ne publie pas le QR des gérants ni l'URL contenant sa clé.

Avec le kit Windows, pour piloter à distance hors du Wi-Fi du bar, utilise un VPN privé réservé aux gérants plutôt que de publier le port 3000 ; sur le Wi-Fi du bar, réserve l'accès au port 3000 aux appareils de gestion ; la clé du bar change à chaque démarrage.

Sur un serveur Linux, la clé reste la même jusqu'à son renouvellement (DEPLOIEMENT-SERVEUR.md, section 13).

### Sur un serveur Linux (VPS)

Sur un serveur Linux, Caddy est la seule voie depuis Internet : le nom des clients mène au port 3001, le nom de la page du bar au port 3000, derrière un mot de passe en plus de la clé du bar. Les gérants n'ont ni tunnel ni VPN à installer. Le port 3000 n'est publié que sur la boucle locale du serveur, pour le tunnel SSH de l'administrateur : secours si Caddy tombe.

La clé du bar est stable ; le lien s'obtient sur le serveur par `docker compose exec app node server.js --print-staff-url`. Tout le détail est dans [DEPLOIEMENT-SERVEUR.md](DEPLOIEMENT-SERVEUR.md).

## Mettre à jour

**Sur le PC**, une nouvelle version s'installe à côté de l'ancienne, bar fermé :

1. lance `ARRETER.bat` dans le dossier `karaoke-bar` de l'ancien kit, et garde ce dossier pour pouvoir y revenir ;
2. télécharge `KIT-BAR-KARAFUN.zip` depuis la [dernière version](https://github.com/jpfroud/karafun-plus/releases/latest) et décompresse-le entièrement dans un dossier neuf, jamais sur l'ancien ;
3. **avant de lancer le nouveau kit**, copie le dossier `data` de l'ancien `karaoke-bar` dans le nouveau : il contient tes soirées, tes réglages, le nom et le logo du bar ;
4. remplace les raccourcis de `KaraFun Plus.exe` par ceux du nouveau kit, puis lance-le ;
5. vérifie la version en haut de la page du bar.

Les commandes PowerShell équivalentes, avec le contrôle du fichier téléchargé et le retour en arrière, sont dans « Installer la v3.5.0 sur le PC », plus bas : elles valent pour toutes les versions. **Sur un serveur Linux**, suis la section 17 de [DEPLOIEMENT-SERVEUR.md](DEPLOIEMENT-SERVEUR.md).

### Mise à jour vers la v3.5.0 (fin de soirée automatique)

À lire si ta version actuelle est antérieure à la v3.5.0.

Installe la mise à jour bar fermé : une installation en pleine soirée peut découper la soirée en cours.

Avant d'installer la v3.5.0, exporte une soirée mélangée que tu veux garder entière : au premier démarrage, la réparation la découpe ; seuls ses morceaux s'exportent ensuite, et l'original reste dans `data/soirees-originales/`. Pour l'export : « Statistiques des soirées », la soirée, puis « Télécharger », case « inclure les prénoms » décochée.

#### Installer la v3.5.0 sur le PC

Dans PowerShell :

1. `.\ARRETER.bat`, dans le dossier `karaoke-bar` de l'ancien kit, gardé tel quel pour le retour arrière ;
2. télécharge le kit v3.5.0 avec `KIT-BAR-KARAFUN.zip.sha256` : `(Get-FileHash KIT-BAR-KARAFUN.zip -Algorithm SHA256).Hash.ToLower()` donne le premier mot de ce fichier ; puis décompresse-le entièrement dans un dossier neuf, jamais sur l'ancien kit ;
3. avant tout lancement du nouveau kit, dont le premier démarrage créerait un `data` neuf : `Copy-Item -Recurse "<dossier karaoke-bar de l'ancien kit>\data" "<dossier karaoke-bar du nouveau kit>\data"` ;
4. remplace les raccourcis de `KaraFun Plus.exe` (bureau, barre des tâches) par ceux du nouveau kit : sinon, la soirée suivante relance l'ancien, sans la fin de soirée automatique ;
5. lance le nouveau `KaraFun Plus.exe`, puis suis « Après la mise à jour », plus bas.

#### Revenir à l'ancien kit

Dans PowerShell : `.\ARRETER.bat` dans le dossier `karaoke-bar` du nouveau kit ; `Rename-Item "<dossier karaoke-bar de l'ancien kit>\data" data-avant-retour`, puis `Copy-Item -Recurse "<dossier karaoke-bar du nouveau kit>\data" "<dossier karaoke-bar de l'ancien kit>\data"`, vers une destination absente, car PowerShell copierait sinon dans `data\data` ; remets les raccourcis de `KaraFun Plus.exe` sur l'ancien kit ; puis lance son `KaraFun Plus.exe`. `data-avant-retour`, l'état d'avant l'installation, porte des prénoms : range-le puis efface-le quand il ne sert plus.

Une version d'avant la v3.5.0 lit les soirées découpées, mais compte leurs lignes reportées comme des inscriptions, des ouvertures de table et des bonus. Une réparation inachevée (soirée marquée « · à vérifier ») y montre aussi ses morceaux déjà écrits, à côté de la soirée d'origine : rien n'est perdu, et la v3.5.0 finit la réparation à son retour.

Avec l'ancien kit, fais de nouveau « Supprimer toutes les tables » à chaque fermeture. Revenu ensuite à la v3.5.0, la réparation recoupe ce que l'ancien kit a mélangé.

Les déplacements de personnes et les refus de duo motivés restent dans les données sans effet : `movedFrom` et `why` y sont des champs inconnus, et `person.moved` une ligne inconnue de ses statistiques ; un téléphone déplacé retrouve sa personne par le QR de reprise du bar ; `sw.js` reste inscrit sur les téléphones, sans effet (ni `fetch` ni cache).

#### Après la mise à jour

- Les cinq premières minutes : le journal du serveur du nouveau kit, son lanceur n'ayant pas de fenêtre. Dans PowerShell, dans son dossier `karaoke-bar` : `Select-String -Path journal\serveur-*.log -Encoding UTF8 -Pattern '=== File karaoké|^\S+ Réparation'` donne la ligne « === File karaoké v3.5.0 (…) === », la ligne d'état « active » de la réparation, une ligne « Réparation : » par soirée réparée et le bilan « Réparation des soirées closes terminée : … » avec 0 en échec.

  La page du bar s'ouvre sans erreur ; le menu des statistiques nomme les soirées comme « ven. 6 nov. · 20:40 » ; une soirée découpée y porte « · séparée » et, une fois choisie, « séparée automatiquement (original conservé) » sous le titre de la page.

- La première soirée : la nuit qui suit l'installation, ne fais pas « Supprimer toutes les tables ». Le lendemain, la page montre « Nouvelle soirée automatique à HH:MM… » (au démarrage suivant du PC, à son réveil s'il a passé la nuit en veille, ou, s'il reste allumé, dès 8 h, après trois heures sans titre ; après une nuit de veille ou PC éteint, c'est le bandeau de la remise à zéro, jamais celui du découpage), et la soirée de la veille est seule dans les statistiques.

  Sinon, fais « Supprimer toutes les tables » et préviens le mainteneur. Un bandeau du découpage au matin d'une nuit de veille ou PC éteint : préviens aussi le mainteneur, et coupe « Nouvelle soirée automatique le matin ».

- Les cinq premières minutes, aussi : la fenêtre « Détails » d'une table montre ses personnes et ses compteurs (« 4 titres, dont 1 dans KaraFun »), les tuiles des tables leurs « titres en file », et « Plus » son nouvel ordre ; aucun geste d'essai sur la vraie soirée.

- La première soirée, aussi : un premier refus de duo avec une réponse, un premier déplacement, et, sur un Android puis un iPhone, l'application installée et une notification téléphone verrouillé.

## Se faire suivre à distance

Sur ton propre serveur seulement. Une personne de confiance peut voir de loin si tout va bien, et demander l'installation d'une nouvelle version. C'est éteint tant que tu n'as pas accepté.

1. Demande-lui un code de suivi. Il ressemble à `suivi.exemple.fr/K7MX-P2QH-9RTD`, sert une fois et vaut 72 heures.
2. Dans « Plus » → « Suivi à distance », colle le code, puis « Continuer ». Rien n'est encore parti.
3. Lis l'accord, vérifie le nom du service, puis « Accepter ».

**Ce qui part**, environ une fois par minute :

- la version de l'application, l'état de KaraFun et de la sauvegarde ;
- si une soirée est en cours, depuis quand, et combien de tables, de personnes et de chansons ;
- le bilan chiffré de tes dernières soirées ;
- tes réglages, ceux que KaraFun transmet, et où en est le guide « Premiers pas » ;
- les alertes, les pannes, et les erreurs de l'application : l'endroit et la sorte, jamais un texte.

**Ce qui ne part jamais** : un prénom, un nom de table, un titre de chanson, le code KaraFun, tes clés, l'adresse de tes pages, le déroulé d'une soirée. « Voir ce qui part » montre le dernier envoi, mot pour mot.

**Une installation demandée** attend trois heures sans aucune activité, puis se fait comme avec ton bouton « Vérifier et mettre à jour ». Cette personne ne peut rien faire d'autre, et n'entre pas dans ta page.

**Arrêter** : « Arrêter le suivi », quand tu veux. Plus rien ne part aussitôt. Pour reprendre, il faut un nouveau code.

Si le service tombe en panne, la carte le dit et ton karaoké continue comme avant.

## Sauvegarde et reprise après incident

Tout est dans le dossier `data`, enregistré au fil de la soirée :

| Fichier | Contenu |
| --- | --- |
| `data/soiree-a.json`, `data/soiree-b.json` | la soirée, en deux générations alternées : tables et secrets QR, chanteurs, chansons, ordre prévu, réglages |
| `data/photos` | les photos, avec leurs empreintes de vérification |
| `data/tables.json` | les tables et l'adresse des QR |
| `data/battle-vote.json` | le vote Battle |
| `data/default-options.json` | tes options par défaut, s'il y en a |
| `data/bar.json` | le nom et le logo du bar, s'il y en a |
| `data/staff-phones.json` | les téléphones qui ont posé l'icône de la page du bar, sous forme d'empreintes |
| `data/last-karafun-code.json` | le dernier code de télécommande saisi, et si KaraFun a été déconnecté exprès |
| `data/karafun-login.json` | le nom de la file dans KaraFun, et ce qui l'y fait reconnaître après un redémarrage |
| `data/soirees/` | le journal et les statistiques de chaque soirée |

Ces fichiers contiennent des accès privés : protège leurs copies. Pour une sauvegarde manuelle cohérente ou un transfert vers un autre PC, arrête la file avec `ARRETER.bat`, copie le dossier `data` entier, puis relance-la. Sur l'autre PC, restaure cette copie avant le premier démarrage ; conserve le même domaine HTTPS si tu veux garder les QR imprimés.

Sur un serveur Linux, `deploy/sauvegarde.sh` fait cette copie et `deploy/restauration.sh` la remet en place (DEPLOIEMENT-SERVEUR.md, section 16).

**Après un arrêt imprévu.** Relance `KaraFun Plus.exe` ; sur un serveur Linux, Docker relance seul la file. Le programme essaie de charger la génération de soirée valide la plus récente ; vérifie les tables, la file affichée au bar et la file **réelle** dans KaraFun avant de continuer.

Si une commande d'envoi était en cours au moment du crash, l'envoi automatique reste suspendu : rapproche le titre avec KaraFun, corrige un éventuel doublon dans KaraFun, puis utilise « J'ai vérifié la file KaraFun : reprendre » sur la page du bar. Ne réenvoie pas manuellement un titre ambigu avant ce contrôle.

Si les deux fichiers de soirée sont illisibles, restaure une copie du dossier `data` faite avant l'incident ; les changements depuis cette copie seront perdus.

**« Sauvegarde impossible ».** Garde le programme ouvert et libère de l'espace ou corrige l'accès au dossier `data`. Enregistre à nouveau les règles pour provoquer une nouvelle écriture, puis vérifie que l'alerte a disparu avant de réactiver l'envoi automatique ou de redémarrer.

Une action reçue juste au moment d'une panne de disque peut être présente en mémoire sans être encore enregistrée : vérifie alors la table et sa chanson avec le client.

### État de la connexion KaraFun

La page du bar dit où en est la connexion, en une phrase : recherche de la télécommande, connexion ouverte, KaraFun vérifie le code, réception du nom, réception de la file, puis « KaraFun connecté (FileKaraoke-…) ». Que faire selon le message :

- **« KaraFun à relier »** : aucun code n'a encore été saisi. Clique sur « Saisir le code ».
- **« Code KaraFun sans réponse »** : ce code n'a jamais relié KaraFun, il est sans doute mal recopié. Vérifie les chiffres, et que la Télécommande est activée. La même phrase s'affiche sous le champ du code.
- **« KaraFun fermé ou code changé : prochain essai à 20:07 »** : KaraFun est fermé, sa Télécommande est désactivée, ou le code a changé (il peut changer après un redémarrage de KaraFun). Recopie le code affiché dans la Télécommande de KaraFun et vérifie qu'elle est activée. Un code vide est refusé, l'ancien code reste en place.
- **« KaraFun fermé ou code changé : essais arrêtés »** : après environ 4 minutes d'essais, la file n'essaie plus seule (bar fermé, PC de KaraFun éteint). Une alerte rouge le rappelle, avec « Reconnecter » et « Saisir le code ». À l'ouverture, lance KaraFun, active sa Télécommande, puis clique sur « Reconnecter » ; si le code a changé, utilise « Saisir le code ».
- **« KaraFun limite les essais jusqu'à 20:00 »** : le site de KaraFun a refusé la recherche de la télécommande (voir « Limite horaire de KaraFun » ci-dessous). Une alerte rouge, impossible à fermer, le rappelle. **Inutile de cliquer** : la file réessaie seule juste après l'heure indiquée.
- **« Réseau coupé » / « KaraFun trop lent »** : vérifie la connexion Internet de l'ordinateur qui fait tourner la file. Sur un serveur Linux, vérifie aussi celle du PC du bar, où tourne KaraFun.
- **« KaraFun garde encore l'ancienne connexion de FileKaraoke-… »** : première connexion depuis la mise à jour qui garde ce nom (voir « Avant de montrer le QR KaraFun à la salle »), ou autre File karaoké avec le même nom. La file redemande son nom toutes les 4 s pendant **deux minutes au total**, même si la connexion se coupe entre-temps, puis prend un autre nom. D'ici là, KaraFun refuse ses commandes : elle garde les titres et les envoie ensuite ; « Lecture » et « Suivant » se font dans KaraFun. Un réglage fait entre-temps sur un titre déjà dans KaraFun affiche « pas encore envoyé » : il part ensuite si le titre n'a pas commencé, sinon règle-le dans KaraFun. Le message affiche le temps restant ; « Prendre un autre nom maintenant » le fait tout de suite. Dans les deux cas, redonne les droits d'administrateur au nouveau nom dans les Participants de KaraFun.
- **« Une autre File karaoké est connectée à KaraFun avec le même nom … »** : le dossier de la file a été copié (autre PC, kit d'essai), et les deux copies se sont connectées au même KaraFun. Celle qui tournait déjà garde son nom et ses droits ; la nouvelle venue, qui affiche l'alerte, en prend un autre, sinon les deux se couperaient l'une l'autre. Ferme celle qui ne sert pas.

### Déconnecter KaraFun

Pour te servir de KaraFun sans la file, ou le laisser à un autre appareil : « Plus » → « KaraFun » → « Déconnecter KaraFun ».

- La file est gardée, et les clients peuvent encore choisir par la recherche ; plus aucun titre ne part. Ce qui est déjà dans KaraFun y reste.
- La page du bar indique « KaraFun déconnecté par toi », sans alerte. Les téléphones lisent « Le karaoké est en pause ».
- La file ne se reconnecte pas seule, même après un redémarrage ou le lendemain. « Reconnecter », au même endroit, reprend avec le même code.

Chez un hébergeur, fermer la soirée déconnecte aussi KaraFun ; la soirée suivante le reprend seule, sauf si tu l'avais déconnecté toi-même.

### Limite horaire de KaraFun

Pour trouver la télécommande, la file lit une page du site de KaraFun. Ce site n'accepte qu'un petit nombre de lectures par heure depuis une même connexion Internet ; sur un serveur Linux, celle du serveur, pas celle du bar. Au-delà, il refuse tout jusqu'à l'heure pile suivante (20:00, 21:00…).

Le 2 octobre, la file réessayait toutes les 5 s pendant que KaraFun était fermé : la limite était atteinte en quelques minutes, et le bar n'a pas pu se connecter avant 20:00. Désormais :

- La file lit cette page **12 fois par heure au plus**. Ses essais automatiques en prennent 9 au plus. Les 3 autres sont gardées pour le démarrage, tes clics « Connecter » / « Reconnecter » et un nouveau code.

- KaraFun fermé ou code changé (la nuit, avant l'ouverture, PC de KaraFun éteint) : la file réessaie seule pendant **environ 4 minutes** (5 s, 15 s, 30 s, 1 min, 2 min), le temps que KaraFun démarre quand DEMARRER.bat lance les deux ensemble, puis elle **s'arrête** : la page de KaraFun n'est plus lue de la nuit.

  À l'ouverture, clique **une fois** sur « Reconnecter » une fois KaraFun lancé et sa Télécommande activée : la file se connecte tout de suite. Une seule série d'essais rapides par heure : dans l'heure de l'arrêt, un clic (ou une relance de la file) ne lit que sa page, pour garder les lectures de l'heure ; fait trop tôt, reclique quand KaraFun est prêt. Un nouveau code a droit à sa propre série.

  Sur un serveur Linux, la file tourne toute la nuit : à chaque ouverture, clique une fois sur « Reconnecter » quand KaraFun est prêt.

- Réseau coupé, site KaraFun en panne ou page inattendue : la file continue de réessayer seule, plus vite au début, puis **environ toutes les 6 à 7 minutes** si la panne dure. Au retour, elle se reconnecte en **7 minutes et demie au plus**.

- Après l'arrêt des essais, ou pour aller plus vite pendant une attente, clique **une fois** sur « Reconnecter ». Un seul clic suffit si KaraFun est prêt : cliquer encore n'accélère rien. Si les essais de l'heure sont épuisés, la page répond « Trop d'essais auprès de KaraFun cette heure-ci » avec l'heure du prochain essai automatique.

- Essais de l'heure épuisés et KaraFun connecté : un autre code n'est pas essayé. La connexion qui marche est gardée, une faute de frappe ne la coupe pas. Un vrai nouveau code peut être saisi à partir de l'heure pile.

- Si KaraFun refuse quand même, la page du bar affiche « KaraFun limite les essais jusqu'à 20:00 ». Les clics sont alors refusés sans rien envoyer : la file réessaie seule à l'heure pile.

- **Relancer la file ne sert à rien.** Le compte des lectures de l'heure, la limite de KaraFun et l'arrêt des essais sont gardés sur l'ordinateur qui fait tourner la file, dans `data/karafun-pages.json` (sans le code ni l'adresse de connexion). Après une relance, la file reprend ce compte ; relancée dans l'heure d'un arrêt des essais, elle lit la page une fois et s'arrête aussitôt : clique sur « Reconnecter » quand KaraFun est prêt.

- Un téléphone en 4G/5G n'est pas concerné : il passe par une autre connexion Internet. La télécommande KaraFun du téléphone peut donc servir en attendant. Sur un serveur Linux, un téléphone sur le Wi-Fi du bar n'est pas concerné non plus : la limite porte sur la connexion du serveur.

### Reconnexion après une coupure

Une fois connectée, la file garde en mémoire l'adresse de connexion donnée par KaraFun. Après une coupure (KaraFun relancé, Wi-Fi qui saute, KaraFun muet), elle se reconnecte avec cette adresse sans relire la page : après 3 s, 6 s, 12 s… jusqu'à 30 s, puis de nouveau 3 s une fois connectée.

Une coupure d'Internet, même longue, ne fait pas oublier cette adresse : la file se reconnecte moins de 30 s après le retour du réseau. Au bout d'environ 9 minutes de coupure, elle lit une fois la page pour vérifier l'adresse, sauf pendant une limite de KaraFun ou s'il ne reste aucun essai automatique dans l'heure : elle ne l'oublie que si la page en donne une autre ou dit KaraFun fermé (page refusée ou en panne, elle continue de la réessayer).

Si KaraFun refuse cette adresse (sa session est finie, KaraFun fermé), la file relit la page une seule fois : KaraFun relancé, elle se reconnecte seule ; KaraFun toujours fermé, elle fait ses essais rapides puis s'arrête jusqu'au prochain « Reconnecter ».

Si l'adresse gardée mène à une session vide après la coupure d'une connexion qui marchait (la connexion s'ouvre puis se referme aussitôt : KaraFun a fini cette session, comme les 2, 3 et 4 décembre), la file relit la page tout de suite : si KaraFun a ouvert une nouvelle session, elle s'y reconnecte en quelques secondes, sans clic.

Si la page ne donne pas de nouvelle adresse (KaraFun qui rouvre sa session un peu plus tard ou en train de redémarrer, KaraFun quitté sans fermer sa session, PC du bar privé d'Internet, KaraFun qui ne rejoint plus sa Télécommande, page refusée), la file continue de réessayer son adresse et relit la page encore deux fois, environ 1 min puis 3 min après la coupure (15 s après une lecture restée sans réponse du site de KaraFun) : elle se reconnecte seule dès que KaraFun a rouvert sa session. Ces lectures comptent parmi les 9 essais automatiques de l'heure : elles n'ont pas lieu pendant une limite de KaraFun, ni s'il n'en reste qu'un (gardé pour les autres relances).

Sans connexion qui tienne au bout de 7 à 8 minutes environ, elle relit la page une dernière fois (après la fin d'une limite de KaraFun), puis arrête les essais si rien ne tient. KaraFun ouvert pendant ces essais : dans KaraFun, arrête puis réactive la Télécommande ; la file se reconnecte seule, en général en moins d'une minute, sinon clique une fois sur « Reconnecter ». Cliquer plusieurs fois n'aide pas : chaque clic réessaie la même adresse. Un nouveau code fait aussi relire la page.

« Reconnecter » ne coupe pas une connexion prête ou en train de s'établir (couper créerait justement un conflit de nom), sauf pendant l'alerte « Message de KaraFun illisible » (voir plus bas) ; pendant une attente entre deux essais, il relance l'essai tout de suite si c'est permis ; essais arrêtés, il relit la page tout de suite.

Deux programmes lancés depuis le même dossier ne se disputent plus le nom : le second prend un nom provisoire et le signale. Ferme-le.

### Journaux du serveur

Chaque étape (connexion ouverte, code accepté, nom accepté ou encore pris, connexion perdue et sa raison, prêt, changement de nom, lectures de la page de KaraFun avec le compte de l'heure, par exemple « Page KaraFun : 3/12 cette heure ») est écrite dans `journal/serveur-<date>.log`, le détail des messages dans `journal/karafun-<date>.jsonl` (dates en heure UTC : après 1 h du matin en hiver, 2 h en été, la soirée continue dans le fichier du lendemain).

Le code de télécommande y est masqué (`••••35`), mais ces journaux contiennent aussi des prénoms : pour un diagnostic, n'envoie que les lignes de connexion à KaraFun. La clé du bar n'y est jamais écrite, seulement son empreinte ; les journaux du PC de la v4.0.0 et d'avant l'ont encore, dans une ligne « Clé du bar » : retire-la.

### Message de KaraFun illisible

Un message de KaraFun que la file ne sait pas lire ne l'arrête pas :

- une valeur secondaire d'un type imprévu (un nom de chanteur, une piste, un volume) est ignorée, et le reste du message sert. Un contenu trop imbriqué (plus de 32 niveaux ; KaraFun n'en envoie jamais plus de 10) est coupé, et le reste sert aussi ;

- un titre illisible, dans la file ou sur scène, ou une file ou un état mal formés ou absents font ignorer tout le message. La file garde ce qu'elle savait, mais ne voit plus ces changements de KaraFun : la page du bar affiche une alerte rouge (« Message de KaraFun illisible ») jusqu'à la prochaine file ou au prochain état lisibles.

  Pendant l'alerte, la file suit encore la scène tant que l'état se lit, mais n'envoie plus rien à KaraFun d'elle-même : ni titre, ni lancement automatique, ni retrait qu'elle déciderait seule (fermeture, vidage, nouvel essai d'un retrait), ni suite d'une relance ⏮ déjà en cours, ni mode Battle ou reprise après une Battle, ni réglage de titre (tonalité, tempo, voix guide, chœurs : règle-les dans KaraFun ; un titre chargé ou lancé pendant l'alerte n'est pas remis à zéro ensuite, en pleine chanson).

  À la fin de l'alerte, une relance ⏮ en cours reprend si son titre est encore sur scène ou si KaraFun joue déjà sa copie (une copie en cours de chargement est attendue quelques secondes) ; elle est annulée, et sa copie retirée, si son titre a fini pendant l'alerte et que KaraFun s'est arrêté après lui, même avec la copie chargée en attente de « Lecture », ou si un autre titre joue. Après « Suivant », la relance a déjà coupé son titre : si KaraFun reste à l'arrêt, elle lance sa copie.

  Un réglage fait pendant l'alerte, depuis la page du bar ou un téléphone, sur un titre déjà dans KaraFun ou en cours d'envoi, est gardé mais affiche « pas encore envoyé » (le téléphone dit de demander au bar) : il part à la fin de l'alerte si le titre n'a pas commencé, sinon règle-le dans KaraFun.

  La file ne conclut rien non plus d'après la scène figée : personne n'est sauté faute de « Je suis là » (le délai repart à zéro à la fin de l'alerte, scène libre), et un titre sorti de la file de KaraFun sans avoir été vu commencer n'est jugé qu'à la fin de l'alerte : s'il est alors sur scène, il compte comme chanté ; sinon, la file conclut comme sans alerte (passé dans KaraFun, ou retiré comme demandé).

  Limite : quand la file de KaraFun est illisible, la file garde la dernière qu'elle a pu lire, et n'y voit un titre sortir qu'à la fin de l'alerte. Un retrait demandé puis annulé (fermeture décalée, duo improvisé annulé) que KaraFun fait quand même compte alors comme un titre passé dans KaraFun si l'alerte finit plus de 20 secondes après l'annulation : le titre n'est pas rendu à son chanteur, qui peut le rechoisir.

  Spotify n'est plus coupé ni relancé d'office : utilise « ⏸ Spotify » et « ▶ Spotify ». À la fin de l'alerte, l'automatisme reprend d'après la scène que voit la file : si elle n'a pas changé (même titre, ou même silence), rien n'est refait et ton choix tient, fait avant ou pendant l'alerte ; si un autre titre est sur scène, ou si la scène s'est libérée, il agit comme pour un nouveau titre (pause) ou un nouveau silence (relance après le délai).

  Un geste fait pendant l'alerte vaut pour la scène que la file voit à ce moment. Or, pendant l'alerte, cette scène ne change que si l'état de KaraFun se lit encore (seule sa file est illisible) ; sinon elle reste celle d'avant l'alerte : un titre fini ou lancé pendant l'alerte n'est vu qu'à sa fin, et un titre chanté en entier entre deux silences ne l'est pas du tout (Spotify reste alors comme tu l'as laissé : relance-le toi-même).

  « Reconnecter » fait partie de l'alerte : rien ne change pour Spotify avant que KaraFun ait renvoyé sa file et son état (si la connexion rouverte échoue, KaraFun est déconnecté, comme sans alerte : à son retour, l'automatisme repart de ce qu'il voit).

  « Priorité » ne retire plus le titre déjà chargé, « Pas prêt » ne retire plus de KaraFun le titre d'un chanteur (son téléphone lui dit de demander au bar), ⏮ est refusé (relance le titre depuis KaraFun), et « ▶ Lancer le prochain titre » après une Battle aussi : lance-le depuis KaraFun.

  Les titres que tes gestes retirent de KaraFun (titre d'un chanteur ou d'une table partis, titre suivant du partenaire d'un duo improvisé, titres envoyés avant « Supprimer toutes les tables ») n'en partent qu'à la fin de l'alerte, sauf un titre alors sur scène, qui continue et compte comme chanté.

  Pilote alors dans KaraFun. Tant que la file de KaraFun est illisible, « J'ai vérifié la file KaraFun : reprendre » est refusé : la file ne pourrait pas y retrouver le titre, et l'enverrait une seconde fois ;

- KaraFun à l'arrêt ne renvoie rien de lui-même : l'alerte ne part pas seule. Elle a son propre bouton « Reconnecter » : la file rouvre la connexion, KaraFun renvoie sa file et son état, et l'alerte repart de zéro (un conflit de nom de quelques secondes est possible, la file redemande son nom).

  Si l'alerte revient aussitôt, KaraFun renvoie encore un titre illisible : la file attend alors une file et un état lisibles, comme à la connexion (rien ne part, la scène n'est plus suivie). Retire ce titre dans KaraFun, ou attends qu'il soit passé ;

- tout message ignoré est noté dans `journal/serveur-<date>.log` (« KaraFun : message … ignoré », une ligne par minute au plus).

  Une trame qui n'est même pas du JSON (jamais vue de KaraFun) n'y est pas : elle ne laisse qu'une ligne `connect_error` dans `journal/karafun-<date>.jsonl` et l'erreur « Message KaraFun illisible. » dans la ligne « Erreur » de « Plus » → « KaraFun » → « Diagnostic KaraFun », sans l'alerte rouge ; une trame sans nom de message est ignorée sans trace. La connexion continue.

### La mise à jour avec KaraFun échoue

Si la mise à jour de la file avec KaraFun échoue quand même, la page du bar l'affiche en haut tant qu'elle échoue (« La mise à jour avec KaraFun échoue »), et une fois dans le journal avec sa raison. Le serveur continue, mais la file ne pilote plus KaraFun tant que la mise à jour échoue ; elle réessaie toutes les 2 secondes et à chaque message de KaraFun. Pilote alors dans KaraFun.

Un geste fait pendant la panne sur la page du bar ou sur un téléphone (retirer un titre, en ajouter un, réordonner, inviter en duo, voter pour la Battle, « ⏸ Spotify »…) compte quand même : il est enregistré, sans message d'erreur, et la file le transmet à KaraFun quand la mise à jour reprend. Ne le refais donc pas.

Si la panne empêche aussi de lire l'état de KaraFun, la page du bar ne se met plus à jour et affiche « Programme arrêté ? », et les téléphones « Hors ligne » : la file tourne pourtant, et l'avis de la panne n'apparaît qu'à la reprise.

Les gestes ci-dessus comptent toujours, mais leur réponse se passe de ce qui dépend de KaraFun (l'avis d'un titre déjà chanté, le lien de la Battle), et « Sélectionner » ne retire de KaraFun aucun titre déjà chargé : le message les compte comme ignorés, retire-les dans KaraFun.

Les gestes qui doivent d'abord lire KaraFun pour décider sont alors refusés, avec un message d'erreur, sans rien changer : sur les téléphones, « Je suis là », « Pas prêt », les réglages d'un titre, « Proposer une Battle », et, pour un duo déjà chargé dans KaraFun, « Je ne chante plus ce duo » et « Chanter seul » ; au bar, « ▶ Lecture », « ⏮ Relancer depuis le début », « Réglages en direct » et les réglages d'un titre à venir, « Parti » (ou « Marquer parti »), « Table partie », « Annuler ce changement », « Annuler tous les changements manuels », « Refaire l'ordre » s'il reste un changement manuel, « Vider toutes les chansons », « Supprimer toutes les tables », « Vider » les derniers passages, le duo improvisé noté, annulé ou changé de partenaire, « Priorité » qui retire un titre chargé, et, sur un serveur Linux, « Vérifier et mettre à jour ». Réessaie-les quand la mise à jour reprend.

« Je suis là » ne peut pas attendre si la scène était déjà libre : son délai de réponse court pendant la panne, et s'il est écoulé, la personne est traitée dès la reprise comme sans réponse (le passage suivant chante d'abord, et son titre revient juste après lui). Si elle est là, « Priorité » sur son titre lui redonne la demande.

Quand la mise à jour réussit de nouveau, la page du bar l'affiche aussi (« Mise à jour avec KaraFun rétablie »), à la fin de l'alerte « Message de KaraFun illisible » s'il y en a une.

### Garder la main dans KaraFun

La connexion à KaraFun utilise la Télécommande et un protocole qui n'est pas une API publique garantie pour ce projet. Une mise à jour de KaraFun peut donc imposer des ajustements. Pendant le service, vérifie toujours l'ordre réel dans KaraFun avant de compter sur l'envoi automatique, et garde la possibilité de piloter directement depuis KaraFun.
