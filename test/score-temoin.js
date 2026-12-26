'use strict';
/*
 * Demandes au hasard, à graine fixe, pour comparer QueueScore (l'application)
 * et QueueScoreTemoin (les mêmes règles, écrites simplement) : toutes les
 * options, tous les modes, des bonus, des duos, des dettes de tour, même les
 * mélanges qu'une soirée ne donne presque jamais.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { hasard } = require('./banc-soirees');

const ROOT = path.join(__dirname, '..');
const JAVA = path.join(__dirname, 'java-temoin', 'fr', 'karafun', 'plus', 'solver');
const POIDS = [0.5, 2 / 3, 0.8, 1.25, 1.5, 2]; // bonus et malus de lib/scheduler/common.js

function demandes(nombre, graine) {
  const alea = hasard(graine);
  const entier = (a, b) => a + Math.floor(alea() * (b - a + 1));
  const parmi = list => list[entier(0, list.length - 1)];
  const choix = p => alea() < p;
  return Array.from({ length: nombre }, (_, numero) => {
    const tables = Array.from({ length: entier(1, 9) }, (_, k) => `Table-${numero}-${k}`);
    const gens = Array.from({ length: entier(2, 26) }, (_, k) => ({ id: `p${numero}x${k * 37}`, table: choix(0.12) ? `solo:${k}` : parmi(tables), titres: 0 }));
    const auteurs = gens.filter(() => choix(0.8));
    if (auteurs.length < 2) auteurs.splice(0, auteurs.length, ...gens.slice(0, 2));
    const performances = [];
    for (let k = entier(2, 34); k > 0; k--) {
      const p = parmi(auteurs), q = parmi(gens), duo = q !== p && choix(0.2);
      performances.push({ id: `t${numero}-${k}`, owner: p.id, ownerSongIndex: p.titres++, singers: duo ? [p.id, q.id] : [p.id],
        groups: duo && q.table !== p.table ? [p.table, q.table] : [p.table], previousIndex: performances.length });
    }
    const pour = (chance, valeur) => Object.fromEntries(gens.filter(() => choix(chance)).map(p => [p.id, valeur(p)]));
    const neuve = choix(0.25), bonus = choix(0.6);
    const physicalCount = pour(neuve ? 0.2 : 0.85, () => entier(0, 6));
    const pastAppearance = Object.fromEntries(Object.entries(physicalCount).filter(([, n]) => n > 0).map(([p]) => [p, choix(0.08) ? -1000 : -entier(2, 40)]));
    const rotation = parmi(['people', 'equal', 'sqrt']);
    return { requestId: String(numero), budgetMs: 100, performances, pastAppearance, physicalCount,
      readyAt: pour(0.95, () => -entier(1, 45)), pinnedUntil: choix(0.4) ? entier(0, 3) % performances.length : 0,
      roundPeople: gens.filter(() => choix(0.35)).map(p => p.id), roundUse: bonus ? pour(0.4, () => parmi([1 / 3, 0.4, 0.5, 2 / 3, 1, 4 / 3, 1.5, 2])) : {},
      roundApps: pour(0.3, () => entier(1, 2)), roundOwed: choix(0.3) ? gens.filter(() => choix(0.2)).map(p => p.id) : [],
      roundCap: entier(0, 3), spacing: entier(0, 5), personWeights: bonus ? pour(0.35, () => choix(0.2) ? parmi(POIDS) * parmi(POIDS) : parmi(POIDS)) : {},
      tableWeights: Object.fromEntries((choix(0.5) ? tables : []).filter(() => choix(0.4)).map(t => [t, parmi(POIDS)])),
      groupSizes: rotation === 'sqrt' && choix(0.8) ? Object.fromEntries(tables.map(t => [t, entier(1, 9)])) : {},
      addedOrder: choix(0.92) ? Object.fromEntries(auteurs.map(p => [p.id, entier(0, auteurs.length)])) : {},
      firstCycle: tables.filter(() => choix(0.3)), history: Array.from({ length: entier(0, 30) }, () => choix(0.15) ? [parmi(tables), parmi(tables)] : [parmi(tables)]),
      rotation, interleaveArrivals: choix(0.8), lastGroups: choix(0.9) ? [parmi(tables)] : [] };
  });
}

// Compile et lance CompareScores : { egales, sortie }. `null` : pas de javac.
function comparer(jar, lignes, ordres) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'score-temoin-'));
  try {
    const javac = spawnSync('javac', ['-encoding', 'UTF-8', '-cp', jar, '-d', dir, ...['QueueScoreTemoin', 'CompareScores'].map(f => path.join(JAVA, `${f}.java`))], { encoding: 'utf8' });
    if (javac.error?.code === 'ENOENT') return null;
    if (javac.status !== 0) throw new Error(`javac : ${javac.stderr || javac.error}`);
    const xml = fs.readFileSync(path.join(ROOT, 'solver', 'src', 'main', 'resources', 'solverConfig.xml'), 'utf8');
    fs.writeFileSync(path.join(dir, 'solverConfig.xml'), xml.replace('solver.QueueScore<', 'solver.CompareScores$Capture<'));
    const fichier = path.join(dir, 'demandes.jsonl');
    fs.writeFileSync(fichier, lignes.map(d => JSON.stringify(d)).join('\n'));
    const java = spawnSync('java', ['-Xmx256m', '-Dorg.slf4j.simpleLogger.defaultLogLevel=warn', '-cp', dir + path.delimiter + jar,
      'fr.karafun.plus.solver.CompareScores', fichier, String(ordres)], { encoding: 'utf8', maxBuffer: 1 << 24 });
    return { egales: java.status === 0, sortie: `${java.stdout}${java.status ? java.stderr : ''}`.trim() };
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

module.exports = { demandes, comparer };
// node test/score-temoin.js [demandes] [ordres] [graine | fichier.jsonl]
if (require.main === module) {
  const [n = 2000, ordres = 300, source = 1] = process.argv.slice(2);
  const jar = path.join(ROOT, 'solver', 'target', 'karafun-solver.jar');
  const lignes = /^\d+$/.test(String(source)) ? demandes(Number(n), Number(source)) : fs.readFileSync(source, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const r = comparer(jar, lignes, Number(ordres));
  console.log(r ? r.sortie : 'javac absent');
  process.exitCode = r?.egales ? 0 : 1;
}
