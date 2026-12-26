'use strict';
// Début d'attente au passage sur scène (soirées des 23 et 24 octobre) : « Il
// faut toujours mesurer le délai à partir duquel quelqu'un demande une
// chanson » (le gérant). Une demande faite pendant qu'un passage est envoyé
// mais pas encore commencé prend le début d'attente d'avant ce passage.
// L'attente d'un chanteur commence à la fin de sa chanson : une demande faite
// pendant elle passe avant son titre suivant. Ces heures survivent à une
// reprise, à une horloge en retard et à un titre rendu.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');
const { TableAccess } = require('../table-access');
const { snapshotNight, restoreNight } = require('../night-state');

// Fin du passage `turn`, ou Infinity s'il n'est pas fini.
const stageEnd = (s, turn) => s.stageEnds.get(turn) ?? Infinity;
const settings = () => ({ auto: true, autoPlay: false, baseUrl: 'https://chant.example.test',
  pushDelaySec: 45, playDelaySec: 8 });
// Horloge du test, et une scène comme celle du bar : chaque passage est
// envoyé 45 s après le début du titre en cours et commence quand celui-ci
// finit, trois minutes plus tard (fin notée comme par le serveur :
// songEnded puis endStage). `onSent(sel)` : geste pendant l'envoi.
function evening(options = {}) {
  const realNow = Date.now;
  let clock = Date.UTC(2026, 9, 23, 21, 0, 0);
  Date.now = () => clock;
  const tick = (sec = 5) => { clock += sec * 1000; };
  let n = 1;
  const song = () => ({ songId: n, title: `Titre ${n++}`, artist: 'Essai' });
  // Sans avance, espacement ni alternance des tables : seule compte l'heure de la demande ou de la fin du passage.
  const s = new Scheduler({ lineHeadStartMin: 0, spacingSongs: 0, lineTableTurn: false, ...options });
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
  const add = (p, mode = 'append') => { tick(); s.chooseSong(p, song(), mode); };
  const view = () => s.readyView().map(item => item.name);
  // Fin du titre sur scène sans début du suivant (pause du bar).
  const endSong = () => {
    if (!onStage) return;
    s.songEnded(onStage.ids); s.endStage(onStage);
    onStage = null;
  };
  return { s, tick, song, add, step, endSong, passages, view, done: () => { Date.now = realNow; } };
}

