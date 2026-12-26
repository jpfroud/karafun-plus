"""Compare les images du guide « Premiers pas » au KaraFun ouvert sur ce PC.

    python scripts/captures/karafun.py                 dit lesquelles ont changé
    python scripts/captures/karafun.py --enregistrer   met aussi le guide et sa fiche à jour

Demande Windows, Pillow et numpy, KaraFun et KaraFun Stage ouverts (celui qui est fermé
est sauté). Les photos entières de KaraFun restent dans un dossier temporaire, effacé à
la fin. Une image refaite se regarde toujours avant d'être envoyée : la planche
avant/après, sans rien de privé, est dans le dossier affiché.

Chaque image actuelle est cherchée dans la photo du bon écran : trouvée à l'identique,
rien n'a changé ; trouvée à peu près, elle est recadrée au même endroit.
"""
import argparse, datetime, hashlib, io, json, os, random, re, subprocess, sys, tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ICI = Path(__file__).resolve().parent
RACINE = ICI.parent.parent
GUIDE = RACINE / 'public' / 'guide'
FICHE = RACINE / 'scripts' / 'guide-captures.json'

# Écran photographié où chercher chaque image. `ignorer` : ce qui change d'un poste à
# l'autre sans que KaraFun ait changé (gauche, haut, largeur, hauteur dans l'image).
CODE = {'qr': (85, 12, 112, 113), 'adresse': (52, 137, 176, 28)}
IMAGES = {
    'karafun': {'fenetre': 'fenetre', 'pause': 'pause', 'options': 'options', 'telecommande': 'telecommande',
                'code': 'telecommande', 'qr-ecran': 'telecommande', 'telecommande-permissions': 'permissions',
                'reglages-file': 'reglages-file', 'reglages-banniere': 'reglages-banniere', 'reglages-musique': 'reglages-musique'},
    'stage': {'stage-fenetre': 'fenetre', 'stage-pause': 'pause', 'stage-options': 'options', 'stage-telecommande': 'telecommande',
              'stage-code': 'telecommande', 'stage-qr-ecran': 'telecommande', 'stage-participants': 'participants',
              'stage-permissions': 'permissions', 'stage-rotation': 'rotation', 'stage-telecommande-permissions': 'permissions',
              'stage-reglages-file': 'reglages-file', 'stage-reglages-banniere': 'reglages-banniere', 'stage-musique': 'musique'},
}
IGNORER = {'code': list(CODE.values()), 'stage-code': list(CODE.values()), 'stage-participants': [(125, 118, 60, 28), (18, 120, 22, 24), (72, 0, 126, 46)],
           # Participants : les quatre chiffres du nom, la coche, qui dépend de l'accès donné,
           # et l'onglet, entouré ou non selon que le curseur est dessus.
           # À droite du panneau : l'image animée du lecteur.
           'telecommande': [(322, 50, 18, 52)], 'stage-telecommande': [(322, 50, 22, 52)]}
# Un pixel compte comme changé au-delà de cet écart (la compression WebP en crée un peu).
# Une image a changé au-delà de cette part, rapportée aux pixels écrits ou dessinés : le
# fond sombre, presque toute l'image, ressemblerait sinon à n'importe quel écran.
ECART, PART = 24, 0.02
# Au-delà, l'endroit trouvé n'est plus le bon : l'image se recadre à la main.
PERDUE = 0.6


