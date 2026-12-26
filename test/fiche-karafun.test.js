'use strict';
// Fiche des réglages de KaraFun à imprimer (scripts/fiche-karafun.js) : elle dit la
// même chose que le guide « Premiers pas » et que GUIDE-BAR.md, et ses PDF suivent.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PDF, REGLAGES, VERSIONS, TEMOIN, gestes, page, sources, tableau } = require('../scripts/fiche-karafun');

const PUBLIC = path.join(__dirname, '..', 'public');
const plat = texte => texte.replace(/\u00a0/g, ' ').replace(/['’]/g, '’');
const cites = texte => [...plat(texte).matchAll(/« ([^»]+) »/g)].map(([, mot]) => mot.trim());
const lignes = plat(tableau()).split('\n').filter(ligne => ligne.startsWith('| ') && !ligne.startsWith('| Dans KaraFun') && !ligne.startsWith('| ---'))
  .map(ligne => ligne.split('|').slice(1, 3).map(cellule => cellule.trim()));
const mots = cle => plat([REGLAGES[cle].ou, REGLAGES[cle].faire, REGLAGES[cle].plus].flat().filter(Boolean).join(' '));

test('la fiche reprend chaque ligne du tableau de GUIDE-BAR.md, avec le même état', () => {
  const vues = new Set();
  for (const [cle, { ligne, etat }] of Object.entries(REGLAGES)) {
    const trouvees = lignes.filter(([lieu]) => plat(lieu).split(' (')[0].endsWith(plat(ligne)) || lieu.includes(`« ${plat(ligne)} »`));
    assert.equal(trouvees.length, 1, `${cle} : « ${ligne} » doit désigner une seule ligne de GUIDE-BAR.md`);
    assert.ok(trouvees[0][1].startsWith(plat(etat)), `${cle} : GUIDE-BAR.md dit « ${trouvees[0][1]} », la fiche « ${etat} »`);
    vues.add(trouvees[0][0]);
    for (const mot of cites(etat)) assert.ok(mots(cle).includes(mot), `${cle} : la fiche doit dire « ${mot} »`);
  }
  assert.deepEqual(lignes.map(([lieu]) => lieu).filter(lieu => !vues.has(lieu)), [], 'réglages de GUIDE-BAR.md absents de la fiche');
});

test('la fiche emploie les mots du guide « Premiers pas », et n’en oublie aucun réglage', () => {
  const blocs = Object.fromEntries([...plat(gestes()).matchAll(/\n {4}(\w+): \{([\s\S]*?)(?=\n {4}\w+: \{|$)/g)].map(([, cle, texte]) => [cle, texte]));
  const guides = Object.values(REGLAGES).map(un => un.geste).filter(Boolean);
  assert.deepEqual([...guides].sort(), Object.keys(blocs).sort());
  for (const [cle, { geste }] of Object.entries(REGLAGES)) {
    if (!geste) continue;
    // « Lien » : l'onglet déjà ouvert, que le guide ne nomme pas ; les menus y sont composés par menuStep('…').
    for (const mot of cites(mots(cle)).filter(un => un !== 'Lien')) {
      assert.ok(blocs[geste].includes(`« ${mot} »`) || blocs[geste].includes(`menuStep(’${mot}’)`), `${cle} : « ${mot} » n'est pas dans le guide`);
    }
  }
});

test('chaque version a tous ses réglages, et chacun une image à son numéro, sauf ceux de sansImage', () => {
  for (const [app, version] of Object.entries(VERSIONS)) {
    const attendus = Object.keys(REGLAGES);
    assert.deepEqual([...version.ecran, ...version.telecommande, ...version.reglages], attendus, app);
    const zones = [...version.hautes, ...version.basses.flatMap(un => un.colonne || un), ...Object.values(version.verso)].flatMap(un => un.zones);
    for (const cle of attendus) assert.equal(zones.some(([montre]) => montre === cle), !version.sansImage?.includes(cle), `${app} : image de ${cle}`);
    assert.equal((page(app).match(/<article/g) || []).length, 2, 'recto verso');
  }
});

test('les PDF sont à jour : A4 couché, deux pages, moins de 1 Mo', () => {
  const temoin = JSON.parse(fs.readFileSync(TEMOIN, 'utf8')), refaire = 'refaire les PDF : node scripts/fiche-karafun.js <dossier>, puis relire les pages';
  assert.equal(temoin.sources, sources(), `le texte, une image ou le guide a changé ; ${refaire}`);
  for (const nom of Object.values(PDF)) {
    const pdf = fs.readFileSync(path.join(PUBLIC, nom)), texte = pdf.toString('latin1');
    assert.equal(crypto.createHash('sha256').update(pdf).digest('hex'), temoin.pdf[nom], `${nom} ne vient pas de l'outil ; ${refaire}`);
    assert.ok(texte.startsWith('%PDF-') && pdf.length < 1024 * 1024, nom);
    assert.equal((texte.match(/\/Type\s*\/Page\b/g) || []).length, 2, nom);
    for (const [, l, h] of texte.matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)) assert.ok(Math.abs(l - 842) < 2 && Math.abs(h - 595) < 2, `${nom} : ${l} × ${h}`);
  }
});
