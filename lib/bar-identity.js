'use strict';
// Nom et logo du bar, montrés aux participants : en haut de leur page, sur les
// QR imprimés et sur l'écran d'accueil de leur téléphone. Gardés d'une soirée à l'autre dans data/bar.json ; en démo, en
// mémoire seulement. La page du bar envoie un logo déjà réduit et posé sur un
// fond uni (staff.html) : le serveur ne garde qu'une image fixe, dont le contenu
// est bien celui qu'elle annonce.
const crypto = require('node:crypto');
const { writeSmallFile } = require('./durable-write');

const NAME_MAX = 40;
const LOGO_MAX = 200 * 1024;
const SIGNED = {
  png: buf => buf.length > 24 && buf.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n',
  jpeg: buf => buf.length > 24 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  webp: buf => buf.length > 24 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP',
};

function cleanName(value) {
  const name = String(value ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if (name.length > NAME_MAX) throw new Error(`Le nom du bar doit tenir en ${NAME_MAX} caractères.`);
  return name;
}

function readLogo(dataUrl) {
  const [, kind, base64] = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(dataUrl)) || [];
  const buf = base64 ? Buffer.from(base64, 'base64') : null;
  if (!buf || buf.length > LOGO_MAX || !SIGNED[kind](buf)) throw new Error('Logo illisible ou trop lourd : choisis une autre image.');
  // L'adresse suit le contenu : un téléphone garde l'image, et un nouveau logo
  // a une nouvelle adresse.
  return { type: `image/${kind}`, buf, dataUrl: String(dataUrl), id: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) };
}

// Icônes de l'écran d'accueil tirées du logo : un iPhone n'y montre qu'un PNG
// carré et plein, et le serveur ne sait pas dessiner. La page du bar les dessine
// donc (public/bar-logo.js) et les envoie, pour un logo d'avant elles aussi.
const ICON_SIZES = [180, 192, 512];
const ICON_MAX = 600 * 1024;
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');
function readIcons(images) {
  const files = {}, hash = crypto.createHash('sha256');
  for (const size of ICON_SIZES) {
    const [, base64] = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(images?.[size])) || [];
    const buf = base64 ? Buffer.from(base64, 'base64') : null;
    if (!buf || buf.length > ICON_MAX || !SIGNED.png(buf) || !buf.subarray(-PNG_END.length).equals(PNG_END) ||
      buf.readUInt32BE(16) !== size || buf.readUInt32BE(20) !== size) throw new Error('Icônes du logo illisibles.');
    files[size] = buf;
    hash.update(buf);
  }
  return { files, id: hash.digest('hex').slice(0, 16) };
}

// Sous une icône, un téléphone montre une douzaine de lettres et coupe la suite.
// Un nom plus long y perd d'abord son article : « Comptoir du… » plutôt que
// « Le Comptoir… ».
const ICON_NAME = 12;
const iconName = name => name.length <= ICON_NAME ? name : name.replace(/^(?:le |la |les |l['’]|the )(?=\S)/i, '');

// `initialName` : nom proposé (mode hébergé) tant que le bar n'a rien enregistré ;
// `appName` : celui de l'application chez l'hébergeur, quand le bar n'a pas de nom.
function createBarIdentity({ file, disk, persistent = true, log = () => {}, initialName = () => '', appName = () => '' }) {
  let name = '', logo = null, icons = null, error = null, own = false;
  const shownName = () => own ? name : initialName();
  function write(next) {
    if (!persistent) return;
    const saved = { version: 1, name: next.name, logo: next.logo?.dataUrl || null };
    if (next.icons) {
      saved.icons = { logo: next.logo.id, images: Object.fromEntries(ICON_SIZES.map(size =>
        [size, `data:image/png;base64,${next.icons.files[size].toString('base64')}`])) };
    }
    try { writeSmallFile(file, JSON.stringify(saved), { disk }); }
    catch (problem) { throw new Error(`Nom et logo non enregistrés : écriture impossible (${problem.code || problem.message}).`); }
  }
  if (persistent) {
    try {
      const saved = JSON.parse(disk.readFileSync(file, 'utf8'));
      if (saved?.version !== 1) throw new Error('version inconnue');
      const read = { name: cleanName(saved.name), logo: saved.logo ? readLogo(saved.logo) : null };
      ({ name, logo } = read);
      own = true;
      // Absentes, abîmées ou d'un autre logo : la page du bar les redessinera.
      try { if (logo && saved.icons?.logo === logo.id) icons = readIcons(saved.icons.images); } catch { /* le micro d'ici là */ }
    } catch (problem) {
      // Aucun fichier : le bar n'a encore rien réglé.
      if (problem.code !== 'ENOENT') {
        own = true;
        error = 'Nom et logo illisibles : enregistre-les de nouveau.';
        log(`Nom et logo du bar illisibles (data/bar.json, ${problem.code || problem.message}) : page des chanteurs sans eux.`);
      }
    }
  }
  return {
    // Ce que reçoivent les pages : null tant que le bar n'a rien réglé.
    view: () => shownName() || logo ? { name: shownName() || null, logo: logo ? `/logo/${logo.id}` : null } : null,
    // L'application posée sur l'écran d'accueil : son nom, et celui sous l'icône.
    app: () => { const name = shownName() || appName(); return name ? { name, icon: iconName(name) } : null; },
    error: () => error,
    logo: id => logo?.id === id ? logo : null,
    // Adresse d'une icône, qui change avec elle ; null : le micro.
    icon: size => icons ? `/bar-icon/${icons.id}-${size}.png` : null,
    iconMissing: () => !!logo && !icons,
    iconFile(address) {
      const size = icons && ICON_SIZES.find(one => address === `/bar-icon/${icons.id}-${one}.png`);
      return size ? { type: 'image/png', buf: icons.files[size] } : null;
    },
    // `address` : le logo dessiné ; un autre a pu le remplacer entre-temps.
    saveIcons({ logo: address, images }) {
      if (!logo || address !== `/logo/${logo.id}`) throw new Error('Le logo a changé entre-temps.');
      const drawn = readIcons(images);
      write({ name: shownName(), logo, icons: drawn });
      icons = drawn;
    },
    // `logo` absent : inchangé ; null : retiré. Rien ne change si l'écriture échoue.
    save(change) {
      const next = { name: 'name' in change ? cleanName(change.name) : shownName(),
        logo: !('logo' in change) ? logo : change.logo === null ? null : readLogo(change.logo) };
      next.icons = next.logo && next.logo.id === logo?.id ? icons : null;
      write(next);
      ({ name, logo, icons } = next);
      own = true;
      error = null;
    },
  };
}

module.exports = { createBarIdentity, NAME_MAX, LOGO_MAX };
