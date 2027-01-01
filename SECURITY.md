# Politique de sécurité

## Signaler une faille

Ne pas ouvrir d'issue publique. Utiliser le signalement privé de GitHub :
**Security → Report a vulnerability**, ou directement
https://github.com/jpfroud/karafun-plus/security/advisories/new. Décrire la
version touchée (page du bar, carte « Mise à jour »), le mode (kit Windows ou
serveur Linux), les étapes pour reproduire et l'impact. Ne joindre ni code de
télécommande KaraFun, ni clé du bar, ni export de soirée avec des prénoms.

Le mainteneur répond dans le fil du signalement, corrige dans une nouvelle
release, puis publie l'avis de sécurité une fois la correction disponible.

## Versions maintenues

Seule la **dernière release** reçoit les correctifs. Une version plus ancienne
reste installable par le retour à une version précédente (carte
« Mise à jour », `DEPLOIEMENT-SERVEUR.md`, section 17) pour contourner un
défaut, jamais comme solution durable. Une release retirée pour une faille est
marquée « Pre-release » sur GitHub : l'agent de mise à jour du VPS ne la propose
plus et refuse de l'installer.

## Ce qui est automatisé

| Domaine | Mise en place | Où |
|---|---|---|
| Dépendances npm (application et `tools/lint`), [outils de la CI](#outils-de-la-ci), actions, images Docker | Dependabot chaque jour, une heure par écosystème (actions : le lundi), alertes de sécurité aussitôt ; délai de 7 jours avant d'adopter une nouvelle version (une version piégée est souvent retirée entre-temps) | `.github/dependabot.yml` |
| Nouvelles LTS, fins de support, nouveau KaraFun | Veille chaque jour : une seule issue, assignée au propriétaire du dépôt (ci-dessous) | `.github/workflows/veille-versions.yml` |
| Correctifs mineurs | Fusion automatique, seulement quand la branche exige « Tests OK » et « Sécurité OK » et qu'ils sont verts, et que GitHub a créé et signé chaque commit de la PR pour Dependabot (sinon la fusion est retirée) ; jamais pour une version majeure, Socket.IO et sa pile (Engine.IO, ws, xmlhttprequest-ssl), une image du `Dockerfile` dont le diff change autre chose que ses empreintes, une image d'un `compose.yaml` (Caddy, outils de la CI) dont le diff change autre chose que sa version et son empreinte, un diff d'image qui n'a pas pu être lu, ni les actions GitHub, que la publication exécute avec ses droits d'écriture (une PR qui ne change que `.github/` ne lance pas ce workflow : elle attend une relecture, sans commentaire) | `.github/workflows/dependabot-auto-merge.yml` |
| Liaison avec KaraFun | Chaque jour : l'application se relie à un vrai KaraFun, sur un Windows et sur un Mac de GitHub ([ci-dessous](#liaison-quotidienne-avec-karafun)) | `.github/workflows/essai-karafun-windows.yml`, `.github/workflows/essai-karafun-mac.yml` |
| Versions d'entretien | Chaque nuit : une version de correctif sort seule quand rien de livré n'a changé à part des mises à jour de dépendances ([ci-dessous](#versions-dentretien)) | `.github/workflows/version-entretien.yml` |
| Entretien | Toutes les trois heures : une analyse ou une suite d'essais en échec est relancée une fois ; ce qui attend une personne tient dans une seule issue ([ci-dessous](#ce-qui-attend-une-personne)) | `.github/workflows/entretien.yml` |
| Code | CodeQL (JavaScript, Python, workflows, anciennes sources Java de `solver/`), requêtes `security-extended`, chaque PR et chaque lundi | `.github/workflows/codeql.yml` |
| JavaScript | ESLint, règles de correction seulement (`npm run lint`), à chaque PR | `.github/workflows/ci.yml`, `tools/lint/eslint.config.js` |
| Dépendances ajoutées par une PR | Revue des dépendances : refus d'une version vulnérable (gravité moyenne ou plus) | `.github/workflows/securite.yml` |
| Dépendances de production | `npm audit --omit=dev --audit-level=high` | `.github/workflows/securite.yml` |
| Dépôt et image | Trivy : dépendances, secrets, `Dockerfile`, image construite ; refus d'une faille élevée ou critique corrigeable | `.github/workflows/securite.yml` |
| Image déjà publiée | Trivy sur `ghcr.io/jpfroud/karafun-plus:latest` chaque lundi : un échec demande une nouvelle release | `.github/workflows/securite.yml` |
| Workflows | zizmor (injections, droits, déclencheurs, caches) et actionlint | `.github/workflows/securite.yml`, `.github/workflows/ci.yml` |
| Bonnes pratiques | OpenSSF Scorecard chaque semaine | `.github/workflows/scorecard.yml` |
| Régressions de ces règles | `node test/workflows.test.js` (suite hors ligne) | `test/workflows.test.js` |

## Captures du guide

Le guide « Premiers pas » montre des écrans de KaraFun, qui se met à jour souvent.

- **Qui prévient.** La veille des versions lit chaque jour le numéro que porte l'adresse
  officielle de téléchargement de KaraFun et de KaraFun Stage, pour Windows et pour Mac,
  sans rien télécharger, et le compare à `scripts/guide-captures.json`. Même issue et même
  échec qu'au-dessous quand une adresse devient illisible, sans délai de 7 jours.
- **La fiche.** Une ligne par image de `public/guide` : logiciel, système, version, date
  et empreinte. `test/guide-captures.test.js` refuse une image sans fiche, ou changée sans
  elle.
- **À une alerte.** Sur un PC Windows où KaraFun et KaraFun Stage sont ouverts et à jour,
  `python scripts/captures/karafun.py` photographie les bons écrans, dit quelles images ont
  changé et montre une planche avant/après. Avec `--enregistrer`, il refait ces images, le
  code et le QR masqués, et met la fiche à jour ; une image revue sans changement prend
  aussi la nouvelle version. Il ne prend pas la souris, ne change aucun réglage et referme
  ce qu'il ouvre ; KaraFun passe devant quelques secondes. L'écran « Participants » demande
  File karaoké relié à KaraFun Stage, sa case cochée ; « Permissions », une seule case
  cochée dans Stage. Regarder la planche avant d'envoyer,
  et vérifier les zones entourées (`marks` de `public/first-steps.js`) des images changées.
- **La fiche à imprimer.** Les PDF de `public/` montrent les mêmes images : après une image
  refaite, `node scripts/fiche-karafun.js <dossier>` les refait ; relire les pages écrites
  dans ce dossier. `test/fiche-karafun.test.js` échoue tant que ce n'est pas fait.
- **KaraFun sur Mac.** Lancer à la main le workflow « Essai KaraFun Mac », case « Avec les photos » cochée : il ouvre KaraFun sur un
  Mac de GitHub, sans compte, et le photographie. `scripts/captures/mac.py` recadre ces photos,
  masque le code et met la fiche à jour. KaraFun Stage y exige un compte : le guide n'a pas
  d'images de lui sur Mac.
- **Ce qu'elle ne voit pas.** Un changement fait par KaraFun sur ses serveurs, sans nouvelle
  version du logiciel. La liaison quotidienne, ci-dessous, en voit une partie.

## Liaison quotidienne avec KaraFun

Les workflows « Essai KaraFun Windows » et « Essai KaraFun Mac » ouvrent chaque jour la dernière
version de KaraFun sur une machine de GitHub, sans compte. Le même `scripts/mac/essai-liaison.js` y
relie l'application : chercher, ajouter, lancer, passer et retirer une chanson. Aucun ne dépend du PC
de quelqu'un.

- **À la demande.** Chacun se lance à la main sur n'importe quelle branche. Celui de Windows se
  lance aussi sur une PR qui change `karafun.js`. Aucun n'est exigé pour fusionner : KaraFun en panne
  ne bloque personne.
- **Ce qu'il dit.** Chaque étape, réussie ou non, est en tête de la page de l'exécution. Le code de
  la télécommande n'y paraît jamais, ni sur les photos de Windows, prises après un échec ou à la
  main et effacées après un jour.
- **Un échec** est relancé une fois ; au second, l'issue « Entretien » dit lequel, de KaraFun pour
  Windows ou pour Mac, ne marche plus et quoi faire avant la prochaine soirée. Elle reste jusqu'au
  prochain essai réussi. Un KaraFun qui refuse l'adresse de GitHub compte comme un échec : la liaison
  n'a pas été vérifiée.
- **Ce qu'il ne voit pas.** KaraFun Stage, un compte abonné, le son et l'image, ni une file de
  plusieurs chansons : sans abonnement, KaraFun n'en accepte qu'une à la fois. L'essai donne à KaraFun la
  vraie place de la chanson : sans compte, KaraFun pour Mac 2.19 ignore la position 99999 que l'application
  envoie pour « à la fin ».

## Règle de la dernière LTS

Le dépôt reste sur la dernière LTS de ses outils (décision du mainteneur, 6 novembre 2026).

| Outil | Version visée | Où elle se lit |
|---|---|---|
| Node.js, Ubuntu de la CI | dernière LTS | `Dockerfile`, workflows |
| Debian des images | dernière version stable (pas de LTS) | `Dockerfile` |

- **Qui prévient.** Chaque jour, le workflow « Veille des versions » signale une
  nouvelle version de ce tableau, une ligne en service hors LTS ou une fin de support
  à moins de 180 jours : une seule issue, assignée au propriétaire du dépôt (GitHub
  envoie alors une notification), mise à jour avec un message à chaque alerte nouvelle,
  fermée seule quand tout est à jour ; fermée à la main, elle revient le lendemain
  tant que l'alerte tient. Il lit endoflife.date. Une source illisible fait échouer
  l'exécution, et GitHub prévient alors par e-mail : le silence ne veut jamais dire « tout est à jour ». GitHub coupe les tâches
  planifiées d'un dépôt public après 60 jours sans activité, en l'annonçant par
  e-mail : les réactiver.
- **Ce que Dependabot fait.** Il propose chaque nouvelle empreinte de la ligne en
  service, 7 jours après sa publication. Ces PR fusionnent seules une fois la CI verte, si le diff lu par
  l'API ne change que des empreintes dans les lignes `FROM` du `Dockerfile` : leur
  message, lui, ne montre pas l'étiquette (« from `abc` to `def` »). `main` exige une
  branche à jour : après la première fusion, une autre PR ouverte reste en attente.
  Chaque écosystème a donc son heure ; une PR restée en retard plus de trois jours est
  signalée, et `@dependabot rebase` la relance. Dependabot ne reconnaît pas les LTS (il proposait
  Node 25, #50) : ses montées de Node sont
  écartées (`ignore`), et la fusion automatique refuse toute autre étiquette de ces
  images.
- **Ce que cette fusion ne couvre pas.** Une empreinte peut apporter une version
  mineure de Node, sans essai de KaraFun. La CI rejoue la soirée de référence dans
  l'image et compare ses décisions à celles du Node du runner (V33 à V35 de
  `test/verifier-image.sh`) : elle voit un Node de l'image qui décide autrement, pas un
  changement commun aux deux.
- **Le dernier garde-fou est la publication**, décidée à la main ou, pour les
  dépendances seules, par les [versions d'entretien](#versions-dentretien) : rien
  n'arrive au bar avant. [Avant de publier](.github/RELEASE.md#avant-de-publier) y fait lancer
  `node test/comparer-images.js <dernier tag>`, qui compare les décisions de
  l'ancienne et de la nouvelle image, puis essayer la télécommande KaraFun si Node a
  changé et que `test/essai-liaison.js` ne prouve pas la même liaison. Deux choses lui échappent, dites au même endroit : l'autre architecture, et
  le Node du kit Windows. La publication échoue si la version majeure de Node de
  l'image n'est pas celle de l'étiquette du `Dockerfile`.
- **Comment monter.** D'un seul tenant, dans une PR : `Dockerfile`, CI, tests et
  documents ; le test W11 de `test/workflows.test.js` refuse une montée partielle.
  Ubuntu : Playwright ne fournit Chromium que pour les versions qu'il connaît.
  Node : essai réel de la
  télécommande KaraFun, car le lien avec la télécommande actuelle passe par le
  WebSocket de Node (`kcs-transport.js:59`), qu'aucun essai automatique n'ouvre vers
  le vrai KaraFun. Laisser passer le délai de 7 jours, sauf faille à corriger.
- **Exception.** Socket.IO reste en 2.x (ci-dessous). Une migration se traite à part.

## Outils de la CI

Quatre outils contrôlent le dépôt sans jamais être livrés. Chacun a sa version exacte et ses
empreintes à un seul endroit, hors des workflows, là où Dependabot les lit.

| Outil | Où il vit | Où il tourne |
|---|---|---|
| Playwright (navigateur des essais) | `tools/navigateur` (npm, avec son verrou) | jobs `linux` de « Tests » et `tests` de « Release » |
| actionlint, Trivy | `tools/images/compose.yaml` (images Docker) | « Tests », « Release » (actionlint seul), « Sécurité » |
| zizmor | `tools/zizmor/requirements.txt` (PyPI) | « Sécurité » |

- **Ce qui monte seul** : un correctif ou une version mineure, sept jours après sa parution, une
  fois « Tests OK » et « Sécurité OK » verts. Ces contrôles tournent sur la PR avec le nouvel outil.
- **Ce qui attend une personne** : une version majeure, un contrôle rouge (une nouvelle règle de
  zizmor, par exemple), un fichier de trop, un diff d'image qui change autre chose ou n'a pas pu
  être lu. L'issue « Entretien » le signale.
- **Le délai** vient de Dependabot, qui ne l'applique aux images que si Docker Hub lui donne leur
  date : `ghcr.io` ne la donne pas. Trivy est donc pris sur Docker Hub, et zizmor, absent de Docker
  Hub, sur PyPI (test W10 de `test/workflows.test.js`). Docker Hub muet ce jour-là, Dependabot
  propose l'image sans attendre, comme pour Caddy et Node.

**Un outil piégé.** Personne ne relisait leur contenu avant de les monter. Ce qui le retient :

- **actionlint et Trivy** tournent dans un conteneur, par leur empreinte : dépôt en lecture seule,
  ni droits, ni prise de Docker, ni jeton ; actionlint n'a pas non plus de réseau. Trivy analyse une
  copie de l'image construite. Il pourrait encore mentir dans son rapport.
- **zizmor** n'a qu'un jeton en lecture, sur un dépôt public.
- **Playwright** tourne dans des jobs en lecture seule, sans script d'installation. Dans « Release »,
  il passe avant le kit et l'image, que d'autres machines construisent ensuite à partir de `main` :
  il ne peut toucher ni à l'un, ni à l'autre, ni au tag. Le kit et les empreintes d'image déposés
  sous leur nom par ces jobs remplacent ce qu'il y aurait mis. Reste l'inventaire des dépendances
  (SBOM), déposé par le même job, qu'il pourrait fausser, comme avant.

## Ce qui attend une personne

Le workflow « Entretien » (`scripts/entretien.js`) passe toutes les trois heures.

- **Il relance une fois** les contrôles en échec d'une PR de Dependabot ou de `main` :
  une coupure du réseau suffit à en faire échouer un. Un second échec est signalé,
  jamais relancé. Aucun contrôle n'est sauté : la fusion attend toujours qu'ils
  soient tous verts. Il ne fusionne rien et ne relance jamais une publication.
- **Une seule issue**, « Entretien », assignée au propriétaire du dépôt : une PR de
  Dependabot qui échoue deux fois, une PR à relire (version majeure, action GitHub,
  Socket.IO) ouverte depuis un jour, une PR restée en retard depuis trois
  jours, `main` et l'image publiée en échec, la liaison quotidienne avec KaraFun en échec deux fois, ou une version d'entretien due qui n'a
  pas pu sortir (deux passages en échec en trois jours). Un message seulement pour une
  nouveauté ; elle se ferme seule. La « Veille des versions » garde la sienne.
- **S'il ne peut pas lire GitHub**, après trois essais, son exécution échoue : le
  silence ne veut jamais dire « tout va bien ».

## Versions d'entretien

Le workflow « Version d'entretien » publie sans personne un correctif de dépendance.
Conditions, alertes et arrêt : `.github/RELEASE.md`, « Les versions d'entretien ».

**Une dépendance piégée.** Avant, une personne lançait la publication, sans relire le
contenu des paquets. Ce qui retient un attaquant est le même :

- **le délai de 7 jours** avant que Dependabot propose une version : les versions piégées
  sont en général retirées avant. Une mise à jour de sécurité n'attend pas ce délai ;
- **les contrôles** : commit créé et signé par GitHub pour Dependabot, revue des
  dépendances, `npm audit`, Trivy, suite complète, puis les mêmes décisions et la même
  liaison KaraFun dans l'ancienne et la nouvelle image ;
- **ce qui n'est jamais pris seul** : version majeure, paquet ajouté ou retiré, autre source
  que le registre npm, script d'installation, pile Socket.IO, tout autre fichier livré ;
- **une version par semaine au plus**, et elle ne s'installe pas d'elle-même : un gérant, ou le
  suivi à distance qu'il a accepté, la demande ;
- **le retour en arrière** : marquée « Pre-release », la version n'est plus installable et
  plus aucune ne sort seule avant celle d'une personne.

**Les droits.** Les nouvelles images tournent dans un job en lecture seule. Les deux autres
jobs n'exécutent que des scripts de `main`, sans dépendance installée ; leur droit
`actions: write` lance des workflows, il ne pousse ni code ni image. « Release » garde ses
propres droits et refait tous ses contrôles, sur le commit exact qui a été comparé.

**Ce qui reste.** Un piège resté discret plus de 7 jours et invisible aux analyses passerait,
comme avec une publication à la main. Le Node du kit Windows est celui du jour de la
publication : ses étapes de liaison sont essayées, mais pas comparées à celles d'avant.

## Chaîne d'approvisionnement

- **Actions épinglées par SHA complet**, avec la version en commentaire ;
  Dependabot met les deux à jour ensemble. Un tag `@v4` peut être déplacé par
  son propriétaire, un SHA non.
- **Jetons au moindre droit** : chaque workflow déclare ses `permissions`, les
  droits d'écriture ne sont donnés qu'aux jobs qui publient ou téléversent un
  rapport. Aucune extraction ne garde les identifiants git
  (`persist-credentials: false`) : l'étape qui envoie le tag d'une publication
  manuelle pose les siens dans son seul environnement. Le job `publier` se sert
  pourtant du même jeton ailleurs (connexion au registre d'images, release,
  attestations) : ce sont l'épinglage de ses actions par SHA et ses droits
  limités qui le protègent.
- **Aucune expression `${{ }}` dans un script** : les valeurs passent par `env:`.
- **Aucun script d'installation npm** (`npm ci --ignore-scripts`) dans la CI et
  l'image : aucune dépendance n'en a besoin.
- **Publication sans cache** : le kit et l'image d'une release sont construits
  à neuf, jamais à partir d'un cache écrit par une autre exécution.
- **Images de base et Caddy épinglés par empreinte** (`Dockerfile`,
  `deploy/compose.yaml`), mis à jour par Dependabot.
- **Chaque release porte** l'empreinte SHA-256 du kit, l'empreinte de l'image,
  un SBOM CycloneDX (dépendances npm de production) et des
  attestations de provenance Sigstore pour le kit, le SBOM et l'image. Le SBOM
  ne liste ni Node.js, ni les paquets Debian de l'image :
  Trivy analyse l'image elle-même.

Vérifier un kit téléchargé (GitHub CLI) :

```bash
gh attestation verify KIT-BAR-KARAFUN.zip --repo jpfroud/karafun-plus
```

Vérifier l'image d'une version :

```bash
gh attestation verify oci://ghcr.io/jpfroud/karafun-plus:vX.Y.Z --repo jpfroud/karafun-plus
```

## Image et serveur

- L'application tourne sous l'utilisateur `node`, son code appartient à root.
  L'image ne contient ni npm, ni npx, ni yarn.
- Sur le VPS, `app` et `caddy` tournent sans capacité Linux ni élévation de
  privilèges ; `caddy` garde seulement l'écoute des ports 80 et 443 et la
  lecture de son `Caddyfile` monté depuis l'hôte (`DAC_OVERRIDE`, déjà parmi
  les droits par défaut de Docker : l'agent de mise à jour l'écrit en 0660). Ce
  `deploy/compose.yaml` vient avec les versions publiées après la v3.2.0 (voir
  les risques acceptés pour un retour à une version plus ancienne).
- L'agent de mise à jour tourne sur l'hôte. Le conteneur ne lui transmet qu'un
  identifiant de demande et, pour une version choisie, son numéro : l'agent
  vérifie ce numéro sur le dépôt officiel, avec l'empreinte de son image.

## Page du bar sur le PC (mode PC)

- **Boucle locale.** Sans clé, la page du bar ne s'ouvre que sur le PC, par
  `http://localhost:<port>/` (ou `127.0.0.1`, `[::1]`) : le serveur exige
  aussi un en-tête `Host` de la boucle locale, au port du bar (sans port si
  c'est le port 80). Une page dont le nom de domaine pointe vers 127.0.0.1
  (rebinding DNS) reçoit « Adresse refusée », sans la clé, et n'a pas le
  catalogue de la boucle locale.
- **Téléphones du bar, sur un PC** (`lib/staff-phones.js`). La clé du bar change
  à chaque démarrage. Un téléphone qui touche « Mettre l'icône » en reçoit une à
  lui, de 192 bits, qui reste bonne après ; `data/staff-phones.json` n'en garde
  que l'empreinte, 20 au plus. « Les oublier » les refuse toutes aussitôt, et
  aucune n'est redonnée avant le redémarrage, qui arrête aussi les pages restées
  ouvertes. Le port des clients refuse ces clés comme celle du bar.
- **Requêtes d'un autre site.** Une page d'un autre site ouverte sur le PC du
  bar envoie, elle, un `Host` de la boucle locale. Le catalogue KaraFun de la
  boucle locale ne répond donc qu'à la page du bar elle-même
  (`Sec-Fetch-Site` absent, `same-origin` ou `none`, et `Origin` absente ou
  celle de la page du bar) ; sinon, il demande un QR de table, comme à un
  téléphone, et rien ne part vers KaraFun.

## Ce que le serveur envoie aux navigateurs

- **En-têtes de chaque réponse.** `Content-Security-Policy: frame-ancestors
  'none'; base-uri 'none'; object-src 'none'`, `X-Frame-Options: DENY` (sauf le
  [cadre de lecture](#lien-karafun-reçu-dun-navigateur)) et
  `X-Content-Type-Options: nosniff`, dans les deux modes. Le mode serveur y
  ajoute `Strict-Transport-Security` ; le PC parle HTTP.
- **Politique complète de chaque page** (`pagePolicy`, `lib/static-files.js`).
  Seuls s'exécutent les scripts de la page, reconnus par leur empreinte
  SHA-256, et ceux de ce serveur : un prénom ou un titre hostile qui échapperait
  à l'échappement ne lance rien, même dans la page du bar, qui tient la clé. Une
  page ne contient donc aucun attribut `onclick` ni script venu d'ailleurs
  (`test/static-files.test.js`).
- **Nom et logo du bar** (`lib/bar-identity.js`). Seule la page du bar les
  change, avec sa clé. Le serveur n'accepte qu'une image PNG, JPEG ou WebP de
  200 Ko au plus, reconnue à son contenu et jamais à son nom. Un SVG, qui peut
  porter un script, est refusé : la page du bar convertit elle-même celui que le
  bar choisit. Les icônes de l'écran d'accueil, qu'elle dessine aussi, sont des
  PNG de 600 Ko au plus, à la taille attendue, liés au logo enregistré.
- **Réglages de l'hébergeur** (`lib/hosted.js`, éteints par défaut). Le fichier
  déposé par l'hébergeur est une donnée : 16 Ko au plus, textes bornés et
  échappés, adresses en `https://` sans identifiants (`http://localhost` admis,
  pour les essais de l'hébergeur). Seule la page du bar les
  reçoit ; les clients n'en voient que le nom du bar, sinon celui de l'application.
- **Assistance de l'hébergeur** (`lib/assist.js`, mode hébergé seulement).
  L'en-tête `X-Karaoke-Assist` n'a d'effet que sur le port du bar, avec l'hôte du
  bar, depuis un relais de confiance : ailleurs il est ignoré. Il remplace la clé
  du bar et n'ouvre que des listes fermées : une route, un réglage ou un champ de
  l'état ajouté plus tard est refusé tant que personne ne l'inscrit. L'état est
  construit champ par champ : ni clé, ni code, ni compte KaraFun ou Spotify, ni
  adresse de table, d'invitation ou d'événement, ni note privée, ni photo. Un geste
  venu d'un autre site est refusé, et sa réponse ne rend que son résultat.
  `test/assist.test.js` demande chaque route tirée du code et cherche des secrets
  reconnaissables dans chaque réponse. Les prénoms et les titres de la file restent
  visibles : l'accord du bar doit le dire. L'hébergeur reconnaît la personne et
  tient l'heure de fin.
- **Rapport d'état** (`lib/report.js`, mode serveur, clé du bar
  demandée) : des nombres, des dates, des réglages. Aucun prénom, nom de table,
  titre, adresse, code, compte ni texte d'erreur.
- **Suivi à distance** (`lib/remote-watch.js`, serveur du bar seulement, éteint
  tant que le bar n'a pas accepté dans sa page). L'application appelle, en HTTPS,
  certificat toujours vérifié, sans suivre de redirection : aucun port à ouvrir,
  aucune clé du bar transmise. L'hôte est un nom de domaine public choisi par le
  bar ; adresse IP, port et nom du réseau local sont refusés. Dix secondes et
  4 Ko au plus par réponse. Un service piraté ne peut que demander une version
  que l'agent de l'hôte propose déjà, jamais plus ancienne que la première qui
  connaît le suivi, et seulement après trois heures sans activité. Le jeton est
  tiré par l'application, gardé dans `data/suivi.json`, et n'apparaît ni dans la
  page, ni dans un journal, ni dans un export.

## Notifications des téléphones

- **Où elles vont** (`lib/web-push.js`). Le téléphone donne l'adresse de son
  service de notifications. Le serveur n'appelle que celles d'Apple, de Google,
  de Mozilla et de Microsoft, en HTTPS et sans suivre de redirection : cette
  adresse ne sert jamais à joindre le réseau du bar ni un autre site.
- **Ce que le service en lit** : ni prénom, ni titre. Chaque message est chiffré
  pour un seul téléphone (RFC 8291) et signé par la clé du serveur (RFC 8292),
  avec l'adresse du site pour tout contact.
- **Qui reçoit quoi** (`lib/phone-alerts.js`). Un téléphone n'est notifié que
  pour les personnes dont il a présenté le jeton ; retirée, transférée ou
  partie, une personne n'y est plus suivie. `data/phone-alerts.json` garde
  l'empreinte de ces jetons, jamais les jetons.
- **Abus** : cinq téléphones par personne, 2 000 en tout, 60 confirmations par
  minute, et des essais espacés quand un service refuse.
- **« Continuer dans Safari »** (iPhone, `createPhoneLink` dans `server.js`). Qui
  ouvre ce lien gère les mêmes personnes que le navigateur qui l'a demandé, pour
  la soirée ; aucun cookie ne passe de l'un à l'autre, et rien ne les lie
  ensuite. C'est un code de 128 bits, donné au seul navigateur qui gère déjà ces
  personnes, un à la fois. Il sert une fois, une demi-heure au plus, et le
  serveur n'en garde que l'empreinte, en mémoire. La page l'ouvre directement
  dans Safari, et ne propose de le copier que si Safari ne vient pas. Un QR de
  reprise du bar retire la personne à tous les deux.

## QR de table imprimés une seule fois

- **Ce qu'il donne** : l'accès de ce soir à sa table, comme le QR du soir. Pas
  la page du bar, ni une autre table (jeton HMAC de 128 bits, par table).
- **Le secret du bar** reste dans `data/qr-tables.json`, lisible par son
  propriétaire. Il ne paraît sur aucune page, dans aucun journal, export ou
  rapport.
- **Abus** : 30 jetons faux par minute et par adresse, puis un délai. Un scan ne
  crée qu'une table de la liste du bar, soixante au plus.
- **Risque accepté** : la photo d'un QR permet de s'inscrire sans être là, tous
  les soirs. « Je suis là » et « Renouveler les QR » servent à ça.

## Chanteur reconnu par son téléphone

« Te retrouver aussi sur un autre téléphone ? » repose sur WebAuthn (`lib/passkeys.js`, sans dépendance). Le serveur garde une clé publique et un identifiant tiré au hasard, dans `data/deja-chantees/cles.json` ; jamais un visage, une empreinte ou un code. Il vérifie le défi (à usage unique, cinq minutes, lié à la personne pour une création), l'origine, le nom d'hôte, la présence et la signature. Après 200 refus en dix minutes depuis une adresse, il attend.

Le serveur n'exige pas que le téléphone ait vérifié le visage ou le code : hors de Safari, l'iPhone ne le certifie pas toujours. Qui tient le téléphone déverrouillé peut donc être reconnu. Ce que la clé ouvre est limité à un prénom, une liste de chansons et une place dans la file. Une clé copiée est sans effet sur un autre site ou un autre bar. Une demande de création nomme les identifiants des clés du bar (64 au plus, tirés au hasard, sans prénom), pour qu'un téléphone n'en fasse pas deux ; seule la page d'une personne inscrite les reçoit. Un navigateur que cette clé a déjà fait reconnaître reprend sa place en scannant un QR, sans nouvelle vérification : qui tient ce téléphone déverrouillé le peut aussi. Le prénom de l'autre fiche ne se montre qu'une fois la clé vérifiée. Rien d'autre n'en paraît dans `/api/state`, le journal, l'export de la soirée ou le rapport à l'hébergeur.

Dans le même navigateur, aucune clé n'est demandée : le cookie `karaoke_device` suffit pour inscrire une personne à son prénom habituel, ou déplacer sa place de ce soir, quand sa page dit venir d'un scan. Le serveur ne peut pas vérifier ce dernier point. Qui tient ce téléphone déverrouillé peut donc être inscrit à sa place ; « Ce n'est pas toi ? » défait le geste. Le prénom n'est rendu qu'à ce cookie, et seule la personne qui en est l'habituée est déplacée.

## QR scanné dans l'application

- **Ce qu'un QR peut ouvrir** (`karaokePage`, `public/client.html`). Seule une
  page de table de cette même adresse s'ouvre d'elle-même, comme si l'appareil
  photo l'avait lue. Une page de table d'une autre adresse, en HTTPS seulement,
  est montrée avec son nom d'hôte et attend un geste. Tout autre contenu est
  refusé, adresse maquillée comprise (`bar@ailleurs`).
- **L'image** de la caméra ou de la photo est lue dans le téléphone et n'en sort
  pas. La caméra s'éteint dès que le lecteur se ferme ou que la page passe
  derrière.
- **Le lecteur** (paquet npm `qr`, version figée) est servi par la file, pas par
  un site tiers : la politique de contenu ne change pas.

## Lien KaraFun reçu d'un navigateur

- **Quand.** Sur un serveur seulement, s'il n'a plus le droit de lire la page de
  KaraFun : une page du bar ouverte la lit et la lui rend
  (`POST /api/staff/karafun-page`). Jamais sur le PC du bar ni en démonstration.
- **Le serveur ne croit pas ce lien** (`browserLink`, `karafun.js`) : `wss:`, port
  par défaut, ni identifiant, ni mot de passe, ni fragment, 2 048 caractères au
  plus, et un nom d'hôte qui finit par `.recis.io`, `.karafun.com` ou
  `.karafun.fr`. Tout autre lien est refusé : une page du bar trompée ne peut
  envoyer le serveur nulle part ailleurs.
- **Qui.** La clé du bar est exigée, sur le port du bar. Les clients, l'écran de
  salle et l'assistance n'ont ni la demande, ni la route. Une réponse ne sert que
  pour la demande en cours, prise depuis moins de dix secondes.
- **Ce qui circule.** Le code ne part que vers les deux sites de KaraFun, sans
  témoin ni référent. Le lien contient un jeton : il n'est ni dans un journal, ni
  dans un rapport, ni dans l'état.
- **Cadre isolé** (`public/karafun-reader.html`). La page du bar, qui tient la clé,
  ne peut toujours parler à aucun autre site : ce cadre lit à sa place, sans
  origine (`sandbox allow-scripts`, jamais `allow-same-origin`). KaraFun reçoit
  `Origin: null`, donc pas l'adresse du bar. Le cadre ne reçoit qu'une adresse à
  lire, et sa politique ne permet que ces deux sites. Lui seul s'encadre
  (`X-Frame-Options: SAMEORIGIN`), dans la page du bar ; il n'existe ni sur le port
  des clients, ni sur le PC du bar, ni en démonstration.

## Risques connus et acceptés

- **Socket.IO 2.x** : le client parle le protocole historique de la
  télécommande KaraFun, pour une page de télécommande sans adresse KCS. Le
  serveur, qui servait le faux KaraFun de la démo, est retiré avec 12 autres
  paquets depuis l'issue #59 : ce faux parle KCS. Le client partira à l'étape 2.
  `npm audit` y signale 3 alertes modérées (`parseuri`, déni de service par
  expression régulière, reprise par `engine.io-client` et `socket.io-client`),
  sans correctif dans la branche 2.x. L'adresse analysée par `parseuri` vient de la page officielle
  de KaraFun, lue en HTTPS. Une migration vers 4.x demande des essais du
  protocole KaraFun, pas une mise à jour automatique. Dependabot n'en propose plus
  chaque semaine, mais son `ignore` ne s'applique pas à ses mises à jour de
  sécurité (`update-types` ne concerne que les mises à jour de version, #52 et
  #53) : ces PR ne fusionnent jamais seules ; les fermer en renvoyant ici.
- **Retour à une version plus ancienne** : la version choisie revient avec
  son `deploy/compose.yaml`. Jusqu'à la v3.2.0, il n'avait ni `cap_drop`, ni
  `no-new-privileges`, ni Caddy épinglé : ces protections reviennent à la mise
  à jour suivante. Un conteneur compromis pourrait demander lui-même ce retour ;
  il ne choisit pourtant ni commande, ni image, ni dépôt, et l'agent n'installe
  qu'une release stable et complète, à partir de la v3.1.2. Une version
  vulnérable se retire en la marquant « Pre-release » : elle n'est plus
  installable. Quand assez de versions durcies seront publiées, relever
  `MIN_VERSION` dans `deploy/update-agent.py`, puis réinstaller l'agent.
- **Versions anciennes proposées au retour** : l'analyse hebdomadaire de Trivy
  ne porte que sur `latest`. Une version plus ancienne garde les failles
  corrigées depuis (la v3.2.0 embarque Jackson 2.19.2, sans entrée JSON
  extérieure dans l'optimiseur Java d'alors). Si une faille atteignable est corrigée, marquer
  les versions touchées « Pre-release » : elles ne sont plus proposées.
- **Fusions automatiques et workflows de `main`** : la fusion est activée avec
  le jeton du workflow ; GitHub ne relance alors ni « Tests », ni « CodeQL », ni
  « Sécurité » sur `main` pour ce commit. Ils ont tourné sur la PR, à jour avec
  `main`, « CodeQL » et « Sécurité » repassent chaque lundi, et une version d'entretien
  exige les trois verts sur ce commit : son workflow les lance.
- **Accepter une faille signalée** : « Sécurité OK » refuse toute faille élevée
  ou critique corrigeable. Pour en accepter une (par exemple dans Socket.IO
  2.x, corrigée seulement dans une version majeure), l'ajouter à `.trivyignore`
  (son identifiant, précédé d'un commentaire avec la raison et la date de
  réexamen) dans une PR relue, et la consigner ici. `npm audit` n'a pas
  d'exception : corriger par `overrides` dans `package.json` ou, sans version
  corrigée dans la branche gardée, rendre l'étape `npm-audit` non bloquante
  dans une PR relue, avec sa raison ici.
- **Alertes de CodeQL qui ne sont pas des défauts** : elles décrivent ce que le
  programme doit faire. Les fermer dans l'onglet Security avec la raison ci-dessous.

  | Règle | Où | Pourquoi |
  |---|---|---|
  | `file-access-to-http` | `karafun.js`, `kcs-transport.js` | Le code de la télécommande, gardé dans `data/`, sert à s'y connecter. Il ne part que vers `www.karafun.com` ou `www.karafun.fr`, en HTTPS, puis vers l'adresse `wss:` que cette page donne. Le cookie d'appareil que donne cette page (`data/karafun-login.json`) ne repart que vers ces deux sites. Chez un hébergeur, cette adresse `wss:` est aussi gardée (`data/karafun-link.json`), et ne sert qu'à s'y reconnecter. |
  | `file-access-to-http` | `stop.js` | Le secret d'arrêt, lu dans `data/`, ne part que vers `127.0.0.1`. |
  | `xss-through-exception` | `public/client.html` | L'adresse de la place de ce soir accompagne le refus du serveur, qui l'écrit lui-même (`devicePlace`) : aucun texte d'erreur n'y entre. |
  | `http-to-file-access` | `karafun.js` (`_record`), `server.js` (`appLog`) | Journaux : une ligne par message (JSON, ou texte nettoyé par `logText`), dans un fichier nommé par la date et jamais exécuté. |
  | `http-to-file-access` | `lib/durable-write.js` | Soirée et photos, dans `data/` : noms fixes, identifiant de soirée vérifié (`validId`) ou empreinte de la photo, jamais un chemin reçu. |
  | `file-system-race` | `server-update.js` (`readJson`) | Le fichier ouvert est comparé à celui qui a été vérifié (`dev` et `ino`), et un lien symbolique est refusé. |

  Les alertes `file-access-to-http` en détail, code relu en décembre 2026 :

  - **La télécommande.** Un client ne choisit que le texte d'une recherche, encodé
    dans l'adresse ; le code, saisi par le bar, est réduit à ses chiffres. Node retire
    le cookie d'appareil si une redirection mène ailleurs. Envoyer le pont vers une
    autre adresse demanderait de contrôler le site de KaraFun ou d'écrire dans `data/`,
    donc d'être déjà maître du PC.
  - **Le secret d'arrêt.** Tiré au hasard à chaque démarrage, il ne sert qu'à arrêter
    cette file, depuis ce PC : la route refuse toute autre machine et n'existe pas en
    mode serveur. Resté après un plantage, il ne vaut plus rien, même si un autre
    programme a pris le port.

- **Paquets Debian sans correctif publié** : rien à faire tant que Debian n'a
  pas corrigé. Ils ne sont donc pas dans l'onglet Security, qui ne montre que ce
  qui se corrige ; la liste entière est dans le journal du job « Trivy (image
  construite) », étape « Lister toutes les failles, sans correctif comprises ».
  Les correctifs arrivent avec les nouvelles empreintes de l'image de base
  proposées par Dependabot.
- **Paquets Debian corrigés après l'image de base** : l'image les met à niveau
  elle-même, un par un ([tableau et marche à
  suivre](#paquets-debian-mis-à-niveau-dans-limage)).
- **Outils d'agents dans les sessions de développement** : les hooks de
  `.claude/` installent gstack depuis son dépôt dans le conteneur éphémère de
  la session. Rien de cet outillage n'entre dans le kit ni dans l'image, et
  chaque changement passe par une PR relue sur une branche protégée.

## Paquets Debian mis à niveau dans l'image

Quand Debian publie un correctif que l'empreinte de l'image de base n'embarque
pas encore, et que Trivy le refuse, l'étape finale du `Dockerfile` met à niveau
ce seul paquet. Chacun a sa propre étape.

Aucun en ce moment : l'image du 19 décembre 2026 contient les huit correctifs
posés en novembre et en décembre. Pour chaque étape ajoutée, noter ici le paquet,
les failles, la version corrigée et le mois.

- **La commande** est `apt-get install --only-upgrade`, avec
  `-o APT::Get::Upgrade-By-Source-Package=false` : sans cette option, apt
  mettrait aussi à niveau les autres paquets installés de la même source, que
  leur propre étape trouverait déjà corrigés.
- **Le prix** : la construction prend la version du jour de Debian, moins
  reproductible tant que la ligne reste.
- **Quand retirer une étape** : quand l'empreinte de `node:26-trixie-slim`
  contient la version corrigée. La construction de l'image échoue alors en le
  disant : la PR d'empreinte de Dependabot qui l'apporte, qui fusionnerait
  seule, attend ce retrait au lieu de garder la ligne sans qu'on le voie.
- **Où la retirer** : sur la branche de cette PR même (une PR à part garderait
  l'ancienne empreinte, que Trivy refuserait). La PR se fusionne ensuite à la
  main : un commit d'un autre auteur retire la fusion automatique.
- **Un miroir de Debian en retard** ferait passer l'ancienne version sans
  erreur : chaque étape vérifie aussi la version installée.

## Réglages GitHub à activer une fois

Réservé au propriétaire du dépôt (Settings) :

1. **Code security** : Dependency graph, Dependabot alerts, Dependabot security
   updates, Secret scanning et Push protection, Private vulnerability reporting.
2. **Code scanning** : laisser CodeQL en configuration avancée (le workflow
   `codeql.yml`) ; désactiver « Default setup » s'il est actif.
3. **General → Pull Requests** : « Allow auto-merge » ; « Automatically delete
   head branches ».
4. **Branches → main** : exiger une PR, les contrôles « Tests OK » et
   « Sécurité OK », et les branches à jour ; sans ces deux contrôles exigés, la
   fusion automatique de Dependabot reste désactivée. Pour mettre à jour une PR
   de Dependabot, commenter `@dependabot rebase` : « Update branch » ajoute un
   commit de fusion d'un autre auteur, qui retire la fusion automatique. Seuls
   les commits que GitHub crée et signe pour Dependabot (committer « GitHub »,
   signature de la clé de GitHub) la gardent : un compte qui a le droit
   d'écriture ne peut pas en imiter un, mais il peut fusionner lui-même ;
   réserver ce droit au mainteneur. Pour CodeQL, ajouter dans
   un ruleset de `main` « Require code scanning results » (alertes élevées ou
   critiques).
5. **Actions → General** : « Workflow permissions » en lecture seule
   (« Read repository contents and packages permissions »).
6. **Rulesets → tags `v*`** : « Restrict updates » et « Restrict deletions »,
   sans « Restrict creations ». Un tag publié ne peut plus être déplacé vers un
   autre commit ni supprimé ; « Run workflow » crée le tag avec le jeton du
   workflow, qui ne peut pas contourner une règle et serait bloqué. Un tag
   envoyé publie une release depuis son commit, que l'agent du VPS installe
   ensuite comme dernière version : réserver le droit d'écriture au mainteneur
   (point 4).
