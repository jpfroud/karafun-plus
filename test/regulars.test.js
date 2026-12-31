'use strict';
// « Habitués » (lib/sung-songs.js, demande du propriétaire du 29 décembre 2026) : les
// fiches seules, sur un vrai dossier. Les numéros sont ceux des dix-huit cas de la
// mission ; le vrai serveur est dans regulars-server.test.js, les écrans dans
// regulars-screens.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSungSongs } = require('../lib/sung-songs');

const DAY = 24 * 3600 * 1000, HOUR = 3600 * 1000;
const phone = name => crypto.createHash('sha256').update(name).digest('hex');
const [MAX, NEW, LEA, ZOE] = ['max', 'neuf', 'lea', 'zoe'].map(phone);
const T0 = Date.UTC(2026, 11, 1, 20); // 21 h à Paris
const song = (songId, at) => ({ songId, title: `Titre ${songId}`, artist: 'Artiste', at });
const refuse = { regular: true };

function setup(t, start = T0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'habitues-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const dir = path.join(root, 'deja-chantees'), clock = { now: start }, lines = [];
  const open = (disk = fs) => createSungSongs({ dir, disk, log: line => lines.push(line), now: () => clock.now, zone: () => 'Europe/Paris' });
  const sung = open();
  // Une chanson de ce téléphone, le n-ième soir.
  const sing = (hash, songId, night, name) => { clock.now = start + night * DAY; return sung.add(hash, song(songId, clock.now), name); };
  return { dir, clock, lines, open, sung, sing, files: () => fs.readdirSync(dir).sort() };
}
const ids = view => view.songs.map(item => item.songId);
const people = async sung => (await sung.everyone()).people.map(({ id, ...row }) => row).sort((a, b) => a.name.localeCompare(b.name));

test('1 : trois soirs sous « Max », « Dédé », « Max » : une fiche, trois soirées, les deux prénoms', async t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(MAX, 2, 7, 'Dédé'); sing(MAX, 3, 14, 'Max'); sing(MAX, 4, 14, 'Max');
  assert.deepEqual(await people(sung), [{ name: 'Max', others: ['Dédé'], evenings: 3, last: '2026-12-15' }]);
  assert.equal(sung.evenings(MAX), 3, 'ce soir est déjà compté');
});

test('2 : deux Julie : deux fiches', async t => {
  const { sung, sing } = setup(t);
  sing(LEA, 1, 0, 'Julie'); sing(ZOE, 1, 0, 'Julie');
  assert.equal((await people(sung)).length, 2);
});

test('3 : nouveau téléphone qui n’a rien chanté : réuni, il voit tout de suite les anciennes chansons', async t => {
  const { sung, sing, clock } = setup(t);
  for (const night of [0, 7, 14]) sing(MAX, night + 1, night, 'Max');
  clock.now = T0 + 21 * DAY;
  assert.equal(sung.evenings(NEW), 1);
  const { id } = (await sung.everyone()).people[0];
  sung.join({ id }, { hash: NEW, name: 'Max' });
  sung.join({ id }, { hash: NEW, name: 'Max' });
  assert.deepEqual(ids(sung.view(NEW)), [15, 8, 1]);
  assert.deepEqual([sung.evenings(NEW), sung.count(NEW), sung.view(NEW).joined, sung.view(NEW).others], [4, 3, true, 1]);
  sung.add(NEW, song(8, clock.now), 'Max');
  assert.deepEqual([sung.evenings(NEW), ids(sung.view(MAX))], [4, [8, 15, 1]]);
  assert.deepEqual(await people(sung), [{ name: 'Max', others: [], evenings: 4, last: '2026-12-22' }]);
});

