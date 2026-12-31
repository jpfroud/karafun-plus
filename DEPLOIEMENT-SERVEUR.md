# Déployer la file karaoké sur un serveur Linux

Ce fichier est livré dans l'image (`/app/DEPLOIEMENT-SERVEUR.md`) et dans le kit (`karaoke-bar/DEPLOIEMENT-SERVEUR.md`).

Ce guide installe la file karaoké sur un VPS Linux loué chez OVHcloud, sous Docker, derrière Caddy en HTTPS. Le kit Windows reste le secours. Les blocs `bash` se tapent sur le serveur, les blocs `powershell` sur un PC Windows d'administration.

Valeurs à remplacer dans les commandes :

| Valeur | Sens |
|---|---|
| `<IPv4 du VPS>` | adresse IPv4 du serveur (section 3) |
| `<ancienne IPv4>` | adresse IPv4 que donnait le nom des QR avant la bascule (notée en section 9, point 2) |
| `<utilisateur OVH>` | compte de connexion donné par OVHcloud à la livraison du VPS |
| `<code>` | code affiché par la Télécommande de KaraFun |
| `vX.Y.Z` | version à installer (tag de la release) |
| `vA.B.C` | version précédente, pour un retour en arrière |
| `AAAAMMJJ` | date du jour, dans le nom d'une archive |
| `<nom de l'archive>` | nom d'un fichier de `deploy/sauvegardes/` |
| `<dossier karaoke-bar du kit>` | dossier `karaoke-bar` du kit Windows décompressé |
| `exemple.fr` | ton domaine (section 2) |
| `clients.exemple.fr` | hôte des QR imprimés, `HOTE_CLIENTS` (section 2) |
| `bar.exemple.fr` | hôte de la page du bar, `HOTE_BAR` (section 2) |
| `essai.exemple.fr`, `essai-bar.exemple.fr` | noms d'essai d'une bascule (section 2) |

`exemple.fr` est un vrai domaine, qui n'est pas le tien : il répond pour tous ses sous-domaines. Une commande lancée avec un nom d'exemple joindrait donc son serveur, mot de passe du bar compris.

## 1. Vue d'ensemble

```text
Téléphones des clients --HTTPS--> clients.exemple.fr --> caddy --> app:3001
Gérants --HTTPS et mot de passe--> bar.exemple.fr    --> caddy --> app:3000
Administrateur --tunnel SSH--> 127.0.0.1:3000 de l'hôte -------> app:3000
Port 3001 : jamais publié. Pare-feu ufw : 22, 80 et 443 (443 aussi en UDP).
PC du bar (Windows) : KaraFun et sa Télécommande, sans changement.
```

Le serveur fait tourner deux conteneurs, décrits par `deploy/compose.yaml`. `caddy` reçoit tout le trafic d'Internet et obtient les certificats de Let's Encrypt. `app` est la file elle-même, en mode serveur.

Les deux conteneurs tournent sans aucune capacité Linux ni élévation de privilèges ; `caddy` garde seulement le droit d'écouter les ports 80 et 443 et celui de lire son `Caddyfile`, quels que soient les droits de ce fichier sur l'hôte. Sa version est fixée par `deploy/compose.yaml`, avec l'empreinte de son image : chaque correctif de Caddy arrive avec une release de l'application, puis par la mise à jour de la section 17. L'image de l'application embarque Node 26 LTS sur Debian 13 : rien de cela à installer sur le serveur, et un retour à une version précédente ramène les siens. Elle ne contient ni npm ni yarn. Les correctifs de Debian arrivent avec l'image de base ; celui qu'elle n'a pas encore (aucun en ce moment, `SECURITY.md`) est appliqué à la construction de l'image, jamais sur le serveur.

Le nom des clients (`clients.exemple.fr` dans ce guide) mène au port clients 3001. Le nom de la page du bar (`bar.exemple.fr`) mène au port 3000, derrière un mot de passe demandé par Caddy en plus de la clé du bar. Le port 3000 est aussi publié sur `127.0.0.1:3000` de l'hôte, pour le tunnel SSH de l'administrateur. Le port 3001 n'est jamais publié. Le pare-feu n'ouvre que 22, 80 et 443 (443 aussi en UDP).

Une seule file à la fois : jamais le kit Windows en même temps que le serveur. Deux files se disputeraient la Télécommande de KaraFun, et leurs soirées divergeraient.

La file pilote KaraFun par Internet. KaraFun et sa Télécommande restent sur le PC du bar : rien n'y change.

## 2. Avant de commencer

Il te faut :

- un compte OVHcloud et un domaine dont la zone DNS est chez OVHcloud ;
- un PC Windows d'administration, avec PowerShell et le client OpenSSH de Windows ;
- une release `vX.Y.Z` publiée (kit Windows et image `ghcr.io/jpfroud/karafun-plus:vX.Y.Z`), voir `.github/RELEASE.md` dans le dépôt.

**Hôte des QR imprimés.** Le champ « Adresse publique HTTPS » de la page du bar donne l'adresse des QR déjà imprimés. Son hôte, sans `https://`, devient `HOTE_CLIENTS` : les QR imprimés continueront d'y mener. Dans ce guide : `clients.exemple.fr`.

**Hôte du bar.** `HOTE_BAR` de `deploy/.env` est un nom nouveau, réservé à la page du bar. Nom proposé : `bar.exemple.fr`.

**Noms d'essai.** Pour une bascule depuis le PC Windows, le serveur tourne d'abord sous deux noms d'essai : `essai.exemple.fr` (clients) et `essai-bar.exemple.fr` (bar). Les vrais noms ne changent de cible qu'à l'étape 6 de la section 12.

**Zone DNS.** Dans PowerShell, `Resolve-DnsName exemple.fr -Type NS` doit donner des serveurs d'OVHcloud (leur nom contient `ovh`, ou `anycast` avec l'option DNS Anycast d'OVHcloud). Sinon, par exemple pour une zone chez Cloudflare, arrête-toi : ce guide ne couvre que la zone d'OVHcloud.

**Clé SSH.** Sur le PC d'administration, dans PowerShell :

```powershell
ssh-keygen -t ed25519 -C "karafun-plus-vps"
```

Accepte le fichier proposé et choisis une phrase de passe. Si `ssh-keygen` demande `Overwrite (y/n)?`, une clé existe déjà : réponds `n` et garde-la, elle sert telle quelle. La clé privée `id_ed25519` ne quitte jamais ce PC.

**Contrôle** : `Get-Content "$env:USERPROFILE\.ssh\id_ed25519.pub"` affiche une seule ligne, qui commence par `ssh-ed25519` et finit par `karafun-plus-vps` (ou par le commentaire de ta clé existante).

## 3. Créer le VPS chez OVHcloud

Commande un VPS « VPS-1 » sur `www.ovhcloud.com`. Le panier préparé retient Varsovie (Pologne), disponible lors de la commande, avec Ubuntu 24.04 et un abonnement mensuel sans engagement. La sauvegarde Premium de 7 jours choisie pour ce panier apporte une copie supplémentaire ; elle reste facultative et ne remplace pas les sauvegardes indépendantes de la section 16. Vérifie la région et les options réellement livrées avant de poursuivre : les disponibilités peuvent changer.

Après la livraison, l'espace client d'OVHcloud liste le serveur dans « Serveurs Privés Virtuels », avec son adresse IPv4 : c'est `<IPv4 du VPS>`. L'e-mail de livraison donne le compte de connexion, `<utilisateur OVH>` (souvent `debian` ou `ubuntu`), et son mot de passe.

**Contrôle** : « Serveurs Privés Virtuels » montre le VPS démarré avec `<IPv4 du VPS>`, et tu as `<utilisateur OVH>` et son mot de passe.

## 4. Première connexion, clé SSH et mises à jour

Depuis PowerShell, pose ta clé publique sur le serveur. Le mot de passe de l'e-mail est demandé une dernière fois. À la première connexion, SSH montre l'empreinte du serveur : réponds `yes`.

```powershell
Get-Content "$env:USERPROFILE\.ssh\id_ed25519.pub" | ssh <utilisateur OVH>@<IPv4 du VPS> "umask 077; mkdir -p ~/.ssh; tr -d '\r' >> ~/.ssh/authorized_keys"
ssh <utilisateur OVH>@<IPv4 du VPS>
```

La seconde commande ouvre une session sans le mot de passe de l'e-mail : seule la phrase de passe de la clé est demandée. Si le serveur exige un nouveau mot de passe, choisis-le. Si la première commande répond `Password change required but no TTY available`, lance d'abord la seconde, change le mot de passe, tape `exit`, puis relance la première.

Sur le serveur, mets le système à jour, installe les mises à jour de sécurité automatiques et règle le fuseau horaire :

```bash
sudo apt update
sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
sudo timedatectl set-timezone Europe/Paris
```

À la question de `dpkg-reconfigure`, réponds oui (« Yes »). Redémarre ensuite par `sudo reboot`, puis reconnecte-toi : un noyau mis à jour ne sert qu'après un redémarrage, et Debian ne crée pas le fichier `/var/run/reboot-required` qui le signale sous Ubuntu.

**Contrôle** : `timedatectl` affiche `Time zone: Europe/Paris`, et `apt-config dump APT::Periodic::Unattended-Upgrade` affiche `APT::Periodic::Unattended-Upgrade "1";`.

## 5. Utilisateur d'administration et SSH sans mot de passe

Crée le compte `karaoke`, qui fera tout le reste. Son mot de passe ne sert qu'à `sudo` : choisis-en un long, gardé dans un gestionnaire de mots de passe.

```bash
sudo adduser --comment "" karaoke
sudo usermod -aG sudo karaoke
sudo install -d -m 700 -o karaoke -g karaoke /home/karaoke/.ssh
sudo install -m 600 -o karaoke -g karaoke ~/.ssh/authorized_keys /home/karaoke/.ssh/authorized_keys
```

Ferme ensuite toute connexion par mot de passe, et tout compte autre que `karaoke` :

```bash
sudo tee /etc/ssh/sshd_config.d/00-karafun-plus.conf > /dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
AllowUsers karaoke
EOF
sudo sshd -t && sudo systemctl restart ssh
```

Le serveur SSH garde la première valeur lue pour chaque réglage. Le fichier `00-karafun-plus.conf` passe donc avant `50-cloud-init.conf`, que l'image du VPS peut contenir et qui peut permettre les mots de passe.

**Garde la première session ouverte** jusqu'à la fin de l'essai. Dans une nouvelle fenêtre PowerShell, ouvre une session `karaoke`, puis tape `sudo -v` : le mot de passe de `karaoke` est demandé.

```powershell
ssh karaoke@<IPv4 du VPS>
```

Ferme cette session, puis essaie l'ancien compte : SSH doit répondre `Permission denied (publickey).`.

```powershell
ssh <utilisateur OVH>@<IPv4 du VPS>
```

Seulement alors, dans la première session, verrouille l'ancien compte et retire son `sudo` sans mot de passe, posé par cloud-init :

```bash
sudo passwd -l <utilisateur OVH>
sudo rm -f /etc/sudoers.d/90-cloud-init-users
```

Ferme ensuite la première session. Toutes les commandes suivantes se tapent dans une session `karaoke`.

**Contrôle** : `sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|allowusers) '` affiche `permitrootlogin no`, `passwordauthentication no`, `kbdinteractiveauthentication no` et `allowusers karaoke`, et `sudo passwd -S <utilisateur OVH>` montre `L` en deuxième colonne.

## 6. Pare-feu

ufw n'ouvre que SSH (22), HTTP (80) et HTTPS (443, aussi en UDP pour HTTP/3) :

```bash
sudo apt install -y ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
```

`ufw enable` prévient que les connexions SSH peuvent être coupées : réponds `y`, le port 22 est déjà ouvert.

Attention, Docker contourne ufw : un port publié par un conteneur reste joignable même si ufw le ferme. C'est pourquoi `deploy/compose.yaml` ne publie, pour `app`, que `127.0.0.1:3000:3000`. Ne le remplace jamais par `3000:3000`, et ne publie jamais le port 3001.

**Contrôle** : `sudo ufw status` liste `22/tcp`, `80/tcp`, `443/tcp` et `443/udp` en `ALLOW`, avec leurs lignes `(v6)`, et rien d'autre.

## 7. Installer Docker

Docker vient de son dépôt officiel, dont la clé de signature est posée à part :

