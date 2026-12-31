'use strict';
// Arriver d'un scan, revenir en arrière, ne faire qu'une personne de deux : ce que le client
// et le bar voient quand quelque chose s'y oppose. Le vrai server.js, en mémoire.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startMemoryBar } = require('./bar-en-memoire');
const { phoneKeys } = require('./phone-key');

const NIGHT = rel => /^data\/soiree/.test(rel), LISTS = rel => rel.startsWith('data/deja-chantees');

async function setup(t) {
  const bar = startMemoryBar(t), origin = `http://localhost:${bar.f.PORT}`;
  await bar.staff('settings', { baseUrl: origin });
  // Une table de `headcount` places, et son lien.
  const table = async (id, headcount = 6) => {
    await bar.staff('table', { id, headcount });
    return { table: id, access: new URL((await bar.state()).tables.find(one => one.id === id).url).pathname.split('/').pop() };
  };
  const back = async (phone, at) => { const { status, body } = await phone.http('/api/table/known/back', { body: at }); return { ...at, status, ...body }; };
  const scan = async (phone, id) => back(phone, await bar.table(id));
  const undo = (phone, p) => phone.http('/api/table/known/undo', { body: phone.who(p) });
  const view = (phone, at) => phone.ok(`/api/state?${new URLSearchParams({ table: at.table, access: at.access, ...(at.token ? { token: at.token } : {}) })}`);
  const soloQr = async () => { const url = new URL((await bar.staff('solo-invite', {})).url), [, , id, access] = url.pathname.split('/'); return { table: id, access, invitation: url.searchParams.get('invitation') }; };
  const open = async (phone, qr) => { const { status, body } = await phone.http('/api/table/solo/open', { body: qr }); return { ...qr, status, ...body }; };
  const people = async () => (await bar.state()).people.filter(p => !p.nameRequired).map(p => [p.name, p.tableId, p.active]).sort();
  const seats = async () => (await bar.state()).people.filter(p => p.nameRequired).length;
  const leave = async id => bar.staff('person/leave', { personId: id });
  // Son titre est parti dans KaraFun.
  const send = ids => bar.f.setTracked([{ queueId: 7, sel: { ids, names: ids.map(id => bar.f.sched.people.get(id).name), groups: ids.map(id => bar.f.sched.people.get(id).tableId), song: { ...bar.songs[9], entryId: 'e9' } } }]);
  // KaraFun l'a jouée : ce que fait alors le relevé de sa file.
  const free = () => { bar.f.setTracked([]); bar.f.settleSame(); };
  // « Oui », puis « On te retrouve ».
  const accept = async (phone, p, device) => phone.ok('/api/table/known/keep', { ...phone.who(p), credential: device.create(await phone.ok('/api/table/known/ask', phone.who(p))) });
  const find = async (phone, at, device) => { const options = await phone.ok('/api/table/known/look', { table: at.table, access: at.access });
    return phone.http('/api/table/known/find', { body: { ...at, ...(at.id ? { personId: at.id } : {}), credential: device.get(options) } }); };
  return { bar, origin, table, back, scan, undo, view, soloQr, open, people, seats, leave, send, free, accept, find, keys: () => phoneKeys({ origin }) };
}

test('le disque refuse pendant le scan : la page le dit ; le même scan, refait, le trouve, une seule fois', async t => {
  const { bar, table, back, view, people, soloQr, open, seats } = await setup(t), jp = bar.phone();
  const first = await jp.join('1', 'JP'), two = await table('2');
  bar.disk.refuse = NIGHT;
  const refused = await back(jp, two);
  assert.deepEqual([refused.status, refused.error], [503, 'Sauvegarde impossible : réessaie dans un instant.']);
  bar.disk.refuse = null;
  const again = await back(jp, two);
  assert.deepEqual([again.status, again.id, await people()], [200, first.id, [['JP', '2', true]]]);
  // À la place d'une place « En solo » sans prénom, que son téléphone ne tiendrait plus :
  // il est inscrit quand même, et la place vide disparaît du comptoir.
  const qr = await soloQr(), seat = await open(jp, { ...qr, scan: false });
  assert.equal(seat.nameRequired, true);
  bar.disk.refuse = NIGHT;
  const named = await jp.ok('/api/table/person/rename', { ...jp.who(seat), name: 'JP' });
  bar.disk.refuse = null;
  assert.deepEqual([named.id, named.moved, await seats()], [first.id, true, 0]);
  assert.equal((await open(jp, qr)).id, first.id, 'ce QR est désormais le sien');
  assert.equal((await view(jp, { ...seat, token: named.token })).managedIds[0], first.id);
  assert.deepEqual([await people(), await seats()], [[['JP', 'Comptoir', true]], 0], 'ni deuxième JP, ni place sans prénom oubliée');
  await back(jp, two);
  const other = await soloQr();
  bar.disk.refuse = NIGHT;
  assert.equal((await open(jp, other)).status, 503);
  bar.disk.refuse = null;
  assert.equal((await open(jp, other)).id, first.id, 'son QR « En solo », rescanné, le trouve');
  assert.deepEqual([await people(), await seats()], [[['JP', 'Comptoir', true]], 0]);
});

