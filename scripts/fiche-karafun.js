'use strict';
// Fiche des réglages de KaraFun, à imprimer : deux PDF recto verso, A4 couché,
// ouverts depuis la page du bar (« Plus » et fin de « Premiers pas »).
//
//   node scripts/fiche-karafun.js            refait public/fiche-karafun.pdf et public/fiche-karafun-stage.pdf
//   node scripts/fiche-karafun.js <dossier>  écrit aussi chaque page en image, pour la relire
//
// Demande Playwright et son Chromium, comme les essais. À relancer quand
// test/fiche-karafun.test.js le dit : le guide, GUIDE-BAR.md, une image ou ce fichier a changé.
/* global document */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..'), TEMOIN = path.join(__dirname, 'fiche-karafun.json');
const PDF = { karafun: 'fiche-karafun.pdf', stage: 'fiche-karafun-stage.pdf' };
const NOMS = { karafun: 'KaraFun', stage: 'KaraFun Stage' };
const PRO = 'Réservé à KaraFun Pro. Sans Pro, passer cette ligne.';
const PRO_LISTE = 'Réservé à KaraFun Pro. Sans cette liste, passer cette ligne.';

// Un réglage : `ligne` et `etat` disent la ligne du tableau de GUIDE-BAR.md qu'il
// reprend, `geste` son écran dans public/first-steps.js ; l'essai compare les mots.
const REGLAGES = {
  pause: { ligne: 'Démarrer en pause', etat: 'coché', geste: 'pause', ou: 'Menu « Lecture », dernière ligne', faire: 'Cocher « Démarrer en pause »' },
  options: { ligne: 'Demander les options', etat: 'coché', geste: 'options', ou: 'Menu « Options », dernière ligne', faire: 'Cocher « Demander les options »' },
  rotation: { ligne: 'Rotation des chanteurs', etat: 'désactivée', geste: 'rotation', ou: 'Liste au-dessus de la file', faire: 'Couper la rotation',
    plus: ['« Désactiver la rotation des chanteurs » : cliquer, puis « Confirmer ».', '« Activer la rotation des chanteurs » : déjà coupée, ne rien toucher.'] },
  remote: { ligne: 'interrupteur', etat: 'activé', geste: 'remote', ou: 'Bouton rond « Télécommande », en haut', faire: 'Allumer la Télécommande', plus: 'L’interrupteur affiche « On ».' },
  qr: { ligne: 'Afficher le QR Code sur l’écran', etat: 'décoché', geste: 'qr', ou: 'Onglet « Lien »', faire: 'Décocher « Afficher le QR Code sur l’écran »' },
  admin: { ligne: 'Participants', etat: 'coché', geste: 'admin', ou: 'Onglet « Participants »', faire: 'Cocher FileKaraoke-…', plus: 'Le numéro varie. La file doit être ouverte et reliée.' },
  guests: { ligne: 'Permissions', etat: '« Voir la file d’attente » cochée, toutes les autres décochées', geste: 'guests', ou: 'Onglet « Permissions »', faire: 'Ne garder que « Voir la file d’attente »', plus: 'Décocher toutes les autres cases.' },
  file: { ligne: 'Au double-clic de l’élément', etat: '« Ajouter à la file d’attente »', faire: 'File d’attente', plus: '« Au double-clic de l’élément » : choisir « Ajouter à la file d’attente ».' },
  banniere: { ligne: 'Bannière défilante', etat: 'affichée, 1 chanteur, message « Demandez un code au bar pour chanter »', faire: 'Bannière défilante',
    plus: ['Afficher la bannière : « On ».', 'Message : « Demandez un code au bar pour chanter ».', 'Nombre de chanteurs : 1.'] },
  musique: { ligne: 'Musique d’attente', etat: 'désactivée', faire: 'Musique d’attente', plus: 'La couper : l’interrupteur affiche « Off ».' },
};
// Image, taille, largeur imprimée en mm, puis zones entourées : numéro, place
// (gauche, haut, largeur, hauteur), côté du numéro ou de l'étiquette (gauche sinon)
// et, s'il y a lieu, ce qu'il faut y mettre.
const permissions = { taille: [486, 428], large: 88 };
const VERSIONS = {
  karafun: {
    ecran: ['pause', 'options', 'rotation'], telecommande: ['remote', 'qr', 'admin', 'guests'], reglages: ['file', 'banniere', 'musique'],
    pro: ['rotation', 'admin', 'guests', 'banniere'],
    // Vue seulement sur la fiche d'un KaraFun Pro : pas d'écran à photographier ici.
    sansImage: ['rotation'],
    mac: 'Sur Mac : les lignes 1 et 2 sont en bas du menu « Lecture », tout en haut de l’écran.',
    hautes: [
      { image: 'pause', taille: [324, 338], large: 62, zones: [['pause', 1, 9, 72, 30], ['pause', 5, 292, 314, 39]] },
      { image: 'options', taille: [300, 374], large: 52, zones: [['options', 1, 9, 72, 30], ['options', 5, 333, 290, 38]] }],
    basses: [
      { image: 'telecommande-permissions', ...permissions, zones: [['remote', 224, 6, 38, 38, 'haut'], ['remote', 396, 64, 84, 34], ['qr', 9, 105, 70, 42, 'onglet'], ['admin', 79, 105, 117, 42, 'onglet'], ['guests', 199, 105, 121, 42, 'onglet'], ['guests', 18, 202, 168, 26, 'droite', 'garder'], ['', 18, 230, 270, 190, 'droite', 'décocher']] },
      { image: 'qr-ecran', taille: [340, 100], large: 48, zones: [['qr', 12, 24, 246, 32]] }],
    verso: {
      file: { image: 'reglages-file', taille: [768, 118], zones: [['file', 12, 37, 216, 48], ['', 282, 80, 200, 28]] },
      banniere: { image: 'reglages-banniere', taille: [768, 310], zones: [['banniere', 12, 117, 216, 48], ['', 676, 20, 82, 34, 'gauche', 'mettre « On »'], ['', 284, 158, 472, 54, 'bas', 'écrire le message'], ['', 734, 256, 26, 28, 'gauche', 'mettre 1']] },
      musique: { image: 'reglages-musique', taille: [768, 202], zones: [['musique', 12, 157, 216, 45], ['', 676, 20, 82, 34]] },
    },
  },
  stage: {
    ecran: ['pause', 'options', 'rotation'], telecommande: ['remote', 'qr', 'admin', 'guests'], reglages: ['file', 'banniere', 'musique'], pro: [],
    ouvrir: 'Pour A et B : ouvrir « Réglages »',
    hautes: [
      { image: 'stage-pause', taille: [324, 338], large: 51, zones: [['pause', 1, 9, 72, 30], ['pause', 5, 292, 314, 39]] },
      { image: 'stage-options', taille: [300, 374], large: 42.6, zones: [['options', 1, 9, 72, 30], ['options', 5, 333, 290, 38]] },
      { image: 'stage-rotation', taille: [293, 186], large: 48, zones: [['rotation', 6, 63, 254, 36], ['', 12, 140, 276, 36]] }],
    basses: [
      { image: 'stage-telecommande-permissions', ...permissions, zones: [['remote', 220, 6, 38, 38, 'haut'], ['remote', 396, 64, 84, 34], ['qr', 6, 105, 68, 42, 'onglet'], ['admin', 75, 105, 117, 42, 'onglet'], ['guests', 194, 105, 121, 42, 'onglet'], ['guests', 15, 200, 166, 26]] },
      { colonne: [
        { image: 'stage-qr-ecran', taille: [340, 62], large: 56, zones: [['qr', 12, 24, 246, 32]] },
        { image: 'stage-participants', taille: [360, 160], large: 56, zones: [['admin', 73, 5, 124, 40, 'onglet'], ['admin', 12, 116, 160, 32]] }] }],
    verso: {
      file: { image: 'stage-reglages-file', taille: [768, 118], zones: [['file', 12, 37, 216, 48], ['', 282, 80, 200, 28]] },
      banniere: { image: 'stage-reglages-banniere', taille: [768, 310], zones: [['banniere', 12, 117, 216, 48], ['', 676, 20, 82, 34], ['', 284, 158, 472, 54, 'bas', 'écrire le message'], ['', 734, 256, 26, 28]] },
      musique: { image: 'stage-musique', taille: [508, 132], ou: 'Bouton rond, en haut, à droite de « Télécommande »', zones: [['musique', 236, 6, 38, 38, 'haut'], ['', 424, 64, 80, 34, 'gauche', 'mettre « Off »']] },
    },
  },
};

