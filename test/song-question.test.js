'use strict';
// « Déjà venu ici ? » (demande du propriétaire du 30 décembre 2026) : reconnaître
// quelqu'un sur un autre navigateur par une chanson qu'il a chantée ou demandée dans ce
// bar. Le tirage et les essais seuls, puis le vrai serveur et le faux KaraFun.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createSongQuestion, nameKey, titleKey, FAMOUS } = require('../lib/song-question');
const { createSungSongs } = require('../lib/sung-songs');
const { startBar, until } = require('./evening-bar');

const DAY = 24 * 3600 * 1000;
const phone = n => n.toString(16).padStart(64, '0');
const songs = (...titles) => titles.map(title => ({ title, artist: 'X' }));

test('tirage : un titre propre à chaque personne, trois au plus, les autres jamais chantés par aucune ; les mêmes titres sur tous les téléphones', () => {
  for (let i = 0; i < 40; i++) {
    const q = createSongQuestion();
    const people = [songs('Zombie', 'Africa'), songs('Africa', 'Belle'), songs('Africa', 'Toxic'), songs('Dancing Queen')].map(list => ({ songs: list }));
    people[0].others = songs('Wonderwall');
    const { titles, who } = q.draw('jp', people, songs('Zombie', 'Mamma Mia (live)', 'Au bar'));
    assert.equal(titles.length, 6);
    assert.equal(new Set(titles.map(titleKey)).size, 6);
    assert.deepEqual(who.filter(index => index !== null).sort(), [0, 1, 2]);
    who.forEach((index, i) => {
      if (index !== null) return assert.ok(people[index].songs.some(song => song.title === titles[i].title));
      assert.ok(!['Zombie', 'Africa', 'Belle', 'Toxic', 'Dancing Queen', 'Wonderwall'].includes(titles[i].title), titles[i].title);
    });
    assert.ok(!titles.some(song => song.title === 'Africa'), 'chacune a un titre à elle');
    assert.deepEqual(['Mamma Mia (live)', 'Au bar'].filter(title => titles.some(song => song.title === title)).length, 2, 'ceux du bar d’abord');
    assert.deepEqual(q.draw('jp', people, songs('Au bar', 'Mamma Mia (live)', 'Zombie')), { titles, who });
  }
  // Un seul titre, partagé : à la dernière venue. Personne, aucun titre : pas de question.
  const q = createSongQuestion();
  assert.deepEqual(q.draw('jp', [{ songs: songs('Africa') }, { songs: songs('Africa') }], []).who.filter(index => index !== null), [0]);
  assert.equal(q.draw('jp', [], songs('Africa')), null);
  assert.equal(q.draw('jp', [{ songs: [] }], songs('Africa')), null);
  assert.equal(new Set(FAMOUS.map(titleKey)).size, FAMOUS.length);
  assert.deepEqual(['Jean-Pierre', 'JEAN PIERRE', ' Zoé ', 'J.P.'].map(nameKey), ['jean pierre', 'jean pierre', 'zoe', 'j p']);
});

test('essais : deux mauvaises réponses par téléphone, cinq prénoms, douze par prénom ; gardés avec la soirée, une ligne abîmée oubliée', () => {
  const q = createSongQuestion(), drawn = { titles: songs('A', 'B'), who: [null, 0] }, refs = [{ list: phone(9), person: null }];
  const ask = (hash, name = 'JP') => { q.tried(hash, name); return q.show(hash, name, drawn, refs); };
  assert.equal(ask(phone(1)).left, 2);
  assert.equal(q.miss(phone(1)), 1);
  assert.deepEqual(q.again(phone(1), 'jp'), { titles: drawn.titles, left: 1 });
  const saved = JSON.parse(JSON.stringify(q.snapshot())), later = createSongQuestion();
  later.restore(saved);
  assert.deepEqual(later.shown(phone(1)), q.shown(phone(1)));
  assert.deepEqual(later.draw('jp', [{ songs: songs('Z') }], []), q.draw('jp', [{ songs: songs('Z') }], []));
  assert.equal(later.miss(phone(1)), 0);
  assert.deepEqual([later.shown(phone(1)), later.canAsk(phone(1)), later.allows(phone(1), 'Léa')], [null, false, false]);
  // « Aucune » : plus demandé tout seul, encore à la demande.
  ask(phone(2)); q.none(phone(2));
  assert.deepEqual([q.allows(phone(2), 'JP'), q.allows(phone(2), 'JP', { again: true })], [false, true]);
  for (const name of ['a', 'b', 'c', 'd']) q.tried(phone(2), name);
  assert.deepEqual([q.allows(phone(2), 'a'), q.allows(phone(2), 'f')], [true, false]);
  for (let n = 10; n < 21; n++) { ask(phone(n)); q.miss(phone(n)); }
  assert.equal(q.allows(phone(30), 'JP'), false, 'prénom épuisé pour tous');
  for (const bad of [null, 3, { secret: 'x' }, { secret: phone(1), askers: [[1, 2], [phone(3), { shown: { name: 'x', titles: [1], who: [] } }]], wrong: 'x' }]) later.restore(bad);
  assert.equal(later.shown(phone(3)), null);
});