```bash
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
. /etc/os-release
sudo curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources > /dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/$ID
Suites: $VERSION_CODENAME
Components: stable
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker karaoke
```

`. /etc/os-release` donne `$ID` (`debian` ou `ubuntu`) et `$VERSION_CODENAME` (`bookworm` ou `noble`) : les mêmes commandes servent aux deux systèmes. Ferme la session puis reconnecte-toi, pour que le groupe `docker` compte.

Le groupe `docker` vaut un accès administrateur au serveur : seul `karaoke` doit y être.

**Contrôle** : `getent group docker` finit par `:karaoke`, sans autre compte, et `docker compose version` répond sans `sudo`.

## 8. Diagnostic KaraFun depuis le serveur

Avant tout le reste, puis le jour de la bascule, vérifie que KaraFun accepte l'adresse du serveur. Récupère d'abord l'image de la release, puis lis son empreinte :

```bash
docker pull ghcr.io/jpfroud/karafun-plus:vX.Y.Z
docker image inspect --format '{{index .RepoDigests 0}}' ghcr.io/jpfroud/karafun-plus:vX.Y.Z
```

Elle doit être identique à la ligne « Empreinte » des notes de la release (`ghcr.io/jpfroud/karafun-plus@sha256:…`). Sinon, ne lance pas l'image : retire-la par `docker image rm ghcr.io/jpfroud/karafun-plus:vX.Y.Z`, puis signale l'écart au mainteneur du dépôt. Si Docker répond `unauthorized`, l'image n'est pas encore publique : voir « Une seule fois » dans `.github/RELEASE.md`.

Active ensuite la Télécommande de KaraFun sur le PC du bar et lis son code. Puis, sur le serveur :

```bash
 docker run --rm ghcr.io/jpfroud/karafun-plus:vX.Y.Z node tools/diag-karafun.js <code>
echo "Code de sortie : $?"
```

L'espace en tête de la première ligne la garde hors de l'historique de `bash` (réglage `HISTCONTROL=ignoreboth` des comptes Debian et Ubuntu) : le code n'y reste pas. L'outil lit une seule fois la page de la Télécommande, n'écrit rien et finit par une ligne `Verdict`.

| Code de sortie | Que faire |
|---|---|
| `0` | KaraFun répond normalement à ce serveur : continue. |
| `1` | KaraFun refuse ce serveur : ne déplace pas la file. Relance une seule fois, au moins une heure plus tard. Ne cherche jamais à contourner ce refus. |
| `2` | Non concluant : suis la ligne `Verdict` (code à vérifier, site en panne, réseau coupé). |

Ne lance jamais l'outil en boucle : chaque lecture compte dans la limite horaire que KaraFun applique à l'adresse du serveur.

**Contrôle** : l'empreinte de l'image est celle des notes de la release, et le diagnostic affiche `Code de sortie : 0`, après la ligne `Verdict : KaraFun répond normalement à ce serveur. La migration peut continuer.`

## 9. Noms d'hôtes chez OVHcloud

Dans l'espace client d'OVHcloud, ouvre ton domaine, onglet « Zone DNS ». Chaque nom de la file y est une entrée de type A, créée par « Ajouter une entrée ». Choisis le sous-domaine, la cible `<IPv4 du VPS>`, et un « TTL » « Personnalisé » de 300 secondes.

Nouvelle installation : crée les entrées A de `HOTE_CLIENTS` et de `HOTE_BAR` (sous-domaines `clients` et `bar` de ce guide). Applique ensuite les points 4 et 5 ci-dessous, et le point 7 sept jours plus tard.

Bascule depuis le PC Windows :

1. Tout de suite : crée les entrées A des noms d'essai, `essai` et `essai-bar`.
2. Au moins 24 heures avant la bascule, et plus tôt si l'ancien « TTL » dépasse 24 heures : note d'abord par écrit chaque entrée du nom des QR (type A, AAAA, CNAME ou DynHost, et sa cible). Note aussi l'IPv4 que ce nom donne (`Resolve-DnsName clients.exemple.fr -Type A`) : c'est `<ancienne IPv4>`. L'étape 10 de la section 12 et le retour arrière (section 19) en ont besoin. Puis, sur l'entrée actuelle, « Modifier l'entrée », et « TTL » « Personnalisé » à 300.
3. À l'étape 6 de la section 12 : change la cible du nom des QR pour `<IPv4 du VPS>`, et crée l'entrée A de `HOTE_BAR` si elle manque. Si l'entrée actuelle du nom des QR est un CNAME, supprime-la d'abord, puis crée son entrée A par « Ajouter une entrée » : un CNAME ne coexiste avec aucune autre entrée du même nom.
4. Au même moment, retire pour ces noms toute entrée AAAA ou CNAME, et tout DynHost. La file ne reçoit les téléphones qu'en IPv4 : le réseau Docker du compose n'a pas d'IPv6, et un téléphone venu en IPv6 arriverait avec l'adresse de la passerelle Docker. Tous ces téléphones partageraient alors la même limite d'inscriptions par adresse. Ces libellés de suppression et le menu « DynHost » n'ont pas été vérifiés : cherche-les sur la ligne de l'entrée.
5. Une fois les noms en place, ajoute pour chacun une entrée CAA : drapeau `0`, étiquette `issue`, valeur `letsencrypt.org`. Seul Let's Encrypt pourra alors leur délivrer un certificat. Si le nom des QR est le domaine lui-même, sans sous-domaine, ne lui ajoute pas de CAA : elle vaudrait aussi pour chacun de ses sous-domaines sans CAA propre, et leurs certificats d'une autre autorité seraient refusés. Un retour arrière vers un CNAME demande de retirer d'abord ces entrées CAA (section 19).
6. Une fois la bascule vérifiée (section 12) : retire les entrées A et CAA des noms d'essai, `essai` et `essai-bar`.
7. Sept jours après la bascule : remets le « TTL » de ces entrées à 3600.

N'interroge jamais un nom avant de l'avoir créé, ni par un navigateur, ni par `ping` ou `nslookup`. La réponse « nom absent » resterait en mémoire chez les résolveurs DNS, parfois plusieurs heures.

**Contrôle** : dans PowerShell, `Resolve-DnsName essai.exemple.fr -Type A` (ou chaque nom créé) donne `<IPv4 du VPS>`.

## 10. Fichiers du serveur et secrets

Dans la session `karaoke`, récupère les fichiers de déploiement de la version voulue, puis prépare `deploy/.env` :

```bash
sudo apt install -y git nano
cd ~
git clone https://github.com/jpfroud/karafun-plus.git
cd karafun-plus
git checkout vX.Y.Z
cd deploy
cp .env.example .env
chmod 600 .env
docker run --rm -it caddy:2 caddy hash-password --bcrypt-cost 10
nano .env
docker compose config --quiet
```

Si `git checkout vX.Y.Z` affiche une erreur (`pathspec … did not match`), ne continue pas : les lignes suivantes ont tourné quand même, et `deploy/` est resté sur `main`, une autre version que l'image. Corrige le tag, relance `git checkout vX.Y.Z`, puis reprends le bloc à `cp .env.example .env`.

Choisis un mot de passe du bar long et aléatoire, d'au moins 16 caractères, créé par le gestionnaire de mots de passe et jamais réutilisé : c'est la seule protection si le lien du bar fuit. `caddy hash-password` le demande deux fois : tape-le, il ne s'affiche pas. Ne le passe jamais en argument : il resterait dans l'historique. La commande affiche une empreinte qui commence par `$2a$10$`. Colle-la dans `BAR_PASSWORD_HASH`, entre apostrophes. Le coût 10 limite le calcul fait pour chaque essai sur `BAR_USER` : environ 80 ms au lieu d'une seconde avec le coût 14 de `caddy hash-password` sans option. Un essai sous un autre nom coûte toujours environ une seconde au serveur : des essais répétés peuvent encore occuper le VPS.

Remplis tous les réglages de `.env` avant le premier démarrage :

| Réglage | Valeur |
|---|---|
| `KARAFUN_PLUS_VERSION` | le tag de la release, `vX.Y.Z`, jamais `latest` |
| `HOTE_CLIENTS` | l'hôte des QR imprimés, `clients.exemple.fr` ; en bascule, d'abord `essai.exemple.fr` ; ne le change plus une fois les QR imprimés |
| `HOTE_BAR` | l'hôte de la page du bar, `bar.exemple.fr` ; en bascule, d'abord `essai-bar.exemple.fr` |
| `KARAOKE_PUBLIC_URL` | `https://` suivi de `HOTE_CLIENTS`, sans `/` final |
| `KARAOKE_STAFF_URL` | `https://` suivi de `HOTE_BAR`, sans `/` final |
| `KARAOKE_UPDATE_DIR` | vide sans agent de mise à jour ; l'installateur la fixe à `/app/maintenance`, répertoire d'échange des demandes et états avec le VPS |
| `ACME_EMAIL` | ton adresse e-mail, pour Let's Encrypt, en un seul mot : avec le texte d'exemple, Caddy refuse sa configuration (`wrong argument count`) |
| `BAR_USER` | le nom que le navigateur demande avant la page du bar, `bar` par défaut ; si tu en changes, remplace `bar` dans `curl.exe -u bar` (section 11) |
| `BAR_PASSWORD_HASH` | l'empreinte de `caddy hash-password`, entre apostrophes (elle contient des `$`) |

Si un hébergeur fait tourner l'application pour le bar, il ajoute `KARAOKE_HOST_DIR` au conteneur (`docs/MODE-HEBERGE.md` du dépôt). Laisse-la absente sur ton propre serveur : elle retire la carte « Mise à jour » de la page du bar, et elle permet à l'hébergeur de lire le relevé d'une soirée sans nom ni titre et les erreurs du programme.

Vérifie ensuite que les quatre noms concordent, par cette commande tapée telle quelle :

```bash
awk -F= '/^HOTE_CLIENTS=/ {c=$2} /^HOTE_BAR=/ {b=$2} /^KARAOKE_PUBLIC_URL=/ {p=$2} /^KARAOKE_STAFF_URL=/ {s=$2} END {if (p == "https://" c && s == "https://" b) print "noms concordants"; else print "noms discordants"}' .env
```

Elle doit afficher `noms concordants`. Sinon, corrige `.env` avant de continuer : une faute dans `KARAOKE_STAFF_URL` enverrait le lien du bar, clé comprise, vers un hôte qui n'est pas le tien (section 13).

Les secrets du déploiement :

| Secret | Où il est | Règle |
|---|---|---|
| Mot de passe du bar | gestionnaire de mots de passe des gérants | jamais sur le serveur : seule son empreinte est dans `.env` |
| `deploy/.env` | serveur, en `chmod 600` | ignoré par git, jamais copié ailleurs |
| Clé du bar | `data/staff-key`, dans le volume des données | jamais écrite au journal, qui n'en garde que l'empreinte ; renouvelable (section 13) |
| Clé SSH privée | PC d'administration (`id_ed25519`) | protégée par sa phrase de passe |
| `data/`, `journal/`, archives | volumes du serveur et `deploy/sauvegardes/` | prénoms, QR secrets, jetons, code KaraFun et jeton Spotify : privés |
| « Déjà chantées » et « Habitués » | `data/deja-chantees/`, dans le volume des données | un petit fichier par téléphone et par liste, avec des prénoms et le secret de son lien : privé ; compris dans la sauvegarde et la restauration ; créé seul, effacé après douze mois sans visite ; rien à régler |

**Contrôle** : `git describe --tags --exact-match` affiche `vX.Y.Z`. `docker compose config --quiet` n'affiche rien, `stat -c '%a' .env` affiche `600`, et `grep -c -e '<' -e remplacer -e 'X\.Y\.Z' -e 'exemple\.fr' .env`, tapé tel quel, affiche `0` : aucune valeur d'exemple ne reste. La commande `awk` affiche `noms concordants`.

## 11. Premier démarrage