const esc = texte => String(texte).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`).replace(/« /g, '«\u00a0').replace(/ ([»:?!])/g, '\u00a0$1');
const fichier = image => path.join(ROOT, 'public', 'guide', `${image}.webp`);
const numeros = version => Object.fromEntries([...[...version.ecran, ...version.telecommande].map((cle, i) => [cle, String(i + 1)]),
  ...version.reglages.map((cle, i) => [cle, 'ABC'[i]])]);

function image({ image: nom, taille: [l, h], large, zones }, numero) {
  const pct = (valeur, sur) => `${(100 * valeur / sur).toFixed(2)}%`;
  return `<span class="image" style="width:${large}mm"><img src="data:image/webp;base64,${fs.readFileSync(fichier(nom)).toString('base64')}" alt="">${zones.map(([cle, x, y, zl, zh, cote = 'gauche', dire]) =>
    `<i class="${cote}" style="left:${pct(x, l)};top:${pct(y, h)};width:${pct(zl, l)};height:${pct(zh, h)}">${cle ? `<b>${numero[cle]}</b>` : ''}${dire ? `<em>${esc(dire)}</em>` : ''}</i>`).join('')}</span>`;
}
const images = (liste, numero) => liste.map(un => un.colonne ? `<span class="colonne">${images(un.colonne, numero)}</span>` : image(un, numero)).join('');
function reglage(cle, version, numero, ou = REGLAGES[cle].ou) {
  const { faire, plus } = REGLAGES[cle];
  return `<li><b>${numero[cle]}</b><div>${ou ? `<small>${esc(ou)}</small>` : ''}<h3>${esc(faire)}</h3>${[plus || []].flat().map(phrase => `<p>${esc(phrase)}</p>`).join('')}${version.pro.includes(cle) ? `<p class="pro">${esc(cle === 'rotation' ? PRO_LISTE : PRO)}</p>` : ''}</div></li>`;
}

function page(app) {
  const version = VERSIONS[app], numero = numeros(version), nom = NOMS[app];
  const tete = (titre, face) => `<header><p><span>File karaoké / ${nom}</span><span>Fiche bar / ${face}</span></p><div><h1>${titre}</h1><strong>${esc('Déjà réglé ? Ne rien toucher.')}</strong></div></header>`;
  const pied = (texte, n) => `<footer><span>${texte}</span><span>Images : ${nom} pour Windows</span><span>${n} / 2</span></footer>`;
  const partie = (titre, cles, vues, apres = '') => `<section><div><h2>${titre}</h2><ol>${cles.map(cle => reglage(cle, version, numero)).join('')}</ol>${apres}</div><div class="images">${images(vues, numero)}</div></section>`;
  return `<!doctype html><html lang="fr"><meta charset="utf-8"><title>${nom} : la fiche des réglages</title><style>