test('sa chanson est dans KaraFun : il garde sa place et sa page, et passe dès qu’elle est finie', async t => {
  const { bar, back, scan, view, people, seats, table, soloQr, open, send, free } = await setup(t), jp = bar.phone(), ana = bar.phone();
  const me = await jp.join('1', 'JP'), her = await ana.join('1', 'Ana');
  send([me.id, her.id]);
  const at = await table('2');
  assert.equal((await view(jp, at)).direct, 'later');
  const refused = await back(jp, at);
  assert.deepEqual([refused.code, refused.error], ['MOVE_LATER', 'Une chanson est déjà dans KaraFun : ta place suivra juste après.']);
  // « En solo », son prénom écrit : la place ouverte reste la sienne, avec son code.
  const seat = await open(jp, { ...await soloQr(), scan: false });
  const named = await jp.http('/api/table/person/rename', { body: { ...jp.who(seat), name: 'JP' } });
  assert.equal(named.body.code, 'MOVE_LATER');
  assert.deepEqual([await people(), await seats()], [[['Ana', '1', true], ['JP', '1', true]], 1]);
  free();
  const moved = await jp.ok('/api/table/person/rename', { ...jp.who(seat), name: 'JP' });
  assert.deepEqual([moved.id, moved.moved, await people(), await seats()], [me.id, true, [['Ana', '1', true], ['JP', 'Comptoir', true]], 0]);
  assert.equal((await scan(jp, '2')).id, me.id);
});

test('« Ce n’est pas toi ? » : son prénom pris là-bas depuis, il reste ici ; libre, il retrouve sa place ; table refaite, trop tard', async t => {
  const { bar, back, undo, people, table, view } = await setup(t), jp = bar.phone(), ana = bar.phone();
  const small = await table('1', 2), me = await jp.ok('/api/table/person', { ...small, name: 'JP' }), two = await table('2');
  const moved = await back(jp, two), hers = await ana.ok('/api/table/person', { ...small, name: 'JP' });
  const taken = await undo(jp, moved);
  assert.deepEqual([taken.body.code, await people()], ['NAME_TAKEN', [['JP', '1', true], ['JP', '2', true]]]);
  assert.deepEqual((await view(jp, moved)).arrived, { person: me.id, name: 'JP', moved: true }, 'la question reste');
  await ana.rename({ ...small, ...hers }, 'Ana');
  assert.equal((await undo(jp, moved)).status, 200);
  assert.ok((await people()).some(row => row.join() === 'JP,1,true'));
  await bar.newEvening();
  const one = await jp.join('4', 'Lou'), next = await back(jp, await table('5'));
  assert.equal(next.id, one.id);
  bar.f.sched.table('4', false).instance = 'une autre';
  assert.deepEqual([(await undo(jp, next)).body, (await people())], [{ error: 'Trop tard pour revenir en arrière. Vois avec le bar.', code: 'TOO_LATE' }, [['Lou', '5', true]]]);
});