Pour un nouvel essai, après une bascule ou un retour arrière, prépare d'abord le serveur. Si les noms d'essai ont été retirés (section 9, point 6), recrée leurs entrées A, puis CAA (section 9, points 1 et 5). Remets ensuite dans `.env`, par `nano .env`, les noms d'essai de `HOTE_CLIENTS`, `HOTE_BAR`, `KARAOKE_PUBLIC_URL` et `KARAOKE_STAFF_URL` : l'étape 7 de la section 12 y a mis les noms définitifs. Relance ensuite la commande `awk` de la section 10 : elle doit afficher `noms concordants`. Restaure enfin l'archive de départ notée lors d'un essai précédent. Vérifie-la d'abord : `tar -tzf sauvegardes/<nom de l'archive> | grep -c last-karafun-code` doit afficher `0`. Sinon, elle garde un code KaraFun, et la file relancée par le script s'y reconnecterait : prends une autre archive, sans ce fichier. Restaure-la ensuite par `./restauration.sh sauvegardes/<nom de l'archive>` (section 16). Ne continue qu'après sa ligne « Restauration terminée depuis … ». Sans elle, lance `docker compose stop app` : le script a pu relancer la file, qui garde le code KaraFun. Corrige la cause, puis refais la restauration.

En bascule, `.env` porte ainsi les noms d'essai : remplace alors ci-dessous `clients.exemple.fr` et `bar.exemple.fr` par ces noms (`essai.exemple.fr` et `essai-bar.exemple.fr` dans ce guide). Dans `~/karafun-plus/deploy`, démarre la file :

```bash
docker compose up -d
```

Attends une minute, le temps que `app` passe à `(healthy)`, puis contrôle :

```bash
docker compose ps
docker compose logs --no-log-prefix app
docker compose logs caddy | grep -c 'certificate obtained successfully'
docker compose logs --no-log-prefix app | grep -c 'staff?key='
docker compose exec app node -e "fetch('http://127.0.0.1:3000/readyz').then(r => r.text()).then(t => console.log(t))"
./sauvegarde.sh
```

Résultats attendus, commande par commande :

- `docker compose ps` : `app` est `(healthy)` ; la seule flèche de sa ligne est `127.0.0.1:3000->3000/tcp`.
- Le journal de `app` contient les lignes `Mode` (`serveur`), `Fuseau horaire` (`Europe/Paris`) et `Clé du bar` (une empreinte, jamais la clé). Les lignes `Adresse des clients (QR)` et `Adresse de la page du bar` montrent les noms de `.env`, jamais un nom en `exemple.fr`.
- Caddy a obtenu les certificats des deux hôtes : `2`. Si le compte donne `0` ou `1`, attends encore une minute et relance cette commande ; après deux relances, `docker compose logs caddy | grep -i error` en donne la cause. Pour des noms que ce serveur a déjà servis (nouvel essai), Caddy reprend ses certificats sans écrire cette ligne : le compte reste plus bas, et les `curl.exe` en HTTPS ci-dessous suffisent.
- Aucun lien du bar au journal : `0`.
- `/readyz` répond `{"ok":false,"mode":"server","karafun":"no-code","solver":"available","persistence":"ok"}`. C'est normal : aucun code KaraFun n'est encore donné.
- `./sauvegarde.sh` arrête la file le temps de la copie, écrit `Sauvegarde écrite : sauvegardes/karafun-plus-AAAAMMJJ-HHMMSSZ.tar.gz (…)`, puis relance la file. Note le nom de cette archive : elle garde l'état de départ, sans code KaraFun.

Depuis le PC Windows, dans PowerShell (`curl.exe`, pas l'alias `curl`). Remplace d'abord `exemple.fr` par ton domaine dans chaque ligne : la quatrième envoie le mot de passe du bar à l'hôte qu'elle nomme, et un nom d'exemple joindrait un serveur tiers.

```powershell
curl.exe -s -o NUL -w "%{http_code}\n" https://clients.exemple.fr/healthz
curl.exe -s -o NUL -w "%{http_code}\n" https://clients.exemple.fr/staff
curl.exe -s -o NUL -w "%{http_code}\n" https://bar.exemple.fr/staff
curl.exe -s -o NUL -w "%{http_code}\n" -u bar https://bar.exemple.fr/staff
curl.exe -s -o NUL -w "%{http_code}\n" http://clients.exemple.fr/
curl.exe -s -o NUL -w "%{http_code}\n" --max-time 5 http://<IPv4 du VPS>:3000/healthz
curl.exe -s -o NUL -w "%{http_code}\n" --max-time 5 http://<IPv4 du VPS>:3001/healthz
```

Attendus, dans l'ordre : `200` (clients) ; `403` (`/staff` refusé aux clients) ; `401` (bar sans mot de passe) ; `200` (`-u bar`, mot de passe tapé) ; `308` (HTTP renvoyé vers HTTPS). Puis rien sur `:3000` ni sur `:3001` : `000`.

Aucun lien du bar aux gérants avant la bascule ; aucun code KaraFun sur le serveur avant la bascule, sauf pendant la démo de répétition, bar fermé, file du PC Windows arrêtée.

Après cette démo, avant de relancer le kit, efface le code KaraFun du serveur : restaure l'archive de départ notée plus haut, par `./restauration.sh sauvegardes/<nom de l'archive>` (section 16). Sinon, la file du serveur resterait connectée à KaraFun, ou s'y reconnecterait à son prochain démarrage, pendant une soirée du kit. `/readyz` doit ensuite répondre de nouveau `"karafun":"no-code"`. Sans la ligne « Restauration terminée depuis … », ou sans ce `"karafun":"no-code"`, lance `docker compose stop app` avant de relancer le kit : la file du serveur garde le code KaraFun, et le script relance la file même quand il échoue après la confirmation.

**Contrôle** : `app` est `(healthy)`, les deux comptes donnent `2` (moins pour des noms déjà servis) et `0`, et les sept `curl.exe` donnent `200`, `403`, `401`, `200`, `308`, `000`, `000`.

## 12. Bascule depuis un PC Windows

Bar fermé, une fois les sections 2 à 11 faites avec les noms d'essai. Compte une heure.

1. **Diagnostic.** Refais la section 8, et ne continue que sur `Code de sortie : 0`.
2. **Adresse des QR du PC.** Sur le PC Windows du kit, dans PowerShell :

   ```powershell
   Set-Location "<dossier karaoke-bar du kit>"
   $t = Get-Content -Raw -Encoding UTF8 data\tables.json | ConvertFrom-Json
   "$(@($t.tables).Count) tables, adresse $($t.baseUrl)"
   ```

   La réponse doit être `<n> tables, adresse https://clients.exemple.fr`. Note `<n>`. Si l'adresse diffère, arrête-toi : les QR imprimés ne mèneraient pas au serveur.
3. **Arrêt du kit.** Double-clique sur `ARRETER.bat` : sa fenêtre doit afficher « La file karaoké s’arrête. ». « Impossible d’arrêter la file karaoké » s'affiche aussi pour une file déjà arrêtée. Vérifie alors dans PowerShell : `curl.exe -s -o NUL -w "%{http_code}\n" --max-time 5 http://127.0.0.1:3000/healthz` doit donner `000`. Avec tout autre code, arrête-toi : la file du PC tourne encore (un kit sans `/healthz` répond `404`).
4. **Archive des données.** Toujours dans `<dossier karaoke-bar du kit>` :

   ```powershell
   tar.exe -czf karafun-plus-pc-AAAAMMJJ.tar.gz data
   Get-FileHash karafun-plus-pc-AAAAMMJJ.tar.gz -Algorithm SHA256
   scp karafun-plus-pc-AAAAMMJJ.tar.gz karaoke@<IPv4 du VPS>:karafun-plus/deploy/sauvegardes/
   ```

   Note l'empreinte SHA-256. L'archive ne contient que `data` : `journal`, avec ses prénoms, reste sur le PC.

   `scp` demande la clé SSH du PC d'administration. Si le PC du kit n'est pas celui-là, ne lance pas `scp` ici. Porte l'archive sur le PC d'administration (clé USB), refais son `Get-FileHash`, puis lance `scp` depuis lui. Efface ensuite l'archive de la clé USB (section 20). Ne copie jamais `id_ed25519` sur le PC du bar.

   Vérifie l'archive sur le serveur tout de suite, avant de toucher aux DNS. Dans `~/karafun-plus/deploy`, `sha256sum sauvegardes/karafun-plus-pc-AAAAMMJJ.tar.gz` doit donner l'empreinte notée, en minuscules. Sinon, refais `scp`.
5. **Ancienne file hors service.** Toujours dans le même dossier :

   ```powershell
   Rename-Item data "data-avant-serveur-AAAAMMJJ"
   ```

   Arrête aussi le tunnel ou le relais HTTPS du PC, et empêche-le de repartir au démarrage. Pour le service `cloudflared` du guide du bar, dans un PowerShell administrateur : `Stop-Service cloudflared`, puis `Set-Service cloudflared -StartupType Disabled`. Si le nom des QR passe par DynHost, arrête aussi son client (box ou logiciel du PC) : il pourrait remettre l'adresse du domicile. Retire enfin du bureau et de la barre des tâches les raccourcis de `KaraFun Plus.exe`, et garde celui de KaraFun : relancé par habitude, le kit ouvrirait une seconde file.
6. **DNS.** Change les cibles comme le disent les points 3 et 4 de la bascule, en section 9. Compte cinq minutes (TTL 300). Puis, dans PowerShell, `Resolve-DnsName clients.exemple.fr -Type A` et `Resolve-DnsName bar.exemple.fr -Type A` doivent donner `<IPv4 du VPS>`. Sinon, attends avant l'étape 7 : Caddy demande les certificats dès son démarrage.
7. **Restauration sur le serveur.** Dans `~/karafun-plus/deploy` :

   ```bash
   chmod 600 sauvegardes/karafun-plus-pc-AAAAMMJJ.tar.gz
   sha256sum sauvegardes/karafun-plus-pc-AAAAMMJJ.tar.gz
   nano .env
   ```

   L'empreinte doit être celle de l'étape 4, en minuscules. Dans `.env`, mets les noms définitifs dans `HOTE_CLIENTS`, `HOTE_BAR`, `KARAOKE_PUBLIC_URL` et `KARAOKE_STAFF_URL`. Relance la commande `awk` de la section 10 : elle doit afficher `noms concordants`. Puis restaure l'archive du PC :

   ```bash
   ./restauration.sh sauvegardes/karafun-plus-pc-AAAAMMJJ.tar.gz
   ```

   `restauration.sh` demande de taper `RESTAURER`. Il sauvegarde l'état d'essai, remplace `data/` et `journal/`, puis relance la file. Sur « Restauration annulée : rien n'a changé. », relance la même commande. Pour toute autre erreur, sans la ligne « Restauration terminée depuis … », suis « En cas d'échec » ci-dessous. Après cette ligne seulement, recrée Caddy sous les noms définitifs :

   ```bash
   docker compose up -d
   ```
8. **Vérifications.** Toujours sur le serveur :

   ```bash
   docker compose logs caddy | grep -c 'certificate obtained successfully'
   docker compose exec -T app stat -c '%a %U' /app/data /app/journal
   docker compose logs --no-log-prefix app | grep -E 'Soirée restaurée|Attention : data/tables.json|Impossible de démarrer'
   ```

   Attendus : `2`, pour les certificats des noms définitifs ; s'il donne moins, attends une minute et relance cette commande. Après deux relances, `docker compose logs caddy | grep -i error` en donne la cause. Pour des noms déjà servis par ce serveur (nouvel essai), le compte reste plus bas : l'étape 9 vérifie alors le certificat. Puis deux fois `700 node` : ne corrige jamais ces droits à la main. Enfin une seule ligne, `Soirée restaurée : <n> tables, …`, avec le même `<n>` qu'à l'étape 2. Une ligne `Attention : data/tables.json` ou `Impossible de démarrer` arrête la bascule : suis « En cas d'échec » ci-dessous.
9. **QR imprimé.** Wi-Fi coupé, en 4G/5G, scanne un QR **imprimé** : la page de sa table doit s'ouvrir.
10. **Ancien chemin fermé.** Sur le serveur, remplace d'abord `<ancienne IPv4>` et les deux `clients.exemple.fr` :

    ```bash
    curl -fsS -o /dev/null --max-time 10 --resolve clients.exemple.fr:443:<ancienne IPv4> https://clients.exemple.fr/app.css
    echo "Code de sortie : $?"
    ```

    Cette requête vers l'ancienne adresse doit échouer : code de sortie différent de `0`. Toutes les versions du kit servent `/app.css`, alors que `/healthz` manque aux plus anciennes. Avec `0`, une file ou un relais répond encore à l'ancienne adresse : retourne sur le PC, arrête-les comme à l'étape 5, puis refais cette étape. Une ligne `bash:` avant ce code veut dire que la commande n'a pas tourné : remplace les valeurs, puis refais cette étape.

La restauration a remplacé `data/`, clé du bar d'essai comprise : donne maintenant le lien du bar aux gérants (section 13). KaraFun fermé, la page du bar finit sur « KaraFun fermé ou code changé : essais arrêtés ». C'est normal : à l'ouverture, suis la section 14. Retire ensuite les noms d'essai (section 9, point 6).

**En cas d'échec.** Avant l'étape 6, remets `data` à son nom s'il le faut (`Rename-Item "data-avant-serveur-AAAAMMJJ" data`) et les raccourcis de `KaraFun Plus.exe`. Relance le tunnel du PC ou le client DynHost, puis `DEMARRER.bat`. Le tunnel `cloudflared` se relance dans un PowerShell administrateur : `Set-Service cloudflared -StartupType Automatic`, puis `Start-Service cloudflared`.

Après l'étape 6, tant qu'aucune soirée n'a eu lieu sur le serveur, arrête d'abord le serveur par `docker compose stop`. Remets ensuite les noms des QR comme le dit le point 3 de la section 19, puis fais comme avant l'étape 6. N'utilise pas l'archive du serveur : `data-avant-serveur-AAAAMMJJ` garde les données du PC, intactes, alors que le serveur a pu réécrire l'adresse des QR. Si l'étape 7 a eu lieu, les volumes du serveur gardent le code KaraFun du PC : avant tout nouveau `docker compose up -d`, prépare le serveur comme le dit le début de la section 11 (noms d'essai, archive de départ). Spotify peut aussi demander une reconnexion sur le PC (« Reconnecter Spotify ») : le serveur a pu renouveler son jeton. Après une soirée sur le serveur, suis la section 19.

