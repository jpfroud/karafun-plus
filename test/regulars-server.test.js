'use strict';
// « Habitués » (demande du propriétaire du 29 décembre 2026) sur le vrai serveur et le
// faux KaraFun (evening-bar.js). Les soirs passés sont écrits d'avance dans le dossier,
// comme l'application les écrit. Les fiches seules sont dans regulars.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startBar } = require('./evening-bar');
const { createSungSongs } = require('../lib/sung-songs');

const DAY = 24 * 3600 * 1000;
const folder = bar => path.join(bar.dir, 'data', 'deja-chantees');
// Un téléphone déjà venu : une chanson par soir passé, sous ce prénom.
function known(bar, name, ...nights) {
  const phone = bar.phone(), value = crypto.randomBytes(24).toString('base64url');
  const hash = crypto.createHash('sha256').update(value).digest('hex');
  phone.jar.set('karaoke_device', value);
  for (const [days, song] of nights) {
    const at = Date.now() - days * DAY;
    createSungSongs({ dir: folder(bar), disk: fs, now: () => at }).add(hash, { ...song, at }, name);
  }
  return Object.assign(phone, { hash });
}
const read = (bar, params) => bar.http(`/api/staff/regular?${new URLSearchParams({ ...params, key: bar.key })}`);
const card = async (bar, params) => { const answer = await read(bar, params); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body; };
const regulars = async bar => (await bar.http(`/api/staff/regulars?key=${encodeURIComponent(bar.key)}`)).body;
const rows = async bar => (await regulars(bar)).people.map(row => [row.name, row.evenings]).sort();
const act = (bar, route, body) => bar.http(`/api/staff/regular/${route}?key=${encodeURIComponent(bar.key)}`, { body });
const badge = async (bar, id) => (await bar.state()).people.find(p => p.id === id).evenings;
async function sing(bar, phone, person, song, times = 1) {
  await phone.choose(person, song);
  return bar.finished(song, times);
}

test('1, 2, 3, 5, 8 : revenir, changer de téléphone, réunir, redemander une chanson, séparer', async t => {
  const bar = await startBar(t), [a, b, c, d] = bar.songs;
  const old = known(bar, 'Max', [21, a], [14, b], [7, c]);
  assert.deepEqual(await rows(bar), [['Max', 3]]);
  const max = bar.phone(), me = await max.join('1', 'Max');
  assert.equal(await badge(bar, me.id), 1);
  const list = await regulars(bar);
  assert.deepEqual([list.tonight, list.damaged], [[{ person: me.id, name: 'Max' }], 0], 'rien chanté : il peut quand même être choisi');
  assert.deepEqual((await card(bar, { person: me.id })).id, null);
  for (let i = 0; i < 2; i++) assert.equal((await act(bar, 'join', { one: { person: me.id }, other: { id: list.people[0].id } })).status, 200);
  assert.deepEqual(await max.titles(), [c.title, b.title, a.title]);
  assert.deepEqual([await badge(bar, me.id), (await max.state(me)).sung, (await max.list()).joined], [4, 3, true]);
  assert.deepEqual((await regulars(bar)).tonight, []);

  await max.choose(me, (await max.list()).songs[2]);
  await bar.finished(a);
  assert.deepEqual(await old.titles(), [a.title, c.title, b.title]);
  assert.deepEqual(await rows(bar), [['Max', 4]]);
  const both = await card(bar, { person: me.id });
  assert.deepEqual([both.evenings, both.parts.length, both.songs.length], [4, 2, 3]);
  // Même liste que chez le chanteur.
  assert.deepEqual(both.songs, (await max.list()).songs.map(({ songId, title, artist, at }) => ({ songId, title, artist, at })));

  await max.ok('/api/table/sung/split', {});
  assert.deepEqual([await max.titles(), await old.titles(), await badge(bar, me.id)], [[a.title], [c.title, b.title, a.title], 1]);
  assert.deepEqual(await rows(bar), [['Max', 1], ['Max', 3]]);

  // Deux Julie, deux fiches ; revenue sous un autre prénom à une autre table, la même.
  const julie = bar.phone(), other = bar.phone();
  await sing(bar, julie, await julie.join('2', 'Julie'), b);
  await sing(bar, other, await other.join('3', 'Julie'), d);
  assert.equal((await rows(bar)).filter(([name]) => name === 'Julie').length, 2);
  await bar.newEvening();
  const again = await julie.join('4', 'Juju');
  assert.equal(await badge(bar, again.id), 1, 'deux soirées le même jour comptent pour une');
  const seen = await card(bar, { person: again.id });
  assert.deepEqual([seen.name, seen.others], ['Juju', ['Julie']]);
  // Redémarrage au milieu de la soirée.
  await bar.stop(); await bar.start();
  assert.deepEqual([await badge(bar, again.id), await julie.titles()], [1, [b.title]]);
});

