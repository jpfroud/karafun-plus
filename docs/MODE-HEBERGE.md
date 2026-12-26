# Mode hébergé

Pour un hébergeur qui fait tourner l'application pour un ou plusieurs bars, un exemplaire par bar. Installer et protéger un serveur : [DEPLOIEMENT-SERVEUR.md](../DEPLOIEMENT-SERVEUR.md). Ce mode est éteint par défaut : sans `KARAOKE_HOST_DIR`, rien n'est lu et rien ne change.

## L'allumer

1. Prépare un dossier par bar, lisible par l'utilisateur du conteneur.
2. Monte ce **dossier** dans le conteneur, en lecture seule. Ne monte pas le fichier seul : Docker garderait l'ancien après un remplacement.
3. Donne son chemin dans le conteneur par `KARAOKE_HOST_DIR`, par exemple `/app/hebergeur`. La variable demande le mode serveur, déjà réglé dans l'image.
4. Écris les réglages dans `hebergeur.json`, dans ce dossier.

La variable suffit à allumer le mode : la carte « Mise à jour » disparaît de la page du bar et `POST /api/staff/update` répond 409, puisque l'hébergeur s'en charge. `KARAOKE_UPDATE_DIR` est alors ignorée.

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
  "oneNight": false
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
| `oneNight` | `true` ou `false` | soirée ordinaire |

Une `url` commence par `https://` (ou `http://localhost`, pour un essai sur ton propre poste), tient en 500 caractères et ne contient ni nom d'utilisateur ni mot de passe.

## Ce que voit le bar

- **Nom de l'application** : en haut de la page du bar et dans le titre de son onglet. La page des clients garde ses mots.
- **Nom du bar** : déjà rempli, et montré aux clients. Il suit le fichier jusqu'au premier « Enregistrer » du bar dans « Nom et logo » ; ensuite, le choix du bar l'emporte toujours, même un nom vide.
- **Lien de retour** : à côté du nom de l'application.
- **Page du bar sur un téléphone** : `staffPhoneLink` mène à la page de l'hébergeur qui connecte le téléphone du bar. Il remplace le QR de l'application, qui ne suffit pas quand l'hébergeur a sa propre connexion.
- **Message** : en haut de la page. Le bar peut fermer une information, qui revient si le texte change ou si l'application redémarre. Une alerte reste tant qu'elle est dans le fichier.
- **Fin de service** : annoncée une heure avant, avec son heure. L'annonce change de ton 15 minutes avant, puis quand l'heure est passée, et se tait 12 heures après. Elle n'arrête rien et ne touche pas à la file : c'est l'hébergeur qui arrête l'application.
- **Fermer la soirée** : `closeEveningLink` paraît dans « Plus » → « Fin de soirée ». L'application ne ferme rien elle-même : le lien mène à la page de l'hébergeur. Retire-le du fichier quand aucune soirée n'est ouverte.
- **Soirée unique** (`oneNight: true`) : « Soirée unique : rien ne sera gardé. » sous l'en-tête. L'application ne supprime rien : c'est l'hébergeur qui efface l'exemplaire et ses données.
- **Application arrêtée** : une page du bar restée ouverte affiche « Service terminé » si l'heure de fin est passée, sinon « Service injoignable », avec le lien de retour. Elle se remet à jour seule si l'application revient.

Les clients ne reçoivent que le nom du bar.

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

**Ouvrir une soirée.** Avec un `clientAccess.link` et sans `serviceEndsAt` à venir, aucune soirée n'est ouverte : le dernier écran du guide montre ce lien à côté de « Terminer », « à faire quand vos clients arrivent », et la page du bar affiche « Soirée pas encore ouverte » avec le lien. Avec un `serviceEndsAt` à venir, elle affiche « Soirée ouverte jusqu'à… ». `open` n'y change rien.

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