**Contrôle** : le QR imprimé ouvre sa table en 4G/5G, et l'étape 10 affiche un code de sortie différent de `0`, sans ligne `bash:` avant lui. Le lendemain, `Resolve-DnsName clients.exemple.fr -Type A` donne encore `<IPv4 du VPS>`.

## 13. Lien de la page du bar

Pour ouvrir la page des gérants, saisir directement `https://bar.exemple.fr/`
(le nom défini par `HOTE_BAR`). Le navigateur demande l'identifiant `bar` et le
mot de passe, puis ouvre l'administration. Aucun QR de table n'est nécessaire.
Caddy pose un marqueur d'entrée après cette authentification ; l'application
ne l'accepte que sur son port privé, depuis un proxy autorisé et pour son hôte
configuré. Le domaine clients efface ce marqueur, même envoyé par un téléphone.
Le marqueur ne donne pas directement accès aux API ; la page reçoit sa clé de
session par une redirection privée non mise en cache et sans référent.

Serveur en retrait, aux conteneurs arrêtés ou retirés (section 19, ou bascule abandonnée en section 12) : n'y lance ni `docker compose restart`, ni `docker compose up -d` (même garde en tête de la section 18). `restart` démarre aussi un conteneur arrêté, et la file du serveur se reconnecterait à KaraFun pendant une soirée du kit. La bascule suivante lui donne une clé neuve. Pour un mot de passe divulgué, remplace seulement `BAR_PASSWORD_HASH`, comme plus bas, sans démarrer la file.

Sur le serveur, dans `~/karafun-plus/deploy` :

```bash
docker compose exec app node server.js --print-staff-url
```

La commande affiche `https://bar.exemple.fr/staff?key=<clé>`. Son hôte doit être exactement `HOTE_BAR` de `.env`, lettre pour lettre ; sinon, corrige `.env` (section 10), relance `docker compose up -d`, puis relis le lien. Ce lien et le QR privé restent utilisables, notamment à travers le tunnel SSH ; l'adresse simple ci-dessus suffit pour l'ouverture habituelle. Garde les liens signés et le mot de passe privés, et transmets-les par deux canaux différents. Le navigateur demande d'abord le nom `BAR_USER` (`bar`) et le mot de passe, puis la page s'ouvre. Le lien ne change pas au redémarrage.

Un mot de passe divulgué permet d'ouvrir l'administration depuis l'adresse simple : remplace immédiatement `BAR_PASSWORD_HASH` comme ci-dessous. Renouvelle aussi la clé pour invalider les anciennes sessions et liens signés, puis redémarre la file. Si seul un lien signé a fui, renouvelle la clé de préférence hors soirée ; Caddy exige toujours le mot de passe.

```bash
docker compose exec app node server.js --rotate-staff-key
docker compose restart app
```

La file reprend sa soirée en quelques secondes. Redonne ensuite le nouveau lien, obtenu par la première commande de cette section : l'ancien répond « Réservé au bar. Rouvre la page du bar en te connectant comme la première fois. » Pour un mot de passe divulgué, refais aussi l'empreinte par la seule commande `docker run --rm -it caddy:2 caddy hash-password --bcrypt-cost 10` (section 10), jamais par tout le bloc de la section 10 : son `cp .env.example .env` écraserait `.env`. Remplace ensuite `BAR_PASSWORD_HASH` dans `.env`, par `nano .env`, puis lance `docker compose up -d`.

**À la première ouverture**, sur un serveur qui n'a encore servi à personne, le guide « Premiers pas » s'ouvre seul. Avant la bascule, touche « Passer le guide » : il demanderait le code KaraFun. Après une bascule, il ne s'ouvre pas. Son avancement est gardé dans `data/premiers-pas.json`, sauvegardé avec le reste ; « Plus » → « Premiers pas » le rouvre.

**Contrôle** : le lien ouvre la page du bar après le mot de passe ; après un renouvellement, l'ancien lien affiche « Réservé au bar », et dit de se reconnecter.

## 14. Ouverture du bar chaque soir

Sur le serveur, rien à lancer : la file reste allumée, nuit comprise. Rien à faire non plus à la fermeture : la soirée se clôt seule le matin, à partir de 8 h, après trois heures sans titre ; un événement en journée, commencé à partir de 4 h du matin, est clos le lendemain matin (GUIDE-BAR.md, « Fin de soirée automatique, le matin »). La file ne lance jamais KaraFun : il s'ouvre au PC du bar.

1. Sur le PC du bar, lance KaraFun lui-même, jamais `KaraFun Plus.exe`, qui ouvrirait une seconde file. Active ensuite sa Télécommande.
2. Ouvre la page du bar par son lien (section 13).
3. Si elle affiche « KaraFun fermé ou code changé : essais arrêtés », clique **une** fois sur « Reconnecter ». Si le code a changé, clique plutôt sur « Saisir le code », tape le nouveau code, puis clique sur « Connecter ».
4. Si elle affiche « KaraFun limite les essais jusqu’à … », attends sans cliquer : la file réessaie seule après l'heure indiquée.

**Contrôle** : `/readyz` (commande de la section 11) répond `"karafun":"connected"`, et la page du bar affiche « KaraFun connecté ».

## 15. Spotify

Le jeton, `data/spotify.json`, part avec `data/` : un bar déjà connecté le reste, sans rien faire. La musique ne joue jamais sur le serveur : Spotify Connect la joue sur le PC du bar ou sur une enceinte. Avant de t'en servir, lis ce que dit GUIDE-BAR.md du règlement de Spotify, qui n'autorise pas la diffusion dans un bar.

Première connexion : les trois étapes de la page du bar (GUIDE-BAR.md, « Spotify pendant les silences »), ouverte par son adresse `https://`. L'adresse de retour à déclarer chez Spotify est `https://<HOTE_BAR>/spotify/callback` ; elle vient de `KARAOKE_STAFF_URL`.

Reconnexion, rare (pastille « Spotify non connecté ») : « Plus », « Reconnecter Spotify ». Pour un bar connecté avant cette version, Spotify ne connaît que l'ancienne adresse, `http://127.0.0.1:3000/spotify/callback`, et refuse la nouvelle : ajoute la nouvelle dans les réglages de l'application Spotify (« Redirect URIs », étape 2 de la page du bar). L'ancienne marche encore pour une page du bar ouverte par `http://127.0.0.1:3000`, à travers le tunnel SSH de la partie « Caddy en panne ».

**Contrôle** : la pastille Spotify de la page du bar redevient verte, « Spotify · » suivi du nom de l'appareil.

## 16. Sauvegarde et restauration

Jamais en soirée : la sauvegarde arrête la file le temps de la copie. Dans `~/karafun-plus/deploy` :

```bash
./sauvegarde.sh
```

Le script écrit `Sauvegarde écrite : sauvegardes/karafun-plus-AAAAMMJJ-HHMMSSZ.tar.gz (…)`, puis relance la file. Copie l'archive hors du serveur, depuis le PowerShell du PC d'administration :

```powershell
scp karaoke@<IPv4 du VPS>:karafun-plus/deploy/sauvegardes/<nom de l'archive> .
```

Pour remettre une archive en place :

```bash
./restauration.sh sauvegardes/<nom de l'archive>
```

Tape `RESTAURER` pour confirmer. Le script sauvegarde d'abord l'état actuel, remplace `data/` et `journal/`, puis relance la file. Il la relance même sur un serveur en retrait, aux conteneurs arrêtés ou retirés (section 19) : n'y restaure alors qu'une archive sans code KaraFun, vérifiée comme le dit le début de la section 11.

**Sans sa ligne « Restauration terminée depuis … »** (disque plein, connexion coupée), regarde si le script a écrit « Sauvegarde écrite : … » :

- **Elle manque** : sa sauvegarde préalable a échoué avant tout changement. `data/` est intact, et le script a relancé la file telle quelle (sur un serveur en retrait, arrête-la tout de suite par `docker compose stop app`). Ne restaure rien : corrige la cause (`df -h /`), puis relance `./restauration.sh`.
- **Elle est là** : le script a relancé la file sur des données incomplètes. Lance tout de suite `docker compose stop app`, corrige la cause, puis restaure cette archive « Sauvegarde écrite : … », l'état d'avant la restauration.

**Après une restauration**, l'archive remet aussi sa clé du bar. Si elle est plus ancienne qu'un renouvellement de la clé, renouvelle-la de nouveau et redonne le lien (section 13). Spotify peut demander une reconnexion (section 15).

**L'archive est privée** : elle contient les prénoms, les QR secrets, la clé du bar et les jetons. Garde-la sur un disque protégé, jamais dans un message.

**Contrôle** : `ls -l sauvegardes/` montre l'archive en `-rw-------`, sa copie est sur le PC, et une restauration finit par « Restauration terminée depuis … ».

## 17. Mise à jour et retour à la version précédente

### Un clic depuis la page du bar

Après installation de l'agent ci-dessous, ouvrir **Plus → Mise à jour**, puis toucher
**Vérifier et mettre à jour**. Ce seul clic cherche la dernière release stable,
vérifie son image publiée, sauvegarde les données, installe et contrôle le démarrage.
La page indique les étapes et revient automatiquement. Les QR, les accès et les
réglages sont conservés ; rien à télécharger sur le PC du bar ou les téléphones.
Si l'application est déjà à jour, elle n'est pas redémarrée.

Le bouton est réservé aux gérants, avec la même protection que leurs autres commandes.
Hors soirée, aucun second clic n'est demandé. Pendant une soirée, le bouton reste
disponible : une confirmation prévient de l'interruption temporaire. L'annuler ne
lance aucune opération. Il n'est pas nécessaire de supprimer les tables ni de
déclarer les clients partis. La confirmation ne permet pas de passer outre une
sauvegarde en erreur ou une action KaraFun/Spotify encore en cours : attendre la
fin de cette action puis réessayer.

Une fois la demande acceptée, les nouvelles actions sont suspendues jusqu'à la fin
de la vérification. La sauvegarde
conserve tables, accès, listes de chansons, duos, déplacements manuels et prochain
annoncé. L'application candidate ne se connecte
pas à KaraFun avant sa validation. KaraFun peut continuer le titre en cours ; à
la reconnexion, sa situation réelle est rapprochée de la sauvegarde. Ensuite,
les automatismes habituels reprennent selon les réglages gardés.
Préférer une pause entre les titres pour limiter la gêne des clients.

Une panne après remplacement déclenche le retour à l'ancienne image, configuration et
sauvegarde des données. Le journal de transaction privé permet aussi de reprendre
après une coupure du VPS. Si cette récupération échoue, l'application reste verrouillée :
un administrateur doit lire le service, plutôt que de relancer la soirée sur un état incertain.
Une release qui nécessite une nouvelle variable de configuration est refusée avant
remplacement ; l'administrateur prépare ce réglage une seule fois.

