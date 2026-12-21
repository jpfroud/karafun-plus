'use strict';
// « File d'attente » (lib/scheduler/line.js), mode par défaut depuis la
// v3.10.0 : une seule file, la plus ancienne attente d'abord.
// Soirée du 18 décembre 2026 (40 inscrits) : dans les modes par tours, un
// premier passage passait toujours d'abord, sans limite ; des habitués ont
// attendu 100 minutes pendant que d'autres chantaient deux ou trois fois.
// Place d'un passage : max(fin du dernier titre de son auteur, demande −
// avance), l'avance étant de 45 min (`lineHeadStartMin`). Garanties vérifiées
// ici : au-delà de l'avance, plus aucune demande faite après ne passe devant ;
// personne ne chante deux fois pendant l'attente d'un autre, sauf les
// exceptions bornées (gestes du bar, espacement, bonus) ; une table arrivée
// d'un coup alterne avec les autres sans jamais reprendre une attente réelle.
// Deux réglages du bar (demande du gérant du 20 décembre 2026) : l'alternance
// des tables (`lineTableTurn`, en service d'origine : une chanson d'écart au
// plus, et seulement quand elle sépare deux passages d'une même table) et les
// premiers passages d'abord (`lineFirstFirst`, coupé d'origine).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');
const { DEFAULTS, LINE_BONUS_MIN, LINE_HEAD_START_MAX, LINE_TABLE_TURN_SONGS } = require('../lib/scheduler/common');
const { TableAccess } = require('../table-access');
const { snapshotNight, restoreNight } = require('../night-state');

const settings = () => ({ auto: true, autoPlay: false, baseUrl: 'https://chant.example.test',
  pushDelaySec: 45, playDelaySec: 8 });

// Horloge du test et scène du bar, comme test/oldest-wait.test.js : chaque
// passage est envoyé 45 s après le début du titre en cours et commence quand
// celui-ci finit, trois minutes plus tard (un passage toutes les 3 min 45).
function evening(options = {}) {
  const realNow = Date.now;
  let clock = Date.UTC(2026, 11, 18, 20, 0, 0);
  Date.now = () => clock;
  const tick = (sec = 5) => { clock += sec * 1000; };
  let n = 1;
  const song = () => ({ songId: n, title: `Titre ${n++}`, artist: 'Essai' });
  const s = new Scheduler(options);
  const passages = [];
  let onStage = null;
  const step = onSent => {
    tick(45);
    const sel = s.select();
    if (!sel) return null;
    s.commit(sel);
    onSent?.(sel);
    tick(180);
    if (onStage) { s.songEnded(onStage.ids); s.endStage(onStage); }
    s.recordStage(sel);
    onStage = sel;
    passages.push(sel.names.join(' & '));
    return sel;
  };
  const steps = count => { for (let k = 0; k < count; k++) step(); };
  // Chanteur seul à sa table ; `table` : plusieurs chanteurs à la même.
  const who = name => s.join({ tableId: `T-${name}`, name, headcount: 1 });
  const table = (tableId, names) => {
    s.setHeadcount(tableId, names.length);
    return names.map(name => s.join({ tableId, name }));
  };
  const add = (p, count = 1) => { for (let k = 0; k < count; k++) { tick(); s.chooseSong(p, song(), 'append'); } };
  const view = () => s.readyView().map(item => item.name);
  return { s, tick, song, who, table, add, step, steps, passages, view, done: () => { Date.now = realNow; } };
}
const run = (options, body) => {
  const e = evening(options);
  try { return body(e); } finally { e.done(); }
};
const saved = s => {
  const access = new TableAccess();
  for (const id of s.tables.keys()) access.issue(id);
  return JSON.parse(JSON.stringify(snapshotNight({ scheduler: s, access, settings: settings() })));
};
const restored = (data, options = {}) => {
  const back = new Scheduler(options);
  restoreNight(JSON.parse(JSON.stringify(data)), { scheduler: back, access: new TableAccess(), settings: settings() });
  return back;
};

// Seize habitués, trois titres chacun : un tour de file dure une heure. Après
// vingt passages (les quatre premiers ont chanté deux fois), quelqu'un arrive.
function fullHouse(options = {}) {
  const e = evening(options);
  const regulars = Array.from({ length: 16 }, (_, k) => e.who(`H${k + 1}`));
  regulars.forEach(p => e.add(p, 3));
  e.steps(20);
  return { ...e, regulars };
}

test('réglages d’origine : file d’attente en service, 45 minutes d’avance, tables qui alternent, premiers passages avec leur avance', () => {
  assert.equal(DEFAULTS.waitLine, true);
  assert.equal(DEFAULTS.lineHeadStartMin, 45);
  assert.equal(DEFAULTS.lineTableTurn, true);
  assert.equal(DEFAULTS.lineFirstFirst, false);
  assert.equal(LINE_TABLE_TURN_SONGS, 1);
  const s = new Scheduler();
  assert.equal(s.opts.waitLine, true);
  assert.equal(s.opts.lineHeadStartMin, 45);
  assert.equal(s.opts.lineTableTurn, true);
  assert.equal(s.opts.lineFirstFirst, false);
  assert.equal(s._lineOn(), true);
  assert.equal(s._lineHeadStartMs(), 45 * 60000);
  assert.equal(s._lineTableTurnSongs(), 1);
  assert.equal(s._lineFirstFirst(), false);
  assert.equal(new Scheduler({ lineTableTurn: false })._lineTableTurnSongs(), 0);
  assert.equal(new Scheduler({ lineFirstFirst: true })._lineFirstFirst(), true);
});

test('réglages abîmés à la création : valeurs d’origine', () => {
  for (const waitLine of ['oui', 1, null, undefined]) assert.equal(new Scheduler({ waitLine }).opts.waitLine, true, String(waitLine));
  assert.equal(new Scheduler({ waitLine: false }).opts.waitLine, false);
  for (const lineHeadStartMin of [-1, 121, 12.5, '30', null, NaN]) {
    assert.equal(new Scheduler({ lineHeadStartMin }).opts.lineHeadStartMin, 45, String(lineHeadStartMin));
  }
  for (const lineHeadStartMin of [0, 30, LINE_HEAD_START_MAX]) {
    assert.equal(new Scheduler({ lineHeadStartMin }).opts.lineHeadStartMin, lineHeadStartMin);
  }
  for (const value of ['non', 0, 1, null, undefined]) {
    assert.equal(new Scheduler({ lineTableTurn: value }).opts.lineTableTurn, true, String(value));
    assert.equal(new Scheduler({ lineFirstFirst: value }).opts.lineFirstFirst, false, String(value));
  }
  // Valeur abîmée après coup (réglage écrit à la main) : l'avance d'origine,
  // les tables alternent, les premiers passages gardent leur avance.
  const s = new Scheduler();
  s.opts.lineHeadStartMin = 'beaucoup';
  assert.equal(s._lineHeadStartMs(), 45 * 60000);
  s.opts.lineTableTurn = 'non';
  assert.equal(s._lineTableTurnSongs(), 1);
  s.opts.lineFirstFirst = 'oui';
  assert.equal(s._lineFirstFirst(), false);
});

test('une arrivée passe comme après 45 minutes d’attente, pas devant ceux qui attendent depuis plus longtemps', () => {
  const e = fullHouse();
  try {
    const { s, who, add, view, steps, passages } = e;
    assert.deepEqual(passages.slice(0, 20), [...Array.from({ length: 16 }, (_, k) => `H${k + 1}`), 'H1', 'H2', 'H3', 'H4']);
    const late = who('Arrivée');
    add(late);
    // H5, H6 et H7 ont quitté la scène depuis plus de 45 minutes : ils passent
    // avant l'arrivée ; H8 l'a quittée depuis moins de 45 minutes.
    const order = view();
    assert.deepEqual(order.slice(0, 6), ['H5', 'H6', 'H7', 'Arrivée', 'H8', 'H9'], order.join(' '));
    const clock = s._lineClock();
    const place = name => s._lineBase([...s.people.values()].find(p => p.name === name).id, clock);
    assert.ok(place('H7') < place('Arrivée') && place('Arrivée') < place('H8'));
    assert.equal(place('Arrivée'), late.readySince - 45 * 60000, 'sa demande, moins l’avance');
    steps(6);
    assert.deepEqual(passages.slice(20), order.slice(0, 6), 'les passages suivent l’ordre annoncé');
  } finally { e.done(); }
});

