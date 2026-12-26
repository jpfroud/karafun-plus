#!/bin/bash
# Essai de KaraFun sur une machine macOS jetable de GitHub (workflow « Essai KaraFun Mac ») :
# s'ouvre-t-il, montre-t-il ses options et sa Télécommande sans compte ? Jamais de compte,
# de connexion ni de secret : aucun texte n'est tapé. KaraFun s'ouvre sans compte par
# « Découvrir » ; Stage exige une adresse e-mail dès l'ouverture, l'essai s'arrête là.
#   essai-karafun.sh <dossier de sortie>
set -uo pipefail
ici=$(cd "$(dirname "$0")" && pwd)
sortie=$1
mkdir -p "$sortie"
defaults write -g AppleLanguages -array fr-FR
defaults write -g AppleLocale fr_FR
sw_vers
uname -m

essayer() {
  local cle=$1 adresse=$2 dossier="$sortie/$1" app nom n=0
  mkdir -p "$dossier"
  echo "== $cle"
  curl -fsSL --retry 2 -o "/tmp/$cle.dmg" "$adresse" || { echo "Téléchargement impossible"; return 1; }
  mkdir -p "/tmp/$cle"
  hdiutil attach -nobrowse -readonly -mountpoint "/tmp/$cle" "/tmp/$cle.dmg" < <(yes) > /dev/null || { echo "Image disque illisible"; return 1; }
  app=$(find "/tmp/$cle" -maxdepth 2 -name '*.app' | head -1)
  [ -n "$app" ] || { echo "Aucune application dans l'image"; ls -la "/tmp/$cle"; return 1; }
  # Signée et validée par Apple, sinon on n'ouvre pas.
  spctl --assess --type execute --verbose=2 "$app" 2>&1 || return 1
  cp -R "$app" /Applications/
  app="/Applications/$(basename "$app")"
  nom=$(defaults read "$app/Contents/Info" CFBundleExecutable)
  echo "$(basename "$app"), programme $nom, version $(defaults read "$app/Contents/Info" CFBundleShortVersionString), macOS $(defaults read "$app/Contents/Info" LSMinimumSystemVersion) au moins, $(lipo -archs "$app/Contents/MacOS/$nom")"
  ls "$app/Contents/Resources" | grep -i lproj | tr '\n' ' '; echo
  outil() { perl -e 'alarm 150; exec @ARGV' osascript -l JavaScript "$ici/ecran.js" "$nom" "$@" 2>&1; }
  photo() { n=$((n + 1)); screencapture -x "$dossier/$(printf %02d $n)-$1.png"; }
  open -a "$app"
  sleep 12; photo ouverture
  sleep 13; photo ouverture-25s
  pgrep -lx "$nom" || echo "Le programme ne tourne plus"
  outil voir | tee "$dossier/fenetre.txt"
  outil menus | tee "$dossier/menus.txt"
  if [ "$cle" = stage ]; then pkill -x "$nom"; hdiutil detach "/tmp/$cle" -quiet; return 0; fi
  outil toucher '^Découvrir' AXButton ; photo apres-accueil
  # Toute la largeur de l'écran : la barre d'outils ne se replie plus.
  osascript -e "tell application \"System Events\" to tell process \"$nom\"" -e 'set position of window 1 to {0, 31}' -e 'set size of window 1 to {1024, 640}' -e 'end tell'
  sleep 1
  outil toucher '^Télécommande' AXButton ; photo telecommande
  outil voir > "$dossier/telecommande.txt"; cat "$dossier/telecommande.txt" | grep -v 'AXRow\|AXCell\|AXColumn' | cut -c1-200
  # Comme le guide le demande : le QR décoché, puis les deux lignes du menu « Lecture » cochées.
  # Sa case n'a pas de nom : touchée à sa place, la fenêtre a toujours la même taille.
  osascript -e 'tell application "System Events" to click at {526, 341}' ; sleep 1 ; photo telecommande-sans-qr
  outil voir | sed -n '/Télécommande/,$p' | cut -c1-200 > "$dossier/telecommande-sans-qr.txt"
  for onglet in Participants Permissions; do outil toucher "^$onglet" ; photo "$onglet" ; done
  osascript -e 'tell application "System Events" to key code 53'
  for ligne in 'Démarrer en pause' 'Demander les options'; do
    osascript -e "tell application \"System Events\" to tell process \"$nom\" to click menu item \"$ligne\" of menu 1 of menu bar item \"Lecture\" of menu bar 1" ; sleep 1
  done
  osascript -e "tell application \"System Events\" to tell process \"$nom\" to click menu bar item \"Lecture\" of menu bar 1" > /dev/null
  sleep 1; photo menu-lecture
  osascript -e 'tell application "System Events" to key code 53'
  outil menus | grep 'Démarrer en pause\|Demander les options'
  pkill -x "$nom"; sleep 2
  hdiutil detach "/tmp/$cle" -quiet
}

essayer karafun https://www.karafun.com/download/mac.html
essayer stage https://business.karafun.com/stage/download/mac
exit 0