test('4, 5 : deux fiches remplies : la date la plus récente, un soir une fois ; séparées, chacun garde exactement ce qu’il a chanté', async t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(MAX, 2, 7, 'Max'); sing(LEA, 1, 7.01, 'Dédé');
  sung.join({ hash: MAX }, { hash: LEA });
  assert.deepEqual(sung.view(MAX).songs.map(({ songId, at }) => [songId, at]), [[1, T0 + 7.01 * DAY], [2, T0 + 7 * DAY]]);
  assert.deepEqual(await people(sung), [{ name: 'Dédé', others: ['Max'], evenings: 2, last: '2026-12-08' }]);
  assert.deepEqual(sung.card({ hash: MAX }).parts.map(({ name, evenings }) => [name, evenings]), [['Max', 2], ['Dédé', 1]]);
  sing(MAX, 3, 8, 'Max'); sing(LEA, 4, 8, 'Dédé');
  assert.deepEqual(sung.view(LEA).songs.length, 4);
  sung.split({ id: sung.card({ hash: LEA }).id });
  assert.deepEqual([ids(sung.view(MAX)), ids(sung.view(LEA))], [[3, 2, 1], [4, 1]]);
  assert.equal(sung.view(MAX).songs.at(-1).at, T0, 'sa propre date');
  assert.deepEqual([sung.view(MAX).joined, sung.view(MAX).others], [undefined, 0]);
  sung.split({ hash: LEA });
  sung.join({ hash: LEA }, { hash: MAX });
  assert.equal(sung.view(MAX).songs.length, 4);
});

test('6 : trois téléphones, un sixième refusé, une fiche avec elle-même, une fiche effacée entre-temps', async t => {
  const { sung, sing, files } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Max'); sing(ZOE, 3, 2, 'Max');
  sung.join({ hash: MAX }, { hash: LEA });
  sung.join({ hash: ZOE }, { hash: LEA });
  assert.deepEqual([ids(sung.view(MAX)), sung.card({ hash: MAX }).parts.length], [[3, 2, 1], 3]);
  // Une seule part s'en va ; les deux autres restent ensemble.
  sung.split({ id: sung.card({ hash: LEA }).id });
  assert.deepEqual([ids(sung.view(MAX)), ids(sung.view(LEA)), ids(sung.view(ZOE))], [[3, 1], [2], [3, 1]]);
  sung.join({ hash: MAX }, { hash: LEA });
  const own = sung.card({ hash: MAX }).id, before = files().map(name => name);
  sung.join({ id: own }, { id: own });
  assert.deepEqual(files(), before);
  for (const name of ['quatre', 'cinq']) sung.join({ hash: MAX }, { hash: phone(name), name: 'Max' });
  assert.equal(sung.view(MAX).others, 4);
  assert.throws(() => sung.join({ hash: MAX }, { hash: phone('six'), name: 'Max' }), refuse);
  assert.equal(sung.secretOf(phone('six')), null, 'refusé : rien n’est écrit');
  sing(NEW, 9, 3, 'Ana');
  const { id } = sung.card({ hash: NEW });
  sung.discard({ id });
  for (const act of [() => sung.card({ id }), () => sung.join({ hash: MAX }, { id }), () => sung.split({ id }), () => sung.rename({ id }, 'X'), () => sung.discard({ id }), () => sung.card({ id: '../x' })]) assert.throws(act, refuse);
  // Deux pages du bar : la seconde réunit ce que la première vient de séparer.
  const part = sung.card({ hash: LEA }).id;
  sung.split({ id: part }); sung.split({ id: part });
  assert.deepEqual(ids(sung.view(LEA)), [2]);
});