test('modes par tours (file d’attente coupée) : l’arrivée passe la première, comme avant', () => {
  const e = fullHouse({ waitLine: false });
  try {
    const { who, add, view } = e;
    add(who('Arrivée'));
    assert.equal(view()[0], 'Arrivée');
  } finally { e.done(); }
});

test('avance réglée par le bar : à 0 l’ordre des demandes, à 120 minutes l’arrivée d’abord', () => {
  for (const [lineHeadStartMin, rank] of [[0, 15], [30, 7], [60, 0], [120, 0]]) {
    const e = fullHouse({ lineHeadStartMin });
    try {
      const { who, add, view } = e;
      add(who('Arrivée'));
      // Sans avance : derrière tous ceux qui ont déjà quitté la scène, et
      // devant H4, qui chante encore (son attente n'a pas commencé).
      assert.equal(view().indexOf('Arrivée'), rank, `avance de ${lineHeadStartMin} min : ${view().join(' ')}`);
    } finally { e.done(); }
  }
});

test('personne ne chante deux fois pendant l’attente d’un autre', () => run({}, ({ who, add, steps, passages }) => {
  const people = ['A', 'B', 'C', 'D', 'E'].map(name => who(name));
  add(people[0], 4); add(people[1], 1); add(people[2], 4); add(people[3], 2); add(people[4], 4);
  steps(15);
  assert.deepEqual(passages, ['A', 'B', 'C', 'D', 'E', 'A', 'C', 'D', 'E', 'A', 'C', 'E', 'A', 'C', 'E']);
}));

test('on attend depuis qu’on a quitté la scène : inutile de remplir sa liste d’avance', () => run({}, ({ s, who, add, step, tick, view }) => {
  const [first, second, other] = ['Premier', 'Second', 'Autre'].map(name => who(name));
  add(first); add(second); add(other, 3);
  step(); step(); step();
  // « Second » redemande dès la fin de sa chanson ; « Premier », qui avait
  // chanté avant lui, ne choisit son titre que dix minutes plus tard.
  add(second);
  tick(600);
  add(first);
  assert.ok(second.readySince < first.readySince, 'demande de « Second » faite avant');
  const order = view();
  assert.ok(order.indexOf('Premier') < order.indexOf('Second'), order.join(' '));
  assert.equal(s._linePlaceTurn(first), 1);
  assert.equal(s._linePlaceTurn(second), 2);
}));

test('retour après une pause : la fin de son dernier titre compte, puis 45 minutes d’avance et pas plus', () => {
  const e = fullHouse();
  try {
    const { s, add, view, regulars, steps } = e;
    // H1 retire ses titres après son deuxième passage, puis en reprend un.
    const back = regulars[0];
    for (const entry of s.songsOf(back).slice()) s.removeSong(back, entry.entryId);
    assert.equal(view().includes('H1'), false);
    steps(1);
    add(back);
    // Dernier titre fini il y a quelques minutes : cette fin est sa place,
    // derrière les douze habitués qui n'ont chanté qu'une fois.
    assert.equal(s._lineBase(back.id), s.stageEnds.get(17));
    assert.equal(view().indexOf('H1'), 11, view().join(' '));
    // Même retour une heure plus tard : comme une arrivée, 45 minutes d'avance.
    s.removeSong(back, s.songsOf(back)[0].entryId);
    steps(16);
    add(back);
    assert.equal(s._lineBase(back.id), back.readySince - 45 * 60000);
    assert.ok(back.readySince - 45 * 60000 > s.stageEnds.get(17));
    const order = view();
    const place = name => s._lineBase([...s.people.values()].find(p => p.name === name).id);
    order.slice(0, order.indexOf('H1')).forEach(name => assert.ok(place(name) <= place('H1'), name));
    assert.ok(order.indexOf('H1') > 0 && order.indexOf('H1') < order.length - 1, order.join(' '));
  } finally { e.done(); }
});

test('invité d’un duo : garde sa place pour son propre titre', () => run({}, ({ s, who, add, song, steps, passages, tick }) => {
  const [owner, guest, c, d, e2, f] = ['Auteur', 'Invité', 'C', 'D', 'E', 'F'].map(name => who(name));
  tick();
  const duo = s.inviteDuet(owner, guest.id, song());
  s.answerDuet(guest, true, duo.entryId);
  add(guest); add(c); add(d); add(e2); add(f);
  steps(6);
  // L'espacement retient l'invité trois chansons après le duo ; il passe
  // ensuite avant F, qui a demandé après lui : sa place n'a pas bougé.
  assert.deepEqual(passages, ['Auteur & Invité', 'C', 'D', 'E', 'Invité', 'F']);
  assert.equal(s._linePlaceTurn(owner), 1, 'le duo est le titre de son auteur');
  assert.equal(s._linePlaceTurn(guest), 5, 'repère de l’invité : son propre titre seulement');
}));

// Table arrivée d'un coup (« Table qui arrive en nombre » des modes par
// tours) : six premières chansons demandées ensemble ont presque la même
// place. Sans la règle, elles se suivraient toutes ; avec elle, quelqu'un
// d'une autre table qui attendait déjà passe entre deux d'entre elles.
test('table arrivée d’un coup : ses premières chansons alternent avec ceux qui attendaient déjà', () => {
  const e = fullHouse();
  try {
    const { s, table, add, step, view, passages, regulars } = e;
    const block = table('Grande', ['N1', 'N2', 'N3', 'N4', 'N5', 'N6']);
    block.forEach(p => add(p));
    // H5, H6 et H7 attendent depuis plus de 45 minutes : avant toute la
    // table. Ensuite un habitué entre deux arrivées, dans l'ordre de la file.
    const expected = ['H5', 'H6', 'H7', 'N1', 'H8', 'N2', 'H9', 'N3', 'H10', 'N4', 'H11', 'N5', 'H12', 'N6', 'H13', 'H14', 'H15', 'H16'];
    assert.deepEqual(view().slice(0, expected.length), expected);
    for (const p of regulars.slice(4, 7)) assert.ok(s._lineBase(p.id) < s._lineBase(block[0].id), p.name);
    // La prévision est l'ordre chanté, et personne ne passe devant une arrivée
    // sans l'avoir attendue : chaque habitué intercalé avait quitté la scène
    // avant sa demande.
    const before = passages.length;
    for (let k = 0; k < expected.length; k++) {
      const announced = view();
      step();
      assert.equal(passages.at(-1), announced[0], `passage ${k + 1}`);
    }
    assert.deepEqual(passages.slice(before), expected);
    for (const p of regulars.slice(7, 12)) assert.ok(s.stageEnds.get(regulars.indexOf(p) + 1) < block[5].readySince, p.name);
  } finally { e.done(); }
});

test('table arrivée d’un coup, alternance coupée : seule l’avance est rendue, pas à quelqu’un qui a chanté depuis la demande', () => run({ lineTableTurn: false }, ({ s, who, table, add, steps, passages, view }) => {
  const regulars = ['Q1', 'Q2', 'Q3', 'Q4'].map(name => who(name));
  regulars.forEach(p => add(p, 2));
  steps(4); // Q4 est sur scène quand la table arrive
  const block = table('Arrivée', ['N1', 'N2', 'N3', 'N4', 'N5']);
  block.forEach(p => add(p));
  // Q1, Q2 et Q3 avaient quitté la scène avant la demande : chacun passe
  // entre deux arrivées. Q4 chantait encore : il ne passe pas devant N5, qui
  // a demandé avant la fin de sa chanson.
  const expected = ['N1', 'Q1', 'N2', 'Q2', 'N3', 'Q3', 'N4', 'N5', 'Q4'];
  assert.deepEqual(view(), expected);
  steps(9);
  assert.deepEqual(passages.slice(4), expected);
  assert.ok(s.stageEnds.get(4) > block[4].readySince, 'Q4 a fini après la demande de N5');
}));