def trouver(photo, image, ignorer=()):
    """Meilleur endroit de `image` dans `photo` (gauche, haut) et part de ce qui a changé."""
    grand, petit = np.asarray(photo.convert('RGB'), float), np.asarray(image.convert('RGB'), float)
    masque = np.ones(petit.shape[:2])
    for x, y, l, h in ignorer:
        masque[y:y + h, x:x + l] = 0
    H, L = grand.shape[:2]
    h, l = petit.shape[:2]
    if h > H or l > L:
        return None, 1.0
    # Somme des carrés des écarts à chaque endroit, par transformée de Fourier.
    spectre = lambda a: np.fft.rfft2(a, (H, L))
    M = np.conj(spectre(masque))
    ecarts = np.zeros((H, L))
    for c in range(3):
        g, p = grand[..., c], petit[..., c] * masque
        ecarts += np.fft.irfft2(spectre(g * g) * M - 2 * spectre(g) * np.conj(spectre(p)), (H, L)) + (p * p).sum()
    y, x = np.unravel_index(np.argmin(ecarts[:H - h + 1, :L - l + 1]), (H - h + 1, L - l + 1))
    ici = grand[y:y + h, x:x + l]
    changes = (np.abs(ici - petit).max(axis=2) > ECART) & (masque > 0)
    fond = np.median(petit[masque > 0], axis=0)
    dessine = (np.abs(petit - fond).max(axis=2) > ECART) & (masque > 0)
    return (int(x), int(y)), float(changes.sum() / max(1, dessine.sum()))


