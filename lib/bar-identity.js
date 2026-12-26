'use strict';
// Nom et logo du bar, montrés aux participants : en haut de leur page et sur les
// QR imprimés. Gardés d'une soirée à l'autre dans data/bar.json ; en démo, en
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

// Sous une icône, un téléphone montre une douzaine de lettres et coupe la suite.
// Un nom plus long y perd d'abord son article : « Comptoir du… » plutôt que
// « Le Comptoir… ».
const ICON_NAME = 12;
const iconName = name => name.length <= ICON_NAME ? name : name.replace(/^(?:le |la |les |l['’]|the )(?=\S)/i, '');

// `initialName` : nom proposé (mode hébergé) tant que le bar n'a rien enregistré.
function createBarIdentity({ file, disk, persistent = true, log = () => {}, initialName = () => '' }) {
  let name = '', logo = null, error = null, own = false;
  const shownName = () => own ? name : initialName();
  if (persistent) {
    try {
      const saved = JSON.parse(disk.readFileSync(file, 'utf8'));
      if (saved?.version !== 1) throw new Error('version inconnue');
      const read = { name: cleanName(saved.name), logo: saved.logo ? readLogo(saved.logo) : null };
      ({ name, logo } = read);
      own = true;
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
    app: () => { const name = shownName(); return name ? { name, icon: iconName(name) } : null; },
    error: () => error,
    logo: id => logo?.id === id ? logo : null,
    // `logo` absent : inchangé ; null : retiré. Rien ne change si l'écriture échoue.
    save(change) {
      const next = { name: 'name' in change ? cleanName(change.name) : shownName(),
        logo: !('logo' in change) ? logo : change.logo === null ? null : readLogo(change.logo) };
      if (persistent) {
        try { writeSmallFile(file, JSON.stringify({ version: 1, name: next.name, logo: next.logo?.dataUrl || null }), { disk }); }
        catch (problem) { throw new Error(`Nom et logo non enregistrés : écriture impossible (${problem.code || problem.message}).`); }
      }
      ({ name, logo } = next);
      own = true;
      error = null;
    },
  };
}

module.exports = { createBarIdentity, NAME_MAX, LOGO_MAX };
