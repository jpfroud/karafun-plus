"""Recadre les images du guide pour KaraFun sur Mac, code masqué, et met la fiche à jour.

    gh workflow run essai-karafun-mac.yml          puis, une fois fini :
    gh run download <numéro> -D <dossier>
    python scripts/captures/mac.py <dossier>/essai-karafun-mac/karafun <version de KaraFun>

La version est dans le journal de l'essai (« programme KaraFun, version … »). L'essai
donne toujours la même taille à la fenêtre : si KaraFun a bougé un bouton, corriger les
places ci-dessous. Regarder chaque image avant d'envoyer, le code surtout.
"""
import datetime, hashlib, json, sys
from pathlib import Path

from PIL import Image

from karafun import FICHE, GUIDE, enregistrer_fiche, masquer, webp

# Photo de l'essai, place dans l'écran (gauche, haut, largeur, hauteur), taille montrée.
IMAGES = {
    'mac-fenetre': ('telecommande', (0, 31, 428, 544), (228, 290)),
    'mac-telecommande': ('telecommande', (432, 36, 380, 92), None),
    'mac-code': ('telecommande', (482, 168, 280, 156), None),
    'mac-qr-ecran': ('telecommande-sans-qr', (492, 326, 300, 70), None),
    'mac-lecture': ('menu-lecture', (322, 1, 372, 468), None),
}
CODE = {'qr': (91, 3, 98, 98), 'adresse': (58, 116, 164, 26)}


def main(photos, version):
    fiche = json.loads(FICHE.read_text(encoding='utf-8'))
    for nom, (photo, (x, y, l, h), taille) in IMAGES.items():
        [fichier] = Path(photos).glob(f'[0-9][0-9]-{photo}.png')
        image = Image.open(fichier).convert('RGB').crop((x, y, x + l, y + h))
        if nom == 'mac-code':
            image = masquer(image, CODE, encre='black')
        octets = webp(image.resize(taille, Image.LANCZOS) if taille else image)
        (GUIDE / f'{nom}.webp').write_bytes(octets)
        fiche['images'][f'{nom}.webp'] = {'logiciel': 'karafun', 'systeme': 'mac', 'version': version,
                                          'date': datetime.date.today().isoformat(), 'sha256': hashlib.sha256(octets).hexdigest()}
        print(f'{nom} : {image.width} x {image.height}')
    fiche['images'] = dict(sorted(fiche['images'].items()))
    fiche['sansImage'].pop('karafun-mac', None)
    enregistrer_fiche(fiche)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
