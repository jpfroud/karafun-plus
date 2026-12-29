'use strict';
// « Déjà chantées » (lib/sung-songs.js) : les listes seules, sur un vrai
// dossier. Les seize cas de la mission sur le vrai serveur sont dans
// sung-songs-server.test.js et sung-songs-screens.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSungSongs } = require('../lib/sung-songs');

const DAY = 24 * 3600 * 1000;
const phone = name => crypto.createHash('sha256').update(name).digest('hex');
const [MAX, LEA, ZOE] = ['max', 'lea', 'zoe'].map(phone);
const song = (songId, at, title = `Titre ${songId}`) => ({ songId, title, artist: `Artiste ${songId}`, at });
const T0 = Date.UTC(2026, 11, 1, 20);

function setup(t, { disk = fs, enabled = true, start = T0 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deja-chantees-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const dir = path.join(root, 'deja-chantees'), lines = [];
  const clock = { now: start };
  const open = (over = disk) => createSungSongs({ dir, disk: over, log: line => lines.push(line), enabled: () => enabled, now: () => clock.now });
  return { dir, lines, clock, open, sung: open(), files: () => fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [] };
}
const titles = view => view.songs.map(item => item.title);

test('une chanson par ligne, la plus récente en haut, relue par un autre démarrage', t => {
  const { sung, open } = setup(t);
  assert.equal(sung.count(MAX), 0);
  assert.equal(sung.add(MAX, song(1, T0)), null);
  assert.equal(sung.add(MAX, song(2, T0 + 5)), null);
  assert.equal(sung.add(MAX, song(1, T0 + 9)).at, T0);
  assert.equal(sung.count(MAX), 2);
  assert.equal(sung.count(LEA), 0);
  assert.deepEqual(open().view(MAX), { songs: [song(1, T0 + 9), song(2, T0 + 5)], others: 0 });
  assert.deepEqual(open().view(LEA), { songs: [], others: 0 });
});

test('correction du bar : la chanson reprend sa date d’avant, ou part ; rechantée depuis, elle reste', t => {
  const { sung } = setup(t);
  sung.add(MAX, song(1, T0));
  const before = sung.add(MAX, song(1, T0 + 9));
  sung.undo(MAX, 1, T0 + 9, before);
  assert.equal(sung.view(MAX).songs[0].at, T0);
  sung.undo(MAX, 1, T0 + 9, null);
  assert.equal(sung.count(MAX), 1);
  sung.undo(MAX, 1, T0, null);
  assert.equal(sung.count(MAX), 0);
  sung.undo(LEA, 1, T0, null);
});

test('cent une chansons : la plus ancienne part', t => {
  const { sung } = setup(t);
  for (let i = 1; i <= 101; i++) sung.add(MAX, song(i, T0 + i));
  const { songs } = sung.view(MAX);
  assert.equal(songs.length, 100);
  assert.equal(songs[0].songId, 101);
  assert.equal(songs.at(-1).songId, 2);
});

test('rien d’autre dans les fichiers : numéro, titre, artiste, date, empreintes, secret, prénom et soir', t => {
  const { sung, dir, files } = setup(t);
  sung.add(MAX, { ...song(1, T0), singer: 'Autre', table: '7' }, 'Max');
  const [list, link] = files();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, list), 'utf8'));
  assert.deepEqual(Object.keys(saved), ['secret', 'phones', 'songs', 'names', 'nights']);
  assert.deepEqual([saved.names, saved.nights], [[{ name: 'Max', at: T0 }], [{ day: '2026-12-01', at: [T0] }]]);
  assert.deepEqual(saved.songs, [song(1, T0)]);
  assert.deepEqual(saved.phones, [{ hash: MAX, seen: T0 }]);
  assert.equal(link, `tel-${MAX}.json`);
  assert.ok(saved.secret.length >= 32);
});

