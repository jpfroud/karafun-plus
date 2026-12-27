'use strict';
// Mode hébergé : ligne de l'hébergeur en bas de « Ma table » (`clientLink` dans
// hebergeur.json, lib/hosted.js). Le bar peut la retirer : son choix est gardé d'une
// soirée à l'autre dans data/lien-chanteurs.json (en démo, en mémoire seulement), même
// si l'hébergeur change le texte ou l'adresse. Fichier abîmé : la ligne reste retirée,
// car seul un bar qui l'a touchée en a un.
const { writeSmallFile } = require('./durable-write');

function createClientLink({ file, disk, persistent = true, link, log = () => {} }) {
  let hidden = false;
  if (persistent) {
    try {
      const saved = JSON.parse(disk.readFileSync(file, 'utf8'));
      if (saved?.version !== 1 || typeof saved.hidden !== 'boolean') throw new Error('contenu abîmé');
      hidden = saved.hidden;
    } catch (problem) {
      if (problem.code !== 'ENOENT') {
        hidden = true;
        log(`Choix du lien des chanteurs illisible (${problem.code || 'contenu abîmé'}) : il reste retiré.`);
      }
    }
  }
  return {
    // Pour les téléphones : null sans réglage de l'hébergeur, ou retiré par le bar.
    shown: () => hidden ? null : link(),
    // Pour la page du bar : null sans réglage de l'hébergeur.
    view() { const now = link(); return now && { ...now, hidden }; },
    // Rien ne change si l'écriture échoue.
    hide(value) {
      if (typeof value !== 'boolean') throw new Error('Le lien des chanteurs est montré ou retiré (oui ou non).');
      if (persistent) {
        try { writeSmallFile(file, JSON.stringify({ version: 1, hidden: value }), { disk }); }
        catch (problem) { throw new Error(`Choix non enregistré : écriture impossible (${problem.code || problem.message}).`); }
      }
      hidden = value;
    },
  };
}

module.exports = { createClientLink };
