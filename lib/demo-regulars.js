'use strict';
// « Habitués » dans une soirée fictive (`--demo`) : douze fiches fictives et leur disque,
// en mémoire. Rien ne touche data/ ; « Supprimer toutes les tables » repart de zéro.
// Hors de la démonstration, ce fichier n'est pas chargé.
const crypto = require('crypto');
const path = require('path');
const { createSungSongs } = require('./sung-songs');
const { CATALOG } = require('../fake-karafun');

const DAY = 24 * 3600 * 1000;
const lost = true;
// Prénom, soirs passés (il y a tant de jours), titres du faux catalogue, un ou deux par
// soir. `lost` : cette personne a changé de téléphone, sa fiche ne revient pas seule ;
// `before` : son prénom des premiers soirs.
const REGULARS = [
  { name: 'Léa', days: [7, 21, 35, 56], titles: ['Dancing Queen', 'Djadja', 'La Grenade', 'Mamma Mia', 'Résiste', 'Zombie'] },
  { name: 'Thomas', before: 'Tom', days: [7, 14, 28, 42, 49, 70, 91], titles: ['Wonderwall', 'Hey Jude', 'Bohemian Rhapsody', 'Hotel California', 'Le Sud', 'Emmenez-moi', 'Africa', 'Take On Me'] },
  { name: 'Hugo', lost, days: [14, 28, 63], titles: ['Je te promets', 'Quand la musique est bonne', 'L\'aventurier', 'Les lacs du Connemara'] },
  { name: 'Karim', days: [21, 42], titles: ['Formidable', 'Papaoutai', 'Femme Like U'] },
  { name: 'Chloé', days: [28], titles: ['Balance ton quoi', 'Dernière danse'] },
  { name: 'Manon', days: [7, 14, 35], titles: ['Someone Like You', 'Toxic', 'Rolling in the Deep'] },
  { name: 'Sarah', days: [14, 49], titles: ['I Will Survive', 'Waterloo'] },
  { name: 'Julien', before: 'Ju', days: [7, 28, 42, 77, 98], titles: ['Livin\' on a Prayer', 'Don\'t Stop Me Now', 'Ça plane pour moi', 'Nuit de folie', 'Les démons de minuit'] },
  { name: 'Camille', days: [35], titles: ['Voyage, voyage'] },
  { name: 'Sandrine', days: [7, 14, 21, 28, 35, 49, 63, 84], titles: ['Alexandrie Alexandra', 'Pour que tu m\'aimes encore', 'Total Eclipse of the Heart', 'Ella, elle l\'a', 'La Bohème', 'Les Champs-Élysées', 'Sweet Caroline', 'Où sont les femmes ?'] },
  { name: 'Mehdi', days: [21], titles: ['Tous les mêmes', 'Mistral gagnant'] },
  { name: 'Paul', days: [42, 70], titles: ['L\'Été indien', 'Sympathique', 'Toi + Moi'] },
];
const nameKey = name => String(name || '').trim().normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr');
const phoneOf = name => crypto.createHash('sha256').update(`habitué fictif ${name}`).digest('hex');

// Ce que lib/sung-songs.js et writeSmallFile demandent à un disque.
function memoryDisk() {
  const files = new Map(); // chemin → { text, mtimeMs }
  const get = file => { if (!files.has(file)) throw Object.assign(new Error('absent'), { code: 'ENOENT' }); return files.get(file); };
  const disk = {
    readFileSync: file => get(file).text,
    statSync: get,
    writeFileSync: (file, text) => { files.set(file, { text, mtimeMs: Date.now() }); },
    renameSync: (from, to) => { files.set(to, get(from)); files.delete(from); },
    unlinkSync: file => { get(file); files.delete(file); },
    mkdirSync: () => {},
  };
  disk.promises = { readFile: async file => disk.readFileSync(file), stat: async file => get(file),
    readdir: async dir => [...files.keys()].filter(file => path.dirname(file) === dir).map(file => path.basename(file)) };
  return disk;
}

// Une soirée fictive neuve : ses fiches, et `claim`, le premier inscrit qui porte le
// prénom d'un habitué retrouve sa fiche, comme si son téléphone était déjà venu.
function createDemoRegulars({ dir, log, enabled, zone }) {
  const disk = memoryDisk(), started = Date.now();
  if (enabled()) for (const { name, before, days, titles } of REGULARS) {
    // Du plus ancien soir au plus récent, comme de vraies soirées.
    [...days].sort((a, b) => b - a).forEach((day, index) => {
      const at = started - day * DAY, past = createSungSongs({ dir, disk, zone, now: () => at });
      titles.filter((_, i) => i % days.length === index).forEach((title, i) => {
        const song = CATALOG.find(one => one.title === title);
        if (!song) throw new Error(`Habitué fictif : titre inconnu « ${title} »`);
        past.add(phoneOf(name), { ...song, at: at + i * 1000 }, before && index < days.length / 2 ? before : name);
      });
    });
  }
  const sungSongs = createSungSongs({ dir, disk, log, enabled, zone });
  function claim(name, hash) {
    const known = REGULARS.find(row => !row.lost && nameKey(row.name) === nameKey(name));
    if (!known || !sungSongs.keeps(hash) || sungSongs.listsOf(hash).length) return;
    // Sa fiche passe à ce téléphone ; déjà prise ou effacée, il n'y a plus de lien.
    const secret = sungSongs.secretOf(phoneOf(known.name));
    if (!secret) return;
    sungSongs.link(secret, hash);
    sungSongs.forget(phoneOf(known.name));
  }
  return { sungSongs, claim };
}

module.exports = { createDemoRegulars };