// Un disque qui lâche à la n-ième écriture (ou au n-ième effacement).
function failing(at) {
  let count = 0;
  const cut = act => (...args) => { if (++count >= at) throw Object.assign(new Error('coupé'), { code: 'ENOSPC' }); return act(...args); };
  return { disk: { ...fs, renameSync: cut(fs.renameSync), unlinkSync: (file, ...rest) => String(file).endsWith('.tmp') ? fs.unlinkSync(file, ...rest) : cut(fs.unlinkSync)(file, ...rest) }, reached: () => count >= at };
}
const GESTURES = {
  réunir: sung => sung.join({ hash: MAX }, { hash: LEA }),
  'réunir un téléphone neuf': sung => sung.join({ hash: MAX }, { hash: NEW, name: 'Max' }),
  séparer: sung => sung.split({ hash: ZOE }),
  'corriger le prénom': sung => sung.rename({ hash: ZOE }, 'Zed'),
  'effacer par le bar': sung => { try { const { parts } = sung.card({ hash: ZOE }); sung.discard({ hash: ZOE }, parts.map(item => item.id)); } catch (error) { if (!error.regular) throw error; } },
  'effacer de tous': sung => sung.forget(ZOE, { all: true }),
  'effacer de ce téléphone': sung => sung.forget(ZOE),
  'effacer, téléphone seul': sung => sung.forget(MAX, { all: true }),
  'ne plus rien garder': sung => sung.refuse(ZOE),
};
for (const [what, gesture] of Object.entries(GESTURES)) test(`7 : « ${what} » coupé à chaque écriture, puis refait`, async t => {
  let step = 1;
  for (let more = true; more; step++) {
    const { open, sung, sing } = setup(t);
    const [A, B] = ['autre', 'encore'].map(phone);
    sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 0, 'Léa'); sing(LEA, 1, 1, 'Léa');
    sing(ZOE, 5, 0, 'Zoé'); sing(A, 6, 1, 'Zo'); sing(B, 7, 2, 'Zouzou');
    sung.join({ hash: ZOE }, { hash: A }); sung.join({ hash: ZOE }, { hash: B });
    const all = [MAX, LEA, ZOE, A, B, NEW];
    // Refus coupé : ce téléphone ne voit plus rien et le bar non plus ; seul l'autre le compte encore.
    const seen = hash => { const { others, ...rest } = open().view(hash); return gesture === GESTURES['ne plus rien garder'] ? rest : { others, ...rest }; };
    const shot = async () => JSON.stringify([all.map(seen), await people(open())]);
    const before = await shot(), { disk, reached } = failing(step);
    try { gesture(open(disk)); more = false; } catch (error) { assert.equal(error.code, 'ENOSPC'); }
    if (!more) assert.equal(reached(), false);
    const cut = await shot();
    gesture(open());
    const after = await shot();
    assert.ok(cut === before || cut === after, `écriture ${step} : ni avant ni après\n${before}\n${cut}\n${after}`);
    assert.notEqual(after, before);
    gesture(open());
    assert.equal(await shot(), after);
    // Le ménage finit ce qui restait, sans rien changer de ce qui se voit.
    await open().sweep();
    assert.equal(await shot(), after);
  }
  assert.ok(step > 2);
});

test('7 : effacement coupé puis rechanté avant le ménage : la liste neuve reste', async t => {
  const { open, sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 0, 'Max');
  sung.join({ hash: MAX }, { hash: LEA });
  assert.throws(() => open(failing(2).disk).forget(MAX, { all: true }));
  assert.deepEqual([ids(sung.view(MAX)), (await sung.everyone()).people], [[], []]);
  sing(MAX, 9, 1, 'Max');
  await open().sweep();
  assert.deepEqual([ids(open().view(MAX)), ids(open().view(LEA))], [[9], []]);
});

test('8, 9 : « Ce n’est pas moi » ; effacer de ce téléphone, puis de tous', async t => {
  const { sung, sing, files } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Max');
  sung.join({ hash: MAX }, { hash: LEA });
  sung.split({ hash: MAX });
  assert.deepEqual([ids(sung.view(MAX)), ids(sung.view(LEA))], [[1], [2]]);
  sung.join({ hash: MAX }, { hash: LEA });
  // L'ancien téléphone s'efface : le nouveau garde tout, et la fiche du bar aussi.
  sung.forget(MAX);
  assert.deepEqual([ids(sung.view(MAX)), ids(sung.view(LEA)), sung.view(LEA).others], [[], [2, 1], 0]);
  assert.deepEqual([(await people(sung))[0].evenings, sung.card({ hash: LEA }).parts], [2, []]);
  sung.forget(LEA, { all: true });
  assert.deepEqual(await people(sung), []);
  assert.deepEqual(files(), ['reunions.json']);
});

test('8 : « Ce n’est pas moi » quand l’autre téléphone s’est effacé : sa part part aussi', async t => {
  const { sung, sing, files } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Max');
  sung.join({ hash: MAX }, { hash: LEA });
  sung.forget(MAX);
  sung.split({ hash: LEA });
  assert.deepEqual(ids(sung.view(LEA)), [2]);
  assert.equal(files().filter(name => name.startsWith('liste-')).length, 1);
});