test('deux tables arrivées l’une après l’autre : leurs premières chansons alternent', () => run({}, ({ table, add, tick, steps, passages, view }) => {
  const first = table('Une', ['A1', 'A2', 'A3']);
  first.forEach(p => add(p, 2));
  tick(60);
  const second = table('Deux', ['B1', 'B2', 'B3']);
  second.forEach(p => add(p, 2));
  const expected = ['A1', 'B1', 'A2', 'B2', 'A3', 'B3', 'A1', 'B1', 'A2', 'B2', 'A3', 'B3'];
  assert.deepEqual(view(), expected);
  steps(12);
  assert.deepEqual(passages, expected);
}));

// Soirée du 18 décembre : un chanteur passait après un autre qui avait chanté
// plus récemment que lui. Une alternance des tables le referait (la tablée
// vient de chanter, « U » passerait devant « T2 ») : la file ne le fait pas.
test('aucune règle de table ne fait passer devant quelqu’un qui attend depuis plus longtemps', () => run({}, ({ s, who, table, add, steps, passages }) => {
  const [t1, t2] = table('Tablée', ['T1', 'T2']);
  add(t1, 3); add(t2, 3);
  steps(2);
  const u = who('U');
  add(u, 3);
  steps(7);
  assert.deepEqual(passages, ['T1', 'T2', 'U', 'T1', 'T2', 'U', 'T1', 'T2', 'U']);
  // Tous attendent depuis qu'ils ont quitté la scène : aucune avance à rendre.
  for (const p of [t1, t2, u]) assert.equal(s._lineGift(p.id), 0, p.name);
}));

// Des nouveaux rejoignent une table où un habitué attend. Leur avance les
// range avant lui ; un chanteur d'une autre table, monté sur scène après
// l'habitué, ne passe pas entre eux : il doublerait l'habitué, qui n'a aucune
// avance à rendre. La table enchaîne, puis chacun reprend l'ordre des places.
// Alternance des tables coupée : en service, « O » passe (essai plus bas).
test('table arrivée d’un coup, alternance coupée : pas d’intercalage devant un habitué de la table qui attend depuis la scène', () => run({ lineTableTurn: false }, ({ s, who, table, add, steps, passages, view }) => {
  const [habitue, voisin, n1, n2] = table('Tablée', ['P', 'M', 'N1', 'N2']);
  const others = ['O', 'F1', 'F2', 'F3'].map(name => who(name));
  add(habitue, 2);
  others.forEach(p => add(p, 2));
  add(voisin, 2);
  steps(6); // P, O, F1, F2, F3 puis M, de la tablée, encore sur scène
  assert.deepEqual(passages, ['P', 'O', 'F1', 'F2', 'F3', 'M']);
  add(n1); add(n2);
  assert.ok(s._lineBase(n1.id) < s._lineBase(habitue.id) && s._lineBase(habitue.id) < s._lineBase(others[0].id));
  assert.equal(s._lineGift(habitue.id), 0);
  // O et F1 ont leur place dans l'avance des deux nouveaux, pas dans celle de P.
  assert.ok(s._lineBase(others[1].id) < s._lineBase(n1.id) + s._lineGift(n1.id));
  const expected = ['N1', 'N2', 'P', 'O', 'F1', 'F2', 'F3', 'M'];
  assert.deepEqual(view(), expected);
  steps(8);
  assert.deepEqual(passages.slice(6), expected);
}));

// Alternance des tables (`lineTableTurn`, en service d'origine ; demande du
// gérant du 20 décembre 2026 : « il faut mettre par défaut aussi l'alternance
// des tables »). Sans elle, deux personnes d'une même table rangées l'une
// derrière l'autre se suivent à chaque tour de file (18 décembre : les mêmes
// paires, tour après tour). Avec elle, la personne d'une autre table rangée
// juste après passe entre les deux, une fois ; les tours suivants gardent cet
// ordre. La prévision annonce déjà l'ordre chanté.
test('alternance des tables : deux personnes d’une même table qui se suivent sont séparées par la suivante', () => {
  const sung = options => run(options, ({ who, table, add, step, steps, passages, view }) => {
    const [a, b] = table('Tablée', ['A', 'B']);
    const others = ['X', 'Y', 'Z'].map(name => who(name));
    add(a, 4);
    others.forEach(p => add(p, 4));
    steps(4);
    add(b, 4); // arrive pendant le titre de Z : sa première chanson passe, puis A
    for (let k = 0; k < 12; k++) {
      const announced = view();
      step();
      assert.equal(passages.at(-1), announced[0], `passage ${k + 5} : ${announced.join(' ')}`);
      assert.deepEqual(view(), announced.slice(1), `après le passage ${k + 5}`);
    }
    return passages.join(' ');
  });
  assert.equal(sung({}), 'A X Y Z B X A Y Z B X A Y Z B X');
  assert.equal(sung({ lineTableTurn: false }), 'A X Y Z B A X Y Z B A X Y Z B A');
});

// Une chanson d'écart au plus (LINE_TABLE_TURN_SONGS) : « O », monté sur scène
// juste après l'habitué « P », passe devant lui et devant les deux nouveaux
// de sa table ; « F1 », monté deux chansons après, ne passe pas, et la table
// enchaîne. Le même scénario, alternance coupée : essai précédent.
test('alternance des tables : une chanson d’écart au plus', () => run({}, ({ s, who, table, add, steps, passages, view }) => {
  const [habitue, voisin, n1, n2] = table('Tablée', ['P', 'M', 'N1', 'N2']);
  const others = ['O', 'F1', 'F2', 'F3'].map(name => who(name));
  add(habitue, 2);
  others.forEach(p => add(p, 2));
  add(voisin, 2);
  steps(6); // P, O, F1, F2, F3 puis M, de la tablée, encore sur scène
  add(n1); add(n2);
  assert.deepEqual([habitue, others[0], others[1]].map(p => s._linePlaceTurn(p)), [1, 2, 3]);
  const expected = ['O', 'N1', 'N2', 'P', 'F1', 'F2', 'F3', 'M'];
  assert.deepEqual(view(), expected);
  steps(8);
  assert.deepEqual(passages.slice(6), expected);
}));

// Une arrivée laisse passer celui qui chantait pendant sa demande : « Q4 »
// était sur scène quand « N5 » a demandé son titre, une chanson d'écart.
test('alternance des tables : devant une arrivée, celui qui était sur scène pendant sa demande', () => run({}, ({ who, table, add, steps, passages, view }) => {
  const regulars = ['Q1', 'Q2', 'Q3', 'Q4'].map(name => who(name));
  regulars.forEach(p => add(p, 2));
  steps(4); // Q4 est sur scène quand la table arrive
  const block = table('Arrivée', ['N1', 'N2', 'N3', 'N4', 'N5']);
  block.forEach(p => add(p));
  const expected = ['N1', 'Q1', 'N2', 'Q2', 'N3', 'Q3', 'N4', 'Q4', 'N5'];
  assert.deepEqual(view(), expected);
  steps(9);
  assert.deepEqual(passages.slice(4), expected);
}));

// Une première chanson d'une autre table passe aussi : « N » demande son
// titre 45 minutes après que « P » a quitté la scène, sa place suit celle de
// « P » de moins d'une chanson ; la table de « P » vient de chanter (« M »).
test('alternance des tables : une première chanson d’une autre table, rangée à moins d’une chanson', () => {
  const sung = options => run(options, ({ s, who, table, add, step, steps, passages, view }) => {
    const [p, m] = table('Tablée', ['P', 'M']);
    const others = Array.from({ length: 13 }, (_, k) => who(`O${k + 1}`));
    add(p, 2);
    others.forEach(o => add(o, 2));
    steps(13); // P, puis O1 à O12 ; O13 n'a pas encore chanté
    add(m);    // place : avant celle de P
    step();    // O13 sur scène
    const n = who('N');
    add(n);
    const clock = s._lineClock();
    assert.ok(s._lineBase(m.id, clock) < s._lineBase(p.id, clock), 'M avant P');
    assert.ok(s._lineBase(p.id, clock) < s._lineBase(n.id, clock) && s._lineBase(n.id, clock) < s._lineBase(others[0].id, clock), 'N entre P et O1');
    const announced = view().slice(0, 4);
    steps(4);
    assert.deepEqual(passages.slice(14), announced);
    return announced.join(' ');
  });
  assert.equal(sung({}), 'M N P O1');
  assert.equal(sung({ lineTableTurn: false }), 'M P N O1');
});