// ------------------------------------------------------------------ les listes gardées
function store(t) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'reconnaitre-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return { dir, open: (now = Date.now) => createSungSongs({ dir, disk: fs, now }) };
}
const song = (n, at = Date.now()) => ({ songId: n, title: `Titre ${n}`, artist: 'X', at });

test('téléphone reconnu par une chanson : il lit et ajoute, sans date, sans rien enlever aux autres', t => {
  const { open } = store(t), sung = open(), [jp, new_, third] = [1, 2, 3].map(phone);
  sung.add(jp, song(1), 'JP'); sung.add(jp, song(2), 'JP');
  const [id] = sung.listsOf(jp);
  assert.deepEqual(sung.adopt(id, new_, 'Jean-Pierre'), { count: 2 });
  const view = sung.view(new_);
  assert.deepEqual([view.asked, view.songs.map(row => Object.keys(row).join())], [true, ['songId,title,artist', 'songId,title,artist']]);
  assert.equal(sung.secretOf(new_), null, 'pas de lien personnel');
  assert.throws(() => sung.remove(new_, 1), /Seul le téléphone/);
  sung.add(new_, song(3), 'Autre');
  assert.deepEqual([sung.count(jp), sung.card({ hash: jp }).name, sung.card({ hash: jp }).others.sort()], [3, 'JP', ['Autre', 'Jean-Pierre']]);
  // Le prénom de la fiche reste ; cinq prénoms gardés, aucun n'est poussé dehors.
  for (const name of ['P1', 'P2', 'P3', 'P4']) sung.visit(new_, name);
  sung.add(new_, song(4), 'P5');
  assert.ok(sung.card({ hash: jp }).others.includes('Jean-Pierre'));
  assert.equal(sung.card({ hash: jp }).name, 'JP');
  // « Effacer partout », « Ce n'est pas moi », « Ne plus rien garder » : lui seul s'en va.
  for (const act of [() => sung.forget(new_, { all: true }), () => sung.split({ hash: new_ }), () => sung.refuse(new_)]) {
    act();
    assert.deepEqual([sung.count(new_), sung.count(jp)], [0, 4]);
    sung.keep(new_);
    assert.ok(sung.adopt(id, new_, 'JP'));
  }
  // Le lien personnel, ouvert ici, lui rend tout.
  sung.link(sung.secretOf(jp), new_);
  assert.deepEqual([sung.view(new_).asked, sung.secretOf(new_)], [undefined, sung.secretOf(jp)]);
  // Cinq vrais téléphones : aucun ne part pour un sixième.
  for (const n of [4, 5, 6]) sung.link(sung.secretOf(jp), phone(n));
  assert.equal(sung.adopt(id, third, 'JP'), null);
  assert.equal(sung.adopt(phone(77), third, 'JP'), null);
});

test('fiches connues : par n’importe quel prénom gardé, la dernière venue d’abord ; ni refus, ni fiche effacée', async t => {
  const { open } = store(t);
  open(() => Date.now() - 9 * DAY).add(phone(1), song(1, Date.now() - 9 * DAY), 'Zoé');
  const sung = open();
  sung.add(phone(1), song(2), 'Zozo');
  open(() => Date.now() - 2 * DAY).add(phone(2), song(3), 'ZOE');
  sung.add(phone(3), song(4), 'Zoé'); sung.refuse(phone(3));
  const find = name => sung.known(other => nameKey(other) === nameKey(name));
  const { people, pool } = await find('zoé');
  assert.deepEqual(people.map(row => row.id), [sung.listsOf(phone(1))[0], sung.listsOf(phone(2))[0]]);
  assert.deepEqual(pool.map(row => row.title).sort(), ['Titre 1', 'Titre 2', 'Titre 3']);
  sung.forget(phone(2));
  assert.equal((await find('Zoé')).people.length, 1);
  assert.equal((await find('Max')).people.length, 0);
  assert.equal(sung.anyone(), true);
});