test('5, 8 : séparée sans aucune chanson, une part s’efface avec le renvoi de son téléphone ; refait, rien ne change ; rechanter ouvre une liste neuve', async t => {
  for (const who of ['bar', 'chanteur']) {
    const { sung, sing, files, clock } = setup(t);
    sing(MAX, 1, 0, 'Max');
    const own = files();
    clock.now = T0 + 7 * DAY;
    sung.join({ hash: MAX }, { hash: NEW, name: 'Maxime' });
    const part = sung.card({ hash: NEW }).parts.find(item => !item.evenings).id;
    const split = () => sung.split(who === 'bar' ? { id: part } : { hash: NEW });
    split();
    assert.deepEqual(files(), [...own, 'reunions.json'].sort(), who);
    assert.deepEqual([ids(sung.view(MAX)), sung.view(NEW), await people(sung)], [[1], { songs: [], others: 0 }, [{ name: 'Max', others: [], evenings: 1, last: '2026-12-01' }]]);
    if (who === 'bar') assert.throws(split, refuse); else split();
    assert.deepEqual(files(), [...own, 'reunions.json'].sort());
    sing(NEW, 2, 7, 'Maxime');
    assert.deepEqual([ids(sung.view(NEW)), sung.evenings(NEW), ids(sung.view(MAX)), sung.card({ hash: NEW }).others], [[2], 1, [1], []]);
  }
  // Séparer la part qui a chanté emporte aussi l'autre ; à trois, les deux qui ont chanté restent ensemble.
  const { sung, sing, files } = setup(t);
  sing(MAX, 1, 0, 'Max');
  sung.join({ hash: MAX }, { hash: NEW, name: 'Maxime' });
  sung.split({ hash: MAX });
  assert.deepEqual([files().length, ids(sung.view(MAX)), sung.view(NEW).songs], [3, [1], []]);
  sing(LEA, 2, 1, 'Léa');
  sung.join({ hash: MAX }, { hash: LEA }); sung.join({ hash: MAX }, { hash: NEW, name: 'Maxime' });
  sung.split({ hash: NEW });
  assert.deepEqual([files().length, ids(sung.view(LEA)), sung.view(NEW).others], [5, [2, 1], 0]);
});

test('ménage : une liste sans chanson ni prénom part si le bar ne l’a réunie à personne', async t => {
  const { sung, sing, files, open } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 0, '');
  sung.undo(LEA, 2, T0, null);
  sung.join({ hash: MAX }, { hash: NEW, name: 'Maxime' });
  const kept = files().filter(name => !name.includes(LEA) && name !== `liste-${sung.card({ hash: LEA }).id}.json`);
  await sung.sweep();
  assert.deepEqual(files(), kept);
  assert.deepEqual(ids(sung.view(NEW)), [1], 'réunie : elle reste');
  // « Séparer » coupé juste après la réunion défaite.
  assert.throws(() => open(failing(2).disk).split({ hash: NEW }));
  await sung.sweep();
  // Elle a un prénom : elle attend sa prochaine venue.
  assert.deepEqual([files().filter(name => /^(liste|tel)-/.test(name)).length, ids(open().view(MAX))], [4, [1]]);
});

test('9 : « Ne plus rien garder » tient les soirs suivants ; garder de nouveau repart de zéro', async t => {
  const { sung, sing, clock, open, files } = setup(t);
  sing(MAX, 1, 0, 'Max');
  sung.refuse(MAX);
  clock.now += 7 * DAY;
  sung.visit(MAX, 'Max');
  assert.equal(sing(MAX, 2, 7, 'Max'), null);
  assert.deepEqual([open().view(MAX), open().evenings(MAX), open().keeps(MAX), open().count(MAX)], [{ songs: [], others: 0, keeps: false }, null, false, 0]);
  assert.deepEqual([await people(sung), files().filter(name => !name.startsWith('refus-'))], [[], []]);
  assert.throws(() => sung.join({ hash: LEA, name: 'Léa' }, { hash: MAX, name: 'Max' }), refuse);
  sung.keep(MAX);
  sing(MAX, 3, 8, 'Max');
  assert.deepEqual([ids(sung.view(MAX)), sung.evenings(MAX)], [[3], 1]);
  // Suivre un lien personnel vaut accord.
  sing(LEA, 4, 8, 'Léa');
  sung.refuse(MAX);
  sung.link(sung.secretOf(LEA), MAX);
  assert.deepEqual([ids(sung.view(MAX)), sung.keeps(MAX)], [[4], true]);
});