Installation initiale par l'administrateur, hors soirée, dans le dépôt appartenant au
compte `karaoke` (Python standard et Docker sont nécessaires sur le VPS uniquement) :

```bash
sudo bash deploy/install-update-agent.sh --repo /home/karaoke/karafun-plus
cd deploy
docker compose up -d app
```

Le service et son minuteur `karafun-plus-update` tournent sur l'hôte. Le code de l'agent
et son journal de transaction restent hors du dépôt remplacé ; son état privé est dans
`~/.local/state/karafun-plus-update`. Seul le dossier d'échange `maintenance` est monté
dans le conteneur. L'application n'obtient ni socket Docker, ni clé SSH, ni accès sudo.
La demande ne contient qu'un identifiant et une date. Pour une version choisie (plus bas),
seul son numéro `vX.Y.Z` s'y ajoute, dans un fichier à part que l'agent vérifie. Aucune
commande, adresse de registre, image ou empreinte n'est fournie par le navigateur. Le dépôt
de publication et le registre sont fixés dans l'agent. Le minuteur traite les demandes toutes
les dix secondes, sans installer de version à l'insu du gérant.

**Installer la v3.5.0 (fin de soirée automatique).** Installe-la bar fermé : une
installation en pleine soirée peut découper la soirée en cours. Avant d'installer la
v3.5.0, exporte une soirée mélangée que tu veux garder entière : au premier démarrage,
la réparation la découpe ; seuls ses morceaux s'exportent ensuite, et l'original reste
dans `data/soirees-originales/`. Puis **Plus → Mise à jour → Vérifier et mettre à jour**,
refusé tant que `deploy/.env` a une ligne `KARAOKE_REPAIR` (§18, « Couper la
réparation »), et la liste « Après la mise à jour », plus bas. Une version d'avant la
v3.5.0 lit les soirées découpées, mais compte leurs lignes reportées comme des
inscriptions, des ouvertures de table et des bonus. En fin de soirée, plus rien à
faire : la file remet la soirée à zéro seule, dès 8 h, après trois heures sans titre
(GUIDE-BAR, « Fin de soirée automatique, le matin »).

Cette fonction concerne l'application du VPS. Le mode PC reste sans bouton de mise
à jour serveur ; sa mise à jour se fait en remplaçant le kit. Les correctifs du système
Ubuntu et de Docker restent la maintenance de la section 18.

### Revenir à une version précédente depuis la page du bar

Si une nouvelle version pose problème, la carte **Plus → Mise à jour** propose aussi
d'installer une autre version publiée. Choisis-la dans la liste, en général celle marquée
« version précédente », puis touche **Installer cette version**. Une confirmation est
toujours demandée. La suite est celle d'une mise à jour : sauvegarde, installation et
contrôle du démarrage. Si la version choisie ne démarre pas, la version en service revient
automatiquement, avec la sauvegarde des données.

La liste vient de l'agent de l'hôte, qui relit les releases du dépôt une fois par heure.
Elle ne garde que les releases stables et complètes, à partir de la v3.1.2, la première
installée par cet agent. Avant tout téléchargement, l'agent vérifie encore la version choisie
sur le dépôt, puis l'empreinte de son image, comme pour une mise à jour. Sans lecture
réussie depuis 3 heures, la liste disparaît de la page.

Les tables, les chansons et l'ordre de passage sont conservés. Une fonction apparue après
la version choisie n'y existe pas. Les réglages de `.env` ajoutés depuis restent en place pour
la mise à jour suivante ; une version qui demande un réglage absent est refusée avant
remplacement.

**Pendant une soirée**, les versions antérieures à la v4.0.0 sont grisées (« après la soirée
seulement ») et refusées : elles ne reprendraient pas toute la soirée. C'est vrai tant qu'elle
n'est pas remplacée par « Nouvelle soirée », même quand plus personne n'est inscrit. Après
« Nouvelle soirée », elles restent possibles.

Voici ce que chacune perdrait. Une version plus ancienne perd aussi ce que disent les lignes
suivantes, et ce qui est perdu l'est encore au retour à une version récente.

| Version | Ce qu'elle ne reprendrait pas |
|---|---|
| avant la v3.2.0 | les priorités, le prochain annoncé, l'historique des passages |
| v3.2, v3.3 | les derniers départs de table et la sortie de file notée pendant une alerte de KaraFun ; la copie prête d'une relance ⏮ passerait pour un titre déjà joué |
| v3.4 | la fin de soirée automatique et son bandeau |
| v3.5 | le compte des solos et duos de la file du bar (`stageCount`) |
| v3.6 | « Nouveaux de suite au plus » et la case du duo invité : les nouveaux passeraient tous d'abord, et un duo où l'on n'est qu'invité compterait comme son premier titre |
| v3.7 | les niveaux des candidatures : le premier qui touche « Je chante avec » l'emporterait ; la personne qui a refusé ou quitté un duo rouvert pourrait y postuler de nouveau ; un duo né d'un appel redeviendrait un solo au départ de l'invité |
| v3.8 | la règle d'un prénom par téléphone, la liste des téléphones partagés, les accords du bar et les demandes en attente |
| v3.9 | le mode « File d'attente » et la place de chacun : la soirée reprendrait dans le mode par tours réglé avant (« Chacun son tour » sans autre choix), premiers passages d'abord ; un appel de duo perdrait le mot écrit pour la salle |

Revenue à une version d'avant la v3.5.0, la soirée garde sans effet les déplacements de
personnes et les refus de duo motivés : `movedFrom` et `why` y sont des champs inconnus,
et la ligne d'un déplacement, une ligne inconnue de ses statistiques ; un téléphone déplacé retrouve
sa personne par le QR de reprise du bar ; `sw.js` reste inscrit sur les téléphones, sans
effet (ni `fetch` ni cache).

Après ce retour, **Vérifier et mettre à jour** réinstalle la dernière version, celle qui
posait problème : ne le toucher qu'une fois une version corrigée publiée. Une version
publiée avant ce choix n'a pas la liste ; ce bouton reste alors le moyen de revenir à la
dernière version.

La version choisie revient avec son `deploy/compose.yaml`. Jusqu'à la v3.2.0, ce fichier
n'avait pas les protections décrites à la section 1 (aucune capacité Linux, aucune
élévation de privilèges, image Caddy épinglée) : elles reviennent avec la mise à jour
suivante.

Pour retirer de la liste une release défectueuse ou vulnérable, le mainteneur la marque
« Pre-release » sur GitHub. L'agent ne la propose plus et refuse alors de l'installer.

Un agent installé avant cette fonction ne publie pas la liste : la carte montre seulement
le bouton de mise à jour. Le code de l'agent ne suit pas les mises à jour. Après la mise à
jour qui l'apporte, relance donc une fois son installation, hors soirée, quand aucune
mise à jour n'est en cours. C'est aussi un correctif de sécurité : le nouvel agent fixe les
droits de ses fichiers sur le fichier ouvert, plus par leur chemin dans le dossier partagé
avec le conteneur.

```bash
sudo bash deploy/install-update-agent.sh --repo /home/karaoke/karafun-plus
```

**Agent installé avant la v4.9.0 : le premier clic échoue.** La page affiche « Une commande
de mise à jour a échoué ; l'ancienne version est conservée. », et la soirée n'est pas touchée.
Docker voulait écrire dans le dossier personnel, que ce service ne peut que lire. Relance
l'installation de l'agent ci-dessus : le nouvel agent lui donne son propre dossier privé. En
attendant, cette commande, une fois, avec le compte du service (`karaoke`), débloque le bouton :

```bash
docker buildx ls
```

Le script d'installation publié après la v3.2.0 refuse un agent plus ancien que celui déjà
installé ; celui de la v3.2.0 ou d'avant ne le vérifie pas. Après un retour à une version
précédente, le dépôt contient l'ancien script et l'ancien agent : lance alors ceux de la
dernière release, extraits dans un dossier temporaire, sans changer la version du dépôt
(la mise à jour suivante prend sa révision pour celle en service). Le script installe
l'agent posé à côté de lui ; `vX.Y.Z` est la dernière release, page **Releases** du dépôt :

```bash
cd /home/karaoke/karafun-plus && git fetch --tags
dossier=$(mktemp -d)
git show vX.Y.Z:deploy/install-update-agent.sh > "$dossier/install-update-agent.sh"
git show vX.Y.Z:deploy/update-agent.py > "$dossier/update-agent.py"
sudo bash "$dossier/install-update-agent.sh" --repo /home/karaoke/karafun-plus
```

Cette première mise à jour vers une version qui fixe l'image de Caddy (après la v3.2.0) est
faite par l'ancien agent, qui ne télécharge cette image qu'au moment du remplacement. Sur
une connexion lente, télécharge-la d'abord, hors soirée : `docker pull` de l'image citée à
la ligne `image: caddy:` du `deploy/compose.yaml` de la nouvelle version (lisible avec
`git show` sur son tag). Les agents suivants la téléchargent avant tout arrêt.


**Revenir de la v3.5.0 à la v3.4.0.** Une version qui ne démarre pas revient seule à la
précédente, avec ses données. Sinon, choisis `v3.4.0` puis **Installer cette version**,
possible même avec une ligne `KARAOKE_REPAIR` dans `deploy/.env`. C'est refusé tant
qu'une soirée est en mémoire, titres à retirer de KaraFun compris : possible après
« Supprimer toutes les tables » ou la remise à zéro du matin, une fois ces titres retirés.
Une version d'avant la v3.5.0 lit les soirées découpées, mais compte leurs lignes
reportées comme des inscriptions, des ouvertures de table et des bonus, et garde les
champs nouveaux sans s'en servir. Une réparation inachevée (soirée marquée « · à
vérifier ») y montre aussi ses morceaux déjà écrits : rien n'est perdu, et la v3.5.0
finit la réparation à son retour. Avec la v3.4.0, fais de nouveau « Supprimer toutes
les tables » à chaque fermeture ; revenu ensuite à la v3.5.0, la réparation recoupe ce
que la v3.4.0 a mélangé.

### Après la mise à jour

- Les cinq premières minutes, dans `~/karafun-plus/deploy`. `docker compose ps` montre
  `app` en `(healthy)` ; la commande `/readyz` de la section 11 donne
  `"persistence":"ok"`. Ensuite, `docker compose logs --no-log-prefix app | grep -E '=== File karaoké|Réparation'`
  donne la ligne « === File karaoké v3.5.0 (…) === » et la ligne d'état « active » de la
  réparation ; puis une ligne « Réparation : » par soirée réparée, et le bilan
  « Réparation des soirées closes terminée : … » avec 0 en échec. La page du bar s'ouvre sans erreur ; le
  menu des statistiques nomme les soirées comme « ven. 6 nov. · 20:40 » ; une soirée
  découpée y porte « · séparée » et, une fois choisie, « séparée automatiquement
  (original conservé) » sous le titre de la page.
- La première soirée : la nuit qui suit l'installation, ne fais pas « Supprimer toutes
  les tables ». Le lendemain, après 8 h et trois heures sans titre, la page montre
  « Nouvelle soirée automatique à HH:MM… », et la soirée de la veille est seule dans les
  statistiques. Sinon, fais « Supprimer toutes les tables » et préviens le mainteneur.
- Les cinq premières minutes, aussi : la fenêtre « Détails » d'une table montre ses
  personnes et ses compteurs (« 4 titres, dont 1 dans KaraFun »), les tuiles des tables
  leurs « titres en file », et « Plus » son nouvel ordre ; aucun geste d'essai sur la
  vraie soirée.
- La première soirée, aussi : un premier refus de duo avec une réponse, un premier
  déplacement, et, sur un Android puis un iPhone, l'application installée et une
  notification téléphone verrouillé.

### Procédure manuelle de maintenance

Serveur en retrait, après un retour au kit (section 19) ou une bascule abandonnée après l'étape 7 de la section 12 : ses volumes gardent le code KaraFun. Prépare-le d'abord comme le dit le début de la section 11, sinon le `docker compose up -d` ci-dessous reconnecterait sa file à KaraFun pendant une soirée du kit.

Hors soirée, quand une release `vX.Y.Z` paraît, sauvegarde d'abord la soirée :

```bash
cd ~/karafun-plus/deploy
./sauvegarde.sh
```

Ne continue que si le script a écrit sa ligne `Sauvegarde écrite : …`. Prépare ensuite la nouvelle version sans la démarrer :