test('retour à la v4.11.1 : sa liste et ses téléphones restent, seul le repère « reconnu par une chanson » se perd', t => {
  const { dir, open } = store(t), sung = open();
  sung.add(phone(1), song(1), 'JP'); sung.adopt(sung.listsOf(phone(1))[0], phone(2), 'JP');
  const fixture = { exports: {} };
  new Function('module', 'require', fs.readFileSync(path.join(__dirname, 'fixtures', 'sung-songs-v4.11.1.js'), 'utf8'))(fixture,
    name => require(name === './durable-write' ? '../lib/durable-write' : name));
  const old = fixture.exports.createSungSongs({ dir, disk: fs });
  assert.deepEqual([old.count(phone(1)), old.count(phone(2))], [1, 1]);
  old.add(phone(2), song(2));
  assert.deepEqual([open().count(phone(1)), open().count(phone(2))], [2, 2]);
});

// ------------------------------------------------------------------ la soirée
// Un habitué, son téléphone resté chez lui.
function regular(bar, name, ...rows) {
  const value = crypto.randomBytes(24).toString('base64url'), home = bar.phone();
  home.jar.set('karaoke_device', value);
  const hash = crypto.createHash('sha256').update(value).digest('hex');
  for (const [days, item] of rows) {
    const at = Date.now() - days * DAY;
    createSungSongs({ dir: path.join(bar.dir, 'data', 'deja-chantees'), disk: fs, now: () => at }).add(hash, { ...item, at }, name);
  }
  return home;
}
const ask = (p, at, more = { auto: true }) => p.ok('/api/table/known/ask', { ...p.who(at), ...more });
const answer = (p, at, index, more = {}) => p.http('/api/table/known/answer', { body: { table: at.table, access: at.access, ...(at.id ? { personId: at.id, token: at.token } : {}), index, ...more } });
const at = (question, title) => question.titles.findIndex(item => item.title === title);
const wrong = (question, ...mine) => question.titles.findIndex(item => !mine.includes(item.title));
const present = async bar => (await bar.state()).people.filter(p => p.active).map(p => p.name).sort();
const leave = (bar, p) => bar.staff('person/leave', { personId: p.id });

test('un habitué sur un autre navigateur : sa chanson le relie à sa fiche, deux erreurs et c’est fini', async t => {
  const bar = await startBar(t), [a, b, c] = bar.songs;
  const home = regular(bar, 'Zoé', [21, a], [7, b]);
  regular(bar, 'Max', [5, c]);
  const other = bar.phone(), me = await other.solo('zoe');
  await until(async () => (await other.state(me)).known, 'le bar connaît quelqu’un');
  const { question } = await ask(other, me);
  assert.deepEqual([question.left, question.titles.length, Object.keys(question).sort()], [2, 6, ['left', 'titles']]);
  assert.deepEqual([...new Set(question.titles.flatMap(Object.keys))].sort(), ['artist', 'title'], 'rien ne dit laquelle est la sienne');
  assert.equal(question.titles.filter(item => [a.title, b.title].includes(item.title)).length, 1);
  assert.equal((await ask(other, me)).question, null, 'elle ne s’ouvre seule qu’une fois');
  const found = await answer(other, me, question.titles.findIndex(item => [a.title, b.title].includes(item.title)));
  assert.deepEqual([found.status, found.body], [200, { found: true, count: 2 }]);
  assert.deepEqual(await other.titles(), [b.title, a.title]);
  assert.equal((await bar.state()).people.find(p => p.id === me.id).evenings, 3);
  assert.equal((await other.state(me)).known, undefined);
  assert.equal((await other.http('/api/table/sung/link')).status, 400);
  assert.equal((await other.http('/api/table/sung/remove', { body: { songId: a.songId } })).status, 409);
  await other.ok('/api/table/sung/forget', { all: true });
  assert.deepEqual(await home.titles(), [b.title, a.title]);

  // Un farceur : deux erreurs, puis plus rien, même sous un autre prénom.
  const joker = bar.phone(), him = await joker.solo('MAX');
  const { question: his } = await ask(joker, him);
  const first = await answer(joker, him, wrong(his, c.title));
  assert.deepEqual(first.body, { found: false, left: 1 });
  assert.deepEqual((await answer(joker, him, wrong(his, c.title))).body, { found: false, left: 0 });
  assert.deepEqual((await answer(joker, him, at(his, c.title))).body, { found: false, left: 0 }, 'la bonne, trop tard');
  assert.equal((await ask(joker, him, { name: 'Zoé' })).question, null);
  assert.equal((await joker.state(him)).known, undefined);

  // Inconnu : pas de question ; présent ce soir sur son téléphone : pas de question.
  const nobody = bar.phone(), ida = await nobody.solo('Ida');
  assert.equal((await ask(nobody, ida)).question, null);
  await home.join('4', 'Zoé');
  assert.equal((await ask(nobody, ida, { name: 'Zoé' })).question, null);
  assert.equal((await nobody.http('/api/table/known/ask', { body: { ...nobody.who(ida), name: ' ' } })).status, 400);
});

