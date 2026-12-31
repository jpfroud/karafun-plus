# Mode hébergé

Pour un hébergeur qui fait tourner l'application pour un ou plusieurs bars, un exemplaire par bar. Installer et protéger un serveur : [DEPLOIEMENT-SERVEUR.md](../DEPLOIEMENT-SERVEUR.md). Ce mode est éteint par défaut : sans `KARAOKE_HOST_DIR`, rien n'est lu et rien ne change.

## L'allumer

1. Prépare un dossier par bar, lisible par l'utilisateur du conteneur.
2. Monte ce **dossier** dans le conteneur, en lecture seule. Ne monte pas le fichier seul : Docker garderait l'ancien après un remplacement.
3. Donne son chemin dans le conteneur par `KARAOKE_HOST_DIR`, par exemple `/app/hebergeur`. La variable demande le mode serveur, déjà réglé dans l'image.
4. Écris les réglages dans `hebergeur.json`, dans ce dossier.

La variable suffit à allumer le mode : la carte « Mise à jour » disparaît de la page du bar et `POST /api/staff/update` répond 409, puisque l'hébergeur s'en charge. `KARAOKE_UPDATE_DIR` est alors ignorée.

**Langue des sélections.** Les listes de KaraFun (« Top », playlists, styles) sont celles de son site français. Pour un bar en anglais, ajoute `KARAOKE_LANG=en` au conteneur : ce sont celles du site anglais. Cette variable marche aussi hors du mode hébergé.

## Le fichier `hebergeur.json`

```json
{
  "appName": "Mon karaoké",
  "barName": "Le Petit Bar",
  "backLink": { "text": "Mon espace", "url": "https://exemple.fr/espace" },
  "staffPhoneLink": { "text": "Ouvrir sur mon téléphone", "url": "https://exemple.fr/telephone" },
  "message": {
    "level": "info",
    "text": "Entretien mardi de 9 h à 10 h.",
    "link": { "text": "En savoir plus", "url": "https://exemple.fr/entretien" }
  },
  "serviceEndsAt": "2026-12-26T02:00:00+01:00",
  "clientAccess": {
    "open": false,
    "until": null,
    "link": { "text": "Ouvrir la soirée", "url": "https://exemple.fr/espace" }
  },
  "closeEveningLink": { "text": "Fermer la soirée", "url": "https://exemple.fr/espace" },
  "clientLink": { "text": "L’application de la file", "textEn": "The queue app", "url": "https://exemple.fr/bars" },
  "oneNight": false,
  "assistance": {
    "mode": "view",
    "until": "2026-12-26T00:15:00+01:00",
    "link": { "text": "Arrêter", "url": "https://exemple.fr/espace" }
  },
  "songAllowance": {
    "ref": "d-42",
    "max": 5,
    "used": 2,
    "link": { "text": "Ouvrir la soirée", "url": "https://exemple.fr/espace" }
  },
  "karafunPages": { "hour": "2026-12-25T21:00:00.000Z", "max": 3, "until": null }
}
```

Tout est facultatif. Un réglage absent ou `null` est éteint.

| Réglage | Forme | Sans lui |
|---|---|---|
| `appName` | texte, 40 caractères | « File karaoké » |
| `barName` | texte, 40 caractères | aucun nom |
| `backLink` | `text` (40 caractères) et `url` | aucun lien |
| `staffPhoneLink` | `text` (40 caractères) et `url` | le guide dit d'ouvrir `backLink` depuis le téléphone |
| `message.level` | `info` ou `alert` | `info` |
| `message.text` | texte, 300 caractères | aucun message |
| `message.link` | `text` (40 caractères) et `url` | message sans lien |
| `serviceEndsAt` | date ISO 8601 avec fuseau (`Z` ou `+01:00`) | aucune annonce |
| `clientAccess.open` | `true` ou `false` | accès toujours ouvert |
| `clientAccess.until` | date ISO 8601 avec fuseau | aucune heure de fin |
| `clientAccess.link` | `text` (40 caractères) et `url` | aucun lien |
| `closeEveningLink` | `text` (40 caractères) et `url` | aucun lien |
| `clientLink` | `text` et `textEn` (40 caractères, `textEn` facultatif) et `url` | aucun lien |
| `oneNight` | `true` ou `false` | soirée ordinaire |
| `assistance.mode` | `view` ou `act` | aucun bandeau |
| `assistance.until` | date ISO 8601 avec fuseau | aucun bandeau |
| `assistance.link` | `text` (40 caractères) et `url` | bandeau sans lien |
| `songAllowance.ref` | 1 à 64 lettres sans accent, chiffres, `-` ou `_` | aucune limite |
| `songAllowance.max` | nombre entier, 0 à 99 | aucune limite |
| `songAllowance.used` | nombre entier | l'application compte seule |
| `songAllowance.link` | `text` (40 caractères) et `url` | aucun lien |
| `karafunPages.hour` | heure pleine, date ISO 8601 avec fuseau | l'application compte seule : 12 lectures par heure |
| `karafunPages.max` | nombre entier, 0 à 12 | l'application compte seule |
| `karafunPages.until` | date ISO 8601 avec fuseau, ou `null` | aucun refus connu |