def masquer(image, zones, encre='white'):
    """QR remplacé par un damier au hasard, adresse par un exemple : rien ne se scanne ni ne se lit."""
    image = image.convert('RGB')
    dessin = ImageDraw.Draw(image)
    x, y, l, h = zones['qr']
    dessin.rectangle((x, y, x + l - 1, y + h - 1), fill='white')
    hasard, pas = random.Random(1), 6
    for gauche in range(x + 5, x + l - 5, pas):
        for haut in range(y + 5, y + h - 5, pas):
            gris = hasard.randrange(110, 230)
            dessin.rectangle((gauche, haut, min(gauche + pas - 1, x + l - 6), min(haut + pas - 1, y + h - 6)), fill=(gris, gris, gris + 8))
    x, y, l, h = zones['adresse']
    dessin.rectangle((x, y, x + l - 1, y + h - 1), fill=image.getpixel((2, y + h // 2)))
    dessin.text((x + l / 2, y + h / 2), 'www.karafun.fr/123456', fill=encre, anchor='mm', font=ImageFont.truetype('segoeui.ttf', 14))
    return image


def code_couvert(place, codes):
    """Vrai si KaraFun a situé une seule adresse, et sous le masque : sinon le code resterait lisible."""
    if len(codes) != 1:
        return False
    x, y, l, h = codes[0]
    gauche, haut, largeur, hauteur = CODE['adresse']
    gauche, haut = gauche + place[0], haut + place[1]
    return gauche <= x and haut <= y and x + l <= gauche + largeur and y + h <= haut + hauteur


def refaire(photo, place, nom, taille):
    x, y = place
    image = photo.convert('RGB').crop((x, y, x + taille[0], y + taille[1]))
    return masquer(image, CODE) if nom.endswith('code') else image


def webp(image):
    tampon = io.BytesIO()
    image.save(tampon, 'WEBP', quality=88, method=6)
    return tampon.getvalue()


def planche(paires, fichier):
    largeur = max(2 * avant.width + 24 for _, avant, _ in paires) + 16
    page = Image.new('RGB', (largeur, sum(avant.height + 34 for _, avant, _ in paires)), 'white')
    dessin, police, y = ImageDraw.Draw(page), ImageFont.truetype('segoeui.ttf', 13), 0
    for nom, avant, apres in paires:
        dessin.text((8, y + 8), f'{nom} : avant, après', fill='black', font=police)
        page.paste(avant.convert('RGB'), (8, y + 26))
        page.paste(apres, (avant.width + 24, y + 26))
        y += avant.height + 34
    page.save(fichier)


def ecrire_fiche(fiche, version, date, vues, nouvelles):
    """Une ligne par image, comme dans le fichier d'origine."""
    for nom in vues:
        ligne = fiche['images'][f'{nom}.webp']
        ligne['version'], ligne['date'] = version, date
        if nom in nouvelles:
            (GUIDE / f'{nom}.webp').write_bytes(nouvelles[nom])
            ligne['sha256'] = hashlib.sha256(nouvelles[nom]).hexdigest()
    enregistrer_fiche(fiche)


def enregistrer_fiche(fiche):
    texte = json.dumps(fiche, ensure_ascii=False, indent=2)
    texte = re.sub(r'\{\n\s{6}([^{}]*?)\n\s{4}\}', lambda m: '{ ' + re.sub(r'\n\s+', ' ', m[1]) + ' }', texte)
    FICHE.write_text(texte + '\n', encoding='utf-8', newline='\n')


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    options = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    options.add_argument('--logiciel', choices=list(IMAGES), action='append', help='un seul des deux')
    options.add_argument('--enregistrer', action='store_true', help='met à jour les images changées et la fiche')
    choix = options.parse_args()
    fiche, sortie, paires, echec = json.loads(FICHE.read_text(encoding='utf-8')), Path(tempfile.mkdtemp(prefix='captures-karafun-')), [], False
    for logiciel in choix.logiciel or IMAGES:
        with tempfile.TemporaryDirectory(prefix='karafun-photos-') as photos:
            # Lu en UTF-8, comme tous les textes du dépôt, sans marque au début du fichier.
            commande = ('[Console]::OutputEncoding = [Text.Encoding]::UTF8; & ([scriptblock]::Create([IO.File]::ReadAllText($env:FENETRE)))'
                        ' -Logiciel $env:LOGICIEL -Sortie $env:PHOTOS')
            lance = subprocess.run(['powershell', '-NoProfile', '-Command', commande], capture_output=True, text=True, encoding='utf-8', errors='replace',
                                   env={**os.environ, 'FENETRE': str(ICI / 'fenetre.ps1'), 'LOGICIEL': logiciel, 'PHOTOS': photos})
            if lance.returncode:
                print(f'{logiciel} : {lance.stderr.strip().splitlines()[0] if lance.stderr.strip() else "échec"}')
                echec = True
                continue
            ecrans = json.loads(Path(photos, 'ecrans.json').read_text(encoding='utf-8'))
            print(f'{logiciel} {ecrans["version"]}')
            for absent in ecrans['absents']:
                print(f'  pas vu : {absent}')
            codes = {ecran['nom']: ecran['code'] for ecran in ecrans['ecrans']}
            vues, nouvelles = [], {}
            for nom, ecran in IMAGES[logiciel].items():
                fichier = Path(photos, f'{ecran}.png')
                if not fichier.exists():
                    print(f'  {nom} : PAS VÉRIFIÉE')
                    echec = True
                    continue
                avant, photo = Image.open(GUIDE / f'{nom}.webp'), Image.open(fichier)
                place, part = trouver(photo, avant, IGNORER.get(nom, ()))
                if part <= PART:
                    print(f'  {nom} : identique ({part:.2%})')
                    vues.append(nom)
                elif part >= PERDUE:
                    print(f'  {nom} : INTROUVABLE ({part:.0%}), à recadrer à la main')
                    echec = True
                elif nom.endswith('code') and not code_couvert(place, codes.get(ecran, [])):
                    print(f'  {nom} : A CHANGÉ ({part:.2%}), le code n\'est plus sous le masque : à refaire à la main')
                    echec = True
                else:
                    apres = refaire(photo, place, nom, avant.size)
                    print(f'  {nom} : A CHANGÉ ({part:.2%}) ; vérifier ses zones entourées dans public/first-steps.js')
                    paires.append((nom, avant, apres))
                    vues.append(nom)
                    nouvelles[nom] = webp(apres)
            if choix.enregistrer:
                ecrire_fiche(fiche, ecrans['version'], datetime.date.today().isoformat(), vues, nouvelles)
    if paires:
        planche(paires, sortie / 'avant-apres.png')
        print(f'Planche avant/après : {sortie / "avant-apres.png"}')
    return 1 if echec else 0


if __name__ == '__main__':
    sys.exit(main())