test('9 : « Ne plus rien garder » quand le bar les a réunis : l’autre téléphone et le bar ne gardent rien du sien', async t => {
  const { dir, sung, sing, open, files } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Léa');
  sung.join({ hash: MAX }, { hash: LEA });
  sung.refuse(MAX);
  assert.deepEqual([open().view(LEA), await people(open())], [{ songs: [{ ...song(2, T0 + DAY) }], others: 0 }, [{ name: 'Léa', others: [], evenings: 1, last: '2026-12-02' }]]);
  assert.equal(files().filter(name => /^(liste|tel)-/.test(name)).length, 2);
  // Coupé juste après le refus : déjà invisible, et le ménage le finit sans attendre sa venue.
  sing(ZOE, 3, 2, 'Zoé');
  sung.join({ hash: ZOE }, { hash: LEA });
  fs.writeFileSync(path.join(dir, `refus-${ZOE}.json`), '{"refus":true}');
  assert.deepEqual([ids(open().view(LEA)), (await people(open())).map(row => row.name)], [[2], ['Léa']]);
  await open().sweep();
  assert.equal(files().filter(name => /^(liste|tel)-/.test(name)).length, 2);
});

test('9 : ce que dit le refus : la liste est aussi sur un autre téléphone, par le lien ou par le bar', t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Léa');
  sung.join({ hash: MAX }, { hash: LEA });
  const says = ({ others, joined, shared }) => [others, joined, shared];
  assert.deepEqual(says(sung.view(MAX)), [1, true, undefined]);
  sung.link(sung.secretOf(MAX), NEW);
  assert.deepEqual([says(sung.view(MAX)), says(sung.view(LEA))], [[2, true, true], [2, true, undefined]]);
});

test('9 : dernière chanson retirée une à une : la fiche du bar part avec elle', async t => {
  const { sung, sing, files } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(MAX, 2, 1, 'Max');
  sung.remove(MAX, 1);
  assert.equal((await people(sung))[0].evenings, 2);
  sung.remove(MAX, 2);
  assert.deepEqual([await people(sung), files()], [[], []]);
});

test('6 : une fiche ouverte avant une réunion n’efface pas la personne réunie depuis', async t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Léa');
  const shown = sung.card({ hash: MAX });
  sung.join({ hash: MAX }, { hash: LEA });
  assert.throws(() => sung.discard({ id: shown.id }), refuse);
  // Autant de parties qu'avant, mais une autre personne ; ou suivie ailleurs par le lien personnel.
  const parts = () => sung.card({ id: shown.id }).parts.map(item => item.id), first = parts();
  sing(ZOE, 3, 2, 'Zoé');
  sung.split({ id: first[1] });
  sung.join({ id: shown.id }, { hash: ZOE });
  assert.throws(() => sung.discard({ id: shown.id }, first), refuse);
  assert.deepEqual([ids(sung.view(LEA)), ids(sung.view(ZOE))], [[2], [3, 1]]);
  sing(NEW, 4, 3, 'Ana');
  const { id } = sung.card({ hash: NEW });
  sung.link(sung.secretOf(LEA), NEW);
  assert.throws(() => sung.discard({ id }), refuse);
  sung.discard({ hash: LEA });
  sung.discard({ id: shown.id }, parts());
  assert.deepEqual(await people(sung), []);
});

test('10 : lien coupé en route après un autre lien : la personne reste dans la liste', async t => {
  const { sung, sing, open } = setup(t);
  sing(MAX, 1, 0, 'Max'); sung.link(sung.secretOf(MAX), NEW);
  sing(LEA, 2, 1, 'Léa'); sing(ZOE, 3, 2, 'Zoé');
  sung.link(sung.secretOf(LEA), MAX);
  for (const phoneOnly of [MAX, LEA]) sung.forget(phoneOnly);
  assert.throws(() => open(failing(3).disk).link(sung.secretOf(ZOE), NEW));
  assert.deepEqual([ids(open().view(NEW)), (await people(open())).length], [[2, 1], 2]);
});