test('relier un téléphone neuf : la même liste des deux côtés, dans les deux sens', t => {
  const { sung } = setup(t);
  sung.add(MAX, song(1, T0));
  const secret = sung.secretOf(MAX);
  assert.deepEqual(sung.look(secret), { count: 1, songs: [song(1, T0)] });
  assert.equal(sung.count(LEA), 0, 'regarder ne relie rien');
  assert.deepEqual(sung.link(secret, LEA), { count: 1 });
  assert.deepEqual(sung.link(secret, LEA), { count: 1 });
  assert.deepEqual(sung.view(LEA), { songs: [song(1, T0)], others: 1 });
  sung.add(LEA, song(2, T0 + 1));
  assert.equal(sung.count(MAX), 2);
  assert.equal(sung.secretOf(LEA), secret, 'le secret ne change jamais');
  sung.remove(MAX, 1);
  assert.deepEqual(titles(sung.view(LEA)), ['Titre 2']);
});

test('deux listes réunies : date la plus récente, l’ancien lien mène à la même, deux fois ne change rien', t => {
  const { sung, open } = setup(t);
  sung.add(MAX, song(1, T0)); sung.add(MAX, song(2, T0 + 1));
  sung.add(LEA, song(1, T0 + 5)); sung.add(LEA, song(3, T0 + 2));
  sung.link(sung.secretOf(LEA), ZOE);
  const secret = sung.secretOf(MAX), old = sung.secretOf(LEA);
  sung.link(secret, LEA);
  const joined = [song(1, T0 + 5), song(3, T0 + 2), song(2, T0 + 1)];
  sung.link(secret, LEA);
  sung.link(old, LEA);
  for (const one of [MAX, LEA, ZOE]) assert.deepEqual(open().view(one), { songs: joined, others: 2 });
  assert.equal(sung.look(old).count, 3);
  assert.equal(sung.secretOf(ZOE), secret);
});

test('sixième téléphone : le plus anciennement vu part, et repart d’une liste neuve', t => {
  const { sung, clock } = setup(t);
  sung.add(MAX, song(1, T0));
  const secret = sung.secretOf(MAX);
  const others = ['a', 'b', 'c', 'd', 'e'].map(phone);
  for (const one of others) { clock.now += 1000; sung.link(secret, one); }
  assert.equal(sung.count(MAX), 0);
  assert.equal(sung.view(others[4]).others, 4);
  sung.add(MAX, song(9, clock.now));
  assert.deepEqual(titles(sung.view(MAX)), ['Titre 9']);
  assert.equal(sung.count(others[0]), 1);
});

test('tout effacer : la liste reste sur l’autre téléphone ; au dernier, plus rien et un lien mort', async t => {
  const { sung, files } = setup(t);
  sung.add(MAX, song(1, T0));
  const secret = sung.secretOf(MAX);
  sung.add(LEA, song(2, T0));
  sung.link(secret, LEA);
  sung.forget(MAX);
  assert.equal(sung.count(MAX), 0);
  assert.deepEqual(sung.view(LEA).others, 0);
  assert.equal(sung.count(LEA), 2);
  sung.forget(LEA); sung.forget(LEA);
  assert.equal(sung.look(secret), null);
  assert.equal(sung.link(secret, LEA), null);
  await sung.sweep();
  assert.deepEqual(files(), []);
});

test('empreinte ou lien mal formé : rien, et aucun fichier', t => {
  const { sung, files } = setup(t);
  for (const bad of [null, undefined, '', '../../server', '..', 'A'.repeat(64), 'a'.repeat(5000), 42, {}, ['a']]) {
    assert.equal(sung.add(bad, song(1, T0)), null);
    assert.equal(sung.count(bad), 0);
    assert.deepEqual(sung.view(bad), { songs: [], others: 0 });
    assert.equal(sung.secretOf(bad), null);
    assert.equal(sung.look(bad), null);
    assert.equal(sung.link(bad, MAX), null);
    sung.visit(bad); sung.forget(bad); sung.remove(bad, 1); sung.undo(bad, 1, T0, null);
  }
  for (const bad of [null, {}, song('x', T0), song(0, T0), { ...song(1, T0), title: ' ' }, song(1, NaN)]) sung.add(MAX, bad);
  assert.deepEqual(files(), []);
  sung.add(MAX, song(1, T0));
  assert.equal(sung.link(sung.secretOf(MAX), '../x'), null);
  assert.equal(sung.look(sung.secretOf(MAX).slice(0, 20)), null);
});

