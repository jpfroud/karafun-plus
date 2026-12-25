'use strict';
// Bilan chiffré des déplacements (plan du 8 novembre, C6) : exports des sept
// cas (mêmes personnes et mêmes titres, lignes et heures des gestes, départs,
// aucun seq en double), cas 5 rejoué sans Timefold de bout en bout, cas
// invalides (code 3), reprise selon l'empreinte des fichiers chargés, cas
// refusé (code 4), noms des fichiers de --sortie et refus d'options (code 2).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test, after } = require('node:test');
const bilan = require('./bilan-deplacements');
const rejeu = require('./rejeu-soiree');

const FIXTURE = path.join(__dirname, 'fixtures', 'soiree-2026-10-15-anonyme.json');
const raw = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bilan-deplacements-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
const paris = hhmmss => Date.parse(`2026-10-15T${hhmmss}+02:00`);

test('C6 : exports des sept cas : mêmes personnes et titres, gestes à l’heure dite, départs en person.left, seq neufs', () => {
  const titles = ex => ex.events.filter(e => e.ev === 'song.requested').map(e => `${e.personId}:${e.title}:${e.entryId}`).sort();
  const keys = ex => ex.people.map(p => p.key).sort();
  for (const cas of bilan.CAS_15_OCTOBRE) {
    const { gestes, reference } = bilan.buildExports(raw, cas);
    for (const ex of [gestes, reference]) {
      assert.deepEqual(keys(ex), keys(raw), `cas ${cas.cas} : mêmes personnes`);
      assert.deepEqual(titles(ex), titles(raw), `cas ${cas.cas} : mêmes titres`);
      const seqs = ex.events.map(e => e.seq);
      assert.equal(new Set(seqs).size, seqs.length, `cas ${cas.cas} : aucun seq en double`);
      assert.ok(ex.events.filter(e => !raw.events.some(r => r.seq === e.seq)).every(e => e.seq > 796), 'seq neufs après 796');
      // Départs de T4 et de T1 : un person.left de chacune de leurs personnes, à la même heure.
      assert.ok(!ex.events.some(e => e.ev === 'table.left' && ['T4', 'T1'].includes(e.tableId)));
      for (const left of raw.events.filter(e => e.ev === 'table.left' && ['T4', 'T1'].includes(e.tableId))) {
        assert.deepEqual(ex.events.filter(e => e.ev === 'person.left' && e.t === left.t).map(e => e.personId), left.personIds);
      }
    }
    const moves = gestes.events.filter(e => e.ev === 'person.moved');
    const expected = cas.personnes.map(key => [key, cas.depart, cas.cible, paris(cas.heure)]);
    if (cas.retour) expected.push(...cas.personnes.map(key => [key, cas.cible, cas.depart, paris(cas.retour)]));
    assert.deepEqual(moves.map(e => [e.personId, ...e.tableIds, e.t]), expected, `cas ${cas.cas} : gestes`);
    assert.ok(moves.every(e => e.by === 'staff'));
    assert.ok(!reference.events.some(e => e.ev === 'person.moved'), 'aucun geste dans la référence');
  }
  // Cas 2 et 7 : T8 ouverte avant les déplacements (même heure), et dans la liste des tables.
  for (const n of [2, 7]) {
    const { gestes, reference } = bilan.buildExports(raw, bilan.CAS_15_OCTOBRE[n - 1]);
    const opened = gestes.events.findIndex(e => e.ev === 'table.opened' && e.tableId === 'T8');
    assert.ok(opened >= 0 && opened < gestes.events.findIndex(e => e.ev === 'person.moved'));
    assert.ok(gestes.tables.some(t => t.key === 'T8') && reference.tables.some(t => t.key === 'T8'));
    assert.equal(reference.events.find(e => e.ev === 'table.opened' && e.tableId === 'T8').t, paris('21:01:30'));
  }
  // Cas 6 : bonus de T4 dès 21:00 ; référence : bonus personnel +1 à 21:00, puis 0 à 22:00.
  const six = bilan.buildExports(raw, bilan.CAS_15_OCTOBRE[5]);
  assert.deepEqual(six.gestes.events.filter(e => e.ev === 'table.bonus').map(e => [e.tableId, e.level, e.t]), [['T4', 1, paris('21:00:00')]]);
  assert.deepEqual(six.reference.events.filter(e => e.ev === 'person.bonus').map(e => [e.level, e.t]),
    [...Array(4).fill([1, paris('21:00:00')]), ...Array(4).fill([0, paris('22:00:00')])]);
});

// Un rejeu réel sans Timefold, cloné et modifié pour les rejeux simulés.
let sample = null;
async function sampleResult() {
  sample ||= await rejeu.runFree(rejeu.loadEvening(FIXTURE));
  return JSON.parse(JSON.stringify(sample));
}

