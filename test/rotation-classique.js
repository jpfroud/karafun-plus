'use strict';
// Essais des trois modes par tours (« Chacun son tour », « Tables à tour de
// rôle », « Compromis », rotation.js#_pick). Depuis la v3.10.0, une soirée
// démarre en « File d'attente » (lib/scheduler/line.js) : un essai écrit pour
// les modes par tours le demande ici, au lieu de répéter `waitLine: false` à
// chaque `new Scheduler()` et à chaque reprise d'une sauvegarde.
//
//   classicRotation()    tout le fichier (à appeler avant le premier essai) ;
//   classicRotation(t)   un seul essai node:test, remis à la fin de l'essai ;
//   classicTests(test)   variante de `test` dont chaque essai fait de même :
//                        `const classicTest = classicTests(test);`, puis
//                        `classicTest('…', () => { … })`.
//
// `ROTATION_CLASSIQUE=1` : tout fichier qui charge cette aide tourne dans les
// modes par tours. test/run-offline.js rejoue ainsi une seconde fois les
// fichiers dont la plupart des essais valent dans les deux modes (gestes du
// bar, duos, déplacements de table) : la première fois dans la file
// d'attente, sauf les essais épinglés un à un, la seconde dans les modes par
// tours.
const { DEFAULTS } = require('../lib/scheduler/common');

function classicRotation(t) {
  const before = DEFAULTS.waitLine;
  DEFAULTS.waitLine = false;
  if (t) t.after(() => { DEFAULTS.waitLine = before; });
}

// `test(nom, essai)` ou `test(nom, options, essai)`, comme node:test.
function classicTests(test) {
  return (name, ...rest) => {
    const body = rest.pop();
    return test(name, ...rest, t => { classicRotation(t); return body(t); });
  };
}

if (process.env.ROTATION_CLASSIQUE === '1') classicRotation();

module.exports = { classicRotation, classicTests };
