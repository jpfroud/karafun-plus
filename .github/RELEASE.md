# Publier une version : kit Windows et image Docker

Une publication fabrique, à partir d'un même commit de `main`, le kit Windows du bar et l'image Docker du serveur. Elle se lance à la main ; le workflow **Release** fait le reste.

## Quand publier

Une seule application, un seul numéro, pour tous les bars : ceux qui ont leur PC ou leur serveur, et ceux d'un hébergeur. Personne n'installe un commit de `main` : une nouveauté arrive chez un bar par une version publiée, jamais avant.

**Ce qui déclenche une publication** :

- un changement visible au bar ou chez les chanteurs est dans `main` et va être mis en service quelque part, hébergeur compris : la version se publie d'abord ;
- un correctif de sécurité de l'image ou d'une dépendance livrée : sans attendre le reste.

Un changement des seuls documents, essais ou workflows attend la version suivante.

**Ce qui la bloque** :

| Blocage | Contrôlé par |
| --- | --- |
| notes de version absentes, ou bilan de rotation fait sur un autre code | workflow, dès le début |
| un essai rouge (suite complète, kit, image) | workflow |
| bilan qui déséquilibre les passages, sans accord explicite du mainteneur | relecture de la PR des notes |
| décisions différentes entre les images de base | `test/comparer-images.js`, à la main |
| mise à jour ou retour non essayés quand la sauvegarde, `deploy/` ou l'agent ont changé | relecture de la PR des notes |

Rien ne publie tout seul : le workflow se lance à la main, avec l'accord du mainteneur.

## En bref