test('homonymes : un titre pour chacune, et chaque titre mène à sa fiche ; celle qui est là ce soir n’est pas proposée', async t => {
  const bar = await startBar(t), [a, b] = bar.songs;
  const first = regular(bar, 'Zoé', [21, a]);
  regular(bar, 'Zoé', [7, b]);
  const [one, two, three] = [bar.phone(), bar.phone(), bar.phone()];
  const [p1, p2, p3] = [await one.join('1', 'Zoé'), await two.join('2', 'Zoé'), await three.join('3', 'Zoé')];
  const q1 = (await ask(one, p1)).question, q2 = (await ask(two, p2)).question;
  assert.deepEqual(q2, q1);
  assert.ok(at(q1, a.title) >= 0 && at(q1, b.title) >= 0);
  assert.equal((await answer(one, p1, at(q1, b.title))).body.count, 1);
  assert.deepEqual(await one.titles(), [b.title]);
  // Sa fiche est maintenant présente à la table 1 : la même réponse, ailleurs, ne la donne plus.
  assert.deepEqual((await answer(two, p2, at(q2, b.title))).body, { found: false, left: 0 });
  const q3 = (await ask(three, p3)).question;
  assert.deepEqual([at(q3, a.title) >= 0, at(q3, b.title)], [true, -1]);
  await first.join('4', 'Zoé');
  assert.deepEqual((await answer(three, p3, at(q3, a.title))).body, { found: false, left: 0 });
});

test('même soirée, noté parti : la question à la place du refus, il reprend sa place ; « Aucune » demande l’initiale', async t => {
  const bar = await startBar(t, { minMs: 60000 }), [a, b] = bar.songs;
  const brave = bar.phone(), jp = await brave.solo('JP');
  await brave.choose(jp, a);
  await bar.finished(a); // trop court pour « Déjà chantées » : aucune fiche
  await leave(bar, jp);
  const safari = bar.phone(), url = new URL((await bar.staff('solo-invite', {})).url), [, , table, access] = url.pathname.split('/');
  const place = { table, access, ...await safari.ok('/api/table/solo/open', { table, access, invitation: url.searchParams.get('invitation') }) };
  const name = () => safari.http('/api/table/person/rename', { body: { ...safari.who(place), name: 'JP' } });
  const refused = await name();
  assert.deepEqual([refused.status, refused.body.code, refused.body.question.titles.length], [400, 'NAME_TAKEN', 6]);
  const { question } = refused.body;
  assert.ok(at(question, a.title) >= 0);
  assert.deepEqual((await answer(safari, place, -1)).body, { ok: true });
  const again = await name();
  assert.deepEqual([again.body.code, again.body.question], ['NAME_TAKEN', undefined]);

  // Un autre navigateur : la même question, les mêmes titres ; le redémarrage n'y change rien.
  const chrome = bar.phone(), u = new URL((await bar.staff('solo-invite', {})).url);
  const mine = { table, access, ...await chrome.ok('/api/table/solo/open', { table, access, invitation: u.searchParams.get('invitation') }) };
  const taken = await chrome.http('/api/table/person/rename', { body: { ...chrome.who(mine), name: 'jp' } });
  assert.deepEqual(taken.body.question.titles, question.titles);
  await bar.stop(); await bar.start();
  const back = await answer(chrome, mine, at(question, a.title), { name: 'jp' });
  assert.deepEqual([back.status, back.body.found, back.body.id, back.body.name], [200, true, jp.id, 'jp']);
  assert.notEqual(back.body.token, jp.token);
  const row = (await bar.state()).people.find(p => p.id === jp.id);
  assert.deepEqual([row.active, row.sung, await present(bar)], [true, 1, ['Solo 1', 'jp']]);
  assert.equal((await bar.state()).people.some(p => p.id === mine.id), false, 'la place neuve a disparu');
  const now = { table, access, ...back.body };
  await chrome.choose(now, b);
  assert.equal((await chrome.state(now)).managedIds[0], jp.id);
  // L'ancien navigateur : ni jeton, ni téléphone actuel.
  assert.ok((await brave.http('/api/table/song', { body: { ...brave.who(jp), song: b } })).status >= 400);
});