test('la liste compte ce soir comme la ligne de la personne : revenue dès l’inscription, et encore une fois partie', async t => {
  const bar = await startBar(t), [a, b] = bar.songs;
  const back = async () => (await regulars(bar)).people.map(row => [row.name, row.evenings, !!row.back]).sort();
  const max = known(bar, 'Max', [7, a]); known(bar, 'Zoé', [7, a]);
  assert.deepEqual(await back(), [['Max', 1, false], ['Zoé', 1, false]]);
  const me = await max.join('1', 'Max');
  assert.equal(await badge(bar, me.id), 2);
  assert.deepEqual(await back(), [['Max', 1, true], ['Zoé', 1, false]]);
  assert.equal((await card(bar, { person: me.id })).evenings, 1, 'sa fiche dit le passé');
  assert.equal((await bar.http(`/api/staff/person/leave?key=${encodeURIComponent(bar.key)}`, { body: { personId: me.id } })).status, 200);
  assert.deepEqual(await back(), [['Max', 1, true], ['Zoé', 1, false]], 'déjà parti');
  // Première venue : la chanson de ce soir n'en fait pas quelqu'un de revenu.
  const lea = bar.phone();
  await sing(bar, lea, await lea.join('2', 'Léa'), b);
  assert.deepEqual((await back()).find(([name]) => name === 'Léa'), ['Léa', 1, false]);
});

test('6, 11 : fiche effacée entre-temps, prénom corrigé, refus dits en clair', async t => {
  const bar = await startBar(t), [a, b] = bar.songs;
  const max = known(bar, 'Mx', [7, a]); known(bar, 'Léa', [7, b]);
  const { people } = await regulars(bar), id = people.find(row => row.name === 'Mx').id, lea = people.find(row => row.name === 'Léa').id;
  assert.equal((await act(bar, 'rename', { id, name: '  Max  ' })).status, 200);
  for (const name of ['', 'x'.repeat(25)]) assert.equal((await act(bar, 'rename', { id, name })).status, 400);
  const me = await max.join('1', 'Dédé');
  assert.deepEqual([(await card(bar, { id })).name, (await card(bar, { id })).others], ['Max', ['Dédé', 'Mx']]);
  assert.equal((await bar.state()).people[0].name, 'Dédé', 'rien ne change chez lui');
  assert.equal((await act(bar, 'erase', { id: lea })).status, 200);
  for (const [route, body] of [['join', { one: { person: me.id }, other: { id: lea } }], ['erase', { id: lea }], ['split', { id: lea }], ['rename', { id: lea, name: 'X' }]]) {
    const answer = await act(bar, route, body);
    assert.deepEqual([answer.status, answer.body.error], [409, 'Cette fiche n’existe plus.'], route);
  }
  assert.equal((await read(bar, { person: 'inconnue' })).status, 409);
  for (const body of [{}, { one: null }, { one: 3, other: [] }, { one: { id: { a: 1 } }, other: { person: {} } }]) assert.ok([400, 409].includes((await act(bar, 'join', body)).status), JSON.stringify(body));
  // Deux pages du bar en même temps : une seule réunion, rien en double.
  known(bar, 'Zoé', [3, b]);
  const zoe = (await regulars(bar)).people.find(row => row.name === 'Zoé').id;
  const both = await Promise.all([act(bar, 'join', { one: { id }, other: { id: zoe } }), act(bar, 'join', { one: { id: zoe }, other: { id } })]);
  assert.deepEqual(both.map(answer => answer.status), [200, 200]);
  assert.deepEqual((await card(bar, { id })).parts.length, 2);
});

test('9 : effacer par le bar, par le chanteur, « Ne plus rien garder » la soirée d’après, puis garder de nouveau', async t => {
  const bar = await startBar(t), [a, b, c] = bar.songs;
  const max = known(bar, 'Max', [7, a]);
  let me = await max.join('1', 'Max');
  assert.deepEqual([(await max.state(me)).keeps, await badge(bar, me.id)], [true, 2]);
  await act(bar, 'erase', { id: (await card(bar, { person: me.id })).id });
  assert.deepEqual([await max.titles(), (await max.state(me)).sung, await badge(bar, me.id)], [[], undefined, 1]);
  await sing(bar, max, me, b);
  assert.deepEqual(await rows(bar), [['Max', 1]]);

  await max.ok('/api/table/sung/keep', { keep: false });
  assert.deepEqual([await max.list(), (await max.state(me)).keeps], [{ songs: [], others: 0, keeps: false }, false]);
  assert.deepEqual([await badge(bar, me.id), await rows(bar), (await regulars(bar)).tonight], [undefined, [], []]);
  await bar.newEvening();
  me = await max.join('2', 'Max');
  await sing(bar, max, me, c);
  assert.deepEqual([await rows(bar), await badge(bar, me.id), (await max.state(me)).keeps], [[], undefined, false]);
  assert.equal((await read(bar, { person: me.id })).status, 409);
  await max.ok('/api/table/sung/keep', { keep: true });
  await sing(bar, max, me, a);
  assert.deepEqual([await max.titles(), await rows(bar)], [[a.title], [['Max', 1]]]);
  await max.ok('/api/table/sung/forget', { all: true });
  assert.deepEqual([await rows(bar), fs.readdirSync(folder(bar)).filter(name => /^(tel|liste)-/.test(name))], [[], []]);
});