// Seulement quand cela sépare vraiment deux passages d'une même table. Sans
// avance (les places sont les demandes) : dans « A B X C Y Z », faire passer
// X entre A et B mettrait B et C à la suite, et B aurait été doublé pour rien ;
// dans « A B X Y C Z », X sépare A et B sans rapprocher personne.
test('alternance des tables : rien ne bouge quand deux passages d’une même table se suivraient ailleurs', () => {
  const sung = (names, options) => run({ lineHeadStartMin: 0, ...options }, ({ s, add, steps, passages, view }) => {
    s.setHeadcount('Tablée', 3);
    const people = names.map(name => 'ABC'.includes(name) ? s.join({ tableId: 'Tablée', name }) :
      s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    people.forEach(p => add(p, 3));
    const announced = view();
    steps(18);
    assert.deepEqual(passages, announced);
    return passages.slice(0, 6).join(' ') + (passages.slice(6, 12).join(' ') === passages.slice(0, 6).join(' ') ? '' : ' puis un autre ordre');
  });
  assert.equal(sung(['A', 'B', 'X', 'C', 'Y', 'Z'], {}), 'A B X C Y Z');
  assert.equal(sung(['A', 'B', 'X', 'Y', 'C', 'Z'], {}), 'A X B Y C Z');
  assert.equal(sung(['A', 'B', 'X', 'Y', 'C', 'Z'], { lineTableTurn: false }), 'A B X Y C Z');
});

// Premiers passages d'abord (`lineFirstFirst`, coupé d'origine ; demande du
// gérant du 20 décembre 2026 : pouvoir « remettre le système d'avant » si
// l'avance de 45 minutes ne convient pas). Une première chanson de la soirée
// passe avant ceux qui ont déjà chanté, quelle que soit leur attente ; son
// deuxième titre reprend la file.
test('premiers passages d’abord : une arrivée passe avant ceux qui ont déjà chanté', () => {
  const e = fullHouse({ lineFirstFirst: true });
  try {
    const { who, add, view, steps, passages } = e;
    add(who('Arrivée'), 2);
    const order = view();
    // File d'origine : H5, H6 et H7, qui attendent depuis plus de 45 minutes,
    // passaient avant elle (essai « une arrivée passe comme après 45 minutes »).
    assert.deepEqual(order.slice(0, 4), ['Arrivée', 'H5', 'H6', 'H7'], order.join(' '));
    assert.ok(order.indexOf('Arrivée', 1) > 16, 'son deuxième titre après un tour de file');
    steps(4);
    assert.deepEqual(passages.slice(20), order.slice(0, 4));
  } finally { e.done(); }
});

// Table arrivée d'un coup, premiers passages d'abord : ceux qui attendaient
// déjà chantent une fois chacun entre ses premières chansons (« Intercaler
// une table qui arrive en nombre » des modes par tours).
test('premiers passages d’abord : une table arrivée d’un coup alterne avec ceux qui attendaient', () => {
  for (const lineTableTurn of [true, false]) {
    const e = fullHouse({ lineFirstFirst: true, lineTableTurn });
    try {
      const { table, add, step, view, passages } = e;
      const block = table('Grande', ['N1', 'N2', 'N3']);
      block.forEach(p => add(p));
      const expected = ['N1', 'H5', 'N2', 'H6', 'N3', 'H7', 'H8', 'H9'];
      assert.deepEqual(view().slice(0, expected.length), expected);
      const before = passages.length;
      for (let k = 0; k < expected.length; k++) {
        const announced = view();
        step();
        assert.equal(passages.at(-1), announced[0], `passage ${k + 1}`);
      }
      assert.deepEqual(passages.slice(before), expected);
    } finally { e.done(); }
  }
});

// « 1re fois » (server.js#firstPassage) : personne du passage n'a chanté un
// de ses titres. Le duo d'un nouveau avec quelqu'un qui a déjà chanté n'est
// donc pas un premier passage : il garde la place de son auteur, et une
// première chanson demandée après lui passe avant.
test('premiers passages d’abord : un duo avec quelqu’un qui a déjà chanté garde sa place', () => {
  const sung = options => run(options, ({ s, who, add, song, tick, steps, passages, view }) => {
    const people = ['A', 'B', 'C', 'D', 'E', 'F'].map(name => who(name));
    people.forEach(p => add(p, 3));
    steps(8); // un tour, puis A et B : C, D, E et F sont reposés
    const newcomer = who('Nouveau');
    tick();
    const duo = s.inviteDuet(newcomer, people[3].id, song());
    s.answerDuet(people[3], true, duo.entryId);
    add(who('Seule'));
    const announced = view().slice(0, 4);
    steps(4);
    assert.deepEqual(passages.slice(8), announced);
    return announced.join(', ');
  });
  assert.equal(sung({ lineFirstFirst: true }), 'Seule, Nouveau & D, C, E');
  assert.equal(sung({}), 'Nouveau & D, Seule, C, E');
});

test('table arrivée d’un coup : un duo qui partage la table qui vient de chanter n’est pas une autre table', () => run({}, ({ s, who, table, add, song, steps, passages, tick }) => {
  const [t1, t2, t3, t4] = table('Tablée', ['T1', 'T2', 'T3', 'T4']);
  const u = who('U');
  add(t1); add(t2); add(t3);
  // Duo de deux tables : U (autre table) avec T4 (la tablée).
  tick();
  const duo = s.inviteDuet(u, t4.id, song());
  s.answerDuet(t4, true, duo.entryId);
  steps(4);
  assert.deepEqual(passages, ['T1', 'T2', 'T3', 'U & T4']);
}));

test('avance d’une demande : entière pour une première chanson, le reste après une pause, rien pour qui attend depuis la scène', () => {
  const e = fullHouse();
  try {
    const { s, who, add, steps, regulars } = e;
    const minute = 60000;
    const newcomer = who('Arrivée');
    add(newcomer);
    assert.equal(s._lineGift(newcomer.id), 45 * minute);
    assert.equal(s._lineGift(regulars[5].id), 0, 'H6 attend depuis la fin de son titre');
    // H1 retire ses titres, puis revient une heure plus tard : sa place est
    // sa demande moins 45 minutes, soit un quart d'heure environ après la fin
    // de son dernier titre ; seule cette part est une avance.
    const back = regulars[0];
    for (const entry of s.songsOf(back).slice()) s.removeSong(back, entry.entryId);
    steps(16);
    add(back);
    const gift = back.readySince - 45 * minute - s.stageEnds.get(17);
    assert.ok(gift > 0 && gift < 45 * minute, String(gift / minute));
    assert.equal(s._lineGift(back.id), gift);
    // Avance réglée à zéro : rien à rendre, une table arrivée d'un coup chante
    // dans l'ordre de ses demandes.
    s.opts.lineHeadStartMin = 0;
    assert.equal(s._lineGift(newcomer.id), 0);
    assert.equal(s._lineGift('inconnu'), 0);
  } finally { e.done(); }
});

test('espacement : sans autre passage possible, la même personne enchaîne', () => run({}, ({ who, add, steps, passages }) => {
  const [a, b] = ['A', 'B'].map(name => who(name));
  add(a, 3); add(b, 1);
  steps(4);
  assert.deepEqual(passages, ['A', 'B', 'A', 'A']);
}));

// Relevé par test/duo-improvise-credit.test.js : à trois chanteurs, personne
// n'a ses trois chansons de repos ; la place seule faisait alors remonter
// celui qui venait de quitter la scène (invité d'un duo, bonus).
test('petite file : celui qui vient de quitter la scène ne remonte pas devant quelqu’un qui l’a quittée avant lui', () => run({}, ({ s, who, add, song, steps, passages, tick }) => {
  const [first, owner, guest] = ['X', 'Auteur', 'Invité'].map(name => who(name));
  add(first, 2);
  tick();
  const duo = s.inviteDuet(owner, guest.id, song());
  s.answerDuet(guest, true, duo.entryId);
  add(owner); add(guest);
  steps(5);
  // Après le duo, le titre de l'invité a la place la plus ancienne, mais X a
  // quitté la scène avant lui : X d'abord, l'invité juste après.
  assert.deepEqual(passages, ['X', 'Auteur & Invité', 'X', 'Invité', 'Auteur']);
}));

test('petite file : un bonus ne fait pas chanter deux fois de suite', () => run({}, ({ s, who, add, steps, passages }) => {
  const people = ['Bonus', 'A', 'C'].map(name => who(name));
  people.forEach(p => add(p, 3));
  s.setPersonBonus(people[0].id, 3);
  steps(9);
  assert.deepEqual(passages, ['Bonus', 'A', 'C', 'Bonus', 'A', 'C', 'Bonus', 'A', 'C']);
}));

test('bonus et malus du bar : dix minutes d’avance ou de retard par niveau, bornés à ±3', () => run({}, ({ s, who, add, tick, view }) => {
  assert.equal(LINE_BONUS_MIN, 10);
  const [early, late] = ['Tôt', 'Tard'].map(name => who(name));
  add(early);
  tick(20 * 60);
  add(late);
  assert.deepEqual(view(), ['Tôt', 'Tard']);
  s.setPersonBonus(late.id, 1);
  assert.deepEqual(view(), ['Tôt', 'Tard'], '10 min d’avance pour 20 min d’écart');
  s.setPersonBonus(late.id, 3);
  assert.deepEqual(view(), ['Tard', 'Tôt'], '30 min d’avance');
  s.setPersonBonus(late.id, 0);
  s.setTableBonus(late.tableId, 2);
  assert.equal(s._lineShiftMs(late.id), 20 * 60000);
  assert.deepEqual(view(), ['Tôt', 'Tard'], 'à place égale, la demande la plus ancienne');
  s.setPersonBonus(late.id, 3);
  assert.equal(s._lineShiftMs(late.id), 30 * 60000, 'personne et table s’ajoutent, bornées à +3');
  s.setPersonBonus(early.id, 2);
  s.setTableBonus(early.tableId, -3);
  assert.equal(s._lineShiftMs(early.id), -10 * 60000);
  s.setPersonBonus(early.id, -3);
  assert.equal(s._lineShiftMs(early.id), -30 * 60000, 'bornées à −3');
  assert.equal(s._lineShiftMs('inconnu'), 0);
}));

test('malus : passe après les demandes faites jusqu’à dix minutes plus tard par niveau', () => run({}, ({ s, who, add, tick, view }) => {
  const [slow, five, fifteen] = ['Malus', 'Cinq', 'Quinze'].map(name => who(name));
  add(slow);
  s.setPersonBonus(slow.id, -1);
  tick(5 * 60); add(five);
  tick(10 * 60); add(fifteen);
  assert.deepEqual(view(), ['Cinq', 'Malus', 'Quinze']);
}));

test('bonus : l’espacement empêche d’enchaîner, et la prévision annonce déjà la suite', () => run({}, ({ s, who, add, step, steps, passages, view }) => {
  const people = ['Bonus', 'B', 'C', 'D', 'E'].map(name => who(name));
  people.forEach(p => add(p, 3));
  s.setPersonBonus(people[0].id, 3);
  // Trente minutes d'avance : moins que les 45 minutes d'une première chanson
  // (B, C, D et E passent d'abord), assez pour passer devant leurs titres
  // suivants, mais jamais avant trois chansons.
  const announced = view();
  assert.deepEqual(announced, ['Bonus', 'B', 'C', 'D', 'E', 'Bonus', 'B', 'C', 'D', 'Bonus', 'E', 'B', 'C', 'D', 'E'], announced.join(' '));
  steps(5);
  assert.deepEqual(view(), announced.slice(5), 'après cinq passages');
  // Son deuxième titre en cours : la suite annoncée ne change pas (une fin
  // pas encore relevée est estimée, pas renvoyée après toutes les autres).
  step();
  assert.deepEqual(view(), announced.slice(6), 'pendant son deuxième titre');
  steps(9);
  assert.deepEqual(passages, announced);
}));

test('le prochain annoncé ne bouge plus, et le bar garde la main', () => run({}, ({ s, who, add, tick, steps, passages, view }) => {
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(name => who(name));
  add(a); add(b); add(c);
  assert.deepEqual(s.reserveNext().ids, [a.id]);
  assert.equal(s.reservedNext.personId, a.id);
  // Bonus donné après l'annonce : le passage annoncé reste le prochain.
  s.setPersonBonus(c.id, 3);
  tick(60); add(d);
  s.setPersonBonus(d.id, 3);
  assert.equal(view()[0], 'A');
  // Le bar place D en tête des suivants.
  s.setPersonBonus(c.id, 0); s.setPersonBonus(d.id, 0);
  s.staffMove(d.id, 1);
  assert.deepEqual(view(), ['A', 'D', 'B', 'C']);
  steps(4);
  assert.deepEqual(passages, ['A', 'D', 'B', 'C']);
}));

test('prévision : l’ordre annoncé est l’ordre chanté, duos, tablées et bonus compris', () => run({}, ({ s, who, table, add, song, step, tick, view, passages }) => {
  const seated = table('Tablée', ['T1', 'T2', 'T3']);
  const solo = ['A', 'B', 'C', 'D'].map(name => who(name));
  seated.forEach(p => add(p, 3));
  solo.forEach(p => add(p, 3));
  tick();
  const duo = s.inviteDuet(solo[0], seated[1].id, song());
  s.answerDuet(seated[1], true, duo.entryId);
  s.setPersonBonus(solo[2].id, 2);
  s.setTableBonus('Tablée', -1);
  const total = view().length;
  assert.equal(total, 22);
  for (let k = 0; k < total; k++) {
    const announced = view();
    const sel = step();
    assert.equal(sel.names.join(' & '), announced[0], `passage ${k + 1} : ${announced.join(' ')}`);
    assert.deepEqual(view(), announced.slice(1), `après le passage ${k + 1}`);
  }
  assert.equal(passages.length, total);
  assert.equal(step(), null);
}));

test('fin de passage pas encore relevée : estimée, dans l’ordre des tours', () => run({}, ({ s, who, add, step, tick, view }) => {
  const [a, b, c] = ['A', 'B', 'C'].map(name => who(name));
  add(a); add(b); add(c, 2);
  step(); // A sur scène
  let sent = null;
  step(sel => { sent = sel; }); // B sur scène, A a fini
  // C part pour KaraFun pendant le titre de B ; B puis A redemandent.
  tick(45);
  const next = s.select();
  s.commit(next);
  assert.deepEqual(next.names, ['C']);
  add(b); add(a);
  const clock = s._lineClock();
  assert.equal(clock.turn, 1, 'dernière fin relevée : celle de A');
  assert.equal(s.stageEnds.has(2), false);
  assert.equal(s._lineEnd(1, clock), s.stageEnds.get(1));
  assert.equal(s._lineEnd(2, clock), clock.now + clock.step, 'passage en cours : pas avant maintenant');
  assert.equal(s._lineEnd(3, clock), clock.now + 2 * clock.step);
  // A (fin relevée), puis B (en cours), puis le deuxième titre de C (envoyé).
  assert.deepEqual(view(), ['A', 'B', 'C']);
  assert.ok(sent);
}));

test('relevé de fin perdu : réparti entre les fins relevées autour de lui, sans dépendre de l’heure', () => run({}, ({ s, who, add, steps, tick, view }) => {
  const people = ['A', 'B', 'C', 'D', 'E', 'F'].map(name => who(name));
  people.forEach(p => add(p, 2));
  steps(6);
  // Fins relevées : passages 1 à 5. Celles des passages 2 et 3 sont perdues.
  assert.deepEqual([...s.stageEnds.keys()], [1, 2, 3, 4, 5]);
  const before = view();
  assert.deepEqual(before, ['A', 'B', 'C', 'D', 'E', 'F']);
  const [end1, end4] = [s.stageEnds.get(1), s.stageEnds.get(4)];
  s.stageEnds.delete(2); s.stageEnds.delete(3);
  const clock = s._lineClock();
  assert.equal(clock.turn, 5);
  assert.equal(s._lineEnd(2, clock), end1 + (end4 - end1) / 3);
  assert.equal(s._lineEnd(3, clock), end1 + (end4 - end1) * 2 / 3);
  assert.deepEqual(view(), before, 'même ordre');
  // Le temps passe, d'autres passages finissent : l'estimation ne bouge pas.
  const estimate = s._lineEnd(2, clock);
  tick(900);
  steps(2);
  assert.equal(s._lineEnd(2, s._lineClock()), estimate);
  // Plus ancien que toutes les fins relevées : avant la première, à une
  // durée de passage par tour.
  s.stageEnds.delete(1);
  const later = s._lineClock();
  assert.equal(s._lineEnd(1, later), end4 - 3 * later.step);
  assert.equal(s._lineEnd(3, later), end4 - later.step);
}));

test('aucune fin relevée (soirée reprise d’une version sans ce relevé) : dans l’ordre des tours, après toute demande faite', () => run({}, ({ s, who, add, steps, tick, view }) => {
  const people = ['A', 'B', 'C', 'D'].map(name => who(name));
  people.forEach(p => add(p, 3));
  steps(4);
  s.stageEnds.clear();
  const late = who('Arrivée');
  add(late);
  const clock = s._lineClock();
  assert.deepEqual([clock.turn, clock.at, clock.ends.length], [0, clock.now, 0]);
  for (const turn of [1, 2, 3, 4, 5]) assert.equal(s._lineEnd(turn, clock), clock.now + turn * clock.step);
  const order = view();
  assert.deepEqual(order.slice(0, 5), ['Arrivée', 'A', 'B', 'C', 'D']);
  // Sans relevé, l'ordre annoncé ne dépend pas de l'heure : il reste celui
  // des passages, que le temps passe ou non entre deux envois.
  tick(1800);
  assert.deepEqual(view(), order);
  const sung = [];
  for (let k = 0; k < order.length; k++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); sung.push(sel.names[0]); }
  assert.deepEqual(sung, order);
}));

