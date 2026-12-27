#!/usr/bin/env node
'use strict';
// Notes d'une version et bilan de rotation, exigés avant toute publication
// (.github/RELEASE.md, « Écrire les notes et le bilan »).
//   node scripts/notes-version.js <vX.Y.Z> [notes.md]  vérifie docs/versions/<vX.Y.Z>.md ;
//                                                      avec un second nom, y écrit les notes publiées
//                                                      (sans ce fichier : version d'entretien
//                                                      seulement, scripts/version-entretien.js)
//   node scripts/notes-version.js --empreinte          empreinte du code de la rotation, à
//                                                      recopier sous le bilan
// Le bilan porte l'empreinte du code qu'il a jugé : la rotation change ensuite,
// la publication s'arrête jusqu'au bilan suivant.
// Codes : 0 prêt ; 1 publication refusée, avec la raison ; 2 usage.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { notesEntretien } = require('./version-entretien');

const VERSION = /^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const BILAN = '## Bilan de rotation';
// Tout ce qui décide de l'ordre de passage : l'ordonnanceur.
const ROTATION = ['scheduler.js', 'lib/scheduler', 'song-repeats.js'];

function fichiers(root, name) {
  const full = path.join(root, name);
  if (!fs.statSync(full).isDirectory()) return [name];
  return fs.readdirSync(full).flatMap(child => fichiers(root, `${name}/${child}`));
}

// Fins de ligne ignorées : même empreinte sous Windows et sous Linux.
function empreinte(root) {
  const hash = crypto.createHash('sha256');
  for (const name of ROTATION.flatMap(entry => fichiers(root, entry)).sort()) {
    hash.update(`${name}\0${fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n')}\0`);
  }
  return hash.digest('hex').slice(0, 16);
}

// Notes publiées : tout ce qui précède le bilan, qui reste dans le dépôt.
function notesDe(root, version) {
  if (!VERSION.test(version)) throw new Error('La version doit ressembler à v4.1.0.');
  const name = `docs/versions/${version}.md`;
  let text;
  try { text = fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`${name} illisible (${error.code}).`);
    // Sans fichier : seulement une version d'entretien, dont les notes s'écrivent seules.
    try { return notesEntretien(root, version, avant => notesDe(root, avant)); }
    catch (raison) { throw new Error(`${name} manque : écris les notes de cette version (pas une version d’entretien : ${raison.message}).`); }
  }
  const parts = text.split(`\n${BILAN}\n`);
  if (parts.length !== 2) throw new Error(`${name} doit avoir une fois la partie « ${BILAN} ».`);
  const notes = parts[0].trim();
  if (notes.length < 200) throw new Error(`${name} : les notes pour le bar sont vides ou presque.`);
  const verdict = /^Verdict : .*\bJain\b.*$/m.exec(parts[1]);
  if (!verdict) throw new Error(`${name} : la ligne « Verdict : … » de test/rejeu-soiree.js manque sous le bilan.`);
  const lues = [...parts[1].matchAll(/^Empreinte de la rotation : `([0-9a-f]{16})`$/gm)].map(match => match[1]);
  if (lues.length !== 1) throw new Error(`${name} : une ligne « Empreinte de la rotation : \`…\` » est attendue sous le bilan (--empreinte la donne).`);
  const actuelle = empreinte(root);
  if (lues[0] !== actuelle) throw new Error(`${name} : le bilan juge un autre code de rotation (${lues[0]}, ici ${actuelle}). Refais le bilan, puis change l’empreinte.`);
  return `${notes}\n`;
}

function main(argv, root = path.join(__dirname, '..')) {
  if (argv.length === 1 && argv[0] === '--empreinte') { console.log(empreinte(root)); return 0; }
  if (!argv.length || argv.length > 2 || argv[0].startsWith('-')) {
    console.error('Usage : node scripts/notes-version.js <vX.Y.Z> [notes.md] | --empreinte');
    return 2;
  }
  try {
    const notes = notesDe(root, argv[0]);
    if (argv[1]) fs.writeFileSync(argv[1], notes);
    console.log(`Notes et bilan de ${argv[0]} : prêts.`);
    return 0;
  } catch (error) {
    console.error(`Publication refusée. ${error.message}`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { empreinte, main, notesDe };