test('10 : lien personnel puis réunion, et l’inverse ; le lien d’un téléphone n’est jamais donné à l’autre', async t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Max');
  sung.link(sung.secretOf(MAX), NEW);
  sing(LEA, 2, 1, 'Max');
  const [mine, hers] = [sung.secretOf(MAX), sung.secretOf(LEA)];
  sung.join({ hash: LEA }, { hash: NEW });
  assert.deepEqual([sung.secretOf(MAX), sung.secretOf(NEW), sung.secretOf(LEA)], [mine, mine, hers]);
  assert.deepEqual([ids(sung.view(MAX)), sung.view(MAX).others, sung.look(hers).count], [[2, 1], 2, 2]);
  sung.split({ hash: LEA });
  assert.deepEqual([ids(sung.view(NEW)), ids(sung.view(LEA))], [[1], [2]]);

  // Réunis par le bar d'abord ; un troisième, déjà rempli, suit ensuite le lien.
  sung.join({ hash: LEA }, { hash: MAX });
  sing(ZOE, 3, 2, 'Zoé');
  assert.equal(sung.link(hers, ZOE).count, 3);
  for (const hash of [MAX, NEW, LEA, ZOE]) assert.deepEqual([ids(sung.view(hash)), sung.view(hash).others], [[3, 2, 1], 3]);
  assert.equal(sung.secretOf(MAX), mine);
  sung.split({ hash: MAX });
  assert.deepEqual([ids(sung.view(MAX)), ids(sung.view(ZOE))], [[1], [3, 2]]);
  // Le lien réunit pour de bon deux listes que le bar avait réunies.
  sung.join({ hash: MAX }, { hash: LEA });
  sung.link(mine, LEA);
  assert.deepEqual([ids(sung.view(LEA)), sung.view(LEA).joined, sung.secretOf(LEA)], [[3, 2, 1], undefined, mine]);
});

test('10 : au-delà de cinq téléphones par le lien, la part la moins récente redevient seule', t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Max');
  sung.join({ hash: MAX }, { hash: LEA });
  const secret = sung.secretOf(LEA);
  for (const name of ['c', 'd', 'e', 'f']) sung.link(secret, phone(name));
  assert.deepEqual([ids(sung.view(MAX)), sung.view(MAX).joined], [[1], undefined]);
  assert.deepEqual([ids(sung.view(LEA)), sung.view(LEA).others], [[2], 4]);
});

test('11 : le prénom corrigé par le bar prime ; un autre donné ensuite se lit après', async t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Mx');
  sung.rename({ hash: MAX }, 'Max');
  assert.deepEqual((await people(sung))[0].others, ['Mx']);
  sung.visit(MAX, 'Dédé');
  assert.deepEqual(await people(sung), [{ name: 'Max', others: ['Dédé', 'Mx'], evenings: 1, last: '2026-12-01' }]);
  sing(LEA, 2, 0, 'Maxime');
  sung.join({ hash: LEA }, { hash: MAX });
  assert.equal(sung.card({ hash: LEA }).name, 'Max');
  sung.rename({ hash: LEA }, 'Maximilien');
  assert.deepEqual([sung.card({ hash: MAX }).name, sung.card({ hash: LEA }).name], ['Maximilien', 'Maximilien']);
  sung.split({ hash: LEA });
  assert.deepEqual([sung.card({ hash: MAX }).name, sung.card({ hash: LEA }).name], ['Max', 'Maxime']);
  for (let i = 0; i < 8; i++) sung.visit(LEA, `Nom ${i}`);
  assert.deepEqual(sung.card({ hash: LEA }).others, ['Nom 6', 'Nom 5', 'Nom 4', 'Nom 3'], 'cinq prénoms gardés');
});