test('noté parti, son scan le ramène avec ses chansons ; « Ce n’est pas toi ? » le remet parti, sans les perdre', async t => {
  const { bar, scan, undo, people, leave, view } = await setup(t), jp = bar.phone();
  const me = await jp.join('1', 'JP');
  await jp.choose(me, bar.songs[0]);
  await leave(me.id);
  const here = await scan(jp, '2');
  assert.deepEqual([here.id, here.songs, await people()], [me.id, 1, [['JP', '2', true]]]);
  assert.equal((await undo(jp, here)).status, 200);
  assert.deepEqual(await people(), [['JP', '1', false]]);
  assert.equal((await view(jp, await bar.table('2'))).direct, undefined, 'le téléphone est à quelqu’un d’autre');
  await bar.staff('person/reactivate', { personId: me.id });
  assert.equal(bar.f.sched.songsOf(bar.f.sched.people.get(me.id)).length, 1);
});

test('événement complet : la place s’ouvre, dit pourquoi, et n’inscrit personne', async t => {
  const { bar, people, seats } = await setup(t), jp = bar.phone();
  await jp.join('1', 'JP');
  await bar.newEvening();
  const url = new URL((await bar.staff('private-event', { enabled: true })).url), qr = { table: 'Comptoir', access: url.pathname.split('/').pop(), event: url.searchParams.get('evenement') };
  for (let i = 0; i < 200; i++) bar.f.sched.join({ tableId: 'Comptoir', name: `Invité ${i}` }).viaEvent = true;
  const seat = await jp.http('/api/table/enter', { body: qr });
  assert.match(seat.body.error || seat.body.refused, /complet/);
  assert.equal((await people()).some(([name]) => name === 'JP'), false);
  // Inscrit à une table, il écrit son prénom sur le QR de l'événement : il y reste.
  bar.f.sched.people.values().next().value.withdrawnAt = Date.now();
  const kim = bar.phone(), at = await kim.join('3', 'Kim'), open = await kim.ok('/api/table/enter', qr);
  assert.equal(open.id, at.id, 'une place libre : elle y passe');
  assert.deepEqual([(await people()).filter(([name]) => name === 'Kim'), await seats()], [[['Kim', 'Comptoir', true]], 0]);
});

// Les deux inscriptions de JP : chacune a chanté, dont un duo ensemble, chacune a un titre en attente.
test('deux inscriptions, une personne : passages, duo, note du bar et chansons des deux ; l’ancienne page dit où elle est passée', async t => {
  const { bar, people, accept, find, keys, view } = await setup(t), brave = bar.phone(), safari = bar.phone(), device = keys(), { sched } = bar.f;
  const jp = await brave.join('1', 'JP'), jean = await safari.join('2', 'Jean-Pierre');
  await accept(brave, jp, device);
  const sing = (ids, i) => { const sel = { ids, song: { ...bar.songs[i], entryId: `e${i}` } }; const entry = sched.recordStage(sel); entry.endedAt = Date.now(); return entry; };
  sing([jp.id], 0); sing([jean.id], 1);
  sing([jean.id, jp.id], 2).staffDuo = { ownerId: jean.id, partnerId: jp.id };
  await brave.choose(jp, bar.songs[3]);
  await safari.choose(jean, bar.songs[4]);
  await bar.staff('person/identify', { personId: jp.id, note: 'veste rouge' });
  assert.equal((await find(safari, jean, device)).body.ask, 'JP');
  assert.equal((await people()).length, 2, 'rien avant sa réponse');
  assert.equal((await safari.ok('/api/table/known/same', { ...safari.who(jean), yes: true })).joined, 'JP');
  const state = await bar.state(), one = state.people.find(p => p.id === jean.id);
  assert.deepEqual([await people(), one.stages.solo, one.stages.duo, one.privateNote], [[['Jean-Pierre', '2', true]], 2, 2, 'veste rouge']);
  assert.ok(state.stageHistory.length === 3 && state.stageHistory.every(item => item.people.every(p => p.id === jean.id)), 'l’historique du bar ne montre plus que lui');
  assert.deepEqual(sched.songsOf(sched.people.get(jean.id)).map(song => song.title), [bar.songs[3].title, bar.songs[4].title]);
  assert.deepEqual((await view(brave, jp)).folded, ['JP'], 'son ancienne page sait que cette inscription est réunie');
});

