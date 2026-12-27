'use strict';
// Fichiers de public/ tels que la file les sert : compressés une seule fois par
// version du fichier, et, pour une page, avec sa politique de contenu.
const crypto = require('node:crypto');
const zlib = require('node:zlib');

// Un script de la page, quelle que soit l'écriture de sa balise ; chargé d'un fichier, il est vide.
const INLINE_SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi;

function scriptHashes(html) {
  // Le navigateur ramène les fins de ligne à \n avant de calculer l'empreinte :
  // le kit Windows peut porter des \r\n.
  const text = String(html).replace(/\r\n?/g, '\n');
  return [...text.matchAll(INLINE_SCRIPT)].filter(([, code]) => code)
    .map(([, code]) => `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`);
}

// Politique de contenu d'une page (Content-Security-Policy) : ne s'exécutent
// que ses propres scripts, reconnus par leur empreinte, et les fichiers de ce
// serveur. Un prénom ou un titre hostile qui échapperait à esc() ne lance donc
// rien dans la page du bar, qui tient la clé. Les styles restent permis dans la
// page (barres de progression, couleurs calculées) ; les images viennent d'ici,
// de la page elle-même (QR en data:) ou d'une vignette KaraFun en https.
function pagePolicy(html) {
  return ["default-src 'self'", ["script-src 'self'", ...scriptHashes(html)].join(' '), "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:", "form-action 'self'",
    "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'"].join('; ');
}

// Cadre isolé qui lit KaraFun pour la page du bar (readKaraFun, staff.html) : le
// seul à atteindre un autre site, et rien d'autre. Sans `allow-same-origin`, il
// n'a pas d'origine : KaraFun ne voit pas l'adresse du bar.
const KARAFUN_READER = 'karafun-reader.html';
const readerPolicy = html => ["default-src 'none'", ['script-src', ...scriptHashes(html)].join(' '),
  'connect-src https://www.karafun.com https://www.karafun.fr', "frame-ancestors 'self'", "base-uri 'none'", "form-action 'none'", 'sandbox allow-scripts'].join('; ');

// Rend ce qu'il faut envoyer pour le contenu lu de `name`. Le fichier est relu
// à chaque demande par l'appelant : modifié, il est de nouveau compressé.
function createStaticFiles() {
  const kept = new Map(); // nom → { raw, gzip, policy }
  return function prepare(name, raw) {
    let entry = kept.get(name);
    if (!entry || !entry.raw.equals(raw)) {
      entry = { raw, gzip: zlib.gzipSync(raw, { level: zlib.constants.Z_BEST_COMPRESSION }),
        policy: name.endsWith('.html') ? (name === KARAFUN_READER ? readerPolicy : pagePolicy)(raw.toString('utf8')) : null };
      kept.set(name, entry);
    }
    return entry;
  };
}

module.exports = { createStaticFiles, pagePolicy, KARAFUN_READER };