test('12 : duo annulé : le soir part avec sa seule chanson', async t => {
  const { sung, sing } = setup(t);
  const before = sing(MAX, 1, 0, 'Max');
  sung.undo(MAX, 1, T0, before);
  assert.deepEqual([sung.count(MAX), sung.evenings(MAX), await people(sung)], [0, 1, []]);
  sing(MAX, 1, 0, 'Max');
  const again = sing(MAX, 1, 7, 'Max');
  sung.undo(MAX, 1, T0 + 7 * DAY, again);
  assert.deepEqual([sung.view(MAX).songs[0].at, sung.card({ hash: MAX }).days], [T0, ['2026-12-01']]);
  // Retirée par le chanteur, puis le duo est annulé : le soir part aussi.
  const last = sing(MAX, 2, 8, 'Max');
  sung.remove(MAX, 2);
  sung.undo(MAX, 2, T0 + 8 * DAY, last);
  assert.deepEqual(sung.card({ hash: MAX }).days, ['2026-12-01']);
  // Réunie : sa part perd la chanson, celle de l'autre, qui l'a chantée, la garde.
  const mine = sing(MAX, 3, 9, 'Max'); sing(LEA, 3, 9, 'Léa');
  sung.join({ hash: MAX }, { hash: LEA });
  sung.undo(LEA, 3, T0 + 9 * DAY, null, [MAX]);
  assert.equal(mine, null);
  assert.deepEqual(ids(sung.view(LEA)), [3, 1]);
  sung.split({ hash: LEA });
  assert.deepEqual(ids(sung.view(LEA)), []);
});

test('13 : la place « Solo N » ne laisse pas de prénom', async t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Solo 3'); sing(LEA, 1, 0, '');
  assert.deepEqual(await people(sung), []);
  assert.equal(sung.count(MAX), 1, 'la liste du chanteur, elle, est là');
});

test('14 : deux soirées le même jour, et après minuit : un seul soir', async t => {
  const { sung, clock } = setup(t);
  for (const hours of [-5, 0, 3.5, 6.5]) { clock.now = T0 + hours * HOUR; sung.add(MAX, song(100 + hours * 2, clock.now), 'Max'); }
  assert.deepEqual(sung.card({ hash: MAX }).days, ['2026-12-01']);
  clock.now = T0 + 7.5 * HOUR; // 4 h 30 : un autre jour commence
  assert.equal(sung.evenings(MAX), 2);
});

test('14 : nuit du changement d’heure : 4 h reste la limite du soir, à l’heure du bar', async t => {
  for (const [first, days] of [[Date.UTC(2026, 2, 29, 2, 10), ['2026-03-29']], [Date.UTC(2026, 2, 29, 1, 10), ['2026-03-29', '2026-03-28']], [Date.UTC(2026, 9, 25, 2, 50), ['2026-10-25', '2026-10-24']]]) {
    const { sung } = setup(t);
    sung.add(MAX, song(1, first), 'Max'); sung.add(MAX, song(2, first + HOUR), 'Max');
    assert.deepEqual(sung.card({ hash: MAX }).days, days);
  }
});

test('10, 11 : le lien personnel entre deux fiches réunies garde le prénom corrigé par le bar', async t => {
  const { sung, sing } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Mx');
  sung.join({ hash: MAX }, { hash: LEA });
  sung.rename({ hash: MAX }, 'Maxence');
  sung.link(sung.secretOf(MAX), LEA);
  assert.deepEqual([sung.card({ hash: LEA }).name, (await people(sung)).map(row => row.name)], ['Maxence', ['Maxence']]);
});

test('15 : retour à la v4.11.1, puis de nouveau en avant : aucune chanson perdue', async t => {
  const file = path.join(__dirname, 'fixtures', 'sung-songs-v4.11.1.js'), old = { exports: {} };
  new Function('module', 'require', fs.readFileSync(file, 'utf8'))(old, name => require(name === './durable-write' ? '../lib/durable-write' : name));
  const { dir, sung, sing, clock, open } = setup(t);
  const back = () => old.exports.createSungSongs({ dir, disk: fs, now: () => clock.now });
  // Écrite par la v4.11.1 : sans prénom, elle attend que son téléphone revienne.
  back().add(ZOE, song(1, T0 - DAY)); back().add(ZOE, song(2, T0));
  assert.deepEqual(await people(sung), []);
  sung.visit(ZOE, 'Zoé');
  assert.deepEqual(await people(sung), [{ name: 'Zoé', others: [], evenings: 2, last: '2026-12-01' }]);

  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Max'); sing(NEW, 3, 1, 'Ana');
  sung.join({ hash: MAX }, { hash: LEA });
  sung.refuse(NEW);
  clock.now = T0 + 2 * DAY;
  const earlier = back();
  assert.deepEqual(ids(earlier.view(MAX)), [1]);
  earlier.add(MAX, song(7, clock.now)); earlier.add(NEW, song(8, clock.now));
  await earlier.sweep();
  const again = open();
  assert.deepEqual([ids(again.view(MAX)), ids(again.view(LEA))], [[7, 2, 1], [7, 2, 1]]);
  again.visit(NEW, 'Ana');
  assert.deepEqual([again.view(NEW).keeps, again.evenings(NEW)], [false, null], 'le refus tient');
  again.visit(MAX, 'Max');
  assert.equal(again.card({ hash: MAX }).evenings, 3);
});