test('en scène, l’autre ne disparaît pas : réunis à la fin de sa chanson ; « Non » : rien n’est réuni ni redemandé', async t => {
  const { bar, people, accept, find, keys, send, free } = await setup(t), brave = bar.phone(), safari = bar.phone(), device = keys();
  const jp = await brave.join('1', 'JP'), jean = await safari.join('2', 'Jean-Pierre');
  await accept(brave, jp, device);
  await find(safari, jean, device);
  assert.deepEqual(await safari.ok('/api/table/known/same', { ...safari.who(jean), yes: false }), { ok: true });
  assert.equal((await people()).length, 2);
  assert.equal((await safari.http('/api/table/known/same', { body: { ...safari.who(jean), yes: true } })).body.code, 'KEY_REFUSED', 'la question est close');
  await find(safari, jean, device);
  send([jp.id]);
  assert.equal((await safari.ok('/api/table/known/same', { ...safari.who(jean), yes: true })).later, true);
  assert.equal((await people()).length, 2);
  free();
  assert.deepEqual(await people(), [['Jean-Pierre', '2', true]]);
});

test('retrouvé par sa clé : inscrit aussitôt, ou la raison du refus et son prénom ; le disque refuse, rien ne bouge', async t => {
  const { bar, table, people, accept, find, keys, open, soloQr } = await setup(t), old = bar.phone(), device = keys();
  await accept(old, await old.join('1', 'JP'), device);
  await bar.newEvening();
  const at = await table('1', 1), ana = bar.phone();
  await ana.ok('/api/table/person', { ...at, name: 'Ana' });
  const fresh = bar.phone(), full = await find(fresh, at, device);
  assert.deepEqual([full.status, full.body.name, full.body.id], [200, 'JP', undefined]);
  assert.match(full.body.refused, /^Table 1 a déjà 1 chanteur inscrit pour 1 personne\./);
  assert.deepEqual(await people(), [['Ana', '1', true]]);
  await table('1', 3);
  assert.equal((await find(fresh, at, device)).body.name, 'JP');
  assert.deepEqual(await people(), [['Ana', '1', true], ['JP', '1', true]]);
  // Une place « En solo » encore sans prénom, sur un autre navigateur neuf.
  await bar.newEvening();
  const other = bar.phone(), seat = await open(other, await soloQr());
  bar.disk.refuse = LISTS;
  const broken = await find(other, seat, device);
  assert.deepEqual([broken.status, broken.body.error, await people()], [503, 'Ta liste ne répond pas pour le moment. Réessaie dans un instant.', []]);
  bar.disk.refuse = null;
  const found = await find(other, seat, device);
  assert.deepEqual([found.body.name, await people()], ['JP', [['JP', 'Comptoir', true]]]);
});