test('12, 13 : duo noté puis annulé, chanson trop courte, titre de KaraFun, essai du guide, ami sans téléphone, « Solo N », événement privé', async t => {
  const bar = await startBar(t, { songSeconds: 2.5, minMs: 1200 }), [a, b, c, d] = bar.songs;
  // Essai du guide : aucun prénom gardé.
  await bar.staff('first-steps', { action: 'step', step: 'try' });
  const { trial } = (await bar.state()).firstSteps, [, , table, access] = new URL(trial.url).pathname.split('/');
  const guide = bar.phone(), place = { table: decodeURIComponent(table), access };
  const essai = await guide.ok('/api/table/person', { ...place, name: 'Essai' });
  assert.equal(await badge(bar, essai.id), undefined);
  await bar.staff('first-steps', { action: 'step', step: 'done' }).catch(() => {});

  const max = bar.phone(), lea = bar.phone();
  const me = await max.join('1', 'Max'), friend = await max.join('1', 'Ami', { noPhone: true }), her = await lea.join('2', 'Léa');
  assert.deepEqual([await badge(bar, me.id), await badge(bar, friend.id)], [1, undefined]);
  const passage = await sing(bar, max, me, a);
  await bar.staff('duo-mark', { stageEntryId: passage.id, partnerId: her.id, replace: true });
  assert.deepEqual(await rows(bar), [['Léa', 1], ['Max', 1]]);
  await bar.staff('duo-unmark', { stageEntryId: passage.id });
  assert.deepEqual(await rows(bar), [['Max', 1]], 'le soir de Léa part avec sa seule chanson');
  await sing(bar, max, friend, b);
  assert.deepEqual([await rows(bar), await max.titles()], [[['Max', 1]], [a.title]]);
  await lea.choose(her, c);
  await bar.onStage(c);
  bar.fake.skip();
  await bar.finished(c);
  assert.deepEqual(await rows(bar), [['Max', 1]], 'passée tout de suite');

  const { url } = await bar.staff('private-event', { enabled: true }), event = new URL(url), [, , where, code] = event.pathname.split('/');
  const guest = bar.phone(), seat = { table: where, access: code, ...await guest.ok('/api/table/enter', { table: where, access: code, event: event.searchParams.get('evenement') }) };
  assert.equal(await badge(bar, seat.id), undefined, 'place sans prénom');
  await guest.rename(seat, 'Ana');
  assert.equal(await badge(bar, seat.id), 1);
  await sing(bar, guest, seat, d);
  assert.deepEqual(await rows(bar), [['Ana', 1], ['Max', 1]]);
  assert.ok(!fs.readdirSync(folder(bar)).some(name => /Solo \d|Essai/.test(fs.readFileSync(path.join(folder(bar), name), 'utf8'))));
});

test('table partie pendant sa première chanson : il paraît dans « Habitués », sous son prénom', async t => {
  const bar = await startBar(t, { songSeconds: 3 }), [a] = bar.songs;
  const max = bar.phone(), me = await max.join('1', 'Max');
  await max.choose(me, a);
  await bar.onStage(a);
  await bar.staff('table-left', { id: '1' });
  await bar.finished(a);
  assert.deepEqual(await rows(bar), [['Max', 1]]);
});