test('place : sans personne, sans demande ou sans titre chanté', () => {
  const s = new Scheduler();
  assert.equal(s._linePlaceTurn(null), 0);
  assert.equal(s._lineBase('inconnu'), -45 * 60000);
  const p = s.join({ tableId: 'T', name: 'Seul', headcount: 1 });
  assert.equal(s._linePlaceTurn(p), 0);
  // Soirée reprise d'une version sans le repère : dernier passage sur scène
  // si elle a chanté un de ses titres ; un duo où elle n'était qu'invitée non.
  delete p.placeTurn;
  p.lastAppearanceTurn = 3; p.sung = 0;
  s.appearanceSerial = 5;
  assert.equal(s._linePlaceTurn(p), 0);
  p.sung = 1;
  assert.equal(s._linePlaceTurn(p), 3);
  p.placeTurn = 9;
  assert.equal(s._linePlaceTurn(p), 5, 'jamais après le dernier passage envoyé');
  p.placeTurn = -1;
  assert.equal(s._linePlaceTurn(p), 3);
});

test('envoi annulé : chacun retrouve sa place d’avant', () => run({}, ({ s, who, add, step, tick }) => {
  const [a, b] = ['A', 'B'].map(name => who(name));
  add(a, 2); add(b, 2);
  step(); step();
  assert.equal(s._linePlaceTurn(a), 1);
  tick(45);
  const sel = s.select();
  s.commit(sel);
  assert.deepEqual(sel.names, ['A']);
  assert.equal(s._linePlaceTurn(a), 3);
  s.rollbackUnplayed(sel, { requeue: true });
  assert.equal(s._linePlaceTurn(a), 1);
  assert.equal(a.placeTurn, 1);
}));

