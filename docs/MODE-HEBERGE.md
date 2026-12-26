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
  "message": {
    "level": "info",
    "text": "Entretien mardi de 9 h à 10 h.",
    "link": { "text": "En savoir plus", "url": "https://exemple.fr/entretien" }
  },
  "serviceEndsAt": "2026-12-26T02:00:00+01:00",
  "oneNight": false
}
```

Tout est facultatif. Un réglage absent ou `null` est éteint.

| Réglage | Forme | Sans lui |
|---|---|---|
| `appName` | texte, 40 caractères | « File karaoké » |
| `barName` | texte, 40 caractères | aucun nom |
| `backLink` | `text` (40 caractères) et `url` | aucun lien |
| `message.level` | `info` ou `alert` | `info` |
| `message.text` | texte, 300 caractères | aucun message |
| `message.link` | `text` (40 caractères) et `url` | message sans lien |
| `serviceEndsAt` | date ISO 8601 avec fuseau (`Z` ou `+01:00`) | aucune annonce |
| `oneNight` | `true` ou `false` | soirée ordinaire |

Une `url` commence par `https://`, tient en 500 caractères et ne contient ni nom d'utilisateur ni mot de passe.

## Ce que voit le bar

- **Nom de l'application** : en haut de la page du bar et dans le titre de son onglet. La page des clients garde ses mots.
- **Nom du bar** : déjà rempli, et montré aux clients. Il suit le fichier jusqu'au premier « Enregistrer » du bar dans « Nom et logo » ; ensuite, le choix du bar l'emporte toujours, même un nom vide.
- **Lien de retour** : à côté du nom de l'application.
- **Message** : en haut de la page. Le bar peut fermer une information, qui revient si le texte change ou si l'application redémarre. Une alerte reste tant qu'elle est dans le fichier.
- **Fin de service** : annoncée une heure avant, avec son heure. L'annonce change de ton 15 minutes avant, puis quand l'heure est passée, et se tait 12 heures après. Elle n'arrête rien et ne touche pas à la file : c'est l'hébergeur qui arrête l'application.
- **Soirée unique** (`oneNight: true`) : « Soirée unique : rien ne sera gardé. » sous l'en-tête. L'application ne supprime rien : c'est l'hébergeur qui efface l'exemplaire et ses données.
- **Application arrêtée** : une page du bar restée ouverte affiche « Service terminé » si l'heure de fin est passée, sinon « Service injoignable », avec le lien de retour. Elle se remet à jour seule si l'application revient.

Les clients ne reçoivent que le nom du bar.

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