```bash
git fetch --tags
git checkout vX.Y.Z
diff <(grep -o '^[A-Z_]*=' .env | sort) <(grep -o '^[A-Z_]*=' .env.example | sort)
sed -i 's/^KARAFUN_PLUS_VERSION=.*/KARAFUN_PLUS_VERSION=vX.Y.Z/' .env
docker compose pull
docker image inspect --format '{{index .RepoDigests 0}}' ghcr.io/jpfroud/karafun-plus:vX.Y.Z
```

`diff` compare les clés de `.env` et de `.env.example` et ne doit rien afficher. Seule exception, la ligne `KARAOKE_REPAIR` de « Couper la réparation » (section 18) : garde-la jusqu'au contrôle de la nouvelle version, à la fin de cette procédure. Sinon, ajoute à `.env` le réglage nouveau, décrit par les notes de la release. Ne modifie que `.env` : les autres fichiers de `deploy/` suivent la version. Si une autre commande de ce bloc affiche une erreur, ne démarre rien : les lignes suivantes ont tourné quand même. Remets alors la version actuelle, comme plus bas quand les empreintes diffèrent.

Compare l'empreinte affichée par `docker image inspect` à la ligne « Empreinte » des notes de la release (`ghcr.io/jpfroud/karafun-plus@sha256:…`). Si elles sont identiques, démarre la nouvelle version. Caddy est recréé pour relire son `Caddyfile`, que `git checkout` a pu changer :

```bash
docker compose up -d
docker compose up -d --force-recreate caddy
```

Si elles diffèrent, ne lance pas `docker compose up -d` : la version actuelle tourne toujours. Remets `.env` et `deploy/` sur elle, retire l'image refusée, puis signale l'écart au mainteneur du dépôt :

```bash
sed -i 's/^KARAFUN_PLUS_VERSION=.*/KARAFUN_PLUS_VERSION=vA.B.C/' .env
git checkout vA.B.C
docker image rm ghcr.io/jpfroud/karafun-plus:vX.Y.Z
```

Retour à la version précédente : les mêmes commandes, en échangeant `vX.Y.Z` et `vA.B.C` partout, bloc « si elles diffèrent » compris : `vA.B.C` devient la version à installer, et `vX.Y.Z` la version en service, à remettre par `sed` et `git checkout` ; l'empreinte se compare aux notes de la release `vA.B.C`. Si la file refuse ensuite de démarrer, restaure l'archive faite juste avant la mise à jour (section 16).

**Contrôle** : `docker compose ps` montre `app` en `(healthy)`, et `git describe --tags --exact-match` comme `docker compose logs --no-log-prefix app | grep '=== File karaoké'` affichent la version voulue.

Pour la version corrigée d'une réparation coupée, ce contrôle passé, retire la ligne `KARAOKE_REPAIR` et recrée `app` par l'étape 4 de « Couper la réparation » (section 18). Retirée plus tôt, elle manquerait au retour à la version précédente, qui relancerait alors la réparation en cause.

## 18. Vérifications et dépannage

Serveur en retrait, aux conteneurs arrêtés ou retirés (section 19, ou bascule abandonnée en section 12) : ne démarre la file par aucune commande, ni `docker compose restart`, ni `docker compose start`, ni `docker compose up -d`. Sa file se reconnecterait à KaraFun pendant une soirée du kit. Seuls `docker compose ps`, `df -h /` et la mise à jour du système s'y appliquent : `app` y reste arrêté ou absent, même après `sudo reboot`, et c'est normal. La purge du journal, qui demande la file démarrée, attend le prochain essai (section 11).

Dans `~/karafun-plus/deploy`, les contrôles de tous les jours, sans effet sur la file. `docker compose ps` donne l'état des conteneurs, `app` en `(healthy)`, et `df -h /` la place libre sur le disque. `/readyz` (commande de la section 11) donne l'état de KaraFun et de la sauvegarde, sans secret.

```bash
docker compose ps
df -h /
```

Redémarrer la file, la soirée reprend :

```bash
docker compose restart app
```

L'arrêter, jamais en soirée ; la soirée est enregistrée :

```bash
docker compose stop app
```

Lire les options du programme, sans effet sur la file. Une option inconnue arrête la commande au lieu de lancer une seconde file :

```bash
docker compose exec app node server.js --help
```

Chaque mois, mesure le journal. Après une sauvegarde (section 16), retire ses fichiers de plus de 90 jours :

```bash
docker compose exec -T app du -sh /app/journal
docker compose exec -T app find /app/journal -maxdepth 1 -type f -mtime +90 -print -delete
```

Chaque mois aussi, hors soirée, mets le système à jour. Les mises à jour automatiques de la section 4 ne suivent pas le dépôt de Docker : sans cela, Docker et containerd ne recevraient jamais leurs correctifs. La mise à jour de Docker redémarre les conteneurs, et la soirée reprend :

```bash
sudo apt update
sudo apt full-upgrade -y
docker compose ps
[ "/boot/vmlinuz-$(uname -r)" = "$(ls -1 /boot/vmlinuz-* | sort -V | tail -1)" ] || echo "Redémarrage nécessaire : nouveau noyau installé"
```

La dernière commande compare le noyau en marche au plus récent installé. Si elle affiche `Redémarrage nécessaire`, ou si le fichier `/var/run/reboot-required` existe (Ubuntu seulement : Debian ne le crée pas), redémarre par `sudo reboot` : la file repart seule. Vérifie ensuite que `docker compose ps` montre `app` en `(healthy)`.

**Caddy en panne** (pages injoignables, `caddy` arrêté dans `docker compose ps`) : la page du bar reste joignable par le tunnel ci-dessous. `docker compose logs caddy` en donne la cause : `wrong argument count` y signale un `ACME_EMAIL` resté au texte d'exemple (section 10).

Le tunnel SSH, depuis le PC d'administration, sans kit lancé (le port 3000 de ce PC doit être libre) :

```powershell
ssh -N -L 3000:127.0.0.1:3000 karaoke@<IPv4 du VPS>
```

Laisse cette fenêtre ouverte. Dans le navigateur de ce PC, ouvre d'abord `http://127.0.0.1:3000/readyz`, sans clé : la réponse doit contenir `"mode":"server"`. Sinon, un autre programme tient le port 3000 de ce PC : ferme le tunnel et n'envoie pas la clé. Ouvre ensuite `http://127.0.0.1:3000/staff?key=<clé>`, avec la clé du lien de la section 13. Ctrl+C dans la fenêtre PowerShell ferme le tunnel.

**`app` redémarre en boucle** (`Restarting` dans `docker compose ps`), le journal dit `Impossible de démarrer : data/staff-key ne contient pas une clé valable`, et `docker compose exec` échoue. Voici la seule exception permise : une commande ponctuelle écrit une clé neuve, puis s'arrête sans ouvrir de port.

```bash
docker compose run --rm app node server.js --rotate-staff-key
docker compose up -d
```

Attends que `docker compose ps` montre `app` en `(healthy)`, puis lis le nouveau lien :

```bash
docker compose exec app node server.js --print-staff-url
```

Redonne-le ensuite aux gérants (section 13). Une autre ligne `Impossible de démarrer : …` donne sa cause, le plus souvent un réglage de `.env` : corrige-le, puis lance `docker compose up -d`.

**Notifications qui n'arrivent pas.** Le serveur les confie au service du navigateur, en HTTPS sortant : `web.push.apple.com` (iPhone, Safari), `fcm.googleapis.com` (Chrome, Samsung Internet), `updates.push.services.mozilla.com` (Firefox), `*.notify.windows.com` (Edge). Une ligne `Notifications : <service> ne répond pas` ou `refuse (code …)` du journal dit que l'envoi échoue, et la page du téléphone reprend la main tant qu'elle est ouverte. Sans cette ligne, le message est parti : regarde l'autorisation du téléphone et son mode « Ne pas déranger ».

**Journal pour un diagnostic.** Le journal cite des prénoms : n'envoie jamais un fichier entier. Relis-le, par `docker compose logs --no-log-prefix app`, et copie seulement les lignes de connexion à KaraFun, sans aucun prénom. Pour la réparation des soirées, « Envoyer une soirée au développeur » (plus bas) dit quelles lignes envoyer.

Jamais : `docker compose down -v` (il efface les volumes, donc la soirée et la clé) ; `docker compose run` hors de deux exceptions, celle ci-dessus et les commandes de la réparation des soirées (plus bas), application arrêtée : seconde file ; `node server.js` lancé en SSH (seconde file) ; publier `journal/` (il contient des prénoms).

**Contrôle** : `docker compose ps` montre `caddy` et `app` en marche, `app` en `(healthy)`, et `/readyz` répond ; sur un serveur en retrait, aucun des deux n'est en marche.

### Réparation des soirées

Quand « Supprimer toutes les tables » a été oublié, une soirée peut mêler plusieurs nuits, et ses statistiques avec. À chaque démarrage, la file répare ces soirées : elle découpe chacune en une soirée par nuit, coupée le matin, au premier instant à partir de 8 h où aucun titre n'a commencé depuis trois heures ; une journée commencée à partir de 4 h du matin est coupée le lendemain. Elle revoit la soirée en cours avant de répondre à la première requête, puis, une à une, les soirées closes pas encore vérifiées, jamais pendant une mise à jour. L'index `data/soirees/.bornage.json` garde l'état de chaque soirée close vérifiée, et l'original de chaque soirée découpée reste dans `data/soirees-originales/<id>/1/` (section 20).

Le journal du serveur le dit : à chaque démarrage, une ligne d'état, « Réparation des soirées : active. » ; une ligne « Réparation : <id> … » par soirée revue ; puis le bilan « Réparation des soirées closes terminée : … ». Une ligne d'échec qui porte « essai 1 sur 3 » ou « essai 2 sur 3 » finit par « reprise au prochain démarrage » : rien à faire, la réparation se refait seule. Une ligne « notée failed » finit par ce qu'il faut faire, avec le titre de la procédure à suivre ci-dessous. Dans le menu des statistiques, une soirée découpée porte « · séparée », une soirée que la réparation n'a pas pu découper « · à vérifier » (GUIDE-BAR.md, « Statistiques de la soirée »).

### Couper la réparation

À la demande du mainteneur seulement : une réparation qui échoue ou semble fausse à chaque démarrage (marque « · à vérifier » de la liste des soirées), en attendant le correctif. `KARAOKE_REPAIR=off` dans `deploy/.env` coupe le découpage des soirées, rien d'autre. Dans `~/karafun-plus/deploy` :

1. Ajoute la ligne, précédée d'une ligne vide, puis recrée `app`. Sans la ligne vide, un `.env` sans fin de ligne collerait la clé à sa dernière ligne.

   ```bash
   printf '\nKARAOKE_REPAIR=off\n' >> .env
   docker compose up -d app
   ```

2. Contrôle :

   ```bash
   docker compose logs --no-log-prefix app | grep 'Réparation des soirées'
   ```

   La commande doit montrer « Réparation des soirées : coupée (KARAOKE_REPAIR=off). La remise à zéro du matin reste. Pour la rallumer, retire KARAOKE_REPAIR (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »). ».
3. Tant que la ligne est dans `.env`, « Vérifier et mettre à jour » est refusé par « Cette version nécessite un réglage du serveur avant son installation. », qui ne la nomme pas (`deploy/update-agent.py`). La carte « Mise à jour » le rappelle sous son bouton. « Installer cette version » reste possible : une version choisie admet un réglage en trop.
4. Pour la version corrigée, garde la ligne pendant son installation : choisis cette version dans la liste de la carte « Mise à jour », puis touche « Installer cette version » (section 17). Elle y paraît dans l'heure qui suit sa publication. Si elle ne démarre pas, l'agent remet la version en service, la réparation toujours coupée. Une fois la version corrigée en service, `app` en `(healthy)` dans `docker compose ps` comme au contrôle de la section 17, retire la ligne entière, puis recrée `app` :

   ```bash
   sed -i '/^KARAOKE_REPAIR=/d' .env
   docker compose up -d app
   ```

   Jamais le `sed` avant l'installation : à un retour automatique (contrôles en échec, coupure du VPS), l'agent remet le `.env` d'avant, et la version en cause repartirait sans la ligne, sa réparation rallumée, soirée en cours comprise. Une ligne `KARAOKE_REPAIR=` vide rallume la réparation, mais bloque encore « Vérifier et mettre à jour ». Sans liste de versions sur la carte (agent installé avant elle, section 17), la « Procédure manuelle de maintenance » de la section 17 garde aussi la ligne jusqu'à son contrôle.

