'use strict';
// Fichiers de public/ tels que la file les sert : compressés une seule fois par
// version du fichier, et, pour une page, avec sa politique de contenu.
const crypto = require('node:crypto');
const zlib = require('node:zlib');

// Un script de la page, quelle que soit l'écriture de sa balise ; chargé d'un fichier, il est vide.
const INLINE_SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi;

// Politique de contenu d'une page (Content-Security-Policy) : ne s'exécutent
// que ses propres scripts, reconnus par leur empreinte, et les fichiers de ce
// serveur. Un prénom ou un titre hostile qui échapperait à esc() ne lance donc
// rien dans la page du bar, qui tient la clé. Les styles restent permis dans la
// page (barres de progression, couleurs calculées) ; les images viennent d'ici,
// de la page elle-même (QR en data:) ou d'une vignette KaraFun en https.
// `reads` : autres sites que ses scripts peuvent lire.
function pagePolicy(html, reads = []) {
  // Le navigateur ramène les fins de ligne à \n avant de calculer l'empreinte :
  // le kit Windows peut porter des \r\n.
  const text = String(html).replace(/\r\n?/g, '\n');
  const own = [...text.matchAll(INLINE_SCRIPT)].filter(([, code]) => code)
    .map(([, code]) => `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`);
  return ["default-src 'self'", ["script-src 'self'", ...own].join(' '), "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:", ...(reads.length ? [`connect-src 'self' ${reads.join(' ')}`] : []), "form-action 'self'",
    "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'"].join('; ');
}

// Rend ce qu'il faut envoyer pour le contenu lu de `name`. Le fichier est relu
// à chaque demande par l'appelant : modifié, il est de nouveau compressé.
// `staffReads` : la page du bar, et elle seule, peut lire KaraFun (karafun.js, pageRequest).
const KARAFUN_SITES = ['https://www.karafun.com', 'https://www.karafun.fr'];
function createStaticFiles({ staffReads = false } = {}) {
  const kept = new Map(); // nom → { raw, gzip, policy }
  return function prepare(name, raw) {
    let entry = kept.get(name);
    if (!entry || !entry.raw.equals(raw)) {
      entry = { raw, gzip: zlib.gzipSync(raw, { level: zlib.constants.Z_BEST_COMPRESSION }),
        policy: name.endsWith('.html') ? pagePolicy(raw.toString('utf8'), staffReads && name === 'staff.html' ? KARAFUN_SITES : []) : null };
      kept.set(name, entry);
    }
    return entry;
  };
}

module.exports = { createStaticFiles, pagePolicy, KARAFUN_SITES };