test('douze mois : un vieux téléphone réuni reste tant que la personne vient ; puis tout part', async t => {
  const { dir, sung, sing, clock, files } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 1, 'Max'); sing(ZOE, 3, 1, 'Zoé');
  sung.join({ hash: MAX }, { hash: LEA });
  sung.refuse(NEW);
  clock.now = T0 + 300 * DAY; sung.visit(LEA, 'Max');
  clock.now = T0 + 400 * DAY; await sung.sweep();
  assert.deepEqual([ids(sung.view(LEA)), await people(sung)], [[2, 1], [{ name: 'Max', others: [], evenings: 2, last: '2026-12-02' }]]);
  clock.now = Date.now() + 700 * DAY; await sung.sweep();
  assert.deepEqual(files(), ['reunions.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'reunions.json'), 'utf8')), { groups: [] });
});

test('fichier abîmé, disque qui refuse : la partie le dit, le reste marche', async t => {
  const { dir, sung, sing, open, lines } = setup(t);
  sing(MAX, 1, 0, 'Max'); sing(LEA, 2, 0, 'Léa');
  fs.writeFileSync(path.join(dir, `liste-${sung.card({ hash: LEA }).id}.json`), '{"secret":');
  fs.writeFileSync(path.join(dir, 'reunions.json'), 'abîmé');
  const { people: rows, damaged } = await open().everyone();
  assert.deepEqual([rows.map(row => row.name), damaged], [['Max'], 2]);
  const deny = async () => { throw Object.assign(new Error(dir), { code: 'EACCES' }); };
  await assert.rejects(open({ ...fs, promises: { ...fs.promises, readdir: deny } }).everyone(), { code: 'EACCES' });
  const blocked = open({ ...fs, readFileSync: () => { throw Object.assign(new Error(dir), { code: 'EIO' }); } });
  assert.deepEqual([blocked.count(MAX), blocked.evenings(MAX)], [0, null], 'pas de « 1re soirée » inventée');
  assert.ok(lines.length && lines.every(line => !/Max|Léa|[0-9a-f]{12}/.test(line)));
});

test('17 : 2 000 fiches : la liste se lit par petits paquets', async t => {
  const { dir, sung, open } = setup(t);
  fs.mkdirSync(dir, { recursive: true });
  const songs = Array.from({ length: 40 }, (_, i) => song(i + 1, T0 - i * DAY));
  for (let i = 0; i < 2000; i++) {
    const secret = crypto.randomBytes(24).toString('base64url'), id = phone(secret), hash = phone(`t${i}`);
    fs.writeFileSync(path.join(dir, `liste-${id}.json`), JSON.stringify({ secret, phones: [{ hash, seen: T0 }], songs, names: [{ name: `Nom ${i}`, at: T0 }],
      nights: songs.map(({ at }, day) => ({ day: new Date(at).toISOString().slice(0, 10), at: day < 3 ? [at] : [] })) }));
    fs.writeFileSync(path.join(dir, `tel-${hash}.json`), JSON.stringify({ list: id }));
  }
  assert.equal(sung.count(phone('t7')), 40);
  let last = performance.now(), longest = 0;
  const beat = setInterval(() => { const at = performance.now(); longest = Math.max(longest, at - last); last = at; }, 1);
  const from = performance.now(), memory = process.memoryUsage().rss, { people: rows } = await open().everyone(), took = performance.now() - from;
  clearInterval(beat);
  assert.equal(rows.length, 2000);
  t.diagnostic(`liste lue en ${Math.round(took)} ms, plus longue pause ${Math.round(longest)} ms, mémoire +${Math.round((process.memoryUsage().rss - memory) / 1e6)} Mo`);
  assert.ok(longest < 250, `pause de ${Math.round(longest)} ms`);
});