test('ce navigateur l’a déjà prouvé : un QR de table complète le laisse où il est, et l’amène quand une place se libère', async t => {
  const { bar, table, back, view, people, accept, find, keys, leave } = await setup(t), brave = bar.phone(), safari = bar.phone(), device = keys();
  const jp = await brave.join('1', 'JP');
  await accept(brave, jp, device);
  const small = await table('3', 1), hers = await bar.phone().ok('/api/table/person', { ...small, name: 'Ana' });
  const taken = await find(safari, await table('2'), device);
  assert.equal(taken.body.id, jp.id, 'sa place, reprise par sa clé');
  const kept = await back(brave, small);
  assert.deepEqual([kept.status, kept.id, await people()], [200, jp.id, [['Ana', '3', true], ['JP', '1', true]]]);
  assert.match(kept.place, /^\/t\/1\//, 'sa page l’emmène là où il est');
  await leave(jp.id);
  assert.equal((await view(safari, small)).direct, 'wait');
  await leave(hers.id);
  await table('3', 2);
  assert.equal((await back(brave, small)).id, jp.id);
  assert.ok((await people()).some(row => row.join() === 'JP,3,true'));
});

test('« Je suis toujours là » : pas à la place d’un autre, pas à une table complète, deux fois sans effet', async t => {
  const { bar, table, people, leave } = await setup(t), jp = bar.phone(), at = await table('1', 1);
  const me = { ...at, ...await jp.ok('/api/table/person', { ...at, name: 'JP' }) }, call = (phone, body) => phone.http('/api/table/person/return', { body: { ...at, ...body } });
  await leave(me.id);
  assert.equal((await call(bar.phone(), { personId: me.id })).body.code, 'PERSON_ACCESS');
  assert.equal((await call(jp, { personId: 'personne' })).body.code, 'NO_PERSON');
  await table('1', 2);
  const others = [await bar.phone().ok('/api/table/person', { ...at, name: 'Ana' })];
  bar.f.sched.table('1', false).headcount = 1;
  const full = await call(jp, { personId: me.id });
  assert.deepEqual([full.status === 200, (await people()).find(([name]) => name === 'JP')[2]], [false, false]);
  await leave(others[0].id);
  bar.f.sched.table('1', false).headcount = 2;
  assert.equal((await call(jp, { personId: me.id })).body.returned, true);
  assert.deepEqual([(await call(jp, { personId: me.id })).body.songs, (await people()).filter(([name]) => name === 'JP')], [0, [['JP', '1', true]]]);
});

test('« Habitués » : refus dits en clair ; un disque qui refuse n’efface ni ne renomme rien', async t => {
  const { bar } = await setup(t), jp = bar.phone(), ana = bar.phone(), key = encodeURIComponent(bar.key);
  const post = (route, body) => bar.http(`/api/staff/regular/${route}?key=${key}`, { body });
  await jp.join('1', 'JP');
  const her = await ana.join('1', 'Ana');
  // Chacun a chanté un autre soir.
  const hash = phone => require('node:crypto').createHash('sha256').update(phone.jar.get('karaoke_device')).digest('hex');
  for (const [phone, name, i] of [[jp, 'JP', 0], [ana, 'Ana', 1]]) bar.f.sungSongs.add(hash(phone), { songId: bar.songs[i].songId, title: bar.songs[i].title, artist: 'A', at: Date.now() - 9 * 86400000 }, name);
  await bar.newEvening();
  const at = await jp.join('1', 'JP');
  const rows = async () => (await bar.staff('regulars')).people.map(row => [row.name, !!row.back]).sort();
  assert.deepEqual(await rows(), [['Ana', false], ['JP', true]]);
  assert.equal((await post('rename', { person: her.id, name: 'Anna' })).body.error, 'Rien n’est gardé pour cette personne.');
  assert.equal((await post('rename', { person: at.id, name: '  ' })).body.error, 'Indique un prénom.');
  assert.match((await post('rename', { person: at.id, name: 'x'.repeat(80) })).body.error, /^Prénom limité à \d+ caractères\.$/);
  bar.disk.refuse = LISTS;
  const broken = await post('rename', { person: at.id, name: 'Jean-Pierre' });
  assert.deepEqual([broken.status, broken.body.error], [503, 'Les fiches des habitués ne répondent pas pour le moment. Réessaie dans un instant.']);
  bar.disk.refuse = null;
  assert.deepEqual(await rows(), [['Ana', false], ['JP', true]]);
  assert.equal((await post('rename', { person: at.id, name: 'Jean-Pierre' })).status, 200);
  assert.deepEqual(await rows(), [['Ana', false], ['Jean-Pierre', true]]);
  assert.equal((await bar.http('/api/staff/regulars')).status, 403);
});

test('téléphone prêté puis rendu : l’emprunteur garde sa place, le propriétaire retrouve la sienne en donnant son prénom', async t => {
  const { bar, scan, undo, people, view } = await setup(t), phone = bar.phone();
  const lea = await phone.join('1', 'Léa');
  await phone.choose(lea, bar.songs[0]);
  assert.equal((await undo(phone, await scan(phone, '2'))).status, 200);
  const bob = await phone.join('2', 'Bob');
  await phone.choose(bob, bar.songs[1]);
  assert.equal((await phone.list()).songs.length, 0, 'Bob ne voit pas les chansons de Léa');
  const three = await bar.table('3');
  assert.equal((await view(phone, three)).usualName, undefined, 'aucun prénom écrit d’avance');
  assert.equal((await scan(phone, '3')).code, 'KEY_REFUSED');
  assert.equal((await phone.join('3', 'Léa')).id, lea.id);
  assert.deepEqual(await people(), [['Bob', '2', true], ['Léa', '3', true]]);
  assert.equal((await scan(phone, '1')).id, lea.id, 'rendu : ses scans la suivent de nouveau');
});