test('C6 : rejeux simulés : sans plan Timefold ou arrêté au plafond, le cas est invalide (avertissement recopié, aucun classement, code 3)', async () => {
  for (const [label, broken] of [['sans plan', r => { r.solver = false; r.timefold = { asked: 3, ok: 0, failed: 3, ceiling: 0 }; r.warnings = ['Timefold lancé sans plan']; }],
    ['plafond', r => { r.solver = true; r.timefold = { asked: 3, ok: 3, failed: 0, ceiling: 1 }; }]]) {
    const out = path.join(tmp, `invalide-${label.replace(' ', '-')}`);
    const lines = [];
    const replay = async (ev, { side }) => { const r = await sampleResult(); if (side === 'gestes') broken(r); else { r.solver = true; r.timefold = { asked: 1, ok: 1, failed: 0, ceiling: 0 }; } return r; };
    await assert.rejects(bilan.bilan({ raw, cases: [bilan.CAS_15_OCTOBRE[0]], out, solver: true, print: line => lines.push(line), replay }),
      error => error.exitCode === 3 && /cas 1 invalide \(Chacun son tour, avec gestes\)/.test(error.message));
    const recap = fs.readFileSync(path.join(out, 'recapitulatif.txt'), 'utf8');
    assert.match(recap, /cas 1 · Chacun son tour · avec gestes : INVALIDE \(/);
    assert.doesNotMatch(recap, /dans les seuils|soumis au gérant|refusé/, 'aucun classement');
  }
});

test('C6 : reprise : une source chargée modifiée fait refaire le cas, un fichier non chargé ne fait rien refaire ; code 4 d’un cas refusé', async () => {
  const out = path.join(tmp, 'reprise');
  const loaded = path.join(tmp, 'source-chargee.js');
  fs.writeFileSync(loaded, 'module.exports = 1;\n');
  const other = path.join(tmp, 'page-non-chargee.html');
  fs.writeFileSync(other, '<p>1</p>\n');
  let calls = 0;
  const ok = r => { r.solver = true; r.timefold = { asked: 1, ok: 1, failed: 0, ceiling: 0 }; return r; };
  const replay = async () => { calls++; return ok(await sampleResult()); };
  const filesOf = () => [path.relative(path.join(__dirname, '..'), loaded)];
  const cas = [bilan.CAS_15_OCTOBRE[0]];
  assert.equal(await bilan.bilan({ raw, cases: cas, out, solver: true, print: () => {}, replay, filesOf }), 0);
  assert.equal(calls, 9, 'trois réglages, trois côtés');
  assert.deepEqual(fs.readdirSync(out).sort(), ['cas1-gestes.json', 'cas1-reference.json', 'cas1-tableaux.txt', 'recapitulatif.txt', 'reprise']);
  assert.match(fs.readFileSync(path.join(out, 'cas1-tableaux.txt'), 'utf8'), /\(R\) Chacun son tour[\s\S]*référence +avec gestes[\s\S]*\(S\) Compromis/);
  fs.writeFileSync(other, '<p>2</p>\n');
  await bilan.bilan({ raw, cases: cas, out, solver: true, print: () => {}, replay, filesOf });
  assert.equal(calls, 9, 'fichier non chargé : rien à refaire');
  fs.writeFileSync(loaded, 'module.exports = 2;\n');
  await bilan.bilan({ raw, cases: cas, out, solver: true, print: () => {}, replay, filesOf });
  assert.equal(calls, 18, 'source chargée modifiée : le cas est refait');
  // Cas refusé : Jain avec gestes de plus de 0,02 sous la référence et sous « sans déplacement ».
  const lines = [];
  const refusedReplay = async (ev, { side }) => { const r = ok(await sampleResult()); if (side === 'gestes') r.balance.replay.jain -= 0.05; return r; };
  const code = await bilan.bilan({ raw, cases: cas, out: path.join(tmp, 'refus'), solver: true, print: line => lines.push(line), replay: refusedReplay, filesOf });
  assert.equal(code, 4);
  assert.match(lines.at(-1), /cas 1 · Compromis : refusé \(indice de Jain en baisse de plus de 0,02\)/, 'après le récapitulatif');
});

test('C6 : reprise : une source chargée hors du dépôt (autre lecteur sous Windows) et modifiée fait refaire le cas', async () => {
  const out = path.join(tmp, 'reprise-hors-depot');
  const loaded = path.join(tmp, 'source-hors-depot.js');
  fs.writeFileSync(loaded, 'module.exports = 1;\n');
  let calls = 0;
  const replay = async () => { calls++; const r = await sampleResult(); r.solver = true; r.timefold = { asked: 1, ok: 1, failed: 0, ceiling: 0 }; return r; };
  // Dépôt sur D:\a, dossier temporaire sur C: : path.relative rend un chemin absolu.
  const filesOf = () => [loaded];
  const cas = [bilan.CAS_15_OCTOBRE[0]];
  await bilan.bilan({ raw, cases: cas, out, solver: true, print: () => {}, replay, filesOf });
  fs.writeFileSync(loaded, 'module.exports = 2;\n');
  await bilan.bilan({ raw, cases: cas, out, solver: true, print: () => {}, replay, filesOf });
  assert.equal(calls, 18, 'source modifiée : le cas est refait');
});

// Le côté « sans déplacement » du rejeu par défaut lit 1c15d72 par git : la CI
// clone sans historique (actions/checkout, profondeur 1), où ce rejeu de bout
// en bout ne se fait pas ; il se fait partout où l'historique est là.
const BEFORE_HERE = spawnSync('git', ['cat-file', '-e', '1c15d72^{commit}'], { cwd: path.join(__dirname, '..'), stdio: 'ignore' }).status === 0;

test('C6 : cas 5 rejoué sans Timefold de bout en bout', { skip: !BEFORE_HERE && '1c15d72 absent : clone sans historique (CI)' }, async () => {
  const casFile = path.join(tmp, 'cas5.json');
  fs.writeFileSync(casFile, JSON.stringify([bilan.CAS_15_OCTOBRE[4]]));
  const out = path.join(tmp, 'cas5');
  const lines = [];
  const code = await bilan.main(['--cas-fichier', casFile, '--sortie', out, '--sans-solveur'], line => lines.push(line), line => lines.push(line));
  assert.equal(code, 0, lines.join('\n'));
  assert.equal(lines.filter(line => /^\[\d+\/9\] cas 5 · /.test(line)).length, 9, 'une ligne d’avancement par rejeu');
  assert.match(fs.readFileSync(path.join(out, 'recapitulatif.txt'), 'utf8'), /^cas 5 · Chacun son tour : /m);
});

test('C6 : refus d’options (aide, code 2), sorties hors du dépôt', async () => {
  const refused = async argv => { const out2 = []; const c = await bilan.main(argv, line => assert.fail(`sortie standard : ${line}`), line => out2.push(line)); return [c, out2.join('\n')]; };
  let [c, text] = await refused([FIXTURE, '--sortie', path.join(tmp, 'x')]);
  assert.equal(c, 2); assert.match(text, /un export demande ses cas : --cas-fichier <cas\.json>/); assert.match(text, /node test\/bilan-deplacements\.js --sortie/);
  [c, text] = await refused(['--sortie', path.join(__dirname, 'bilan-sortie')]);
  assert.equal(c, 2); assert.match(text, /--sortie hors du dépôt/);
  [c, text] = await refused(['--ecrire', path.join(__dirname, 'bilan-exports')]);
  assert.equal(c, 2); assert.match(text, /--ecrire hors du dépôt/);
  assert.equal(fs.existsSync(path.join(__dirname, 'bilan-exports')), false, 'rien d’écrit dans le dépôt');
  // Un dossier du dépôt dont le nom commence par « .. » reste dans le dépôt.
  const dotted = path.join(__dirname, '..', '..exports');
  [c, text] = await refused(['--ecrire', dotted]);
  assert.equal(fs.existsSync(dotted), false, 'rien d’écrit dans « ..exports »');
  assert.equal(c, 2); assert.match(text, /--ecrire hors du dépôt/);
  [c, text] = await refused(['--inconnue']);
  assert.equal(c, 2);
  const aide = [];
  assert.equal(await bilan.main(['--aide'], line => aide.push(line), line => assert.fail(line)), 0);
  assert.equal(aide.join('\n'), bilan.USAGE);
});

test('C6 : un lien symbolique vers le dépôt ne fait pas sortir du dépôt (--ecrire, --sortie)', t => {
  const links = fs.mkdtempSync(path.join(os.tmpdir(), 'bilan-lien-'));
  const link = path.join(links, 'depot');
  try { fs.symlinkSync(path.join(__dirname, '..'), link, 'junction'); } catch (error) { fs.rmdirSync(links); t.skip(`lien impossible ici (${error.code})`); return; }
  try {
    // parseArgs seul : rien n'est écrit, même si la garde laissait passer.
    assert.throws(() => bilan.parseArgs(['--ecrire', path.join(link, 'exports-x')]), /--ecrire hors du dépôt/);
    assert.throws(() => bilan.parseArgs(['--sortie', path.join(link, 'tableaux-x')]), /--sortie hors du dépôt/);
    // « lien/.. » : le dossier vérifié est celui où l'outil écrit (chemin normalisé une fois).
    const through = `${link}${path.sep}..${path.sep}exports-y`;
    assert.equal(bilan.parseArgs(['--ecrire', through]).write, path.join(links, 'exports-y'));
  } finally {
    fs.unlinkSync(link);
    fs.rmdirSync(links);
  }
});