test('à une table et sous un autre prénom : la place neuve encore vide laisse la sienne ; une place qui a demandé un titre la garde', async t => {
  const bar = await startBar(t, { minMs: 60000, autoplay: false }), [a, b, c] = bar.songs;
  const brave = bar.phone(), jp = await brave.join('1', 'JP');
  await brave.choose(jp, a);
  await leave(bar, jp);
  const safari = bar.phone(), me = await safari.join('1', 'Jean-Pierre');
  assert.equal((await ask(safari, me)).question, null);
  assert.equal((await safari.state(me)).known, true);
  const { question } = await ask(safari, me, { name: 'J P' });
  assert.equal(question, null, '« J P » n’est pas « JP »');
  const { question: his } = await ask(safari, me, { name: 'jp' });
  const back = await answer(safari, me, at(his, a.title));
  assert.deepEqual([back.body.found, back.body.id, back.body.name], [true, jp.id, 'Jean-Pierre']);
  assert.deepEqual((await bar.state()).people.map(p => [p.name, p.active]), [['Jean-Pierre', true]], 'une seule ligne');

  // Table complète : la personne partie reprend sa place, sans en prendre une de plus.
  await leave(bar, { id: jp.id });
  await bar.staff('table', { id: '1', headcount: 1 });
  const chrome = bar.phone();
  const refused = await chrome.http('/api/table/person', { body: { table: me.table, access: me.access, name: 'Jean-Pierre' } });
  assert.equal(refused.body.code, 'NAME_TAKEN');
  const again = await answer(chrome, { table: me.table, access: me.access }, at(refused.body.question, a.title), { name: 'Jean-Pierre' });
  assert.equal(again.body.id, jp.id);
  // Sans téléphone : jamais de question.
  await leave(bar, { id: jp.id });
  const alone = await bar.phone().http('/api/table/person', { body: { table: me.table, access: me.access, name: 'Jean-Pierre', noPhone: true } });
  assert.deepEqual([alone.body.code, alone.body.question], ['NAME_TAKEN', undefined]);

  // Il a déjà demandé un titre sous sa place neuve, et rien n'est gardé de l'autre.
  const fox = bar.phone(), new_ = await fox.join('2', 'Léa');
  await fox.choose(new_, b);
  await leave(bar, new_);
  const late = bar.phone(), l2 = await late.join('2', 'Léa B.');
  await late.choose(l2, c);
  assert.equal((await ask(late, l2, { name: 'Léa' })).question, null);
});

test('« Ne plus rien garder », ou soirée unique : ni ligne, ni question', async t => {
  const bar = await startBar(t), [a] = bar.songs;
  regular(bar, 'Zoé', [7, a]);
  const other = bar.phone(), me = await other.solo('Zoé');
  await other.ok('/api/table/sung/keep', { keep: false });
  assert.deepEqual([(await ask(other, me)).question, (await other.state(me)).known], [null, undefined]);
});

test('icône de l’écran d’accueil et QR personnel rouvert ailleurs : la liste suit ; une reprise par code, non', async t => {
  const bar = await startBar(t), [a] = bar.songs;
  const brave = regular(bar, 'Zoé', [7, a]);
  const me = await brave.join('1', 'Zoé');
  // Brave donne sa place à Safari, puis l'icône part de Safari.
  const { code } = await brave.ok('/api/table/phone/link', { table: me.table, access: me.access, tokens: [me.token] });
  const icon = bar.phone();
  await icon.ok(`/api/state?${new URLSearchParams({ table: me.table, access: me.access, suite: code })}`);
  assert.equal((await icon.titles()).length, 0);
  await icon.ok('/api/table/known/icon', icon.who(me));
  assert.deepEqual([await icon.titles(), await brave.titles()], [[a.title], [a.title]]);

  const friend = bar.phone(), share = await bar.staff('person/share', { personId: me.id });
  const claimed = { ...me, ...await friend.ok('/api/table/person/claim', { table: me.table, access: me.access, personId: me.id, code: share.code }) };
  await friend.ok('/api/table/known/icon', friend.who(claimed));
  assert.equal((await friend.titles()).length, 0, 'le téléphone d’un ami');

  // « C'est bien toi ? », sur son propre QR personnel.
  const url = new URL((await bar.staff('solo-invite', {})).url), [, , table, access] = url.pathname.split('/'), key = url.searchParams.get('invitation');
  const max = regular(bar, 'Max', [7, a]);
  const place = { table, access, ...await max.ok('/api/table/solo/open', { table, access, invitation: key }) };
  await max.rename(place, 'Max');
  const second = bar.phone();
  await second.ok('/api/table/person/claim', { table, access, key });
  assert.deepEqual(await second.titles(), [a.title]);
});