// Cas du 24 octobre à 01:55 : Yves, arrivé avec deux titres, chante le
// premier (dernier passage) ; Tess, liste vide depuis le sien, redemande
// pendant cette chanson (`pendant`), ou après sa fin, pendant une pause du
// bar (`après`) ; O, qui attend depuis plus longtemps, passe d'abord.
function yvesEvening(moment, options = {}) {
  const e = evening(options);
  const { s, tick, add, step, endSong } = e;
  const [o, tess, yves] = ['O', 'Tess', 'Yves'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
  add(o); add(o); add(tess); add(yves); add(yves);
  for (let k = 0; k < 3; k++) step();
  assert.deepEqual(e.passages, ['O', 'Tess', 'Yves']);
  let endedAt;
  if (moment === 'pendant') { tick(60); add(tess); tick(60); endSong(); endedAt = Date.now(); }
  else { tick(120); endSong(); endedAt = Date.now(); tick(60); add(tess); }
  return { ...e, o, tess, yves, endedAt };
}

// Graine de la recherche faite pour cette correction : table T de trois
// personnes, Remi seul à la sienne. Au deuxième tour, Gaspard (T) chante son
// dernier titre, puis redemande pendant l'envoi du passage d'Remi ; Remi
// redemande à son tour, deux passages après le sien.
function gaspardEvening(options = {}) {
  const e = evening(options);
  const { s, add, step } = e;
  s.setHeadcount('T', 3);
  const gaspard = s.join({ tableId: 'T', name: 'Gaspard' });
  const remi = s.join({ tableId: 'I', name: 'Remi', headcount: 1 });
  const [t1, t2] = ['T1', 'T2'].map(name => s.join({ tableId: 'T', name }));
  for (const [p, count] of [[gaspard, 2], [remi, 2], [t1, 3], [t2, 3]]) for (let k = 0; k < count; k++) add(p);
  for (let k = 0; k < 5; k++) step();
  let during = null;
  step(sel => {
    assert.deepEqual(sel.names, ['Remi']);
    add(gaspard);
    during = { readySerial: gaspard.readySerial, turn: s.appearanceSerial };
  });
  step(); step();
  add(remi);
  return { ...e, gaspard, remi, during };
}

test('cas Gaspard : une demande faite pendant l’envoi d’un passage compte d’avant lui', () => {
  const e = gaspardEvening();
  try {
    const { s, gaspard, remi, during, passages, view } = e;
    assert.deepEqual(passages, ['Gaspard', 'Remi', 'T1', 'T2', 'Gaspard', 'Remi', 'T1', 'T2']);
    assert.equal(during.readySerial, during.turn - 1, 'début d’attente d’avant le passage d’Remi, encore à venir sur scène');
    assert.ok(gaspard.readySince < remi.readySince);
    const order = view();
    assert.ok(order.indexOf('Gaspard') < order.indexOf('Remi'), `Gaspard a demandé avant Remi : ${order.join(' ')}`);
    assert.equal(order[0], 'Gaspard', 'personne ne lui passe devant');
    for (let k = 0; k < 4; k++) e.step();
    assert.deepEqual(passages.slice(8), order, 'les passages suivent l’ordre annoncé');
    assert.ok(!s.unstartedTurn || s.unstartedTurn > during.turn);
  } finally { e.done(); }
});

test('cas Gaspard, sans la mesure à la scène : la plus ancienne attente passe quand même d’abord', () => {
  const e = gaspardEvening();
  try {
    const { gaspard, view } = e;
    // Comme avant la correction : la demande compte après le passage d'Remi.
    gaspard.readySerial += 1;
    const order = view();
    assert.ok(order.indexOf('Gaspard') < order.indexOf('Remi'), `la règle des tables ne départage qu’ensuite : ${order.join(' ')}`);
  } finally { e.done(); }
});

test('à compteur égal, à l’heure : une demande faite pendant une chanson passe avant le titre suivant de son chanteur', () => {
  for (const [moment, expected] of [['pendant', ['O', 'Tess', 'Yves']], ['après', ['O', 'Yves', 'Tess']]]) {
    const e = yvesEvening(moment);
    try {
      const { s, tess, yves, view, endedAt } = e;
      assert.equal(tess.readySerial, yves.lastAppearanceTurn, `${moment} : même compteur`);
      assert.equal(stageEnd(s, yves.lastAppearanceTurn), endedAt);
      assert.equal(tess.readySince < endedAt, moment === 'pendant');
      assert.deepEqual(view(), expected, `${moment} : ${view().join(' ')}`);
      // Reprise après un redémarrage : la fin du passage est sauvegardée ;
      // une sauvegarde d'avant ce champ la reprend de l'historique de scène.
      const access = new TableAccess();
      for (const id of s.tables.keys()) access.issue(id);
      const saved = JSON.parse(JSON.stringify(snapshotNight({ scheduler: s, access, settings: settings() })));
      assert.ok(saved.scheduler.stageEnds.some(([turn]) => turn === yves.lastAppearanceTurn));
      const legacy = JSON.parse(JSON.stringify(saved));
      delete legacy.scheduler.stageEnds;
      for (const data of [saved, legacy]) {
        const back = new Scheduler();
        restoreNight(JSON.parse(JSON.stringify(data)), { scheduler: back, access: new TableAccess(), settings: settings() });
        assert.equal(stageEnd(back, yves.lastAppearanceTurn), stageEnd(s, yves.lastAppearanceTurn));
        assert.deepEqual(back.readyView().map(item => item.name), expected, `${moment}, reprise`);
      }
      // Le bar vide l'historique de scène : l'ordre ne change pas.
      s.clearStageHistory([]);
      assert.deepEqual(view(), expected, `${moment}, historique vidé`);
      e.step(); e.step(); e.step();
      assert.deepEqual(e.passages.slice(3), expected, `${moment} : les passages suivent l’ordre annoncé`);
    } finally { e.done(); }
  }
});

// Relecture (passe 4) : la fin d'un passage est datée sur l'horloge des
// débuts d'attente (Scheduler#_readyStamp), qui ne recule jamais. L'horloge
// du PC recule (synchronisation de l'heure) pendant la chanson de Hugo,
// après la demande d'Inès : avant, la fin de Hugo était datée avant cette
// demande, et son titre suivant passait devant Inès (Zoé Hugo Inès).
test('horloge du PC reculée pendant une chanson : une demande faite pendant elle passe encore avant le titre suivant de son chanteur', () => {
  for (const back of [120, 300]) {
    const e = evening();
    try {
      const { s, tick, add, step, endSong, view } = e;
      const [zoe, ines, hugo] = ['Zoé', 'Inès', 'Hugo'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
      add(zoe); add(zoe); add(ines); add(hugo); add(hugo);
      for (let k = 0; k < 3; k++) step();
      assert.deepEqual(e.passages, ['Zoé', 'Inès', 'Hugo']);
      tick(60); add(ines); // Hugo est sur scène
      tick(-back); tick(60); endSong();
      const label = `horloge reculée de ${back} s`;
      assert.ok(stageEnd(s, hugo.lastAppearanceTurn) > ines.readySince, label);
      assert.deepEqual(view(), ['Zoé', 'Inès', 'Hugo'], `${label} : ${view().join(' ')}`);
      // Une demande faite après la fin, toujours sur l'horloge reculée, vient après elle.
      const gil = s.join({ tableId: 'T-Gil', name: 'Gil', headcount: 1 });
      add(gil);
      assert.ok(gil.readySince > stageEnd(s, hugo.lastAppearanceTurn), label);
    } finally { e.done(); }
  }
});

test('à compteur égal : chanson pas encore finie, toute demande déjà faite passe avant son chanteur', () => {
  const e = evening();
  try {
    const { s, tick, add, step, view } = e;
    const [o, tess, yves] = ['O', 'Tess', 'Yves'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    add(o); add(o); add(tess); add(yves); add(yves);
    for (let k = 0; k < 3; k++) step();
    tick(60);
    add(tess); // Yves est encore sur scène
    assert.equal(stageEnd(s, yves.lastAppearanceTurn), Infinity);
    assert.deepEqual(view(), ['O', 'Tess', 'Yves']);
    // Un passage plus ancien, sans fin connue (titre jamais fini dans
    // l'application) : de même, après les demandes faites à son compteur.
    assert.equal(stageEnd(s, 0), Infinity);
  } finally { e.done(); }
});

// Yves n'a qu'un titre : sa liste se vide à l'envoi, et il redemande pendant
// sa propre chanson (un téléphone de table ajoute le titre suivant dès que
// son chanteur monte sur scène). Sa demande prend le compteur de son propre
// passage (`readySerial` = `lastAppearanceTurn`) : son attente commence quand
// même à la fin de sa chanson, comme dans les statistiques, et Tess, qui
// redemande après lui mais pendant cette chanson, passe d'abord.
test('à compteur égal : un titre redemandé pendant sa propre chanson attend la fin de celle-ci', () => {
  const e = evening();
  try {
    const { s, tick, add, step, endSong, view } = e;
    const [o, tess, yves] = ['O', 'Tess', 'Yves'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    add(o); add(o); add(tess); add(yves);
    for (let k = 0; k < 3; k++) step();
    assert.deepEqual(e.passages, ['O', 'Tess', 'Yves']);
    tick(30); add(yves); // redemande pendant sa propre chanson
    tick(30); add(tess); // Tess redemande pendant la chanson d'Yves
    assert.equal(yves.readySerial, yves.lastAppearanceTurn);
    assert.equal(tess.readySerial, yves.lastAppearanceTurn);
    assert.ok(yves.readySince < tess.readySince, 'Yves a redemandé le premier');
    assert.deepEqual(view(), ['O', 'Tess', 'Yves'], 'Yves encore sur scène : toute demande déjà faite passe avant lui');
    tick(60); endSong();
    assert.deepEqual(view(), ['O', 'Tess', 'Yves'], 'son attente commence à la fin de sa chanson, comme dans les statistiques');
    for (let k = 0; k < 3; k++) step();
    assert.deepEqual(e.passages.slice(3), ['O', 'Tess', 'Yves'], 'les passages suivent l’ordre annoncé');
  } finally { e.done(); }
});

test('demande pendant un envoi : le début d’attente suit la scène, envoi annulé et reprise compris', () => {
  const e = evening();
  try {
    const { s, add } = e;
    const [x, y, z, w] = ['X', 'Y', 'Z', 'W'].map((name, k) => s.join({ tableId: `T${k}`, name, headcount: 1 }));
    for (const p of [x, y, z]) add(p);
    const first = s.select(); s.commit(first); s.recordStage(first);
    assert.equal(s.appearanceSerial, 1);
    const sent = s.select(); s.commit(sent);
    assert.deepEqual(sent.names, ['Y']);
    // X redemande pendant l'envoi de Y : le passage de Y vient après sa demande.
    add(x);
    assert.equal(x.readySerial, 1);
    // Redémarrage pendant cet envoi : la reprise le sait encore.
    const access = new TableAccess();
    for (const id of s.tables.keys()) access.issue(id);
    const saved = JSON.parse(JSON.stringify(snapshotNight({ scheduler: s, access, settings: settings() })));
    assert.equal(saved.scheduler.unstartedTurn, 2);
    const back = new Scheduler();
    restoreNight(JSON.parse(JSON.stringify(saved)), { scheduler: back, access: new TableAccess(), settings: settings() });
    const zBack = back.people.get(z.id);
    back.removeSong(zBack, back.songsOf(zBack)[0].entryId);
    back.commit(back.select()); // passage suivant : le titre de Y avait commencé
    back.chooseSong(zBack, { songId: 99, title: 'Titre 99', artist: 'Essai' });
    assert.equal(zBack.readySerial, 2, 'nouvel envoi : le précédent a commencé');
    // Sauvegarde d'avant ce champ : aucun passage attendu sur scène.
    const legacy = JSON.parse(JSON.stringify(saved));
    delete legacy.scheduler.unstartedTurn;
    const old = new Scheduler();
    restoreNight(legacy, { scheduler: old, access: new TableAccess(), settings: settings() });
    assert.equal(old.unstartedTurn, 0);
    // Y commence : une demande compte désormais d'après lui.
    s.songEnded(first.ids);
    assert.equal(s.unstartedTurn, 2, 'la fin du titre d’avant ne fait pas commencer Y');
    s.recordStage(sent);
    assert.equal(s.unstartedTurn, 0);
    const third = s.select(); s.commit(third);
    assert.deepEqual(third.names, ['Z']);
    // Passage annulé pendant son envoi : il n'est plus attendu sur scène.
    s.rollbackUnplayed(third, { requeue: true });
    assert.equal(s.unstartedTurn, 0);
    add(w);
    assert.equal(w.readySerial, 2, 'après le passage de Y, déjà sur scène');
    // Un essai sans scène notée : la fin du titre envoyé vaut son début.
    const again = s.select(); s.commit(again);
    s.songEnded(again.ids);
    assert.equal(s.unstartedTurn, 0);
  } finally { e.done(); }
});

// Relecture (passe 5) : la fin d'une chanson faisait commencer le titre déjà
// envoyé dès que son chanteur y était aussi (« Priorité » du bar pour la
// personne sur scène : elle passe juste après). songEnded devinait le passage
// fini par le dernier passage du chanteur, déjà relevé par cet envoi : une
// demande faite dans le blanc entre les deux titres comptait d'après le
// suivant, qui ne venait plus après elle (patience, plus ancienne attente).
test('priorité pour la personne sur scène : la fin de sa chanson ne fait pas commencer son titre suivant déjà envoyé', () => {
  const e = evening();
  try {
    const { s, tick, add, step, endSong } = e;
    const [zoe, ines, hugo, gil] = ['Zoé', 'Inès', 'Hugo', 'Gil'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    add(zoe); add(zoe); add(ines); add(hugo); add(hugo); add(hugo); add(gil); add(gil);
    for (let k = 0; k < 4; k++) step();
    assert.deepEqual(e.passages, ['Zoé', 'Inès', 'Hugo', 'Gil']);
    const onStage = s.appearanceSerial; // Gil chante
    s.staffMove(gil.id, 0); // « Priorité » pour son titre suivant
    tick(45);
    const next = s.select();
    assert.deepEqual(next.names, ['Gil']);
    s.commit(next); // chargé dans KaraFun pendant sa chanson
    assert.equal(s.unstartedTurn, onStage + 1);
    tick(180); endSong(); // fin de sa chanson, le titre suivant pas encore commencé
    assert.equal(s.unstartedTurn, onStage + 1, 'la fin de sa chanson ne fait pas commencer le titre suivant');
    tick(5); add(ines); // Inès redemande dans le blanc entre les deux titres
    assert.equal(ines.readySerial, onStage, 'le titre suivant de Gil vient après sa demande');
    s.recordStage(next); // il commence
    assert.equal(s.unstartedTurn, 0);
    const nina = s.join({ tableId: 'T-Nina', name: 'Nina', headcount: 1 });
    add(nina);
    assert.equal(nina.readySerial, onStage + 1, 'une demande compte désormais d’après lui');
  } finally { e.done(); }
});

// Relecture (passe 4) : l'attente pondérée d'un bonus se compare au millième
// près, comme dans QueueScore.java. Zoé a +2 à une table à −1 (poids
// 1,5 × 0,8, 1,2000000000000002 en virgule flottante) et a chanté il y a cinq
// passages ; Maud a +2 à une table neutre (1,5), il y a quatre. 5 × 1,2 =
// 4 × 1,5 : même attente pondérée, le plus fort bonus (Maud) d'abord. Avant,
// Node comparait 4,999999999999999 à 5 et faisait passer Zoé, Java l'inverse.
test('attente pondérée égale : le plus fort bonus d’abord, même avec un poids composé (1,5 × 0,8)', () => {
  const realNow = Date.now;
  let clock = Date.UTC(2026, 9, 23, 21);
  Date.now = () => clock;
  try {
    const s = new Scheduler({});
    const join = (tableId, name) => s.join({ tableId, name, headcount: 2 });
    const zoe = join('TZ', 'Zoé'), ines = join('TZ', 'Inès'), maud = join('TM', 'Maud'), gil = join('TM', 'Gil');
    const hugo = join('TH', 'Hugo'), paulo = join('TP', 'Paulo');
    const all = [zoe, ines, maud, gil, hugo, paulo];
    let n = 1;
    for (let k = 0; k < 3; k++) for (const p of all) { clock += 5000; s.chooseSong(p, { songId: n, title: `T${n++}`, artist: 'x' }, 'append'); }
    // Parts des tables égales (2 et 2) : seule l'attente départage.
    s.tables.get(zoe.tableId).bonus = -1; zoe.bonus = 2; maud.bonus = 2; gil.bonus = -3;
    assert.equal(s.personWeight(zoe.id), 1.5 * 0.8);
    assert.notEqual(s.personWeight(zoe.id), 1.2);
    s.appearanceSerial = 10;
    const last = new Map([[zoe, 6], [maud, 7], [ines, 8], [gil, 9], [hugo, 10], [paulo, 5]]);
    for (const [p, turn] of last) {
      p.sung = 1; p.lastAppearanceTurn = turn; p.readySerial = 0;
      s.stageEnds.set(turn, clock - (11 - turn) * 200000);
    }
    s.roundPeople = new Set([ines.id, gil.id, hugo.id, paulo.id]);
    s.lastGroup = hugo.group;
    assert.deepEqual(s.select().names, ['Maud']);
  } finally { Date.now = realNow; }
});

// Reprise après un redémarrage, pendant la chanson de Yves (relecture du
// 27 octobre) : les demandes faites ensuite sont datées à leur vraie heure,
// sur la même horloge que les fins de passage. Une demande faite pendant la
// chanson de Yves passe donc avant son titre suivant, une demande faite
// après sa fin après lui. `restart(saved)` : reprise sur un autre ordonnanceur.
function restart(s, saved) {
  const back = new Scheduler();
  const recovered = restoreNight(JSON.parse(JSON.stringify(saved)), { scheduler: back, access: new TableAccess(), settings: settings() });
  const byName = name => [...back.people.values()].find(p => p.name === name);
  // Fin de la chanson sur scène, notée comme par le serveur.
  const endSong = () => {
    const entry = back.stageHistory.at(-1);
    back.songEnded(entry.ids); back.endStage({ ids: entry.ids, song: { entryId: entry.entryId } });
  };
  return { back, byName, endSong, recovered, warnings: recovered.warnings, view: () => back.readyView().map(item => item.name) };
}
const save = (s, extra = {}) => {
  const access = new TableAccess();
  for (const id of s.tables.keys()) access.issue(id);
  return JSON.parse(JSON.stringify(snapshotNight({ scheduler: s, access, settings: settings(), ...extra })));
};

test('reprise d’une sauvegarde d’avant readySince : une attente provisoire ne date pas les demandes dans le futur', () => {
  const e = evening();
  try {
    const { s, tick, add, step, song } = e;
    const [o, tess, yves] = ['O', 'Tess', 'Yves'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    add(o); add(o); add(tess); add(yves); add(yves);
    for (let k = 0; k < 3; k++) step();
    // Yves est sur scène : son attente provisoire finit dans plusieurs minutes.
    assert.ok(yves.waitingSince > Date.now() + 60000);
    const saved = save(s);
    for (const p of saved.scheduler.people) delete p.readySince; // format d'avant readySince
    const { back, byName, endSong, warnings, view } = restart(s, saved);
    assert.ok(!warnings.some(text => /en avance/.test(text)), warnings.join(' ; '));
    for (const p of back.people.values()) assert.ok(p.readySince <= Date.now(), `${p.name} : début d’attente pas dans le futur`);
    assert.ok(back._readyClock <= Date.now());
    tick(60); back.chooseSong(byName('Tess'), song()); // pendant la chanson de Yves
    assert.equal(byName('Tess').readySince, Date.now(), 'demande datée à son heure');
    tick(60); endSong();
    assert.deepEqual(view(), ['O', 'Tess', 'Yves']);
  } finally { e.done(); }
});

test('reprise sur une horloge en retard sur celle de la sauvegarde : les heures reculent ensemble, dans le même ordre', () => {
  // Sauvegarde faite sur un PC en avance de cinq minutes, reprise sur un PC
  // à l'heure (ou l'horloge a reculé entre les deux). `pendant` : O, liste
  // vide depuis son passage, redemande pendant la chanson de Yves, juste
  // avant la sauvegarde (heure sauvegardée la plus tardive) ; Tess redemande
  // après la reprise, toujours pendant cette chanson. `après` : la chanson de
  // Yves finit avant la sauvegarde (fin sauvegardée la plus tardive), Tess
  // redemande après la reprise.
  for (const [moment, expected] of [['pendant', ['O', 'Tess', 'Yves']], ['après', ['O', 'Yves', 'Tess']]]) {
    const e = evening();
    try {
      const { s, tick, add, step, endSong: endOnStage, song } = e;
      const [o, tess, yves] = ['O', 'Tess', 'Yves'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
      add(o); if (moment === 'après') add(o);
      add(tess); add(yves); add(yves);
      for (let k = 0; k < 3; k++) step();
      if (moment === 'pendant') { tick(30); add(o); } else { tick(120); endOnStage(); tick(5); }
      const sending = s.select();
      // Ordre gardé après un geste du bar (ici l'ordre de la file) : il survit à la reprise.
      s.keptPlan = { fingerprint: s.queueFingerprint(),
        ranks: new Map(s.readyView().map((row, index) => [row.entryId, index])) };
      const saved = save(s, { pending: { sel: sending, before: [], at: Date.now(), attempts: 1 } });
      assert.ok(saved.scheduler.solverPlan, `${moment} : plan sauvegardé`);
      tick(-300);
      const { back, byName, endSong, warnings, view } = restart(s, saved);
      assert.ok(back.keptPlan, `${moment} : plan repris`);
      assert.equal(back.keptPlan.fingerprint, back.queueFingerprint(), `${moment} : plan encore valable`);
      assert.ok(warnings.some(text => /en avance de (295|300) s/.test(text)), `${moment} : ${warnings.join(' ; ')}`);
      const now = Date.now();
      for (const p of back.people.values()) assert.ok(p.readySince <= now, `${moment}, ${p.name} : début d’attente pas dans le futur`);
      for (const [turn, at] of back.stageEnds) assert.ok(at <= now, `${moment} : fin du passage ${turn} pas dans le futur`);
      assert.ok(back._readyClock <= now);
      const byStart = list => list.map(p => [p.name, p.readySince]).sort((a, b) => a[1] - b[1]).map(([name]) => name);
      assert.deepEqual(byStart([...back.people.values()]), byStart([...s.people.values()]), `${moment} : même ordre des débuts d’attente`);
      tick(60); back.chooseSong(byName('Tess'), song());
      assert.equal(byName('Tess').readySince, Date.now(), `${moment} : demande datée à son heure`);
      if (moment === 'pendant') { tick(60); endSong(); }
      assert.deepEqual(view(), expected, `${moment} : ${view().join(' ')}`);
    } finally { e.done(); }
  }
});

// Relecture (passe 5) : la reprise repartait de la plus tardive des demandes
// sauvegardées, pas des fins de passage, datées sur la même horloge depuis la
// passe 4. La chanson de Hugo finit, le serveur redémarre (mise à jour), puis
// l'horloge du PC recule de deux minutes : Inès, qui redemande après cette
// fin, était datée avant elle et passait devant le titre suivant de Hugo
// (Zoé Inès Hugo). Sans redémarrage, la même demande vient après lui. Reprise
// sur la même horloge, ou sur une horloge en retard de cinq minutes (heures
// ramenées à la reprise).
test('reprise puis horloge du PC reculée : une demande faite après la fin d’un passage sauvegardé vient après elle', () => {
  for (const late of [0, 300]) {
    const e = evening();
    try {
      const { s, tick, add, step, endSong, song } = e;
      const [zoe, ines, hugo] = ['Zoé', 'Inès', 'Hugo'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
      add(zoe); add(zoe); add(ines); add(hugo); add(hugo);
      for (let k = 0; k < 3; k++) step();
      assert.deepEqual(e.passages, ['Zoé', 'Inès', 'Hugo']);
      tick(120); endSong(); tick(5); // fin de Hugo : l'heure sauvegardée la plus tardive
      const saved = save(s);
      tick(-late);
      const { back, byName, view } = restart(s, saved);
      const label = `reprise ${late ? `en retard de ${late} s` : 'à la même heure'}`;
      const end = stageEnd(back, byName('Hugo').lastAppearanceTurn);
      assert.ok(Number.isFinite(end) && end <= Date.now(), `${label} : fin de Hugo reprise`);
      assert.ok(back._readyClock >= end, `${label} : l’horloge reprend après la fin de Hugo`);
      tick(-120); tick(10); // l'horloge du PC recule après la reprise
      back.chooseSong(byName('Inès'), song());
      assert.ok(byName('Inès').readySince > end, `${label} : demande datée après la fin de Hugo`);
      assert.deepEqual(view(), ['Zoé', 'Hugo', 'Inès'], `${label} : ${view().join(' ')}`);
    } finally { e.done(); }
  }
});

// Même reprise, avec un titre chargé dans KaraFun au moment de la sauvegarde,
// retiré ensuite sans avoir été chanté : son reçu (`turnCredit`) rend à son
// chanteur l'heure de sa demande, reculée comme les autres. Sinon il perdait
// jusqu'à l'écart des horloges et passait après des demandes plus récentes.
test('reprise sur une horloge en retard : un titre chargé puis retiré rend une heure reculée comme les autres', () => {
  const e = evening();
  try {
    const { s, tick, add, step, endSong } = e;
    const [o, tess, yves] = ['O', 'Tess', 'Yves'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    add(o); add(tess); add(yves);
    for (let k = 0; k < 3; k++) step();
    tick(10); endSong(); // pause du bar, listes vides
    tick(10); add(yves); // Yves redemande le premier
    tick(60); add(o);
    tick(60); add(tess);
    tick(5); const loaded = s.select(); s.commit(loaded); // chargé dans KaraFun, pas commencé
    assert.deepEqual(loaded.names, ['Yves']);
    tick(400); add(yves); // son titre suivant
    const saved = save(s, { tracked: [{ sel: loaded, queueId: 7 }] });
    tick(-300);
    const { back, recovered, warnings, view } = restart(s, saved);
    assert.ok(warnings.some(text => /en avance de 300 s/.test(text)), warnings.join(' ; '));
    back.rollbackUnplayed(recovered.tracked[0].sel, { requeue: true }); // KaraFun le retire
    assert.deepEqual(view(), ['Yves', 'O', 'Tess'], 'Yves avait demandé le premier');
    const byStart = list => list.map(p => [p.name, p.readySince]).sort((a, b) => a[1] - b[1]).map(([name]) => name);
    assert.deepEqual(byStart([...back.people.values()]), ['Yves', 'O', 'Tess']);
  } finally { e.done(); }
});

// Relecture : les autres copies des heures sauvegardées restaient à l'heure
// de l'horloge en avance. La place cédée à quelqu'un encore sans titre
// (`givenWait`, giveSpot) le datait dans le futur à son premier titre : il
// passait derrière la personne qui la lui avait cédée et derrière les
// demandes faites après la reprise.
test('reprise sur une horloge en retard : une place cédée à quelqu’un encore sans titre recule avec les autres heures', () => {
  const e = evening();
  try {
    const { s, tick, add, song } = e;
    const lea = s.join({ tableId: '1', name: 'Léa', headcount: 2 }), max = s.join({ tableId: '1', name: 'Max' });
    const zoe = s.join({ tableId: '2', name: 'Zoé', headcount: 1 }), gus = s.join({ tableId: '3', name: 'Gus', headcount: 1 });
    add(lea); add(zoe); add(gus);
    tick(); s.giveSpot(lea, max.id);
    const saved = save(s);
    tick(-300);
    const { back, byName, warnings, view } = restart(s, saved);
    assert.ok(warnings.some(text => /en avance de 300 s/.test(text)), warnings.join(' ; '));
    assert.ok(byName('Max').givenWait.readySince <= Date.now(), 'place cédée pas dans le futur');
    assert.equal(byName('Max').givenWait.readySince, byName('Zoé').readySince - 5000, 'heure de la demande de Léa');
    tick(10); back.chooseSong(back.join({ tableId: '4', name: 'Inès', headcount: 1 }), song());
    tick(10); back.chooseSong(byName('Max'), song());
    assert.ok(byName('Max').readySince <= Date.now());
    assert.deepEqual(view(), ['Max', 'Zoé', 'Gus', 'Léa', 'Inès']);
  } finally { e.done(); }
});

// Même reprise : un duo noté par le bar garde les reçus d'avant lui
// (`staffDuo.creditBefore`, `inFlight[].creditBefore`). Annulé après la
// reprise, il les rend aux titres encore chargés dans KaraFun ; un titre
// retiré ensuite sans être chanté rendait alors à son chanteur l'heure
// d'avant, non reculée : Tess, qui avait demandé la première, passait après
// O et Yves. Relecture (passe 4) : le duo n'était noté que sur un passage
// fini, sans reçu à lui (`creditBefore` vide) ; le second cas le note sur un
// titre chargé, dont le reçu revient au titre quand le duo est annulé.
test('reprise sur une horloge en retard : un duo noté puis annulé rend des reçus aux heures reculées', () => {
  const times = record => [record.creditBefore, ...record.inFlight.map(row => row.creditBefore)]
    .flatMap(credit => ['before', 'after'].flatMap(side => credit?.[side]?.people || [])).map(row => row.readySince);
  const e = evening();
  try {
    const { s, tick, add, step, endSong } = e;
    const [o, tess, yves] = ['O', 'Tess', 'Yves'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    add(o); add(tess); add(yves);
    for (let k = 0; k < 3; k++) step();
    tick(10); endSong(); // pause du bar, listes vides
    tick(10); add(tess); // Tess redemande la première
    tick(60); add(o);
    tick(60); add(yves);
    tick(5); const loaded = s.select(); s.commit(loaded); // chargé dans KaraFun, pas commencé
    assert.deepEqual(loaded.names, ['Tess']);
    tick(400); add(tess); // son titre suivant
    // Le bar note Tess en duo sur le dernier passage, celui de Yves, déjà fini.
    const entry = s.stageHistory.at(-1);
    assert.deepEqual(entry.names, ['Yves']);
    const sel = { song: { entryId: entry.entryId }, turn: entry.turn };
    s.staffCountPartner(yves.id, tess.id, sel, [loaded]);
    entry.staffDuo = sel.staffDuo;
    assert.equal(entry.staffDuo.inFlight.length, 1, 'le titre chargé de Tess garde son reçu d’avant le duo');
    // Le même reçu sur un titre suivi (duo noté pendant sa chanson).
    const sending = { ...loaded, staffDuo: JSON.parse(JSON.stringify(entry.staffDuo)) };
    const saved = save(s, { tracked: [{ sel: loaded, queueId: 7 }, { sel: sending, queueId: 8 }] });
    tick(-300);
    const { back, recovered, warnings, view } = restart(s, saved);
    assert.ok(warnings.some(text => /en avance de 300 s/.test(text)), warnings.join(' ; '));
    const pairs = [[back.stageHistory.at(-1).staffDuo, saved.scheduler.stageHistory.at(-1).staffDuo],
      [recovered.tracked[1].sel.staffDuo, saved.tracked[1].sel.staffDuo]];
    for (const [record, before] of pairs) {
      assert.ok(times(before).some(Boolean));
      assert.deepEqual(times(record), times(before).map(at => at && at - 300000), 'reçus du duo reculés comme les autres heures');
    }
    const live = recovered.tracked[0].sel;
    back.staffUncountPartner(back.stageHistory.at(-1).staffDuo, null, [live]); // duo annulé
    back.rollbackUnplayed(live, { requeue: true }); // KaraFun retire le titre de Tess
    assert.deepEqual(view(), ['Tess', 'O', 'Yves'], 'Tess avait demandé la première');
  } finally { e.done(); }
  // Duo noté sur le titre de Zoé, chargé dans KaraFun : le reçu d'avant le
  // duo est celui de ce titre (`creditBefore`). Annulé après la reprise, il
  // lui revient ; KaraFun retire ensuite le titre sans qu'il soit chanté.
  // Reçu non reculé : Zoé, qui avait demandé la première, passait en dernier.
  const f = evening();
  try {
    const { s, tick, add, step, endSong } = f;
    const [ines, maud, zoe] = ['Inès', 'Maud', 'Zoé'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    add(ines); add(maud); add(zoe);
    for (let k = 0; k < 3; k++) step();
    tick(10); endSong(); // pause du bar, listes vides
    tick(10); add(zoe); // Zoé redemande la première
    tick(60); add(ines);
    tick(60); add(maud);
    tick(5); const loaded = s.select(); s.commit(loaded); // chargé dans KaraFun
    assert.deepEqual(loaded.names, ['Zoé']);
    tick(400); add(zoe); // son titre suivant
    s.staffCountPartner(zoe.id, maud.id, loaded); // Maud notée en duo sur ce titre
    assert.ok(loaded.staffDuo.creditBefore?.before?.people?.length, 'le duo garde le reçu du titre chargé');
    const saved = save(s, { tracked: [{ sel: loaded, queueId: 7 }] });
    tick(-300);
    const { back, recovered, warnings, view } = restart(s, saved);
    assert.ok(warnings.some(text => /en avance de 300 s/.test(text)), warnings.join(' ; '));
    const live = recovered.tracked[0].sel;
    const before = saved.tracked[0].sel.staffDuo;
    assert.ok(times(before).some(Boolean));
    assert.deepEqual(times(live.staffDuo), times(before).map(at => at && at - 300000), 'reçu du titre reculé comme les autres heures');
    back.staffUncountPartner(live.staffDuo, live, [live]); // duo annulé
    back.rollbackUnplayed(live, { requeue: true }); // KaraFun retire le titre de Zoé
    assert.deepEqual(view(), ['Zoé', 'Inès', 'Maud'], 'Zoé avait demandé la première');
  } finally { f.done(); }
});

// Même reprise : chaque geste du bar garde l'ordre affiché avant
// lui (`planBefore`), avec son empreinte, qui contient les heures. Seul le
// plan en cours prenait l'empreinte aux heures reculées : l'annulation
// exacte d'un geste disait « ordre précédent retrouvé » mais montrait
// l'ordre local.
test('reprise sur une horloge en retard : annuler les gestes du bar rend l’ordre gardé avant eux', () => {
  const e = evening();
  try {
    const { s, add } = e;
    const people = ['Léa', 'Max', 'Zoé', 'Inès'].map((name, k) => s.join({ tableId: `T${k}`, name, headcount: 1 }));
    for (const p of people) add(p);
    const local = s.readyView().map(row => row.entryId);
    const desired = [local[2], local[0], local[3], local[1]];
    s.keptPlan = { fingerprint: s.queueFingerprint(),
      ranks: new Map(desired.map((entryId, index) => [entryId, index])) };
    const shown = sch => sch.readyView().map(row => row.name);
    assert.deepEqual(shown(s), ['Zoé', 'Léa', 'Inès', 'Max']);
    const native = 'a'.repeat(64);
    const gesture = (name, to) => {
      const p = [...s.people.values()].find(q => q.name === name);
      const before = s.manualOverrideState({ deferrals: true });
      const from = s.readyView().findIndex(row => row.ids[0] === p.id);
      s.staffMove(p.id, to);
      s.recordManualChange({ kind: 'move', personId: p.id, name, from: from + 1, to: to + 1, before, native });
    };
    gesture('Inès', 0);
    const afterFirst = shown(s);
    gesture('Max', 1);
    const saved = save(s);
    e.tick(-300);
    const { back, warnings } = restart(s, saved);
    assert.ok(warnings.some(text => /en avance de 300 s/.test(text)), warnings.join(' ; '));
    assert.ok(back.canUndoManualChange(native));
    back.undoLastManualChange(null, native);
    assert.deepEqual(shown(back), afterFirst, 'ordre d’après le premier geste');
    assert.ok(back.canUndoManualChange(native));
    back.undoLastManualChange(null, native);
    assert.ok(back.keptPlan, 'ordre gardé avant les gestes');
    assert.equal(back.keptPlan.fingerprint, back.queueFingerprint(), 'encore valable');
    assert.deepEqual(shown(back), ['Zoé', 'Léa', 'Inès', 'Max']);
  } finally { e.done(); }
});

// Reprise dans la même milliseconde que des ajouts (relance immédiate, ou
// essai) : ces ajouts ont pris chacun la milliseconde suivante (_readyStamp),
// un peu après l'heure de l'horloge. Rien n'est corrigé : les heures et le
// ordre gardé repris restent tels quels (night-state.test.js perdait son
// plan quand la reprise tombait dans cette milliseconde).
test('reprise dans la milliseconde des derniers ajouts : heures et ordre gardé inchangés', () => {
  const e = evening();
  try {
    const { s, song } = e;
    const people = ['Léa', 'Max', 'Zoé', 'Inès'].map((name, k) => s.join({ tableId: `T${k}`, name, headcount: 1 }));
    for (const p of people) s.chooseSong(p, song()); // même milliseconde
    assert.ok(people.at(-1).readySince > Date.now(), 'les derniers ajouts prennent les millisecondes suivantes');
    const local = s.readyView().map(row => row.entryId);
    const desired = [local[2], local[0], local[3], local[1]];
    s.keptPlan = { fingerprint: s.queueFingerprint(),
      ranks: new Map(desired.map((entryId, index) => [entryId, index])) };
    const { back, warnings, view } = restart(s, save(s));
    assert.deepEqual(warnings, []);
    assert.deepEqual([...back.people.values()].map(p => p.readySince), people.map(p => p.readySince));
    assert.deepEqual(back.readyView().map(row => row.entryId), desired, `plan repris : ${view().join(' ')}`);
  } finally { e.done(); }
});

// Relecture du 2 décembre 2026 : l'heure de la demande du premier titre
// (`firstAskedAt`, relevée à son envoi, _commit) recule avec les autres
// heures de la sauvegarde, sur les personnes et dans les reçus. Sinon, reprise
// sur une horloge en retard, les premiers passages déjà chantés comptaient
// comme des arrivées d'après l'attente des autres : le premier titre de
// l'invitée d'un duo passait devant les tables qui avaient demandé avant elle.
test('reprise sur une horloge en retard : l’heure de la première demande recule avec les autres', () => {
  const e = evening();
  try {
    const { s, tick, add, step, song } = e;
    const [a, b] = ['A', 'B'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    tick();
    const duo = s.inviteDuet(a, b.id, song());
    s.answerDuet(b, true, duo.entryId);
    const others = ['D', 'F', 'H', 'J', 'L'].map(name => s.join({ tableId: `T-${name}`, name, headcount: 1 }));
    others.slice(0, 3).forEach(p => add(p));
    add(b); // son titre à elle, demandé après D, F et H, avant J et L
    others.slice(3).forEach(p => add(p));
    let onStage = null;
    for (let k = 0; k < 4; k++) onStage = step();
    assert.deepEqual(e.passages, ['A & B', 'D', 'F', 'H']);
    const before = s.readyView().map(item => item.name);
    assert.deepEqual(before, ['B', 'J', 'L']);
    const saved = save(s, { tracked: [{ sel: onStage, queueId: 7 }] });
    tick(-30);
    const { back, recovered, warnings, view } = restart(s, saved);
    assert.ok(warnings.some(text => /en avance de 30 s/.test(text)), warnings.join(' ; '));
    for (const p of back.people.values()) {
      const old = s.people.get(p.id);
      if (old.firstAskedAt) assert.equal(p.firstAskedAt, old.firstAskedAt - 30000, `${p.name} : première demande ramenée`);
    }
    const rows = credit => ['before', 'after'].flatMap(side => credit?.[side]?.people || []);
    const savedRows = rows(onStage.turnCredit), restoredRows = rows(recovered.tracked[0].sel.turnCredit);
    assert.ok(savedRows.some(row => row.firstAskedAt), 'le reçu garde des premières demandes');
    savedRows.forEach((row, index) => assert.equal(restoredRows[index].firstAskedAt,
      row.firstAskedAt ? row.firstAskedAt - 30000 : row.firstAskedAt, `reçu, ligne ${index} : première demande ramenée`));
    assert.deepEqual(view(), before);
  } finally { e.done(); }
});