1. Choisir le numéro ([Choisir le numéro](#choisir-le-numéro)). Rien n'est à relever dans le code : la version affichée au bar vient du tag.
2. Écrire les notes et le bilan dans `docs/versions/`, par une PR ([Écrire les notes et le bilan](#écrire-les-notes-et-le-bilan)).
3. Sur `main` à jour, avec Docker, comparer l'image à celle de la dernière version ([Avant de publier](#avant-de-publier)). Continuer sur le code 0 seulement. Si l'outil le demande en fin de sortie, essayer la télécommande ([Essayer la télécommande KaraFun](#essayer-la-télécommande-karafun)).
4. **Actions → Release → Run workflow**, branche `main`, numéro neuf comme `v0.1.0` ([Publier](#publier)).
5. Vérifier que l'exécution porte le commit comparé à l'étape 3, puis qu'elle finit au vert.
6. Faire installer la version ([Installer la version](#installer-la-version)).

## Avant de publier

Une PR de Dependabot qui ne change qu'une empreinte d'image du `Dockerfile` fusionne seule une fois la CI verte, sans essai de KaraFun ni comparaison avec l'ancienne image (`SECURITY.md`). Le Node et le Java de l'image se vérifient donc ici, avant chaque publication :

```bash
git switch main
git pull --tags
gh release view --json tagName --jq .tagName
node test/comparer-images.js <dernier tag>
```

La troisième ligne donne le dernier tag. Compter deux minutes avec le cache de Docker, davantage la première fois.

### Ce que fait l'outil

- Pour chaque empreinte d'image de base changée depuis ce tag, Maven compris, il construit l'image de `main` et la même avec les anciennes empreintes. Le code est le même : seules les images de base diffèrent.
- Il contrôle les versions de Node et de Java de chaque image, rejoue la soirée de référence dans chacune, sans réseau, et compare leurs décisions. C'est la comparaison `--json` de `AGENTS.md`, contrôlée comme V37 et V38 de `test/verifier-image.sh`.
- Une ligne `FROM` montée depuis (autre image ou étiquette) se compare depuis le commit de `main` où elle a pris son étiquette actuelle. La montée elle-même s'essaie dans sa PR, ce que l'outil rappelle.

Deux choses ne sont pas comparées :

- **L'autre architecture.** Seule celle de ce PC l'est. Pour l'autre, la publication vérifie seulement l'image contre le Java et le Node du runner (V36 à V38).
- **Le kit Windows.** Il embarque le Node et le Java du runner de la publication (dernière version de leur ligne majeure) : l'outil ne les voit pas, et les notes de la release ne les donnent pas. Sa suite hors ligne ouvre bien le WebSocket de ce Node, mais vers le faux KaraFun local, sans TLS.

### Son verdict

| Code | Sens | Suite |
| --- | --- | --- |
| 0 | mêmes décisions, aucune empreinte changée, ou même image pour cette architecture | publier |
| 1 | décisions différentes | ne pas publier avant d'avoir compris l'écart, dans les deux rejeux que l'outil garde et dont il donne le chemin |
| 2 | rien n'est prouvé | corriger la cause, puis relancer ; un rejeu déjà fait est gardé, l'outil donne son chemin |

Causes d'un code 2 :

- révision introuvable ou hors de l'historique de `main` ;
- copie de travail qui n'est pas le `main` du serveur, qui a des fichiers non suivis ou qui a changé pendant la comparaison (`--essai` lève cette condition, pour un simple essai) ;
- ligne `FROM` hors de la forme épinglée, ou `Dockerfile` illisible depuis le tag ;
- construction ou rejeu en échec, version de Node ou de Java inattendue, Timefold qui n'a pas rendu tous ses plans ;
- étapes du `Dockerfile` changées depuis le tag (ajoutée, retirée, renommée ou déplacée) : les lignes `FROM` ne se suivent plus. Relancer avec pour référence le commit que l'outil nomme. Les empreintes changées avant lui ne sont pas comparées : les relire dans `git log -p <dernier tag>..<commit> -- Dockerfile`.

### Essayer la télécommande KaraFun

Seulement si l'outil le demande en fin de sortie, sous « À faire avant de publier » : autre version de Node, ou Node monté sans essai dans sa PR. Le lien avec la télécommande actuelle passe par le WebSocket de Node (`kcs-transport.js:59`), qu'aucun essai automatique n'ouvre vers le vrai KaraFun.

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
- **Après**, le bilan, gardé dans le dépôt : `node test/rejeu-soiree.js <soirée> --avant <dernier tag> --solveur` (`AGENTS.md`, « Juger la rotation sur une vraie soirée »), le tableau, la ligne « Verdict : … », puis l'empreinte du code jugé, donnée par `node scripts/notes-version.js --empreinte`.

`node scripts/notes-version.js vX.Y.Z` dit si tout y est ; le workflow le refait avant tout autre travail. Un changement de la rotation fusionné après le bilan change l'empreinte : la publication est refusée jusqu'au bilan suivant.

## Publier

**Actions → Release → Run workflow**, branche `main`, numéro neuf. Vérifier que l'exécution porte le commit que l'outil a affiché. Si `main` a bougé entre-temps (une PR de Dependabot fusionnée seule), relancer l'outil avant de publier.

| Job | Ce qu'il fait |
| --- | --- |
| `tests` | les notes et le bilan de rotation, la suite hors ligne et les SBOM |
| `kit-windows` | le ZIP du kit, testé, et son empreinte SHA-256 |
| `image` | l'image pour linux/amd64 et linux/arm64, vérifiée par `test/verifier-image.sh` ; elle échoue si Node ou Java n'y est pas de la version majeure des étiquettes du `Dockerfile` |
| `publier` | le tag, les étiquettes, la release, l'empreinte de l'image et les versions de Node et de Java dans les notes, puis les SBOM et les attestations de provenance |

- La publication est construite sans aucun cache, à partir de dépendances téléchargées à neuf.
- Un tag `v*` envoyé déclenche aussi le workflow.
- Une version déjà publiée depuis un autre commit est refusée.

### Si un job échoue

Un échec ne publie rien, sauf une attestation, faite en dernier : la release reste complète et installable, relancer le job `publier` dans les 24 heures la refait. Le kit, les SBOM, l'empreinte et les versions de l'image construits ne sont en effet gardés qu'un jour. Plus tard, relancer tout le workflow avec la même version reconstruit le kit et l'image, avec une nouvelle empreinte. Une relance remplace fichiers, étiquettes et empreinte.

## Ce que contient une publication

- **Kit Windows** : `KIT-BAR-KARAFUN.zip`, son empreinte et son attestation (`KIT-BAR-KARAFUN.zip.sigstore.json`). Le JAR Timefold, Node.js et Java 25 sont inclus ; les notices sont sous `LICENCES-JAVA/`, `node/LICENSE` et `solver-runtime/legal/`.
- **Image Docker** : `ghcr.io/jpfroud/karafun-plus:vX.Y.Z`. `latest` suit la plus haute version sans suffixe.
- **Notes de version** : celles du fichier de cette version dans `docs/versions/`, sans le bilan de rotation.
- **SBOM** au format CycloneDX : `karafun-plus-vX.Y.Z-npm.cdx.json` (dépendances npm de production) et `karafun-plus-vX.Y.Z-solveur.cdx.json` (optimiseur Java).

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