Une `url` commence par `https://` (ou `http://localhost`, pour un essai sur ton propre poste), tient en 500 caractères et ne contient ni nom d'utilisateur ni mot de passe.

## Ce que voit le bar

- **Nom de l'application** : en haut de la page du bar et dans le titre de son onglet. La page des clients garde ses mots ; ce nom y sert seulement sous l'icône de l'écran d'accueil, quand le bar n'a pas de nom.
- **Nom du bar** : déjà rempli, et montré aux clients. Il suit le fichier jusqu'au premier « Enregistrer » du bar dans « Nom et logo » ; ensuite, le choix du bar l'emporte toujours, même un nom vide.
- **Lien de retour** : à côté du nom de l'application.
- **Page du bar sur un téléphone** : `staffPhoneLink` mène à la page de l'hébergeur qui connecte le téléphone du bar. Il remplace le QR de l'application, qui ne suffit pas quand l'hébergeur a sa propre connexion.
- **Message** : en haut de la page. Le bar peut fermer une information, qui revient si le texte change ou si l'application redémarre. Une alerte reste tant qu'elle est dans le fichier. Avec `songAllowance.max` à 0, le message passe dans le bloc qui dit que la file attend.
- **Fin de service** : avec `clientAccess`, son heure est écrite sous le titre toute la soirée (« Soirée ouverte jusqu'à 03:58. ») ; sans lui, elle est annoncée une heure avant. Si le fichier n'a pas de `message`, une alerte paraît 15 minutes avant (« Fin dans moins de 15 minutes, à 03:58. La file est gardée. »), puis quand l'heure est passée, et se tait 12 heures après. Elle n'arrête rien et ne touche pas à la file : c'est l'hébergeur qui arrête l'application.
- **Fermer la soirée** : `closeEveningLink` paraît dans « Plus » → « Fin de soirée ». L'application ne ferme rien elle-même : le lien mène à la page de l'hébergeur. Retire-le du fichier quand aucune soirée n'est ouverte.
- **Soirée unique** (`oneNight: true`) : « Soirée unique : rien ne sera gardé. » sous l'en-tête. L'application ne supprime rien : c'est l'hébergeur qui efface l'exemplaire et ses données.
- **Assistance en cours** : « Quelqu'un vous aide en ce moment », et si cette personne regarde ou peut agir. Ce bandeau ne se ferme pas ; il disparaît à l'heure `until`.
- **Application arrêtée** : une page du bar restée ouverte affiche « Service terminé » si l'heure de fin est passée, sinon « Service injoignable », avec le lien de retour. Elle se remet à jour seule si l'application revient. Quand tu réponds à sa place à `GET /api/staff/state` par `{ "erreur": "…", "message": "…" }`, elle montre `message` (texte seul, 300 caractères) : « En veille » si `erreur` vaut `endormi` ou `reveil`, sinon « Service terminé » pour un `401`, `403` ou `404`, « Service injoignable » pour un `5xx`. Pour un `401` ou un `5xx`, un bouton « Recharger » prend la place du lien de retour ; la page ne se recharge jamais seule. Une soirée unique finie (`403`) n'a aucun bouton dans ce bandeau.

Les clients ne reçoivent que le nom du bar et, s'il n'en a pas, celui de l'application, sous l'icône de l'écran d'accueil ; et `clientLink`, s'il est réglé.

## Un lien sur le téléphone des chanteurs

`clientLink` ajoute une ligne discrète tout en bas de « Ma table », pour les personnes déjà inscrites. Elle ne paraît ni dans la file, ni dans le catalogue, ni dans une fenêtre. Un téléphone en anglais lit `textEn`, sinon `text`.

Le lien s'ouvre dans un nouvel onglet, avec l'adresse exacte du fichier : l'application n'y ajoute rien et ne dit pas d'où vient la visite. N'y mets donc ni nom ni numéro de bar.

Le bar peut le retirer : « Plus » → « Nom et logo du bar » → « Montrer ce lien aux chanteurs ». Son choix reste d'une soirée à l'autre (`data/lien-chanteurs.json`), même si tu changes le texte ou l'adresse.

## KaraFun lâché à la fermeture de la soirée

Une soirée est ouverte quand `clientAccess.open` est à `true` avec un `serviceEndsAt` à venir. Quand `open` passe ensuite à `false`, l'application se déconnecte de KaraFun en quelques secondes : un autre appareil peut s'en servir. La file est gardée, et ce qui est déjà dans KaraFun y reste.

| Situation | Effet sur KaraFun |
|---|---|
| `open` repasse à `true` | il est repris, avec le même code |
| soirée fermée pendant que l'application est arrêtée | il n'est pas repris au démarrage |
| application relancée, soirée toujours fermée | il reste déconnecté ; « Reconnecter » le reprend |
| `open` à `true` sans `serviceEndsAt` (essai du téléphone), puis à `false` | il est gardé |
| aucune soirée ouverte jusque-là (premiers pas, préparation) | il est gardé |
| `clientAccess` absent ou abîmé | rien ne change |
| `serviceEndsAt` dépassé, `open` toujours à `true` | il est gardé |

Le choix du bar l'emporte : après « Déconnecter KaraFun », une soirée qui rouvre ne le reprend pas ; après « Reconnecter », soirée fermée, il est gardé.

## Un nombre de chansons pour un essai

Avec `songAllowance`, l'application ne lance que `max` chansons en tout. Ensuite la file attend, sans rien perdre. Sans ce réglage, ou s'il est abîmé, aucune limite. Il est ignoré tant qu'une soirée est ouverte, c'est-à-dire tant que `serviceEndsAt` est à venir.

| Situation | Effet |
|---|---|
| une chanson envoyée par l'application commence | elle compte, celles de la table d'essai du guide et la Battle aussi |
| une chanson est envoyée et n'a pas commencé | elle retient une place, rendue si elle est retirée |
| limite atteinte, une chanson déjà dans KaraFun | celle en cours finit ; la suivante garde sa place et ne part ni seule, ni par « Lecture » |
| « Relancer depuis le début », ou un titre ajouté dans KaraFun lui-même | rien ne compte |
| redémarrage, « Nouvelle soirée », fin de soirée, tables supprimées | le compte reste (`data/chansons-permises.json`) |
| nouveau `ref` | le compte repart de 0 |
| `used` plus grand que le compte de l'application | c'est lui qui vaut |
| `serviceEndsAt` à venir, `max` plus grand ou réglage retiré | la file repart seule en quelques secondes, dans le même ordre |

Le bar lit « Encore 3 chansons pour tes essais. », avec le lien. S'il y a aussi un `clientAccess.link`, tout tient sur une ligne, avec ce seul lien : « Soirée pas encore ouverte. Encore 3 chansons pour tes essais. Ouvrir la soirée » (« Soirée finie. » pendant 12 heures après une soirée). À zéro, un bandeau dit que les chansons d'essai sont passées et que la file est gardée, avec le lien en bouton ; les boutons qui envoient un titre donnent la même raison. Les clients voient seulement « Petite pause. La file est gardée, elle reprend bientôt. », sans heure de passage.

`max` à 0 arrête l'accès, avant une soirée comme après. Le bandeau montre alors ton `message`, s'il y en a un, à la place de sa phrase, et un seul bouton : `songAllowance.link`, sinon le lien du message. Sans message : « La file est gardée. Elle repart dès que la soirée est ouverte. »

## Partager les lectures de KaraFun

Pour se relier, l'application lit une page du site de KaraFun. Ce site n'accepte que quelques dizaines de lectures par heure depuis une même adresse Internet, puis refuse tout jusqu'à l'heure pleine suivante. Plusieurs bars derrière la même adresse se partagent donc ce nombre : `karafunPages` dit à chacun combien il peut en faire.

- `hour` est l'heure pleine concernée, `max` les lectures permises dans cette heure, celles déjà faites comprises. Tant que le fichier parle d'une autre heure, ou si le réglage est abîmé, l'application s'en permet deux.
- `until` : KaraFun refuse cette adresse jusque-là. Le bar le traite comme un refus reçu par lui-même.
- Dès que `max` vaut 2, une lecture reste pour un clic du bar.
- Seules ces lectures sont comptées : un bar relié le reste, même avec `max` à 0.

Le bar demande une lecture de plus par `karafunPages.wants` dans son [rapport](#le-rapport-détat). Réponds en écrivant un `max` plus grand que le précédent : il lit dans les secondes qui suivent, ou à la fin du délai normal de sa relance.

| Avec `karafunPages` | Effet |
|---|---|
| application relancée, même session de KaraFun | elle se reconnecte sans lire la page, par le lien gardé dans `data/karafun-link.json` |
| lien refusé par KaraFun, code changé, « Déconnecter KaraFun » | le lien est effacé |
| KaraFun fermé | deux relances, après environ 30 secondes puis 2 minutes ; ensuite, le clic du bar |
| plus de lecture permise, ou refus de KaraFun | une page du bar ouverte lit à la place du serveur ; sinon, elle donne l'heure du prochain essai, « au plus tard » |
| recherches et listes de chansons | gardées 10 minutes et 1 heure, au lieu de 15 secondes et 1 à 2 minutes |

`data/karafun-link.json` permet de piloter le KaraFun du bar : protège-le comme le reste de `data/`. L'application ne le montre nulle part. Elle l'essaie d'abord tant que le code reste le même, quel que soit son âge ; refusé, il est effacé et la page est lue.

### Quand une page du bar lit à la place du serveur

Le serveur lit toujours d'abord. S'il voudrait lire et n'en a plus le droit, il le demande à une page du bar ouverte : elle lit la page de KaraFun avec la connexion de l'appareil qui la montre, une fois, et la lui rend. Le bar ne règle rien et ne voit que « Ouverture de la connexion à KaraFun… ». Un bar sur son propre serveur en profite aussi.

- Une seule page lit, même si plusieurs sont ouvertes. Sans réponse en dix secondes, une autre peut essayer, une fois.
- Aucune page ouverte, ou lecture ratée : la file attend comme ci-dessus. Un clic sur « Reconnecter » redemande.
- Jamais plus de douze de ces lectures par heure. Elles ne comptent pas dans `used` : elles ne viennent pas de ton adresse.
- L'assistance, les clients et l'écran de salle n'y ont pas accès.
- La page lit par un petit cadre isolé, `/karafun-reader.html`, sur l'adresse du bar : KaraFun ne voit pas cette adresse. Si ton relais ajoute son propre `X-Frame-Options` ou sa propre `Content-Security-Policy` à ce fichier, la lecture ne se fait pas et la file attend comme ci-dessus. Laisse passer ceux de l'application.
- La réponse que la page rend au serveur pèse environ 200 Ko : ton relais doit laisser passer un envoi de 900 Ko, comme pour les photos.

## Changer un réglage en marche

Écris le nouveau contenu dans un autre fichier du même dossier, puis renomme-le en `hebergeur.json`. La page du bar le montre en quelques secondes, sans redémarrage. Pour retirer un message, retire `message` du fichier.

| Situation | Effet |
|---|---|
| fichier ou dossier absent | tous les réglages sont éteints ; la carte « Mise à jour » reste cachée |
| fichier illisible, ou de plus de 16 Ko | les derniers réglages lus restent |
| une valeur abîmée | elle seule est écartée |
| texte trop long | il est coupé, avec « … » |
| clé inconnue | elle est ignorée |

Chaque problème est écrit une fois au journal du serveur, à une ligne qui commence par « Réglages de l'hébergeur ». La soirée continue dans tous les cas.

## Le guide « Premiers pas »

Sur une installation neuve, la page du bar ouvre seule un guide en huit étapes, jusqu'à la première chanson lancée. Il reprend où il en était, même sur un autre appareil. L'hébergeur peut y conduire et suivre l'avancement.

**Y conduire.** L'adresse de la page du bar, suivie de `#premiers-pas`, ouvre le guide à l'étape en cours. Pendant une soirée unique (`oneNight`), c'est le seul moyen, avec « Plus » : il ne s'ouvre pas seul.

**Annoncer l'accès des téléphones.** L'étape 4 demande de scanner un QR. Avec `clientAccess.open` à `false`, l'écran dit « Accès du téléphone en cours d'ouverture… », et montre `clientAccess.link` après 15 secondes. Le QR paraît dès que `open` passe à `true`. `clientAccess` n'ouvre ni ne ferme l'accès lui-même.

**Mettre la page du bar sur un téléphone.** L'étape 6 montre `staffPhoneLink`. Sans lui, elle dit d'ouvrir `backLink` depuis le téléphone ; sans aucun des deux, elle montre le QR de l'application. Elle se coche seule dès que la page du bar s'ouvre sur un téléphone, où elle propose alors une icône pour l'écran d'accueil. L'icône reprend l'adresse de la page, avec la clé du bar : ta connexion reste demandée.

**Ouvrir une soirée.** Avec un `clientAccess.link` et sans `serviceEndsAt` à venir, aucune soirée n'est ouverte : le dernier écran du guide montre ce lien à côté de « Terminer », « à faire quand les clients arrivent », et la page du bar affiche « Soirée pas encore ouverte » avec le lien, sauf si le bloc des chansons permises montre déjà un bouton. Avec un `serviceEndsAt` à venir, elle affiche « Soirée ouverte jusqu'à… ». `open` n'y change rien.

**Imprimer les QR.** L'hébergeur répond de leur adresse : la page d'impression ne demande aucune vérification.

**Suivre l'avancement.** `GET /api/staff/first-steps`, avec la clé du bar dans l'en-tête `x-staff-key` :

```json
{ "done": false, "step": "settings", "karafun": "connected" }
```

| Champ | Valeurs |
|---|---|
| `done` | `true` quand le guide est terminé ou passé, et pour un bar qui servait déjà avant lui |
| `step` | `where` (où est KaraFun), `remote` (Télécommande), `settings` (réglages), `try` (essai au téléphone), `launch` (lancer la soirée), `phone` (page du bar sur un téléphone), `welcome` (accueil des clients), `ready` (c'est prêt) |
| `karafun` | `never` (aucun code n'a jamais marché), `connected` ou `lost` (coupé, ou déconnecté exprès) |

La réponse ne contient ni code KaraFun, ni prénom, ni titre. Un guide rouvert plus tard garde `done` à `true`, et `step` suit l'écran.

## Les QR imprimés une seule fois

Le bar imprime les QR de ses tables une fois, et ils marchent à chaque soirée. Son adresse ne doit donc jamais changer. Une soirée unique (`oneNight`) n'en propose pas.

**Ce que ton entrée laisse passer.** Comme `/t/…`, sans connexion : les adresses `/q/<table>/<jeton>`, et `POST /api/table/scan`. La page charge aussi `/app.css` et le logo du bar.

**Soirée pas encore ouverte.** Avec `clientAccess.open` à `false`, le téléphone lit « Le karaoké n’a pas encore commencé. », avec le nom et le logo du bar. La page redemande toutes les 20 à 30 secondes, seulement quand elle est à l'écran, et s'ouvre seule.

**Répondre sans réveiller l'application.** Ton entrée peut dire elle-même la même phrase quand aucune soirée n'est ouverte :

- à l'ouverture d'une adresse `/q/…`, une page à toi, qui se recharge toute seule à la même adresse ;
- à `POST /api/table/scan`, une page étant déjà ouverte : `409` et ce JSON.

```json
{ "code": "NOT_OPEN", "error": "Le karaoké n’a pas encore commencé.", "bar": { "name": "Le Petit Bar", "logo": null, "next": "2027-01-08T21:00:00+01:00" } }
```

**La soirée se ferme, des téléphones sont encore ouverts.** Ton entrée leur répond à la place de l'application, à chaque lecture de `GET /api/state` et à chaque geste. La page reconnaît ces trois réponses, et elles seulement :

| Réponse | Quand |
|---|---|
| `409` `{ "code": "NOT_OPEN" }` | aucune soirée ouverte ; l'application la donne aussi au scan d'un QR |
| `403` `{ "erreur": "pas_commence" }` | le bar existe, sa soirée n'est pas ouverte |
| `404` `{ "erreur": "karaoke_ferme" }` | plus de karaoké à cette adresse |

- Le téléphone écrit alors « Le karaoké n’est pas ouvert pour le moment. » à la place de toute la page : plus de « Je suis là », d'heure ni de « Hors ligne ». Il ne demande plus rien au chanteur et ne vibre plus.
- `"finished": true`, au premier niveau : une soirée vient de finir. Le téléphone écrit « Le karaoké est fini pour ce soir. » L'application le met pendant 12 heures après la fermeture d'une soirée (`clientAccess.open` à `true` avec un `serviceEndsAt`, puis `false`) ; un essai sans fin de service n'en est pas une.
- `"next"`, au premier niveau ou dans `bar` : le prochain karaoké, écrit dessous.
- La page redemande toutes les 20 secondes, quand elle est à l'écran, et reprend seule à la réouverture, avec ses chanteurs.
- Un `403` ou un `404` sans ces mots garde son sens d'avant : lien périmé, ou panne.

**Le prochain karaoké.** `bar.next` est la date réglée par le bar ([guide du bar](../GUIDE-BAR.md#prochain-karaoké)), avec le décalage de son heure. Le téléphone et l'écran de salle l'écrivent en toutes lettres, dans leur langue. Absente ou `null` : rien ne s'affiche.

- **Application endormie : donne la date toi-même.** Prends `nextEvening` dans le dernier [rapport d'état](#le-rapport-détat) avant de l'endormir. Elle vaut pour une seule soirée : l'application, réveillée, donne la suivante.
- **N'affiche jamais une date passée**, dans une page à toi : compare-la à l'heure qu'il est. Les pages de l'application le font déjà.
- Laisse passer `GET /next-evening.js`, sans connexion : il écrit la date. Sans lui, les pages marchent, sans la date.

**Garder.** La liste et le secret du bar sont dans `data/qr-tables.json` : un exemplaire refait sans ce fichier rend inutiles tous les QR déjà collés. L'adresse d'un QR vaut un accès : ne l'écris pas dans tes journaux.

## « Déjà chantées »

Le téléphone d'un habitué retrouve les chansons qu'il a chantées dans ce bar, d'une soirée à l'autre.

**Ce que ton entrée laisse passer.** Comme `/t/…`, sans connexion :

- la page `/deja-chantees`, avec `/app.css` ;
- `GET /api/table/sung` et `GET /api/table/sung/link` ;
- `POST /api/table/sung/look`, `/link`, `/remove`, `/forget`, `/split`, `/keep` et `/icon` ;
- `POST /api/table/person/return` et `/again`, pour le retour d'une personne notée partie ;
- `POST /api/table/known/ask`, `/keep`, `/look`, `/find`, `/back`, `/undo`, `/same` et `/remove`, pour inscrire qui revient et « Te retrouver aussi sur un autre téléphone ? ».

Si ton entrée pose un en-tête `Permissions-Policy`, laisse `publickey-credentials-get` et `publickey-credentials-create` à la page. Une clé ne vaut que pour l'adresse publique où elle a été créée : change cette adresse, et plus personne n'est reconnu ainsi. Donne à chaque bar son propre nom d'hôte.

Le cookie `karaoke_device` reconnaît le téléphone et dure un an. Le secret du lien suit un `#` : il n'arrive jamais dans l'adresse demandée. Il est dans le corps des envois `look` et `link` : n'écris pas ces corps dans tes journaux.

**Ce qui est gardé d'un chanteur**, dans `data/deja-chantees/` : l'empreinte de son téléphone, ses cinq derniers prénoms (dès l'inscription, même sans chanter), les soirs où il a chanté, les titres, les artistes, la date de la dernière fois, le secret de son lien, les fiches que le bar a réunies et, pour qui l'a accepté, la clé publique que son téléphone a créée (ni visage, ni empreinte, ni code). Ni table, ni adresse. Le bar voit les prénoms, les soirées et les chansons dans « Repères » → « Habitués » (`/api/staff/regular…`, avec la clé du bar). Tout s'efface après douze mois sans visite, ou plus tôt par le bar ou par le chanteur. S'il touche « Ne plus rien garder », seule reste l'empreinte de son téléphone, avec ce refus ; une liste qu'il partage par son lien personnel reste à l'autre téléphone. Le [rapport d'état](#le-rapport-détat) n'en dit rien.

Une soirée unique (`oneNight`) n'a ni « Déjà chantées », ni « Habitués ». Une démonstration (`--demo`) les a, avec douze habitués fictifs, en mémoire seulement : tout s'efface avec elle, et le cookie n'y dure que 12 heures. Un exemplaire refait sans `data/deja-chantees/` les perd toutes.

## Le rapport d'état

`GET /api/staff/report`, avec la clé du bar dans l'en-tête `x-staff-key`, dit où en est le bar : `200` et un objet JSON, `403` sans la clé. Un bar sur son propre serveur a la même lecture ; en mode PC, la route n'existe pas (`404`). La lire ne change rien et ne compte pas comme une activité.

Il ne contient que des nombres, des dates, des états et des réglages. Jamais un prénom, un nom de table, un titre, une adresse, un code, un compte ni le texte d'une erreur.

| Champ | Sens |
|---|---|
| `format` | `1` ; change seulement si un champ change de sens |
| `sentAt`, `startedAt`, `version`, `mode` | heure du rapport, démarrage de l'application, sa version, `server` |
| `karafun`, `persistence` | mêmes mots que `/readyz` |
| `activity` | `playing` (un titre est en scène, `null` sans KaraFun), `lastSongAt`, `lastAt` (dernier vrai geste ; une page qui se relit seule n'en est pas un) |
| `evening` | la soirée en cours, ou `null` : `id`, `startedAt`, `closingAt`, `tables`, `present`, `waiting`, `sung` |
| `nextEvening` | le prochain karaoké réglé par le bar, `2027-01-08T21:00:00+01:00` par exemple ; clé absente si rien n'est réglé |
| `past` | les dix dernières soirées finies : `id`, `startedAt`, `endedAt`, `people`, `sung` |
| `update`, `order` | rien à proposer : l'hébergeur tient la version. Sur le serveur du bar, `possible`, `phase` et `offers` de la carte « Mise à jour », et l'installation demandée par le [suivi à distance](ARCHITECTURE.md) |
| `options` | chaque option du bar : `value` ce soir, `factory` d'usine, `barDefault` enregistrée par le bar |
| `tonight` | `auto`, `autoPlay`, `duoOnly` |
| `karafunTells` | ce que KaraFun transmet de ses réglages et de ses droits, ou `null` |
| `firstSteps` | où en est le guide, et ce que le bar a coché lui-même (`confirmed`) |
| `alerts` | clés des alertes visibles : `rotation`, `admin`, `guests`, `askOptions`, `permission`, `persistence`, `recovered`, `sync`, `evening` |
| `errors` | pannes des sept derniers jours : `code`, `at` (la dernière), `count` |
| `bugs` | erreurs du programme des sept derniers jours, vingt au plus : [les pépins](#les-pépins) |
| `assist` | `1` : cette version connaît l'assistance ; absent hors du mode hébergé |
| `songAllowance` | `{ "ref", "used" }` : chansons comptées pour ce `ref` ; `null` si aucune limite n'a jamais été lue. La clé est toujours là |
| `karafunPages` | lectures de la page de KaraFun : `hour` (heure pleine), `used` (faites dans cette heure), `refusedUntil` (fin d'un refus, ou `null`) et `wants`. La clé dit que cette version suit `karafunPages` ; absente hors du mode hébergé |
| `karafunPages.wants` | l'application voudrait lire et n'en a plus le droit. `first` : le bar vient de cliquer, ou une soirée est ouverte et KaraFun n'a pas encore été relié ; `retry` : les autres essais automatiques ; sinon `null`, aussi pendant un refus |
| `karafunPages.browser` | `{ "read", "failed" }` : lectures faites par une page du bar dans l'heure pleine en cours, réussies et ratées. KaraFun trouvé fermé est une lecture réussie. La clé dit que cette version sait le demander |

- Une valeur que l'application ne connaît pas vaut `null`, jamais 0. Une clé inconnue s'ignore.
- Une soirée commence à la première personne inscrite ou au premier titre, pas quand le bar prépare ses tables. Elle finit le matin, comme la fin automatique.
- « En solo » n'est pas comptée dans `tables`, la table d'essai du guide ne compte nulle part.
- La dernière activité, les soirées passées, les pannes et les pépins sont gardés dans `data/suivi.json`.

### Les pépins

Un pépin est une erreur du programme, reconnue à sa signature : `{ "id", "where", "kind", "at", "count", "firstAt", "lastAt", "system" }`. Jamais le texte de l'erreur, ni une adresse, ni ce que quelqu'un a écrit.

| Champ | Sens |
|---|---|
| `where` | `server` (arrêt imprévu, demande finie en erreur interne, panne de la mise à jour avec KaraFun), `bar` ou `singer` (la page), `karafun` (demande refusée) |
| `kind` | nom de l'erreur, sorte de demande refusée par KaraFun ; lettres et chiffres seulement |
| `at` | fichier de l'application et ligne, ou `null` : KaraFun n'en a pas |
| `system` | téléphone ou ordinateur de la page : `ios`, `android`, `windows`, `mac`, `other` ; sinon `null` |
| `id` | empreinte de `where`, `kind` et `at` |

Les pages chargent `public/page-errors.js`, qui envoie à `POST /api/page-error` la sorte, le fichier et la ligne. Au plus cinq erreurs par page ouverte, et soixante par heure pour les clients comme pour le bar ; un fichier, une ligne ou une sorte inconnus sont refusés. Huit pépins sont gardés par `where`. La page de l'assistance n'envoie rien.

## Le relevé d'une soirée

`GET /api/staff/evening-record?id=<id>`, avec la clé du bar, rend une soirée sans nommer personne. `id` vient de `evening.id` ou de `past[].id` du rapport ; il ne change pas après un redémarrage. `404` si la soirée n'est plus là, et toujours pour une démonstration ou un espace d'un seul soir (`oneNight`), dont rien n'est gardé. La lire ne change rien et ne compte pas comme une activité.

| Champ | Sens |
|---|---|
| `format`, `version` | `karaoke-evening-record`, `1` |
| `app` | version de l'application qui a fait le relevé |
| `evening` | `id`, `timezone`, `startedAt`, `endedAt`, `complete` (`false` : elle peut continuer) |
| `tables` | `key` (`T1`…) et `individual` : « En solo », où chacun est seul |
| `events` | les lignes du journal, assez pour rejouer la soirée avec `test/rejeu-soiree.js` ; `null` si le relevé dépasse 2 Mo |
| `review` | le bilan, en nombres |

**Ce qui passe.** `evening-record.js` tient la liste (`LINES`) de chaque sorte de ligne et de ses champs ; le reste ne sort pas. Les personnes deviennent `S01`, les tables `T1`, les chansons 1, 2, 3 ; les demandes et les votes sont renumérotés. Jamais un prénom, un titre, un artiste, le vrai numéro d'une chanson, un nom de table, un repère, un code ni un texte libre. Une nouvelle ligne du journal ne sort qu'une fois ajoutée à cette liste. La table d'essai du guide n'y est pas.

**Le bilan.** Les durées sont en minutes, `at` compte depuis le début de la soirée, une valeur inconnue vaut `null`. Les attentes et l'équilibre (`balance`) sont ceux de la page des statistiques.

| `anomalies[].kind` | Sens, et `value` |
|---|---|
| `long-wait` | attente plus longue que le plus long tour de la file, et de plus de dix minutes ; minutes |
| `passed-over` | quelqu'un attendait son premier passage pendant qu'une même personne passait au moins deux fois ; nombre de passages |
| `back-to-back` | la même personne sous l'écart réglé, alors que quelqu'un de plus reposé attendait ; chansons entre les deux |
| `left-unsung` | parti ou retiré sans avoir chanté, après avoir demandé ; minutes d'attente |
| `silence` | plus de deux minutes sans chanson, file non vide, KaraFun relié, lecture automatique allumée ; minutes |
| `unsent` | titre perdu ou resté à vérifier dans KaraFun ; 1 |
| `unbalanced` | équilibre sous 0,7 pour au moins cinq personnes ; l'équilibre |

`corrections` dit chaque changement du bar : `up`, `down`, `priority`, `remove`, `table`, `clear`, `recalculate`, `settings`. `why` est déduit des nombres du moment, jamais demandé : `never-sang`, `waited-longest`, `fewer-songs`, `favour`, `duo`, `table`, `unknown`. `undone` : le bar est revenu dessus. Deux cents lignes au plus pour chaque liste.

## Écran de salle

Le bar peut allumer un écran que toute la salle lit : qui chante, qui suit, vers quelle heure ([guide du bar](../GUIDE-BAR.md#écran-de-salle)). Rien à régler dans `hebergeur.json`, mais ton relais doit laisser passer ces chemins, sur l'adresse des clients comme sur celle du bar :

| Chemin | Rôle |
|---|---|
| `GET /ecran`, `GET /ecran.js`, `GET /next-evening.js`, `GET /icon-192.png` | la page, sans secret |
| `POST /api/ecran/code` | l'écran demande son code de quatre lettres |
| `GET /api/ecran` | ce qu'il montre, relu toutes les quatre secondes |
| `GET /api/ecran/qr.svg` | le QR de l'événement privé, s'il est allumé |
| `GET /logo/*` | le logo du bar |

- **Laisse-les ouverts hors soirée aussi.** Avec `clientAccess.open` à `false`, l'écran dit « À bientôt » dès que la chanson en cours est finie, et n'annonce plus personne. Si ton relais coupe l'adresse, il garde sa dernière image dix minutes, avec « Connexion perdue ».
- **Application endormie : réponds toi-même.** À `GET /api/ecran` (et, si tu peux, à `POST /api/ecran/code`), le même `409` que pour [les QR imprimés une seule fois](#les-qr-imprimés-une-seule-fois) : `{ "code": "NOT_OPEN", "bar": { "name": "Le Petit Bar", "next": "2027-01-08T21:00:00+01:00" } }`. L'écran dit « À bientôt » avec le nom du bar et le [prochain karaoké](#les-qr-imprimés-une-seule-fois), redemande toutes les 20 à 30 secondes, et reprend seul à l'ouverture. Laisse passer `GET /ecran` et `GET /ecran.js`, ou sers-les : une page déjà ouverte n'en a plus besoin.
- **Transmets les cookies.** L'écran est reconnu par `karaoke_ecran` (`HttpOnly`, `Secure`, `SameSite=Strict`). Ce témoin n'ouvre rien d'autre, et ne vaut rien avant que le bar ait tapé le code.
- **Transmets l'adresse de l'appareil** (`KARAOKE_CLIENT_IP_HEADER`) : dix codes par minute et par appareil, soixante en tout. Sans elle, tous les appareils n'en font qu'un.
- Un code refusé, éteint ou inconnu répond `403` en JSON (`state` : `off` ou `none`) : ne le remplace pas par ta propre page.
- L'assistance n'a pas accès à l'écran, ni à ses réglages.

## Assistance

L'hébergeur peut présenter la page du bar à quelqu'un qui l'aide, sans lui donner la clé. Il ajoute à chaque requête l'en-tête `X-Karaoke-Assist` :

| Valeur | Effet |
|---|---|
| `view` | regarder : la page, ses fichiers et son état |
| `act` | regarder et agir : les gestes de la liste ci-dessous |
| autre valeur | `403`, code `ASSIST_MODE` |

**Ce que l'hébergeur garantit.** Il ajoute l'en-tête lui-même et retire celui qui viendrait du navigateur. Il n'envoie jamais `X-Karaoke-Staff-Entry` ni la clé du bar en même temps. Il vérifie d'abord `"assist": 1` dans le rapport : une version plus ancienne ignorerait l'en-tête. Il reconnaît la personne, a l'accord du bar, remplit `assistance` dans `hebergeur.json` et arrête à l'heure dite : l'application ne coupe rien à `until`.

**Conditions.** L'en-tête compte seulement sur le port du bar, avec l'hôte de `KARAOKE_STAFF_URL`, depuis un relais de `KARAOKE_TRUSTED_PROXIES`. Ailleurs, il est ignoré. Il l'emporte sur la clé du bar, qui n'ajoute rien.

**Regarder** ouvre `/`, `/staff`, `/app.css`, `/bar-logo.js`, `/icon-180.png`, `/icon-192.png`, `/logo/*`, `/bar-icon/*` et `/api/staff/state`, en `GET` et `HEAD`. Le reste répond `403`, code `ASSIST_VIEW`.

**Agir** ajoute ces `POST` de `/api/staff/` :

| Geste | Routes |
|---|---|
| réglages de la soirée, sauf Spotify, l'adresse des QR et « Nouvelle soirée automatique le matin » | `settings` |
| heure de fermeture | `closing` |
| commandes de KaraFun : lecture, suivant, relance, absent, retrait, tonalité, tempo, volumes | `kf` |
| file | `move`, `remove`, `remove-many`, `/api/staff/songs-too-long/remove`, `/api/staff/song/settings`, `queue-recalculate`, `queue-optimize`, `manual-change-undo`, `priority-undo`, `reconcile-pending` |
| nom et taille d'une table qui existe | `/api/staff/table/rename`, `table` |

Le reste répond `403`, code `ASSIST_REFUSED` : nouvelle soirée, connexion à KaraFun, QR, invitations, Spotify, mise à jour, exports. Un geste envoyé par la page d'un autre site l'est aussi : `Sec-Fetch-Site` vaut `same-origin` ou, s'il manque, `Origin` est absent ou celui de la page du bar. Le relais transmet donc ces deux en-têtes tels quels.

Un geste répond `{ "ok": true }`, ou `{ "ok": false, "message": "…", "code": null }`. Il est écrit au journal de la soirée, sans son contenu, et ne compte pas comme une activité du bar.

**L'état envoyé** ne contient ni code, ni compte KaraFun ou Spotify, ni clé, ni adresse, ni note privée, ni photo, ni journal. Les prénoms, les noms de tables et les titres de la file y sont : l'accord demandé au bar doit le dire.

**La page** dit « Vous regardez » ou « Vous agissez à la place du bar », et cache ce qui est refusé. Le message « Tout est prêt : lance … » n'y paraît que pour qui peut agir, sans sa croix.
