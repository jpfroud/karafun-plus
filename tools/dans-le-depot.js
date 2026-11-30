'use strict';
// Un dossier de sortie est-il dans le dépôt ? Les outils qui écrivent des
// exports (prénoms, noms de table) ou des captures refusent le dépôt
// (test/bilan-deplacements.js, tools/captures-avant-apres.js). Les liens
// symboliques et les jonctions sont résolus sur le plus proche dossier
// existant, et « ..exports » est un nom, pas une remontée.
const fs = require('node:fs');
const path = require('node:path');

// Chemin réel : le plus proche parent existant passé par realpath, puis la
// suite encore absente.
function realPath(target) {
  let existing = path.resolve(target);
  const rest = [];
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
    rest.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  try { existing = fs.realpathSync.native(existing); } catch (_) { /* Gardé tel quel. */ }
  return path.join(existing, ...rest);
}

function insideRepo(root, target) {
  const relative = path.relative(realPath(root), realPath(target));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

module.exports = { insideRepo };
