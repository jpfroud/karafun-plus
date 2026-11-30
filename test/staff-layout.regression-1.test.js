'use strict';
// Regression: ISSUE-001 — panneau Spotify de la page du bar coincé dans une colonne étroite
// Found by /qa on 2026-10-02
// Report: .gstack/qa-reports/run-20261002T010817Z/qa-report-127.0.0.1-2026-10-02.md
// Chaque panneau de la page du bar doit occuper une largeur définie dans la
// grille de 12 colonnes ; sinon il tombe dans une colonne automatique d'une
// fraction d'écran et son texte devient illisible.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'staff.html'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');
const panels = [...html.matchAll(/<section class="card ([\w-]+-panel)\b/g)].map(match => match[1]);
assert.ok(panels.length >= 9, `panneaux repérés : ${panels.join(', ')}`);
const placed = new Set();
for (const rule of css.matchAll(/([^{}]+)\{[^}]*grid-column\s*:[^}]*\}/g)) {
  for (const selector of rule[1].split(',')) {
    const match = /\.([\w-]+-panel)\s*$/.exec(selector.trim());
    if (match) placed.add(match[1]);
  }
}
for (const panel of panels) assert.ok(placed.has(panel), `le panneau .${panel} n’a pas de place dans la grille du bar`);
console.log(`Bar : ${panels.length} panneaux placés dans la grille OK`);

// Lot D (plan du 8 novembre, D5) : chaque panneau a une largeur hors de toute
// règle @media et figure dans la règle sous 1100 px ; dans l'ordre du balisage,
// les panneaux remplissent des rangées de 12 colonnes, « Mise à jour » cachée
// comme affichée (seule la dernière rangée peut rester incomplète) ; la grille
// garde align-items: start (le vide sous le panneau le plus court est voulu).
const outside = css.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g, '');
const spanOf = new Map();
for (const rule of outside.matchAll(/([^{}]+)\{[^}]*grid-column\s*:\s*span\s+(\d+)[^}]*\}/g)) {
  for (const selector of rule[1].split(',')) {
    const match = /\.([\w-]+-panel)\s*$/.exec(selector.trim());
    if (match) spanOf.set(match[1], Number(rule[2]));
  }
}
for (const panel of panels) assert.ok(spanOf.has(panel), `.${panel} : largeur hors de toute règle @media`);
const narrow = css.match(/@media \(max-width: 1100px\) \{([\s\S]*?)\n\}/)?.[1] || '';
const narrowRule = narrow.match(/([^{}]+)\{\s*grid-column:\s*span 12;\s*\}/)?.[1] || '';
for (const panel of panels) assert.ok(new RegExp(`\\.${panel}\\b`).test(narrowRule), `.${panel} nommé dans la règle sous 1100 px`);
const rows = list => {
  const out = [];
  let sum = 0;
  for (const panel of list) {
    sum += spanOf.get(panel);
    if (sum === 12) { out.push('plein'); sum = 0; } else if (sum > 12) { out.push(`débordé à ${panel}`); sum = spanOf.get(panel); }
  }
  return { out, rest: sum };
};
for (const hidden of [false, true]) {
  const list = panels.filter(panel => !(hidden && panel === 'update-panel'));
  const { out } = rows(list);
  assert.ok(out.every(row => row === 'plein'), `rangées pleines (« Mise à jour » ${hidden ? 'cachée' : 'affichée'}) : ${out.join(', ')} ; ordre ${list.join(', ')}`);
}
assert.match(css, /\.staff-layout \{[^}]*align-items: start;/, '.staff-layout garde align-items: start');
console.log('Bar : largeurs hors @media, règle sous 1100 px et rangées pleines de 12 colonnes OK');