@page{size:297mm 210mm;margin:0}
*{box-sizing:border-box;margin:0;padding:0}
body{font:400 10.5pt/1.32 "Noto Sans","Segoe UI",sans-serif;color:#1b1826;-webkit-print-color-adjust:exact;print-color-adjust:exact}
article{width:297mm;height:210mm;padding:8mm 9mm 6mm;display:flex;flex-direction:column;overflow:hidden;break-after:page}
article:last-child{break-after:auto}
header p{display:flex;justify-content:space-between;font-size:8.5pt;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#4c485c}
header p span:first-child{color:#8d1c5a}
header div{display:flex;justify-content:space-between;align-items:baseline}
header strong{font-size:11pt}
h1{font-size:23pt;line-height:1.2}
section{border-top:.3mm solid #cfccd8;padding:3mm 0;display:flex;gap:6mm;justify-content:space-between;align-items:center}
header+section{margin-top:1.5mm}
article>section{flex:1 1 auto}
section>div:first-child{flex:1;min-width:0;align-self:flex-start}
h2{font-size:14pt;margin-bottom:1.5mm}
ol{list-style:none;display:grid;gap:2.6mm}
li{display:flex;gap:3mm}
li>b,.image b{display:grid;place-items:center;background:#8d1c5a;color:#fff;font-weight:700;border-radius:1.4mm}
li>b{flex:none;width:7.5mm;height:7.5mm;font-size:12pt;margin-top:.6mm}
small{display:block;font-size:8.5pt;font-weight:700;color:#8d1c5a}
h3{font-size:13pt;line-height:1.25;font-weight:700}
li p,.mac{color:#4c485c;font-size:9.5pt}
li .pro{color:#1b1826;font-weight:700}
.mac{margin-top:3mm;padding:1.6mm 2.4mm;border:.3mm solid #8a8699;border-radius:1.4mm;color:#1b1826}
.images{display:flex;gap:9mm;align-items:center}
.colonne{display:grid;gap:4mm}
.image{position:relative;display:block;flex:none}
.image img{display:block;width:100%;border-radius:1.4mm}
.image i{position:absolute;border:.55mm solid #ffe27a;border-radius:1.2mm;font-style:normal}
.image b,.image em{position:absolute;right:100%;top:50%;transform:translateY(-50%);margin-right:.5mm}
.image b{width:5.2mm;height:5.2mm;font-size:9pt;line-height:1;border:.35mm solid #fff}
.image em{padding:.2mm 1.6mm;background:#ffe27a;color:#1b1826;border-radius:1mm;font:700 8.5pt/1.35 "Noto Sans","Segoe UI",sans-serif;white-space:nowrap}
.image .droite em{right:auto;left:100%;margin:0 0 0 1mm}
.image .haut b{right:auto;left:50%;top:auto;bottom:100%;transform:translateX(-50%);margin:0 0 .3mm}
.image .onglet b{right:auto;left:50%;top:100%;transform:translate(-50%,-36%);margin:0}
.image .bas em{right:0;top:100%;transform:none;margin:1.2mm 0 0}
.verso section{align-items:center}
.verso li{gap:4mm}
.verso h3{font-size:15pt}
.verso li p{font-size:11pt;margin-top:1mm}
.verso h2{margin:0;font-size:13pt}
.verso .ouvrir{flex:none;display:block;padding:2.4mm 0}
footer{border-top:.3mm solid #cfccd8;padding-top:2mm;display:flex;justify-content:space-between;font-size:8.5pt;font-weight:700;color:#4c485c}
</style>
<article>${tete('Réglages indispensables', 'recto')}
${partie('Écran principal', version.ecran, version.hautes, version.mac ? `<p class="mac">${esc(version.mac)}</p>` : '')}
${partie('Télécommande', version.telecommande, version.basses)}
${pied('Réglages secondaires au verso', 1)}</article>
<article class="verso">${tete('Réglages secondaires', 'verso')}
<section class="ouvrir"><h2>${esc(`${version.ouvrir || 'Ouvrir « Réglages »'}, en haut à droite de ${nom}.`)}</h2></section>
${version.reglages.map(cle => { const vue = version.verso[cle];
    return `<section><div><ol>${reglage(cle, version, numero, vue.ou || 'Dans « Réglages »')}</ol></div><div class="images">${image({ large: vue.taille[0] * 158 / 768, ...vue }, numero)}</div></section>`; }).join('\n')}
${pied('Réglages indispensables au recto', 2)}</article></html>`;
}

// Ce qui fait la fiche : ce fichier, les gestes du guide, le tableau du bar et les images.
const lire = nom => fs.readFileSync(path.join(ROOT, nom), 'utf8').replace(/\r\n/g, '\n');
const entre = (texte, debut, fin) => { const a = texte.indexOf(debut), b = texte.indexOf(fin, a + 1); if (a < 0 || b < 0) throw new Error(`Introuvable : ${debut}`); return texte.slice(a, b); };
const gestes = () => entre(lire('public/first-steps.js'), 'const GESTURES = {', '\n  };');
const tableau = () => entre(lire('GUIDE-BAR.md'), '### Les réglages de KaraFun', '\nUne alerte de réglage');
const imagesDe = app => { const version = VERSIONS[app]; return [...version.hautes, ...version.basses.flatMap(un => un.colonne || un), ...Object.values(version.verso)].map(un => un.image); };
const sha = donnee => crypto.createHash('sha256').update(donnee).digest('hex');
const sources = () => sha([lire('scripts/fiche-karafun.js'), gestes(), tableau(), ...Object.keys(VERSIONS).flatMap(imagesDe).map(nom => sha(fs.readFileSync(fichier(nom))))].join('\0'));

async function fabriquer(relecture) {
  const chromium = require('../test/playwright-browser').loadPlaywright();
  if (!chromium) throw new Error('Playwright ou son Chromium manque : node test/run-offline.js --verifier-poste dit comment l’installer.');
  const navigateur = await chromium.launch(), pdf = {};
  try {
    for (const app of Object.keys(PDF)) {
      const vue = await navigateur.newPage({ viewport: { width: 1123, height: 794 }, deviceScaleFactor: 2 });
      await vue.setContent(page(app));
      await vue.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(une => une.decode())); });
      // Rien ne dépasse de sa page, rien ne se chevauche.
      const trop = await vue.evaluate(() => [...document.querySelectorAll('article, section')].filter(un => un.scrollHeight > un.clientHeight + 1 || un.scrollWidth > un.clientWidth + 1
        || [...un.children].some(enfant => enfant.getBoundingClientRect().bottom > un.getBoundingClientRect().bottom + 1)).map(un => un.textContent.trim().slice(0, 60)));
      if (trop.length) throw new Error(`${NOMS[app]} : le texte ou une image dépasse (${trop.join(' | ')}).`);
      if (relecture) for (const [i, une] of (await vue.locator('article').all()).entries()) await une.screenshot({ path: path.join(relecture, `${app}-${i + 1}.png`) });
      const sortie = await vue.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true });
      fs.writeFileSync(path.join(ROOT, 'public', PDF[app]), sortie);
      pdf[PDF[app]] = sha(sortie);
      console.log(`public/${PDF[app]} : ${Math.round(sortie.length / 1024)} Ko`);
      await vue.close();
    }
  } finally { await navigateur.close(); }
  fs.writeFileSync(TEMOIN, `${JSON.stringify({ aide: 'Écrit par scripts/fiche-karafun.js : ce qui a fait les PDF, et leur empreinte. Vérifié par test/fiche-karafun.test.js.', sources: sources(), pdf }, null, 2)}\n`);
}

module.exports = { PDF, REGLAGES, VERSIONS, TEMOIN, gestes, page, sources, tableau };
if (require.main === module) fabriquer(process.argv[2]).catch(erreur => { console.error(erreur.message); process.exit(1); });