5. Pour rallumer la réparation sur la même version : la commande `sed` de l'étape 4, puis `docker compose up -d app`. Le contrôle de l'étape 2 montre alors « Réparation des soirées : active. ».

Sur le PC du bar, la variable se pose dans une invite, avant de lancer le kit (GUIDE-BAR.md, « Couper la réparation sur le PC »).

### Commandes communes de la réparation

Les trois procédures suivantes nomment une soirée par son identifiant d'origine, `<id>`, de la forme `2026-11-06_2040_ab12`, que donnent ses lignes « Réparation : » du journal du serveur.

- Sur le serveur, dans `~/karafun-plus/deploy`, `data/` est dans le volume `karafun-data`. Application arrêtée, les commandes passent par `docker compose run --rm --no-deps -T app`, comme `deploy/sauvegarde.sh`, seconde exception de la ligne « Jamais » plus haut ; application en marche, par `docker compose exec -T app`. Pose d'abord `id=<id>`, puis tape `"$id"` à la place de `<id>`.
- Sur le PC du bar, dans PowerShell, dans le dossier `karaoke-bar` : `node\node.exe` à la place de `node`, après `$id = '<id>'`, puis `$id` à la place de `<id>`.
- Chaque commande `node` tient sur une ligne, sans point d'exclamation, dollar ni accent grave, ses chaînes entre apostrophes droites : la même ligne passe telle quelle dans bash et dans PowerShell. Elle vérifie d'abord `<id>` : un identifiant vide, mal tapé ou fait d'un chemin écrit « Identifiant de soirée invalide : … Rien ne change. », puis s'arrête avant toute lecture ou écriture.
- Les lignes de `tar` et du retrait d'un morceau font la même vérification, en tête de la même ligne : sans un identifiant de la forme `2026-11-06_2040_ab12`, elles écrivent ce message et ne lancent rien.

### Revenir à l'original d'une soirée découpée

Seulement pour une soirée close quand sa copie a été prise : le `meta.json` de `data/soirees-originales/<id>/1/` a un `endedAt`. Aucune variable à poser : les autres soirées restent réparées, et « Vérifier et mettre à jour » reste possible. La soirée reste entière tant que la règle de bornage ne change pas ; une règle nouvelle repartirait de cet original (`TODOS.md`). Sur le PC, mêmes fichiers, dans le dossier `data` du kit.

Une soirée coupée pendant qu'elle était en cours (`endedAt` vide dans la copie) ne se recopie jamais : la copie n'a pas les lignes écrites après la coupure. Elle attend un outil de rattachement (`TODOS.md`). Pas à pas, bar fermé, avec les commandes communes :

1. Arrête l'application, puis garde une copie de tout. Sur le serveur, `./sauvegarde.sh` ne relance pas une file arrêtée, et doit écrire sa ligne « Sauvegarde écrite : … ».

   ```bash
   docker compose stop app
   ./sauvegarde.sh
   ```

   ```powershell
   .\ARRETER.bat
   Copy-Item -Recurse data "data-avant-original-$(Get-Date -Format yyyyMMdd-HHmm)"
   ```

2. Vérifie la copie : la commande écrit un nombre, l'heure de clôture de la soirée. Avec `null` ou `undefined`, la soirée a été coupée pendant qu'elle était en cours : arrête-toi là, et relance l'application (étape 7).

   ```bash
   id=<id>
   docker compose run --rm --no-deps -T app node -p "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}require('./data/soirees-originales/'+process.argv[1]+'/1/meta.json').endedAt" "$id"
   ```

   ```powershell
   $id = '<id>'
   node\node.exe -p "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}require('./data/soirees-originales/'+process.argv[1]+'/1/meta.json').endedAt" $id
   ```

3. Liste, sans rien changer, les morceaux à retirer, un nom par ligne. La liste ne donne jamais `<id>` lui-même : le dernier morceau garde cet identifiant.

   ```bash
   docker compose run --rm --no-deps -T app node -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),id=process.argv[1],v=require('./evening-journal').validEveningId;for(const n of fs.readdirSync('data/soirees')){if(n===id||v(n)===false)continue;let m=null;try{m=JSON.parse(fs.readFileSync('data/soirees/'+n+'/meta.json','utf8'))}catch(e){}if(m&&m.split&&m.split.from===id)console.log(n)}" "$id"
   ```

   ```powershell
   node\node.exe -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),id=process.argv[1],v=require('./evening-journal').validEveningId;for(const n of fs.readdirSync('data/soirees')){if(n===id||v(n)===false)continue;let m=null;try{m=JSON.parse(fs.readFileSync('data/soirees/'+n+'/meta.json','utf8'))}catch(e){}if(m&&m.split&&m.split.from===id)console.log(n)}" $id
   ```

4. Retire ces dossiers un par un, par leur nom : pour chaque nom de la liste, pose-le à la place de `<morceau>`, puis lance la ligne qui suit.

   ```bash
   morceau=<morceau>
   if [[ $morceau =~ ^[[:digit:]]{4}-[[:digit:]]{2}-[[:digit:]]{2}_[[:digit:]]{4}_[[:digit:]abcdef]{4}$ ]]; then docker compose run --rm --no-deps -T app rm -r "data/soirees/$morceau"; else echo "Identifiant de soirée invalide : $morceau (forme 2026-11-06_2040_ab12). Rien ne change." >&2; fi
   ```

   ```powershell
   $morceau = '<morceau>'
   if ($morceau -cmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}_[0-9a-f]{4}\z') { Remove-Item -Recurse "data\soirees\$morceau" } else { throw "Identifiant de soirée invalide : $morceau (forme 2026-11-06_2040_ab12). Rien ne change." }
   ```

5. Recopie l'original, jamais `copie-complete` : `journal.jsonl`, `meta.json` et `summary.json`. Si la copie n'a pas de `summary.json`, celui du dernier morceau est retiré.

   ```bash
   docker compose run --rm --no-deps -T app node -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),id=process.argv[1],o='data/soirees-originales/'+id+'/1/',d='data/soirees/'+id+'/';for(const n of ['journal.jsonl','meta.json'])fs.copyFileSync(o+n,d+n);if(fs.existsSync(o+'summary.json'))fs.copyFileSync(o+'summary.json',d+'summary.json');else fs.rmSync(d+'summary.json',{force:true});console.log(id+' : original recopié')" "$id"
   ```

   ```powershell
   node\node.exe -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),id=process.argv[1],o='data/soirees-originales/'+id+'/1/',d='data/soirees/'+id+'/';for(const n of ['journal.jsonl','meta.json'])fs.copyFileSync(o+n,d+n);if(fs.existsSync(o+'summary.json'))fs.copyFileSync(o+'summary.json',d+'summary.json');else fs.rmSync(d+'summary.json',{force:true});console.log(id+' : original recopié')" $id
   ```

6. Note `<id>` `'ok'` dans `data/soirees/.bornage.json`, pour que la réparation ne la recoupe pas :

   ```bash
   docker compose run --rm --no-deps -T app node -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),f='data/soirees/.bornage.json',id=process.argv[1],x=JSON.parse(fs.readFileSync(f,'utf8'));x.checked[id]='ok';fs.writeFileSync(f+'.tmp',JSON.stringify(x));fs.renameSync(f+'.tmp',f);console.log(id+' : ok dans '+f)" "$id"
   ```

   ```powershell
   node\node.exe -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),f='data/soirees/.bornage.json',id=process.argv[1],x=JSON.parse(fs.readFileSync(f,'utf8'));x.checked[id]='ok';fs.writeFileSync(f+'.tmp',JSON.stringify(x));fs.renameSync(f+'.tmp',f);console.log(id+' : ok dans '+f)" $id
   ```

7. Relance l'application (`docker compose start app` ; sur le PC, `KaraFun Plus.exe`), puis contrôle : le menu des statistiques montre la soirée sans « · séparée », et plus aucun de ses morceaux.

Pour une soirée coupée pendant qu'elle était en cours, comme pour tout doute : « Couper la réparation », puis « Envoyer une soirée au développeur ».

### Refaire une réparation en échec

Une soirée notée `failed` (« · à vérifier » dans le menu des statistiques, et sa ligne « Réparation : <id> en échec … notée failed … ») n'est refaite qu'avec une version nouvelle de l'application. Une fois la cause réglée (disque libéré, fichier remis), refais-la sans attendre, bar fermé, avec les commandes communes :

1. Arrête l'application : `docker compose stop app` ; sur le PC, `.\ARRETER.bat`.
2. Retire la seule entrée `<id>` de `data/soirees/.bornage.json`, jamais tout le fichier : un index absent ou illisible se lit comme vide, et une soirée remise à l'original serait recoupée. La commande refuse une entrée absente, sans rien changer.

   ```bash
   id=<id>
   docker compose run --rm --no-deps -T app node -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),f='data/soirees/.bornage.json',id=process.argv[1],x=JSON.parse(fs.readFileSync(f,'utf8'));if(typeof x.checked[id]==='undefined'){console.error(id+' absent de '+f+' : rien ne change.');process.exitCode=1}else{delete x.checked[id];fs.writeFileSync(f+'.tmp',JSON.stringify(x));fs.renameSync(f+'.tmp',f);console.log(id+' retiré de '+f+' : refait au prochain démarrage.')}" "$id"
   ```

   ```powershell
   $id = '<id>'
   node\node.exe -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),f='data/soirees/.bornage.json',id=process.argv[1],x=JSON.parse(fs.readFileSync(f,'utf8'));if(typeof x.checked[id]==='undefined'){console.error(id+' absent de '+f+' : rien ne change.');process.exitCode=1}else{delete x.checked[id];fs.writeFileSync(f+'.tmp',JSON.stringify(x));fs.renameSync(f+'.tmp',f);console.log(id+' retiré de '+f+' : refait au prochain démarrage.')}" $id
   ```

3. Relance l'application (`docker compose start app` ; sur le PC, `KaraFun Plus.exe`), puis lis la dernière ligne « Réparation : » de `<id>` : réussie, ou en échec avec sa cause.

   ```bash
   docker compose logs --no-log-prefix app | grep "$id"
   ```

   ```powershell
   Select-String -Path journal\serveur-*.log -Encoding UTF8 -Pattern $id
   ```

### Envoyer une soirée au développeur

Application en marche, à la demande du développeur : une soirée mal découpée, ou une réparation en échec par une exception. Deux envois : `envoi.txt`, les seules lignes du journal du serveur dont le message commence par « Réparation » ou par « Fin de soirée », sans prénom ; puis les dossiers de la soirée, qui portent des prénoms. Jamais une ligne où ces mots viennent plus loin, ni la ligne « Clé du bar », écrite en clair au journal en mode PC.

Sur le serveur, avec les commandes communes :

```bash
id=<id>
docker compose exec -T app sh -c 'grep -hE "^[^ ]+ (Réparation|Fin de soirée)" /app/journal/serveur-*.log' | grep -v 'Clé du bar' > ~/envoi.txt
docker compose exec -T app node -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),id=process.argv[1],v=require('./evening-journal').validEveningId;for(const n of fs.readdirSync('data/soirees')){if(n===id||v(n)===false)continue;let m=null;try{m=JSON.parse(fs.readFileSync('data/soirees/'+n+'/meta.json','utf8'))}catch(e){}if(m&&m.split&&m.split.from===id)console.log(n)}" "$id"
if [[ $id =~ ^[[:digit:]]{4}-[[:digit:]]{2}-[[:digit:]]{2}_[[:digit:]]{4}_[[:digit:]abcdef]{4}$ ]]; then (umask 077; docker compose exec -T app tar -czf - -C /app "data/soirees/$id" "data/soirees-originales/$id" > ~/soiree-"$id".tar.gz); else echo "Identifiant de soirée invalide : $id (forme 2026-11-06_2040_ab12). Rien ne change." >&2; fi
```

La commande `node` liste les morceaux de la soirée, comme l'étape 3 de « Revenir à l'original d'une soirée découpée ». Ajoute chacun à la commande `tar`, `"data/soirees/<morceau>"` après `"data/soirees-originales/$id"`. La ligne de `tar` vérifie d'abord `$id`, et `umask 077` crée l'archive lisible par toi seul. Une soirée jamais découpée (une réparation en échec avant sa copie, par une exception par exemple) n'a pas de dossier dans `data/soirees-originales/` : `tar` écrit alors « Cannot stat » pour lui et finit en erreur, mais l'archive garde le reste.