test('16 : refusé sans la clé du bar ; absent de chaque autre sortie ; le journal dit le geste, sans prénom', async t => {
  const bar = await startBar(t), [a, b] = bar.songs;
  const max = known(bar, 'Zéphyrin', [7, a]);
  const me = await max.join('1', 'Zaza');
  const { people: [{ id }] } = await regulars(bar);
  for (const headers of [{}, { cookie: `karaoke_device=${max.jar.get('karaoke_device')}` }, { 'x-staff-key': 'faux' }]) {
    for (const route of ['regulars', `regular?id=${id}`]) assert.equal((await bar.http(`/api/staff/${route}`, { headers })).status, 403, route);
    for (const route of ['join', 'split', 'rename', 'erase']) assert.equal((await bar.http(`/api/staff/regular/${route}`, { body: { id, name: 'X' }, headers })).status, 403, route);
  }
  // Refuser ou séparer ne vaut que pour le téléphone qui le demande.
  const stranger = bar.phone();
  for (const [route, body] of [['split', { id }], ['keep', { keep: false, id }], ['forget', { all: true, id }]]) await stranger.ok(`/api/table/sung/${route}`, body);
  for (const [route, body] of [['split', {}], ['keep', { keep: false }]]) await bar.http(`/api/table/sung/${route}`, { body });
  assert.deepEqual([await max.titles(), await rows(bar)], [[a.title], [['Zaza', 1]]]);
  // Port des clients : la clé n'y ouvre rien.
  const open = await fetch(`http://127.0.0.1:${bar.port + 1}/api/staff/regulars?key=${encodeURIComponent(bar.key)}`);
  assert.equal(open.status, 403);
  await sing(bar, max, me, b);
  await act(bar, 'rename', { id, name: 'Zoroastre' });
  // Le prénom d'un autre soir, celui du bar et le nombre de soirées ne sortent que là.
  const secret = /Zéphyrin|Zoroastre|"evenings":\d|deja-chantees|reunions/;
  const state = await max.state(me);
  assert.doesNotMatch(JSON.stringify(state), secret);
  const cookie = await bar.http('/api/ecran/code', { body: {} }), jar = cookie.cookies.map(line => line.split(';')[0]).join('; ');
  await bar.staff('room-screen', { action: 'link', code: cookie.body.code });
  const screen = (await bar.http('/api/ecran', { headers: { cookie: jar } })).body;
  assert.notEqual(screen.code, cookie.body.code, 'écran relié');
  assert.doesNotMatch(JSON.stringify(screen), secret);
  const staff = await bar.state();
  assert.deepEqual(staff.people.map(p => p.evenings), [2]);
  assert.doesNotMatch(JSON.stringify({ ...staff, people: [] }), secret);
  for (const route of ['/api/staff/stats', '/api/staff/stats/evenings', '/api/staff/stats/songs', '/api/staff/stats/export', '/api/staff/report', '/api/staff/previous-evenings']) {
    const answer = await bar.http(`${route}?key=${encodeURIComponent(bar.key)}`);
    assert.doesNotMatch(JSON.stringify(answer.body), /Zéphyrin|Zoroastre|deja-chantees|regulars/, route);
  }
  await bar.newEvening();
  const all = dir => fs.readdirSync(dir, { recursive: true }).map(name => path.join(dir, name)).filter(file => fs.statSync(file).isFile() && !file.includes('deja-chantees'));
  const journal = [];
  for (const file of [...all(path.join(bar.dir, 'data')), ...all(path.join(bar.dir, 'journal'))]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /Zéphyrin|Zoroastre/, file);
    if (/serveur-/.test(file)) journal.push(...text.split('\n').filter(line => line.includes('Habitués')));
  }
  assert.equal(journal.length, 1);
  assert.match(journal[0], /Habitués : un prénom corrigé\.$/m);
});

test('dossier illisible : la partie le dit, la soirée continue ; soirée unique : rien', async t => {
  const bar = await startBar(t), [a, b] = bar.songs;
  known(bar, 'Max', [7, a]);
  const id = (await regulars(bar)).people[0].id;
  fs.writeFileSync(path.join(folder(bar), `liste-${id}.json`), '{');
  assert.deepEqual((await regulars(bar)).damaged, 1);
  fs.rmSync(folder(bar), { recursive: true, maxRetries: 3 });
  fs.writeFileSync(folder(bar), 'occupé');
  const answer = await bar.http(`/api/staff/regulars?key=${encodeURIComponent(bar.key)}`);
  assert.deepEqual([answer.status, answer.body.error], [503, 'Les fiches des habitués ne répondent pas pour le moment. Réessaie dans un instant.']);
  const max = bar.phone();
  await sing(bar, max, await max.join('1', 'Max'), b);
  assert.equal((await bar.http('/readyz')).status, 200);
});

test('soirée unique : ni partie, ni nombre de soirées, ni phrase au chanteur', async t => {
  const bar = await startBar(t, { args: dir => ['--one-night', dir] });
  const max = bar.phone(), me = await max.join('1', 'Max');
  assert.deepEqual([(await bar.state()).regulars, await badge(bar, me.id), (await max.state(me)).keeps], [false, undefined, undefined]);
  assert.equal((await bar.http(`/api/staff/regulars?key=${encodeURIComponent(bar.key)}`)).status, 400);
  await max.ok('/api/table/sung/keep', { keep: false });
  assert.equal(fs.existsSync(folder(bar)), false);
});