test('un passage choisi par la file ne crée pas de dette de tour', () => run({}, ({ s, who, add, steps }) => {
  const people = ['A', 'B', 'C'].map(name => who(name));
  people.forEach(p => add(p, 3));
  for (let k = 0; k < 7; k++) {
    const sel = s.select();
    assert.equal('borrowable' in sel, false);
    assert.equal(sel.borrowedIds?.length || 0, 0);
    steps(1);
  }
  assert.equal(s.roundOwed.size, 0);
}));

test('céder sa place : les deux places s’échangent, sans doubler personne', () => run({}, ({ s, who, table, add, tick, view }) => {
  const [giver, friend] = table('Tablée', ['Donneur', 'Ami']);
  const [x, y] = ['X', 'Y'].map(name => who(name));
  add(giver); tick(300); add(x); tick(300); add(friend); tick(300); add(y);
  assert.deepEqual(view(), ['Donneur', 'X', 'Ami', 'Y']);
  assert.throws(() => s.giveSpot(friend, giver.id), /déjà devant toi/);
  s.giveSpot(giver, friend.id);
  assert.deepEqual(view(), ['Ami', 'X', 'Donneur', 'Y'], 'échange des deux places, les autres ne bougent pas');
  // Reprendre un titre ne rend pas la place cédée.
  s.removeSong(giver, s.songsOf(giver)[0].entryId);
  add(giver);
  assert.ok(view().indexOf('Donneur') > view().indexOf('X'));
}));

test('céder sa place à quelqu’un sans titre : il la reçoit avec son premier titre, le donneur prend la dernière place', () => run({}, ({ s, who, table, add, tick, steps, view, passages }) => {
  const [giver, friend] = table('Tablée', ['Donneur', 'Ami']);
  const [x, y, z, w] = ['X', 'Y', 'Z', 'W'].map(name => who(name));
  add(x, 2); add(giver, 2); add(y, 2); add(z, 2); add(w, 2);
  steps(1);
  tick(60);
  assert.deepEqual(view(), ['Donneur', 'Y', 'Z', 'W', 'X', 'Donneur', 'Y', 'Z', 'W']);
  const place = s._lineBase(giver.id);
  s.giveSpot(giver, friend.id);
  assert.deepEqual(friend.givenWait, { readySerial: 0, readySince: place + 45 * 60000, placeTurn: 0 });
  // Le donneur prend la dernière place, comme s'il venait de chanter : celle
  // de X, sur scène, qui avait demandé avant lui.
  assert.equal(giver.placeTurn, s.appearanceSerial);
  const clock = s._lineClock();
  assert.equal(s._lineBase(giver.id, clock), s._lineEnd(s.appearanceSerial, clock));
  assert.deepEqual(view(), ['Y', 'Z', 'W', 'X', 'Donneur', 'Y', 'Z', 'W', 'Donneur']);
  add(friend);
  assert.equal(friend.givenWait, undefined);
  assert.equal(s._lineBase(friend.id), place, 'la place cédée, telle quelle');
  assert.deepEqual(view(), ['Ami', 'Y', 'Z', 'W', 'X', 'Donneur', 'Y', 'Z', 'W', 'Donneur']);
  steps(5);
  assert.deepEqual(passages, ['X', 'Ami', 'Y', 'Z', 'W', 'X']);
}));