Sur le PC du bar, dans PowerShell, dans le dossier `karaoke-bar` :

```powershell
$id = '<id>'
Select-String -Path journal\serveur-*.log -Encoding UTF8 -Pattern '^\S+ (Réparation|Fin de soirée)' | ForEach-Object { $_.Line } | Where-Object { $_ -notmatch 'Clé du bar' } | Set-Content -Path $HOME\envoi.txt -Encoding UTF8
node\node.exe -e "const ok=require('./evening-journal').validEveningId(process.argv[1]);if(ok===false){console.error('Identifiant de soirée invalide : '+process.argv[1]+' (forme 2026-11-06_2040_ab12). Rien ne change.');process.exit(1)}const fs=require('fs'),id=process.argv[1],v=require('./evening-journal').validEveningId;for(const n of fs.readdirSync('data/soirees')){if(n===id||v(n)===false)continue;let m=null;try{m=JSON.parse(fs.readFileSync('data/soirees/'+n+'/meta.json','utf8'))}catch(e){}if(m&&m.split&&m.split.from===id)console.log(n)}" $id
if ($id -cmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}_[0-9a-f]{4}\z') { tar.exe -czf "$HOME\soiree-$id.tar.gz" "data/soirees/$id" "data/soirees-originales/$id" } else { throw "Identifiant de soirée invalide : $id (forme 2026-11-06_2040_ab12). Rien ne change." }
```

Les morceaux s'ajoutent de même à la commande `tar.exe`, entre les accolades de sa vérification ; `tar.exe` sert déjà à la section 19. Sans dossier dans `data/soirees-originales/`, `tar.exe` le signale de même, sans gâter l'archive. Jamais `findstr`, qui ne trouve pas un mot accentué dans un fichier UTF-8, ni `Compress-Archive`, qui mettrait les deux dossiers `<id>` au même nom.

Relis `envoi.txt` avant l'envoi. Le dépôt et ses issues sont publics : `envoi.txt`, sans prénom, peut aller dans une issue « Défaut », dont le champ « Journal » (`.github/ISSUE_TEMPLATE/defaut.yml`) nomme ces lignes, sans la ligne « Clé du bar ». Les dossiers portent des prénoms (`meta.json`, section 20) : ils partent par un chemin privé convenu avec le développeur, comme une archive (section 16), jamais dans un message, une issue, une PR ni un signalement de faille. Chez le développeur aussi, ils restent hors du dépôt.

## 19. Retour arrière vers le kit Windows

Bar fermé. Sur le serveur, dans `~/karafun-plus/deploy` :

```bash
docker compose stop app
./sauvegarde.sh
docker compose stop
```

La sauvegarde ne relance pas la file, déjà arrêtée. Recopie `<nom de l'archive>` depuis sa ligne `Sauvegarde écrite : …`. Sans cette ligne, arrête-toi : l'archive de la dernière soirée manquerait. Note aussi son empreinte, donnée par `sha256sum sauvegardes/<nom de l'archive>`. Puis, sur le PC Windows :

1. Télécharge le kit `vX.Y.Z` neuf, de la même version que le serveur, avec le fichier `KIT-BAR-KARAFUN.zip.sha256` de la release. `(Get-FileHash KIT-BAR-KARAFUN.zip -Algorithm SHA256).Hash.ToLower()` doit donner le premier mot de ce fichier. Sinon, ne décompresse pas le kit ; s'ils sont égaux, décompresse-le entièrement, dans un dossier neuf. Dans la suite, `<dossier karaoke-bar du kit>` est son dossier `karaoke-bar`, jamais celui de l'ancien kit.
2. Récupère l'archive, et n'en extrais que `data`. `scp` se lance depuis le PC d'administration : si le kit est sur un autre PC, porte-y ensuite l'archive (clé USB), dans `<dossier karaoke-bar du kit>`, puis fais-y `Get-FileHash` et `tar.exe`. Efface ensuite l'archive de la clé USB (section 20).

   ```powershell
   Set-Location "<dossier karaoke-bar du kit>"
   scp karaoke@<IPv4 du VPS>:karafun-plus/deploy/sauvegardes/<nom de l'archive> .
   (Get-FileHash <nom de l'archive> -Algorithm SHA256).Hash.ToLower()
   ```

   L'empreinte doit être celle notée sur le serveur. Sinon, la copie est abîmée : refais-la, et n'en extrais rien, car une archive tronquée donnerait un `data` incomplet. Puis :

   ```powershell
   tar.exe -xzf <nom de l'archive> data
   Remove-Item data\staff-key -ErrorAction SilentlyContinue
   ```

   La dernière ligne retire la clé du bar du serveur. Le kit ne s'en sert pas, et une bascule suivante la remettrait en service, avec l'ancien lien des gérants.

3. Chez OVHcloud, retire d'abord les entrées CAA du nom des QR. Remets ensuite sa cible sur `<ancienne IPv4>`, ou l'ancien CNAME ou DynHost. Pour remettre un CNAME, supprime aussi l'entrée A posée à l'étape 6 de la section 12 : un CNAME ne coexiste avec aucune autre entrée du même nom. Si son « TTL » est revenu à 3600, compte jusqu'à une heure. Relance ensuite le tunnel ou le relais du PC : pour `cloudflared`, dans un PowerShell administrateur, `Set-Service cloudflared -StartupType Automatic`, puis `Start-Service cloudflared`. Relance aussi le client DynHost arrêté à l'étape 5 de la section 12, et remets les entrées AAAA retirées, s'il y en avait.
4. Dans `<dossier karaoke-bar du kit>`, crée les raccourcis de `KaraFun Plus.exe` sur le bureau et dans la barre des tâches, à la place de ceux retirés à l'étape 5 de la section 12. Double-clique ensuite sur l'un d'eux. Préviens les gérants : chaque soir, ils lancent de nouveau la file par ce raccourci, comme avant la bascule, et non plus KaraFun seul.

Sur le serveur enfin, retire les conteneurs. Les volumes restent, pour un nouvel essai : jamais l'option qui les efface. Ils gardent aussi le code KaraFun, et la file du serveur s'y reconnecterait à son prochain démarrage. Pour un nouvel essai ou une mise à jour (section 17), prépare donc d'abord le serveur comme le dit le début de la section 11 (noms d'essai, archive de départ), avant tout `docker compose up -d`.

```bash
docker compose down
```

Avant de résilier le VPS, retire chez OVHcloud toute entrée qui vise `<IPv4 du VPS>`, celle de `HOTE_BAR` comprise : un autre client d'OVHcloud pourrait recevoir cette adresse.

Avec le kit Windows, ne relaie jamais le port du bar (3000) par un proxy HTTPS : en mode PC, un relais HTTPS installé sur la même machine fait paraître locale toute requête, et n'importe qui ouvrirait la page du bar.

**Contrôle** : un QR imprimé ouvre sa table en 4G/5G par le PC, et le raccourci de `KaraFun Plus.exe` ouvre la page du bar du kit neuf, avec les tables de la soirée. Avec `cloudflared`, `Get-Service cloudflared | Select-Object Status, StartType` affiche `Running` et `Automatic`.

## 20. Données personnelles et accès

Dans le panier préparé, la file est hébergée à Varsovie, en Pologne (Union européenne), sur un VPS d'OVHcloud. Vérifie la région du VPS livré avant de reprendre cette indication dans l'affiche destinée aux clients. Informe-les par cette affiche, comme avec le kit.

Les prénoms et les heures de présence sont des données personnelles. Voici où ils sont :

- **`data/`** : soirées et statistiques ;
- **`journal/`** : le journal du serveur et celui de KaraFun citent des prénoms ;
- **chaque archive** de `deploy/sauvegardes/` et ses copies ;
- **les journaux des conteneurs**, que Docker garde jusqu'à 50 Mo chacun : celui de `app` cite les mêmes prénoms, celui de `caddy` des adresses IP de téléphones. La purge de la section 18 n'y touche pas : ils disparaissent quand le conteneur est recréé, à la mise à jour suivante ou, hors soirée, par `docker compose up -d --force-recreate`. Sur un serveur en retrait, qui ne doit pas démarrer (section 13), retire-les plutôt par `docker compose down` ;
- **les PC Windows** : `data-avant-serveur-AAAAMMJJ`, les archives `karafun-plus-pc-AAAAMMJJ.tar.gz` et celles copiées par `scp`, l'ancien dossier `journal` du kit, et la clé USB qui a porté une archive entre deux PC (sections 12 et 19). Range-les sur le disque protégé de la section 16, et efface-les quand le retour au kit n'est plus utile.

**Les notifications** passent par Apple, Google, Mozilla ou Microsoft, selon le téléphone. Leur texte (prénoms, titres) est chiffré pour ce seul téléphone : le service voit l'adresse du site, l'heure et la taille d'un message, jamais son contenu. Seuls les téléphones qui les ont activées sont concernés. `data/phone-alerts.json` garde leurs adresses d'envoi le temps de la soirée ; sa fin les efface.

**Le suivi à distance**, si le bar l'accepte dans sa page (GUIDE-BAR.md, « Se faire suivre à distance »), envoie des nombres et des états à un service choisi par lui, jamais un prénom ni un titre. Il n'y a rien à régler ici : ni port à ouvrir, ni variable. L'application appelle elle-même, en HTTPS sortant. Le lien et son jeton sont dans `data/suivi.json`, donc aussi dans les archives : après une restauration sur un autre serveur, arrête le suivi sur l'un des deux.

`data/soirees-originales/` garde les originaux des soirées découpées par la réparation (section 18), prénoms compris. Ce dossier est gardé comme `data/soirees`, sans purge automatique, et il part dans les archives des sections 16 et 17. Supprime-le une fois le découpage vérifié : aucune soirée marquée « · à vérifier » dans le menu des statistiques, et chaque nuit seule dans la liste. Sur le serveur, hors soirée, dans `~/karafun-plus/deploy` :

```bash
docker compose exec -T app rm -r data/soirees-originales
```

Sur le PC du bar, file arrêtée, dans PowerShell, dans le dossier `karaoke-bar` : `Remove-Item -Recurse data\soirees-originales`. Le PC garde aussi les copies `data-avant-original-…` de la section 18, et chaque envoi au développeur laisse son archive `soiree-<id>.tar.gz`, sur le serveur comme sur le PC : efface-les quand elles ne servent plus.

La recherche et le catalogue exigent un QR de table valide sur les ports clients du serveur et du kit PC. Le port du bar sur le Wi-Fi du kit PC applique aussi cette règle. Sa boucle locale garde l'accès historique du bar, pour la page du bar ouverte sur le PC lui-même (`SECURITY.md`, « Page du bar sur le PC »). Pour « En solo », il faut aussi le QR personnel ou le téléphone actuel de la personne inscrite. La page du bar y accède avec sa clé sur le port privé, jamais avec cette clé sur le port clients.

Les réponses identiques sont partagées brièvement entre téléphones. Les demandes publiques de recherche ou de catalogue non servies depuis ce cache disposent d'un budget de rafale de 180 au total, 90 par table ou 30 par personne en solo ; chaque budget se recharge progressivement au rythme de cette quantité par minute. Ce n'est pas un plafond strict par minute glissante. En cas d'échec, une demande peut essayer les deux domaines KaraFun et produire deux requêtes HTTP externes. Six demandes publiques au plus sont traitées simultanément ; 60 autres peuvent attendre pendant 15 secondes. Il n'y a aucune limite par adresse IP : le Wi-Fi du bar peut réunir tous les clients. La recherche du bar reste disponible quand cette file est pleine. Un dépassement donne HTTP 429 avec un délai `Retry-After` ; attends ce délai avant de réessayer.

Ces limites réduisent l'abus d'un QR divulgué dans les deux modes, sans garantir que KaraFun acceptera autant de recherches. Surveille les refus de KaraFun pendant la répétition avant bascule.

| Qui | Accès |
|---|---|
| Clients | la page de leur table, par son QR ; jamais la page du bar |
| Gérants | la page du bar, par son adresse privée et le mot de passe du bar |
| Administrateur (`karaoke`) | tout le serveur par sa clé SSH : `.env`, volumes, journaux, archives |
| OVHcloud | le disque du serveur, comme tout hébergeur |

Garde ces accès au plus juste. Quand un gérant s'en va, renouvelle la clé et le mot de passe du bar (section 13). Les fichiers de `journal/` de plus de 90 jours se retirent par la commande de la section 18, les journaux de Docker par la recréation des conteneurs.
