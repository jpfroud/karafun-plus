'use strict';
// Playwright et son Chromium pour les mesures de la page du bar en vrai
// navigateur (staff-qr-layout, staff-idle-layout) : version du dépôt
// (tools/navigateur), sinon installation locale ou globale de npm. Sans eux, le test est ignoré, ce qui garde la suite lançable
// hors ligne sur le PC du bar ; dans la CI (variable CI, GitHub Actions),
// l'annotation « ::warning:: » rend cet oubli visible dans le résumé.
const fs = require('node:fs');
const path = require('node:path');

// Un moteur que Playwright n'a pas pour cette machine : executablePath() lève une erreur.
function hasEngine(playwright, engine) {
  try { return fs.existsSync(playwright[engine].executablePath()); } catch (_) { return false; }
}

// Le module entier : WebKit, le moteur de Safari, se prend au même endroit.
function findPlaywright() {
  for (const where of [path.join(__dirname, '..', 'tools', 'navigateur', 'node_modules', 'playwright'), 'playwright', path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'playwright')]) {
    try {
      const playwright = require(where);
      if (hasEngine(playwright, 'chromium')) return playwright;
    } catch (_) { /* absent ici */ }
  }
  return null;
}
const loadPlaywright = () => findPlaywright()?.chromium ?? null;

// Une seule raison, en CI comme sur le PC du bar : loadPlaywright ne distingue
// pas Playwright absent de Chromium absent.
function skipped(label) {
  const line = `${label} : ignoré (Playwright ou Chromium absent)`;
  console.log(process.env.CI ? `::warning::${line}` : line);
}

module.exports = { findPlaywright, hasEngine, loadPlaywright, skipped };
