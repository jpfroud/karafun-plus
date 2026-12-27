# Publier une version : kit Windows et image Docker

Une publication fabrique, à partir d'un même commit de `main`, le kit Windows du bar et l'image Docker du serveur. Elle se lance à la main ; le workflow **Release** fait le reste. Seules [les versions d'entretien](#les-versions-dentretien) sortent sans personne.

## Quand publier

Une seule application, un seul numéro, pour tous les bars : ceux qui ont leur PC ou leur serveur, et ceux d'un hébergeur. Personne n'installe un commit de `main` : une nouveauté arrive chez un bar par une version publiée, jamais avant.

**Ce qui déclenche une publication** :

- un changement visible au bar ou chez les chanteurs est dans `main` et va être mis en service quelque part, hébergeur compris : la version se publie d'abord ;
- un correctif de sécurité de l'image ou d'une dépendance livrée : sans attendre le reste. Si rien d'autre n'a changé, il sort seul.

Un changement des seuls documents, essais ou workflows attend la version suivante.

**Ce qui la bloque** :

| Blocage | Contrôlé par |
| --- | --- |
| notes de version absentes, ou bilan de rotation fait sur un autre code | workflow, dès le début |
| un essai rouge (suite complète, kit, image) | workflow |
| bilan qui déséquilibre les passages, sans accord explicite du mainteneur | relecture de la PR des notes |
| décisions différentes entre les images de base | `test/comparer-images.js`, à la main |
| mise à jour ou retour non essayés quand la sauvegarde, `deploy/` ou l'agent ont changé | relecture de la PR des notes |

Hors versions d'entretien, rien ne publie tout seul : le workflow se lance à la main, avec l'accord du mainteneur.

## Les versions d'entretien

Un correctif de Node.js, de Debian, de Caddy ou d'une librairie n'arrive chez un bar que par une version. Quand rien d'autre n'a changé, le workflow « Version d'entretien » (`scripts/version-entretien.js`) publie seul le numéro de correctif suivant.

**Ce qui la déclenche.** Depuis la dernière version, parmi ce que prennent le kit, l'image et le serveur, seuls ont changé :

- les versions de `package.json` et de `package-lock.json`, en correctif ou en mineure, depuis le registre npm ;
- les empreintes des lignes `FROM` du `Dockerfile`, à étiquette égale ;
- l'image de Caddy dans `deploy/compose.yaml`, dans la même version majeure.

**Ce qui l'empêche :**

| Situation | Suite |
| --- | --- |
| un autre fichier livré a changé, ou un fichier inconnu | rien ne sort, sans alerte : une personne publie la prochaine version, correctifs compris |
| version majeure, paquet ajouté ou retiré, pile Socket.IO, autre ligne changée | alerte |
| Tests, Sécurité ou CodeQL rouge deux fois sur ce commit de `main` (sauf l'analyse de l'image déjà publiée, que cette version vient corriger) | alerte |
| `test/comparer-images.js` ne rend pas 0, ou l'essai de la télécommande reste à faire | alerte |
| « Release » n'a pas abouti sur ce commit, ou a échoué après la sortie de la version, ou le numéro a déjà servi (version retirée) | alerte ; jamais de second essai seul ([Si un job échoue](#si-un-job-échoue)) |
| version sortie depuis moins d'un jour, version d'entretien depuis moins de sept, publication en cours, notes de la suivante déjà dans `docs/versions/` | attente |

- **Quand.** Deux passages chaque nuit : le premier lance sur `main` les contrôles qui y manquent, le second publie.
- **Ses notes** s'écrivent seules : ce qui est monté, de … à …. `scripts/notes-version.js` les refuse pour toute autre version. Le bilan est celui de la version d'avant : l'empreinte de la rotation doit être la même.
- **L'alerte** tient en une ligne de l'issue « Entretien », après deux passages en échec en trois jours, sans autre passage concluant entre eux (`SECURITY.md`, « Ce qui attend une personne »). Sa raison est dans le détail de l'exécution ; publier alors à la main, avec des notes et un bilan.
- **Savoir ce qui se passerait**, sans rien faire : `node scripts/version-entretien.js --simulation`. Avec deux commits en plus, il juge seulement ce qui a changé entre eux.
- **L'arrêter.** Actions → « Version d'entretien » → « ··· » → « Disable workflow ». Rien d'autre à changer ; l'alerte se tait aussi. « Enable workflow » le remet.
- **Une version d'entretien défectueuse.** La marquer « Pre-release » ([ci-dessous](#retirer-une-version-défectueuse-ou-vulnérable)) : son numéro ayant servi, plus aucune ne sort seule avant la version d'une personne.

## En bref

1. Choisir le numéro ([Choisir le numéro](#choisir-le-numéro)). Rien n'est à relever dans le code : la version affichée au bar vient du tag.
2. Écrire les notes et le bilan dans `docs/versions/`, par une PR ([Écrire les notes et le bilan](#écrire-les-notes-et-le-bilan)).
3. Sur `main` à jour, avec Docker, comparer l'image à celle de la dernière version ([Avant de publier](#avant-de-publier)). Continuer sur le code 0 seulement. Si l'outil le demande en fin de sortie, essayer la télécommande ([Essayer la télécommande KaraFun](#essayer-la-télécommande-karafun)).
4. **Actions → Release → Run workflow**, branche `main`, numéro neuf comme `v0.1.0` ([Publier](#publier)).
5. Vérifier que l'exécution porte le commit comparé à l'étape 3, puis qu'elle finit au vert.
6. Faire installer la version ([Installer la version](#installer-la-version)).

## Avant de publier

Une PR de Dependabot qui ne change qu'une empreinte d'image du `Dockerfile` fusionne seule une fois la CI verte, sans essai de KaraFun ni comparaison avec l'ancienne image (`SECURITY.md`). Le Node de l'image se vérifie donc ici, avant chaque publication :

```bash
git switch main
git pull --tags
gh release view --json tagName --jq .tagName
node test/comparer-images.js <dernier tag>
```

La troisième ligne donne le dernier tag. Compter deux minutes avec le cache de Docker, davantage la première fois.

### Ce que fait l'outil

- Pour chaque empreinte d'image de base changée depuis ce tag, il construit l'image de `main` et la même avec les anciennes empreintes. Le code est le même : seules les images de base diffèrent.
- Il contrôle la version de Node de chaque image, rejoue la soirée de référence dans chacune, sans réseau, et compare leurs décisions. C'est la comparaison `--json` de `AGENTS.md`, contrôlée comme V34 et V35 de `test/verifier-image.sh`.
- Si Node a changé, il lance `test/essai-liaison.js` dans les deux images ([ci-dessous](#essayer-la-télécommande-karafun)).
- Une ligne `FROM` montée depuis (autre image ou étiquette) se compare depuis le commit de `main` où elle a pris son étiquette actuelle. La montée elle-même s'essaie dans sa PR, ce que l'outil rappelle.

Deux choses ne sont pas comparées :

- **L'autre architecture.** Seule celle de ce PC l'est. Pour l'autre, la publication vérifie seulement l'image contre le Node du runner (V33 à V35).
- **Le kit Windows.** Il embarque le Node du runner de la publication (dernière version de sa ligne majeure) : l'outil ne le voit pas, et les notes de la release ne le donnent pas. Sa suite hors ligne fait bien passer à ce Node toutes les étapes de `test/essai-liaison.js`, en `wss:`, mais sans comparer ce qu'il envoie au Node du kit d'avant.

### Son verdict

| Code | Sens | Suite |
| --- | --- | --- |
| 0 | mêmes décisions, aucune empreinte changée, ou même image pour cette architecture | publier |
| 1 | décisions différentes | ne pas publier avant d'avoir compris l'écart, dans les deux rejeux que l'outil garde et dont il donne le chemin |
| 2 | rien n'est prouvé | corriger la cause, puis relancer ; un rejeu déjà fait est gardé, l'outil donne son chemin |
| 3 | avec `--seul` (version d'entretien) : 0, mais quelque chose reste « À faire avant de publier » | le faire, puis publier à la main |

Causes d'un code 2 :

- révision introuvable ou hors de l'historique de `main` ;
- copie de travail qui n'est pas le `main` du serveur, qui a des fichiers non suivis ou qui a changé pendant la comparaison (`--essai` lève cette condition, pour un simple essai) ;
- ligne `FROM` hors de la forme épinglée, ou `Dockerfile` illisible depuis le tag ;
- construction ou rejeu en échec, version de Node inattendue ;
- étapes du `Dockerfile` changées depuis le tag (ajoutée, retirée, renommée ou déplacée) : les lignes `FROM` ne se suivent plus. Relancer avec pour référence le commit que l'outil nomme. Les empreintes changées avant lui ne sont pas comparées : les relire dans `git log -p <dernier tag>..<commit> -- Dockerfile`.

### Essayer la télécommande KaraFun

Seulement si l'outil le demande en fin de sortie, sous « À faire avant de publier » : la liaison d'un autre Node n'est pas prouvée la même, ou Node est monté sans essai dans sa PR. Le lien avec la télécommande actuelle passe par le WebSocket de Node (`kcs-transport.js:59`), qu'aucun essai automatique n'ouvre vers le vrai KaraFun.

**La preuve automatique.** Quand seul le numéro de Node change, `test/essai-liaison.js` tourne dans l'ancienne image et dans la nouvelle, sans réseau, et l'outil compare :

- ce que Node envoie : premier message TLS, demande de la page, demande du canal. Si rien ne diffère, KaraFun ne peut pas distinguer les deux ;
- ce que le vrai client de l'application (`kcs-transport.js`) fait des réponses d'un faux KaraFun en `wss:` : liaison, commande, battement, coupure, reprise, réponse compressée et en morceaux, HTTP/2 ;
- les autorités de certification livrées avec Node : aucune en moins.

Tout pareil : cela vaut l'essai à la main, qui ne verrait en plus qu'une panne de KaraFun lui-même. Au moindre écart, l'essai à la main reste dû.

KaraFun ouvert, lancer dans PowerShell la commande `docker run … node test/probe-kcs.js <code>` qu'il affiche, `<code>` remplacé par le code de la télécommande. La sonde lit une fois la page de télécommande comme la file (une lecture comptée dans la limite horaire de KaraFun). Elle ouvre ensuite pendant 12 s le canal de la file (`KcsTransport`) et juge ses messages et ses coupures comme elle. Lecture seule : rien n'est ajouté à la file.

| Code | Ce que la sonde a vu |
| --- | --- |
| 0 | « WebSocket ouvert », puis le code accepté par KaraFun (`core.AuthenticatedEvent`), le canal ouvert les 12 s, et « Essai réussi » |
| 1 | la file perdrait la connexion : voir les causes ci-dessous |
| 2 | rien n'est essayé : page que la file refuse ou qui ne répond pas, ou page sans adresse KCS, que la file lit par le protocole historique (Socket.IO), sans le WebSocket de Node |

Causes d'un code 1 :

- WebSocket impossible à créer ou jamais ouvert ;
- aucun message, ou code jamais accepté ;
- KaraFun fermé ou sa télécommande désactivée (`remote.AppLeftEvent` : le serveur de KaraFun répond encore, mais la file serait coupée) ;
- erreur de KaraFun (`Error`), ou fermeture par un refus de KaraFun (4210 ou 44xx) ;
- pendant les 12 s, même après le code accepté, canal fermé par KaraFun ou resté muet plus longtemps que la file ne l'accepte (10 s, `KcsTransport`).

### Choisir le numéro

Au moins `FULL_RESTORE_SINCE` (`night-state.js`) : pendant une soirée, la page du bar refuse tout retour vers une version plus ancienne. Publiée sous un numéro plus petit, cette version et ses correctifs de la même ligne y seraient refusés.

Sinon, l'usage du dépôt : le deuxième nombre monte pour une nouveauté, le troisième pour une version de seuls correctifs, le premier quand la façon de tenir une soirée change (la « File d'attente » par défaut, en v4.0.0).

### Écrire les notes et le bilan

Un fichier par version dans `docs/versions/`, nommé d'après elle, sur le modèle de [v4.1.0](../docs/versions/v4.1.0.md) :

- **Avant « ## Bilan de rotation »**, les notes publiées, pour un patron de bar : ce qui change pour ses clients, pour lui, et comment l'installer. Mots simples, rien d'interne au dépôt.
- **Après**, le bilan, gardé dans le dépôt : `node test/rejeu-soiree.js <soirée> --avant <dernier tag>` (`AGENTS.md`, « Juger la rotation sur une vraie soirée »), le tableau, la ligne « Verdict : … », puis l'empreinte du code jugé, donnée par `node scripts/notes-version.js --empreinte`.

`node scripts/notes-version.js vX.Y.Z` dit si tout y est ; le workflow le refait avant tout autre travail. Un changement de la rotation fusionné après le bilan change l'empreinte : la publication est refusée jusqu'au bilan suivant.

## Publier

**Actions → Release → Run workflow**, branche `main`, numéro neuf. Vérifier que l'exécution porte le commit que l'outil a affiché. Si `main` a bougé entre-temps (une PR de Dependabot fusionnée seule), relancer l'outil avant de publier.

| Job | Ce qu'il fait |
| --- | --- |
| `tests` | les notes et le bilan de rotation, la suite hors ligne et le SBOM |
| `kit-windows` | le ZIP du kit, testé, et son empreinte SHA-256 |
| `image` | l'image pour linux/amd64 et linux/arm64, vérifiée par `test/verifier-image.sh` ; elle échoue si Node n'y est pas de la version majeure de l'étiquette du `Dockerfile` |
| `publier` | le tag, les étiquettes, la release, l'empreinte de l'image et la version de Node dans les notes, puis le SBOM et les attestations de provenance |

- La publication est construite sans aucun cache, à partir de dépendances téléchargées à neuf.
- Un tag `v*` envoyé déclenche aussi le workflow.
- Une version déjà publiée depuis un autre commit est refusée.

### Si un job échoue

Un échec avant l'étiquette ne publie rien. Entre l'étiquette et la release, l'image peut être sortie seule : relancer tout le workflow. Si seule l'attestation, faite en dernier, a échoué, la release reste complète et installable : relancer le job `publier` dans les 24 heures la refait. Le kit, le SBOM, l'empreinte et la version de l'image construits ne sont en effet gardés qu'un jour. Plus tard, relancer tout le workflow avec la même version reconstruit le kit et l'image, avec une nouvelle empreinte. Une relance remplace fichiers, étiquettes et empreinte.

## Ce que contient une publication

- **Kit Windows** : `KIT-BAR-KARAFUN.zip`, son empreinte et son attestation (`KIT-BAR-KARAFUN.zip.sigstore.json`). Node.js est inclus, avec sa notice `node/LICENSE`.
- **Image Docker** : `ghcr.io/jpfroud/karafun-plus:vX.Y.Z`. `latest` suit la plus haute version sans suffixe.
- **Notes de version** : celles du fichier de cette version dans `docs/versions/`, sans le bilan de rotation.
- **SBOM** au format CycloneDX : `karafun-plus-vX.Y.Z-npm.cdx.json` (dépendances npm de production).

Vérifier que le kit et l'image sortent bien de ce workflow, avec GitHub CLI :

```bash
gh attestation verify KIT-BAR-KARAFUN.zip --repo jpfroud/karafun-plus
gh attestation verify oci://ghcr.io/jpfroud/karafun-plus:vX.Y.Z --repo jpfroud/karafun-plus
```

## Installer la version

**Sur un serveur**, avec l'agent hôte installé, les gérants utilisent **Plus → Mise à jour → Vérifier et mettre à jour** : un clic hors soirée, une confirmation pendant une soirée. La même carte propose aussi d'**installer une autre version publiée**, en général la précédente, quand une nouvelle version pose problème.

- Les tables, les chansons et l'ordre adopté sont conservés.
- L'agent ne traite qu'une release stable entièrement publiée avec son empreinte d'image.
- Il sauvegarde, vérifie le démarrage et remet l'état précédent si l'installation échoue.
- Le serveur fixe sa version dans `deploy/.env` (`KARAFUN_PLUS_VERSION`). La première installation et la procédure manuelle restent dans `DEPLOIEMENT-SERVEUR.md`.

**Sur le PC du bar**, télécharger l'archive depuis la page **Releases** du dépôt et vérifier son empreinte avec `Get-FileHash KIT-BAR-KARAFUN.zip -Algorithm SHA256`. La copier sur le PC, l'extraire, puis double-cliquer sur `KaraFun Plus.exe`. KaraFun s'installe séparément.

## Retirer une version défectueuse ou vulnérable

La marquer « Pre-release » sur la page de la release : l'agent ne la propose plus au retour à une version précédente et refuse de l'installer ; `latest` de GitHub l'ignore aussi. Publier ensuite une version corrigée.

## Veille

- **Image publiée.** Le workflow « Sécurité » analyse chaque lundi l'image `latest` : s'il échoue, une faille corrigeable touche la version installée sur les serveurs. Fusionner les PR de Dependabot en attente (images de base, dépendances), puis publier une nouvelle version après la vérification ci-dessus : la carte « Mise à jour » l'installera.
- **PR de Dependabot en retard.** `main` exige une branche à jour. Commenter `@dependabot rebase`, jamais « Update branch », qui retire la fusion automatique.
- **Nouvelle LTS.** Le workflow « Veille des versions » ouvre une issue quand une LTS paraît ou qu'une fin de support approche. La montée se fait dans une PR d'un seul tenant (`SECURITY.md`, « Règle de la dernière LTS »).
- **Nouveau KaraFun.** La même issue dit que les captures du guide « Premiers pas » sont à vérifier (`SECURITY.md`, « Captures du guide »).

## Réglages du dépôt, faits une seule fois

1. https://github.com/users/jpfroud/packages/container/karafun-plus/settings : « Change visibility » → « Public » (irréversible) ; « Manage Actions access » : `karafun-plus` en « Write ».
2. Après `docker logout ghcr.io`, `docker manifest inspect ghcr.io/jpfroud/karafun-plus:vX.Y.Z` liste les deux plateformes.
3. `main` protégée : exiger « Tests OK » et « Sécurité OK ». Les autres réglages de sécurité du dépôt (alertes et correctifs Dependabot, analyse des secrets, signalement privé, fusion automatique) sont listés dans `SECURITY.md`.