// Relecture du 19 décembre 2026 : sans titre en attente, on « cédait » la
// place d'une demande faite maintenant. Elle ne coûtait rien au donneur (passé
// l'avance, il retrouvait la même), celui qui la recevait sans titre la
// gardait sans limite, et un voisin qui attendait depuis plus longtemps que
// l'avance recevait à la place de la sienne une moins bonne (112 minutes
// d'attente ramenées à 45, sans erreur).
test('céder sa place sans titre en attente : refusé, personne ne perd ni ne gagne de place', () => run({}, ({ s, who, table, add, steps, view }) => {
  const [giver, friend, third] = table('Tablée', ['Donneur', 'Ami', 'Tiers']);
  const regulars = Array.from({ length: 20 }, (_, k) => who(`H${k + 1}`));
  add(giver);
  regulars.forEach(p => add(p, 3));
  steps(1); // le donneur chante : il n'a plus de titre
  add(friend);
  steps(18); // plus d'une heure après, l'ami attend toujours son premier titre
  assert.equal(s.songsOf(giver).length, 0);
  assert.ok(s.Q.includes(giver.id));
  const before = { place: s._lineBase(friend.id), view: view(), giver: [giver.readySince, giver.placeTurn] };
  assert.ok(Date.now() - before.place > 100 * 60000, 'l’ami passe comme après plus de 100 minutes d’attente');
  // Vers un voisin qui attend : sa place n'est pas remplacée.
  assert.throws(() => s.giveSpot(giver, friend.id), /pas de titre en attente/);
  assert.equal(s._lineBase(friend.id), before.place);
  assert.deepEqual(view(), before.view);
  // Vers un voisin sans titre : aucune place mise de côté pour plus tard.
  assert.throws(() => s.giveSpot(giver, third.id), /pas de titre en attente/);
  assert.equal(third.givenWait, undefined);
  assert.deepEqual([giver.readySince, giver.placeTurn], before.giver);
  assert.equal(s.Q.includes(third.id), false);
}));

// Même relecture : « déjà devant toi » ne se lisait qu'entre deux titres en
// attente. Quelqu'un sans titre recevait une place moins bonne que celle
// qu'il avait déjà, et le donneur reculait pour rien.
test('céder sa place : refusé quand l’autre passerait déjà devant sans elle', () => {
  // Jamais monté sur scène, sans titre : sa première chanson passerait comme
  // après 45 minutes, devant le donneur qui a chanté il y a deux passages.
  run({}, ({ s, who, table, add, steps, view }) => {
    const [giver, friend] = table('Tablée', ['Donneur', 'Ami']);
    add(giver, 2);
    Array.from({ length: 6 }, (_, k) => who(`H${k + 1}`)).forEach(p => add(p, 3));
    steps(3);
    const before = { place: s._lineBase(giver.id), view: view() };
    assert.ok(s._lineOwnPlace(friend) < before.place);
    assert.throws(() => s.giveSpot(giver, friend.id), /Ami est déjà devant toi/);
    assert.equal(friend.givenWait, undefined);
    assert.equal(s._lineBase(giver.id), before.place, 'le donneur n’a pas reculé');
    assert.deepEqual(view(), before.view);
    add(friend);
    assert.ok(view().indexOf('Ami') < view().indexOf('Donneur'), 'l’ami passe bien devant, sans rien recevoir');
  });
  // Une place déjà reçue, qui attend son premier titre, n'est pas remplacée
  // par une moins bonne.
  run({}, ({ s, table, add, tick }) => {
    const [first, friend, later] = table('Tablée', ['Premier', 'Ami', 'Suivant']);
    add(first); tick(300); add(later); tick(60);
    const place = s._lineBase(first.id);
    s.giveSpot(first, friend.id);
    assert.equal(s._lineOwnPlace(friend), place, 'la place reçue compte déjà pour lui');
    const kept = { ...friend.givenWait };
    assert.throws(() => s.giveSpot(later, friend.id), /Ami est déjà devant toi/);
    assert.deepEqual(friend.givenWait, kept);
    // Une place reçue d'une version sans repère (`placeTurn`) : son propre repère.
    delete friend.givenWait.placeTurn;
    assert.equal(s._lineOwnPlace(friend), place);
  });
});

test('place cédée par un invité de duo : acceptée dans la file d’attente, refusée en « Chacun son tour »', () => {
  const scene = options => {
    const e = evening(options);
    const { s, who, table, add, song, steps, tick } = e;
    const [guest, friend] = table('Tablée', ['Invité', 'Ami']);
    const owner = who('Auteur');
    tick();
    const duo = s.inviteDuet(owner, guest.id, song());
    s.answerDuet(guest, true, duo.entryId);
    // Une table attend encore : le cycle des premiers passages reste ouvert.
    add(who('X'));
    add(guest);
    steps(1);
    return { ...e, guest, friend };
  };
  const line = scene({});
  try {
    line.s.giveSpot(line.guest, line.friend.id);
    assert.equal(line.friend.givenWait.placeTurn, 0);
  } finally { line.done(); }
  const turns = scene({ waitLine: false });
  try {
    assert.throws(() => turns.s.giveSpot(turns.guest, turns.friend.id), /ne se cède pas/);
  } finally { turns.done(); }
});

test('sauvegarde : mode, avance et repères de place repris tels quels', () => run({ lineHeadStartMin: 5 }, ({ s, who, table, add, steps, view }) => {
  const [giver, friend] = table('Tablée', ['Donneur', 'Ami']);
  const people = ['A', 'B', 'C'].map(name => who(name));
  people.forEach(p => add(p, 3));
  add(giver, 2);
  // Le donneur a chanté au tour 4 ; son second titre attend depuis plus
  // longtemps que l'avance (5 min) : sa place vaut mieux qu'une demande de l'ami.
  steps(7);
  s.giveSpot(giver, friend.id);
  assert.equal(friend.givenWait.placeTurn, 4);
  const data = saved(s);
  assert.equal(data.scheduler.opts.waitLine, true);
  assert.equal(data.scheduler.opts.lineHeadStartMin, 5);
  const back = restored(data);
  assert.equal(back.opts.waitLine, true);
  assert.equal(back.opts.lineHeadStartMin, 5);
  assert.equal(back.opts.lineTableTurn, true);
  assert.equal(back.opts.lineFirstFirst, false);
  for (const p of s.people.values()) assert.equal(back.people.get(p.id).placeTurn, p.placeTurn, p.name);
  assert.deepEqual(back.people.get(friend.id).givenWait, friend.givenWait);
  assert.deepEqual(back.readyView().map(item => item.name), view());
  // Les choix du bar sont repris aussi : modes par tours, alternance des
  // tables coupée, premiers passages d'abord.
  s.opts.waitLine = false;
  s.opts.lineTableTurn = false;
  s.opts.lineFirstFirst = true;
  const chosen = restored(saved(s)).opts;
  assert.deepEqual([chosen.waitLine, chosen.lineTableTurn, chosen.lineFirstFirst], [false, false, true]);
}));

test('sauvegarde d’une version sans ces réglages : la file d’attente s’active seule, places lues du dernier passage', () => run({}, ({ s, who, add, steps, view }) => {
  const people = ['A', 'B', 'C', 'D'].map(name => who(name));
  people.forEach(p => add(p, 3));
  steps(6);
  const expected = view();
  const data = saved(s);
  delete data.scheduler.opts.waitLine;
  delete data.scheduler.opts.lineHeadStartMin;
  delete data.scheduler.opts.lineTableTurn;
  delete data.scheduler.opts.lineFirstFirst;
  for (const row of data.scheduler.people) delete row.placeTurn;
  const back = restored(data);
  assert.equal(back.opts.waitLine, true);
  assert.equal(back.opts.lineHeadStartMin, 45);
  assert.equal(back.opts.lineTableTurn, true);
  assert.equal(back.opts.lineFirstFirst, false);
  for (const p of s.people.values()) assert.equal(back._linePlaceTurn(back.people.get(p.id)), s._linePlaceTurn(p), p.name);
  assert.deepEqual(back.readyView().map(item => item.name), expected);
}));