test('douze mois sans venir : tout part ; une visite relance pour douze mois', async t => {
  const { sung, clock, files, dir } = setup(t);
  sung.add(MAX, song(1, T0)); sung.add(LEA, song(2, T0));
  sung.link(sung.secretOf(LEA), ZOE);
  clock.now = T0 + 300 * DAY;
  sung.visit(MAX);
  await sung.sweep();
  assert.equal(files().length, 5);
  clock.now = T0 + 366 * DAY;
  fs.writeFileSync(path.join(dir, `liste-${phone('abime')}.json`), '{coupé');
  fs.writeFileSync(path.join(dir, `tel-${MAX}.json.tmp`), '{');
  const yearsAgo = new Date(T0 - 400 * DAY);
  for (const name of [`liste-${phone('abime')}.json`, `tel-${MAX}.json.tmp`]) fs.utimesSync(path.join(dir, name), yearsAgo, yearsAgo);
  await sung.sweep();
  assert.equal(sung.count(MAX), 1);
  assert.equal(sung.count(LEA), 0);
  assert.equal(files().length, 2);
});

test('une visite le même jour n’écrit rien', t => {
  let writes = 0;
  const disk = { ...fs, renameSync: (...args) => { writes++; return fs.renameSync(...args); } };
  const { sung, clock } = setup(t, { disk });
  sung.add(MAX, song(1, T0));
  const before = writes;
  clock.now += DAY - 1; sung.visit(MAX); sung.visit(LEA);
  assert.equal(writes, before);
  clock.now += 1; sung.visit(MAX);
  assert.equal(writes, before + 1);
});

test('fichier abîmé : liste absente, une seule ligne sans l’empreinte, la suivante repart', t => {
  const { sung, dir, files, lines, open } = setup(t);
  sung.add(MAX, song(1, T0));
  for (const damage of ['', '{"secret":', '[]', 'null', '{"list":"../../x"}', JSON.stringify({ secret: 'x'.repeat(32), phones: [], songs: [] })]) {
    for (const name of files().filter(name => name.startsWith('liste-'))) fs.writeFileSync(path.join(dir, name), damage);
    const again = open();
    assert.equal(again.count(MAX), 0);
    assert.deepEqual(again.view(MAX).songs, []);
    again.add(MAX, song(2, T0));
    assert.deepEqual(titles(again.view(MAX)), ['Titre 2']);
  }
  fs.writeFileSync(path.join(dir, `tel-${MAX}.json`), '{');
  assert.equal(open().count(MAX), 0);
  assert.ok(lines.length > 0);
  assert.ok(lines.every(line => !/[0-9a-f]{12}/.test(line)));
});

test('renvois en cercle : aucune liste, et rien ne tourne sans fin', t => {
  const { sung, dir } = setup(t);
  fs.mkdirSync(dir);
  const [a, b] = [phone('A'), phone('B')];
  fs.writeFileSync(path.join(dir, `liste-${a}.json`), JSON.stringify({ list: b }));
  fs.writeFileSync(path.join(dir, `liste-${b}.json`), JSON.stringify({ list: a }));
  fs.writeFileSync(path.join(dir, `tel-${MAX}.json`), JSON.stringify({ list: a }));
  assert.equal(sung.count(MAX), 0);
});

test('disque plein : erreur pour l’appelant, liste d’avant intacte ; lecture refusée : jamais une liste neuve', t => {
  const { sung, open, lines } = setup(t);
  sung.add(MAX, song(1, T0));
  const fail = code => () => { throw Object.assign(new Error(`${code}: tel-${MAX}.json`), { code }); };
  const full = open({ ...fs, writeFileSync: fail('ENOSPC') });
  assert.throws(() => full.add(MAX, song(2, T0)), { code: 'ENOSPC' });
  assert.throws(() => full.link(full.secretOf(MAX), LEA), { code: 'ENOSPC' });
  assert.deepEqual(titles(open().view(MAX)), ['Titre 1']);
  const locked = open({ ...fs, readFileSync: fail('EACCES') });
  assert.throws(() => locked.add(MAX, song(2, T0)), { code: 'EACCES' });
  let reads = 0;
  const once = open({ ...fs, readFileSync: () => { reads++; return fail('EACCES')(); } });
  assert.equal(once.count(MAX), 0); assert.equal(once.count(MAX), 0);
  assert.equal(reads, 1, 'pas une lecture refusée à chaque appel');
  once.visit(MAX);
  assert.deepEqual(titles(open().view(MAX)), ['Titre 1']);
  assert.ok(lines.length > 0 && lines.every(line => !line.includes(MAX) && /EACCES/.test(line)));
});

