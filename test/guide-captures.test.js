'use strict';
// Fiche des captures du guide « Premiers pas » (scripts/guide-captures.json) : la veille
// des versions s'y fie pour dire que le guide montre un vieux KaraFun. Une image sans
// fiche, ou refaite sans la mettre à jour, rendrait ce silence trompeur.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { versionsDuGuide, FICHE } = require('../scripts/veille-versions');

const ROOT = path.join(__dirname, '..'), DOSSIER = path.join(ROOT, 'public', 'guide');
const texte = fs.readFileSync(path.join(ROOT, FICHE), 'utf8'), { images } = JSON.parse(texte);
const fichiers = fs.readdirSync(DOSSIER).sort();

test('chaque image du guide a sa fiche, et chaque fiche son image', () => {
  assert.ok(fichiers.length > 0);
  assert.deepEqual(Object.keys(images).sort(), fichiers, `${FICHE} et public/guide doivent nommer les mêmes images`);
});

test('la fiche dit logiciel, système, version, date, et suit l’image au fichier près', () => {
  for (const [nom, { logiciel, systeme, date, sha256 }] of Object.entries(images)) {
    assert.equal(logiciel, nom.startsWith('stage-') ? 'stage' : 'karafun', nom);
    assert.match(systeme, /^(?:windows|mac)$/, nom);
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/, nom);
    assert.ok(!Number.isNaN(Date.parse(date)), nom);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(DOSSIER, nom))).digest('hex'), sha256,
      `${nom} a changé : mettre sa version, sa date et son empreinte à jour dans ${FICHE}`);
  }
  // L'outil qui refait les captures les connaît toutes : aucune oubliée à la prochaine alerte.
  const outil = fs.readFileSync(path.join(ROOT, 'scripts', 'captures', 'karafun.py'), 'utf8');
  for (const [nom, { systeme }] of Object.entries(images)) {
    if (systeme === 'windows') assert.ok(outil.includes(`'${nom.replace('.webp', '')}': '`), `${nom} : absent de scripts/captures/karafun.py`);
  }
  assert.ok(versionsDuGuide(texte)['karafun-windows'].images > 0, 'versions lisibles par la veille');
});