test('sauvegarde abîmée : réglages d’origine, repères écartés ou ramenés au dernier passage', () => run({}, ({ s, who, table, add, tick, steps }) => {
  const [giver, friend] = table('Tablée', ['Donneur', 'Ami']);
  const people = ['A', 'B', 'C'].map(name => who(name));
  people.forEach(p => add(p, 2));
  add(giver);
  tick(60);
  s.giveSpot(giver, friend.id);
  steps(4);
  const damage = change => { const data = saved(s); change(data.scheduler); return restored(data); };
  const row = (sched, p) => sched.people.find(r => r.id === p.id);
  let back = damage(sched => { sched.opts.waitLine = 'oui'; sched.opts.lineHeadStartMin = 500; sched.opts.lineTableTurn = 0; sched.opts.lineFirstFirst = 'oui'; });
  assert.equal(back.opts.waitLine, true);
  assert.equal(back.opts.lineHeadStartMin, 45);
  assert.equal(back.opts.lineTableTurn, true);
  assert.equal(back.opts.lineFirstFirst, false);
  back = damage(sched => { row(sched, people[0]).placeTurn = 'premier'; row(sched, people[1]).placeTurn = -2; row(sched, friend).givenWait.placeTurn = 1.5; });
  assert.equal('placeTurn' in back.people.get(people[0].id), false);
  assert.equal('placeTurn' in back.people.get(people[1].id), false);
  assert.equal(back._linePlaceTurn(back.people.get(people[0].id)), 1, 'lu du dernier passage');
  assert.equal('placeTurn' in back.people.get(friend.id).givenWait, false);
  back = damage(sched => { row(sched, people[0]).placeTurn = 999; row(sched, friend).givenWait.placeTurn = 999; });
  assert.equal(back.people.get(people[0].id).placeTurn, s.appearanceSerial);
  assert.equal(back.people.get(friend.id).givenWait.placeTurn, s.appearanceSerial);
}));

test('place reçue d’une version sans repère : le premier titre garde l’attente cédée', () => run({}, ({ s, who, add }) => {
  const friend = who('Ami');
  friend.givenWait = { readySerial: 0, readySince: Date.now() - 600000 };
  s.Q.push(friend.id);
  add(friend);
  assert.equal(friend.placeTurn, 0);
  assert.equal(friend.givenWait, undefined);
}));

test('changer de mode, d’avance ou de réglage de la file : la prévision gardée et les empreintes du calcul changent', () => run({}, ({ s, who, add }) => {
  ['A', 'B', 'C'].forEach(name => add(who(name), 2));
  const marks = () => [s._viewKey([], null, false), s.solverContextFingerprint(), s.manualContextFingerprint()];
  const before = marks();
  s.opts.lineHeadStartMin = 20;
  const shorter = marks();
  shorter.forEach((mark, k) => assert.notEqual(mark, before[k], `avance, repère ${k}`));
  s.opts.lineTableTurn = false;
  const plain = marks();
  plain.forEach((mark, k) => assert.notEqual(mark, shorter[k], `alternance des tables, repère ${k}`));
  s.opts.lineFirstFirst = true;
  const firsts = marks();
  firsts.forEach((mark, k) => assert.notEqual(mark, plain[k], `premiers passages d’abord, repère ${k}`));
  s.opts.waitLine = false;
  marks().forEach((mark, k) => assert.notEqual(mark, firsts[k], `mode, repère ${k}`));
}));

test('Timefold : pas demandé dans la file d’attente, demandé dans les modes par tours', () => run({}, ({ s, who, add }) => {
  ['A', 'B', 'C', 'D'].forEach(name => add(who(name), 2));
  const requests = [];
  s.solverBridge = { available: true, lastError: null, close() {}, solve(request) { requests.push(request); return new Promise(() => {}); } };
  assert.equal(s._maybeRequestSolver(), false);
  s.readyView(); s.select(); s.predict();
  assert.equal(s.solverStatus().line, true);
  assert.equal(s.solverStatus().pending, false);
  assert.equal(s._refineAllowed(), false);
  assert.equal(s.forceReplan(), false, '« Recalculer » abandonne les gestes du bar, sans calcul à attendre');
  assert.equal(requests.length, 0);
  s.opts.waitLine = false;
  assert.equal(s.solverStatus().line, false);
  assert.equal(requests.length, 1);
  assert.equal(s.solverStatus().pending, true);
}));

// Suite hors ligne du 19 décembre 2026 (test/bar-feedback-api.test.js) :
// « Priorité » donnée à la quatrième ligne, et les deux premières
// s'échangeaient. La règle des tables, rejouée derrière la ligne déplacée
// (sa table « venait de chanter »), faisait passer le chanteur de l'autre
// table devant la première ligne, que le bar n'avait pas touchée.
test('geste du bar : seule la ligne déplacée bouge, les autres gardent l’ordre affiché jusqu’au prochain changement', () => {
  const start = () => {
    const e = evening({});
    const seated = e.table('Tablée', ['T1', 'T2', 'T3', 'T4']);
    const solo = e.who('Solo');
    for (const p of [...seated, solo]) e.add(p);
    return { ...e, seated, solo };
  };
  // Ordre affiché avant tout geste : la tablée alterne avec l'autre table.
  let e = start();
  try {
    assert.deepEqual(e.view(), ['T1', 'Solo', 'T2', 'T3', 'T4']);
    e.s.staffMove(e.seated[2].id, 0);
    assert.equal(e.s.solverStatus().plan, 'manual');
    assert.deepEqual(e.view(), ['T3', 'T1', 'Solo', 'T2', 'T4'], 'les quatre autres lignes n’ont pas bougé');
    // L'ordre affiché est l'ordre chanté, le plan suivi d'un passage au suivant.
    e.steps(5);
    assert.deepEqual(e.passages, ['T3', 'T1', 'Solo', 'T2', 'T4']);
  } finally { e.done(); }
  // Prochain changement réel (un titre ajouté) : la file reprend ses places
  // derrière la ligne placée par le bar, qui garde la sienne.
  e = start();
  try {
    e.s.staffMove(e.seated[2].id, 0);
    e.add(e.who('Arrivée'));
    assert.equal(e.s.solverStatus().plan, 'local');
    assert.deepEqual(e.view(), ['T3', 'Solo', 'T1', 'Arrivée', 'T2', 'T4']);
  } finally { e.done(); }
  // Geste annulé : l'ordre d'avant revient, sans plan.
  e = start();
  try {
    const before = e.s.manualOverrideState({ deferrals: true });
    e.s.staffMove(e.seated[2].id, 0);
    const change = e.s.recordManualChange({ kind: 'priority', personId: e.seated[2].id, name: 'T3', from: 4, to: 1,
      before, native: 'a'.repeat(64) });
    e.s.undoLastManualChange(change.id, 'a'.repeat(64));
    assert.deepEqual(e.view(), ['T1', 'Solo', 'T2', 'T3', 'T4']);
    assert.equal(e.s.solverStatus().plan, 'local');
  } finally { e.done(); }
});

// L'ordre gardé ne fait pas remonter sur scène quelqu'un qui en sort : la
// ligne avancée par le bar rapproche ici le titre de A du duo où A est
// invité (deux chansons d'écart au lieu de trois), et F, plus reposé, passe
// avant ce duo, comme sans geste.
test('geste du bar : l’espacement tient toujours derrière la ligne déplacée', () => run({}, ({ s, who, add, song, tick, steps, view, passages }) => {
  const [a, b, c, d, e2, f] = ['A', 'B', 'C', 'D', 'E', 'F'].map(name => who(name));
  add(a); add(b); add(c);
  tick();
  const duo = s.inviteDuet(d, a.id, song());
  s.answerDuet(a, true, duo.entryId);
  add(e2); add(f);
  assert.deepEqual(view(), ['A', 'B', 'C', 'E', 'D & A', 'F']);
  s.staffMove(c.id, 0);
  assert.equal(s.solverStatus().plan, 'manual');
  assert.deepEqual(view(), ['C', 'A', 'B', 'E', 'F', 'D & A']);
  steps(6);
  assert.deepEqual(passages, ['C', 'A', 'B', 'E', 'F', 'D & A']);
}));

test('« Recalculer la file » : les gestes du bar sont abandonnés, la file reprend ses places', () => run({}, ({ s, who, add, view }) => {
  const [a, b, c] = ['A', 'B', 'C'].map(name => who(name));
  add(a); add(b); add(c);
  s.staffMove(c.id, 0);
  assert.deepEqual(view(), ['C', 'A', 'B']);
  s.forceReplan();
  assert.deepEqual(view(), ['A', 'B', 'C']);
}));