test('liste pleine : la correction du bar rend aussi la chanson qui en était sortie', t => {
  const { sung } = setup(t);
  for (let i = 1; i <= 100; i++) sung.add(MAX, song(i, T0 + i));
  const all = sung.view(MAX);
  const before = sung.add(MAX, song(500, T0 + 500));
  sung.undo(MAX, 500, T0 + 500, JSON.parse(JSON.stringify(before)));
  assert.deepEqual(sung.view(MAX), all);
});

test('duo corrigé après la réunion de leurs deux listes : la chanson reste à qui l’a chantée', t => {
  const { sung } = setup(t);
  sung.add(MAX, song(1, T0));
  const before = sung.add(LEA, song(1, T0));
  sung.link(sung.secretOf(MAX), LEA);
  sung.undo(LEA, 1, T0, before, [MAX]);
  assert.deepEqual(titles(sung.view(MAX)), ['Titre 1']);
  sung.undo(LEA, 1, T0, before);
  assert.deepEqual(titles(sung.view(MAX)), []);
});

test('réunion coupée après la première écriture : le geste refait la termine', t => {
  const { sung, open } = setup(t);
  sung.add(MAX, song(1, T0)); sung.add(LEA, song(2, T0 + 1));
  const secret = sung.secretOf(MAX), old = sung.secretOf(LEA), tablet = phone('tablette de Léa');
  sung.link(old, tablet);
  for (const stop of [1, 2]) {
    let writes = 0;
    const cut = open({ ...fs, renameSync: (...args) => { if (++writes > stop) throw Object.assign(new Error('coupé'), { code: 'EIO' }); return fs.renameSync(...args); } });
    assert.throws(() => cut.link(secret, LEA), { code: 'EIO' });
    assert.ok(open().view(LEA).songs.some(item => item.songId === 2), 'sa chanson n’est jamais perdue');
    if (stop === 2) break;
  }
  open().link(secret, LEA);
  assert.deepEqual(titles(open().view(MAX)), ['Titre 2', 'Titre 1']);
  assert.deepEqual(open().view(LEA), open().view(MAX));
  assert.deepEqual(open().view(tablet), open().view(MAX), 'l’autre téléphone de l’ancienne liste suit');
  assert.equal(open().look(old).count, 2, 'l’ancien lien mène à la liste réunie');
});

test('démonstration et soirée unique : rien n’est gardé ni montré', t => {
  const { sung, files } = setup(t, { enabled: false });
  assert.equal(sung.add(MAX, song(1, T0)), null);
  assert.equal(sung.count(MAX), 0);
  assert.deepEqual(files(), []);
});

test('beaucoup de téléphones : la mémoire reste bornée, le compte ne relit pas le disque', t => {
  let reads = 0;
  const disk = { ...fs, readFileSync: (...args) => { reads++; return fs.readFileSync(...args); } };
  const { sung } = setup(t, { disk });
  sung.add(MAX, song(1, T0));
  for (let i = 0; i < 2500; i++) sung.count(phone(`t${i}`));
  sung.count(MAX);
  const before = reads;
  for (let i = 0; i < 1000; i++) assert.equal(sung.count(MAX), 1);
  for (let i = 600; i < 2500; i++) sung.count(phone(`t${i}`));
  assert.equal(reads, before);
  sung.count(phone('t0'));
  assert.ok(reads > before, 'le plus ancien compte est sorti de la mémoire');
});
