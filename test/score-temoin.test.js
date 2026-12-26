'use strict';
// Le score de l'application (QueueScore, écrit pour aller vite) et son témoin
// (test/java-temoin, les mêmes règles écrites simplement) donnent la même note
// à chaque ordre. Changer une règle, c'est changer les deux.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { demandes, comparer } = require('./score-temoin');

const JAR = path.join(__dirname, '..', 'solver', 'target', 'karafun-solver.jar');

test('Timefold : même note que le témoin sur des ordres au hasard, toutes options mêlées',
  { skip: !fs.existsSync(JAR) && 'jar Timefold absent' }, t => {
    const lignes = demandes(1500, 20261226);
    // Le tirage couvre bien les trois modes, les duos, les bonus et les dettes.
    for (const mode of ['people', 'equal', 'sqrt']) assert.ok(lignes.some(d => d.rotation === mode), mode);
    assert.ok(lignes.some(d => d.performances.some(p => p.singers.length === 2)) &&
      lignes.some(d => Object.keys(d.personWeights).length) && lignes.some(d => d.roundOwed.length));
    const r = comparer(JAR, lignes, 100);
    if (!r) return t.skip('javac absent du PATH');
    assert.ok(r.egales, r.sortie);
    assert.match(r.sortie, /^150000 scores identiques, 0 différents/m);
  });
