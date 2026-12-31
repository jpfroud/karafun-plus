'use strict';
// Un navigateur qui a déjà servi à s'inscrire scanne un QR, et la personne est inscrite
// sans rien écrire ni toucher (demande du propriétaire du 31 décembre 2026) : le vrai
// serveur, le faux KaraFun, soirée après soirée.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startBar } = require('./evening-bar');

async function setup(t) {
  const bar = await startBar(t, { autoplay: false });
  const read = async (phone, at) => phone.ok(`/api/state?${new URLSearchParams({ table: at.table, access: at.access, ...(at.token ? { token: at.token } : {}) })}`);
  const scan = async (phone, id) => { const at = await bar.table(id); return { ...at, ...await phone.http('/api/table/known/back', { body: at }).then(({ status, body }) => ({ status, ...body })) }; };
  const soloQr = async () => { const url = new URL((await bar.staff('solo-invite', {})).url), [, , table, access] = url.pathname.split('/'); return { table, access, invitation: url.searchParams.get('invitation') }; };
  const solo = async (phone, qr, more = {}) => ({ ...qr, status: 200, ...await phone.ok('/api/table/solo/open', { ...qr, ...more }) });
  const undo = (phone, p) => phone.http('/api/table/known/undo', { body: phone.who(p) });
  const people = async () => (await bar.state()).people.filter(p => !p.nameRequired).map(p => [p.name, p.tableId, p.active]).sort();
  const person = async name => (await bar.state()).people.find(p => p.name === name && p.active);
  return { bar, read, scan, solo, soloQr, undo, people, person };
}

test('soirée suivante : un QR de table, un QR « En solo », un QR d’événement ; connu dès sa première inscription, sans avoir chanté', async t => {
  const { bar, read, scan, solo, soloQr, people } = await setup(t), jp = bar.phone(), lea = bar.phone(), tom = bar.phone();
  await jp.join('1', 'JP'); await lea.solo('Léa'); await tom.join('1', 'Tom');
  assert.deepEqual((await bar.staff('regulars')).people || [], [], 'une liste sans chanson ne se montre pas dans « Habitués »');
  await bar.newEvening();
  const at = await bar.table('2'), before = await read(jp, at);
  assert.deepEqual([before.direct, before.usualName], ['ready', 'JP']);
  assert.deepEqual(await people(), [], 'regarder la page n’inscrit personne');
  const here = await scan(jp, '2');
  assert.deepEqual([here.status, here.name, here.returned], [200, 'JP', true]);
  assert.deepEqual((await read(jp, here)).arrived, { person: here.id, name: 'JP' });
  assert.equal((await scan(jp, '2')).id, here.id, 'un seul envoi, même refait');
  const seat = await solo(lea, await soloQr());
  assert.deepEqual([seat.nameRequired, seat.name], [false, 'Léa']);
  const url = new URL((await bar.staff('private-event', { enabled: true })).url), access = url.pathname.split('/').pop();
  const event = url.searchParams.get('evenement');
  const entered = await tom.ok('/api/table/enter', { table: 'Comptoir', access, event });
  assert.deepEqual([entered.nameRequired, entered.name], [false, 'Tom']);
  assert.deepEqual(await people(), [['JP', '2', true], ['Léa', 'Comptoir', true], ['Tom', 'Comptoir', true]]);
});

test('page rouverte ou rechargée : personne n’est inscrit, le prénom est écrit d’avance', async t => {
  const { bar, read, solo, soloQr, people } = await setup(t), jp = bar.phone();
  await jp.solo('JP');
  await bar.newEvening();
  const qr = await soloQr(), seat = await solo(jp, qr, { scan: false });
  assert.equal(seat.nameRequired, true);
  assert.equal((await read(jp, seat)).usualName, 'JP');
  assert.deepEqual(await people(), []);
});

test('même soirée, un autre QR : une seule personne, sa place suit avec ses chansons', async t => {
  const { bar, read, scan, solo, soloQr, people, person } = await setup(t), jp = bar.phone();
  const first = await jp.solo('JP');
  await jp.choose(first, bar.songs[0]);
  const { createdAt } = await person('JP');
  const one = await scan(jp, '1');
  assert.deepEqual([one.status, one.id], [200, first.id]);
  assert.deepEqual((await read(jp, one)).arrived, { person: first.id, name: 'JP', moved: true });
  assert.equal((await person('JP')).createdAt, createdAt);
  assert.deepEqual(await people(), [['JP', '1', true]]);
  const two = await scan(jp, '2');
  assert.deepEqual([two.id, await people()], [first.id, [['JP', '2', true]]]);
  // Son attente et sa chanson.
  assert.ok(JSON.stringify(await read(jp, two)).includes(bar.songs[0].title));
  const back = await solo(jp, await soloQr());
  assert.deepEqual([back.id, await people()], [first.id, [['JP', 'Comptoir', true]]]);
  // Son ancien QR « En solo » rescanné depuis une table.
  await scan(jp, '1');
  const old = await solo(jp, { table: first.table, access: first.access, invitation: back.invitation });
  assert.deepEqual([old.id, await people()], [first.id, [['JP', 'Comptoir', true]]]);
});

test('les personnes sans téléphone suivent si la table a la place, sinon elles restent', async t => {
  const { bar, scan, people } = await setup(t), jp = bar.phone();
  const one = await jp.join('1', 'JP');
  await jp.ok('/api/table/person', { table: '1', access: one.access, name: 'Mamie', noPhone: true });
  assert.equal((await scan(jp, '2')).others.length, 1);
  assert.deepEqual(await people(), [['JP', '2', true], ['Mamie', '2', true]]);
  await bar.table('3');
  await bar.staff('table', { id: '3', headcount: 1 });
  const at = { table: '3', access: new URL((await bar.state()).tables.find(x => x.id === '3').url).pathname.split('/').pop() };
  const small = await jp.ok('/api/table/known/back', at);
  assert.deepEqual([small.stay, await people()], [['Mamie'], [['JP', '3', true], ['Mamie', '2', true]]]);
});

test('« Ce n’est pas toi ? » : tout redevient comme avant, et la personne suivante est une inconnue', async t => {
  const { bar, read, scan, solo, soloQr, undo, people } = await setup(t), jp = bar.phone();
  await jp.solo('JP');
  const moved = await scan(jp, '1');
  assert.equal((await undo(bar.phone(), moved)).status !== 200, true, 'jamais depuis un autre téléphone');
  assert.equal((await undo(jp, moved)).status, 200);
  assert.deepEqual(await people(), [['JP', 'Comptoir', true]]);
  await bar.newEvening();
  const fresh = await scan(jp, '1');
  assert.equal((await undo(jp, fresh)).status, 200);
  assert.deepEqual(await people(), []);
  const view = await read(jp, await bar.table('1'));
  assert.deepEqual([view.direct, view.usualName], [undefined, undefined]);
  assert.equal((await scan(jp, '1')).code, 'KEY_REFUSED');
  const other = await jp.join('1', 'Zoé');
  await jp.choose(other, bar.songs[0]);
  assert.equal((await jp.list()).songs.length, 0);
  await bar.newEvening();
  const again = await solo(jp, await soloQr());
  assert.equal(again.name, 'JP', 'le prénom habituel n’a pas changé');
  // Sur une place « En solo », le prénom vide reste sur le même QR.
  const empty = await undo(jp, again);
  assert.deepEqual([empty.status, !!empty.body.id, await people()], [200, true, []]);
  await jp.rename({ ...again, ...empty.body }, 'Zoé');
  assert.deepEqual(await people(), [['Zoé', 'Comptoir', true]]);
});

test('après sa première chanson, plus de retour en arrière', async t => {
  const { bar, read, scan, undo } = await setup(t), jp = bar.phone();
  await jp.join('1', 'JP');
  await bar.newEvening();
  const here = await scan(jp, '1');
  await jp.choose(here, bar.songs[0]);
  assert.equal((await read(jp, here)).arrived, undefined);
  assert.equal((await undo(jp, here)).body.code, 'TOO_LATE');
});

test('la table le refuse : table complète, prénom pris', async t => {
  const { bar, read, scan, people } = await setup(t), jp = bar.phone(), other = bar.phone();
  await jp.join('1', 'JP');
  await bar.newEvening();
  await bar.staff('table', { id: '5', headcount: 1 });
  const url = new URL((await bar.state()).tables.find(x => x.id === '5').url), at = { table: '5', access: url.pathname.split('/').pop() };
  await other.ok('/api/table/person', { ...at, name: 'Ana' });
  assert.equal((await read(jp, at)).direct, 'wait');
  assert.equal((await jp.http('/api/table/known/back', { body: at })).body.code, 'TABLE_FULL');
  await bar.staff('table', { id: '5', headcount: 2 });
  assert.equal((await read(jp, at)).direct, 'ready');
  await bar.phone().join('2', 'JP');
  assert.equal((await scan(jp, '2')).code, 'NAME_TAKEN');
  assert.deepEqual(await people(), [['Ana', '5', true], ['JP', '2', true]]);
  // Déjà inscrit ailleurs, son prénom pris ici : il en écrit un autre, et reste la même personne.
  const five = await jp.ok('/api/table/known/back', at);
  const taken = await scan(jp, '2');
  assert.deepEqual([taken.code, taken.me], ['NAME_TAKEN', true]);
  const table2 = await bar.table('2');
  assert.equal((await jp.ok('/api/join', { ...table2, name: 'JP F.', me: true })).id, five.id);
  assert.deepEqual(await people(), [['Ana', '5', true], ['JP F.', '2', true], ['JP', '2', true]]);
});

test('téléphone inconnu, « Ne plus rien garder », deuxième prénom : rien d’automatique', async t => {
  const { bar, read, scan, people } = await setup(t), jp = bar.phone(), neuf = bar.phone();
  assert.equal((await scan(neuf, '1')).code, 'KEY_REFUSED');
  await jp.join('1', 'JP');
  await jp.ok('/api/table/sung/keep', { ...await bar.table('1'), keep: false });
  await bar.newEvening();
  const view = await read(jp, await bar.table('1'));
  assert.deepEqual([view.direct, view.usualName], [undefined, undefined]);
  assert.equal((await scan(jp, '1')).code, 'KEY_REFUSED');
  assert.deepEqual(await people(), []);
});

test('inscription à la main au même prénom, ailleurs : la même personne', async t => {
  const { bar, people } = await setup(t), jp = bar.phone(), first = await jp.join('1', 'JP');
  assert.equal((await jp.join('2', 'JP')).id, first.id);
  assert.deepEqual(await people(), [['JP', '2', true]]);
});

test('une liste partagée par le lien personnel : chaque téléphone garde son prénom', async t => {
  const { bar, scan, people } = await setup(t), jp = bar.phone(), bob = bar.phone();
  const one = await jp.join('1', 'JP');
  await jp.choose(one, bar.songs[0]);
  const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
  const hash = phone => crypto.createHash('sha256').update(phone.jar.get('karaoke_device')).digest('hex');
  await bob.join('1', 'Bob');
  const lists = require('../lib/sung-songs').createSungSongs({ dir: path.join(bar.dir, 'data', 'deja-chantees'), disk: fs });
  lists.link(lists.secretOf(hash(jp)), hash(bob));
  await bar.newEvening();
  assert.equal((await scan(jp, '1')).name, 'JP');
  assert.notEqual((await scan(bob, '1')).name, 'JP', 'jamais le prénom de l’autre');
  assert.equal((await people()).filter(([name]) => name === 'JP').length, 1);
});

// Relecture : qui peut être inscrit ou déplacé sans le vouloir, ou à la place d'un autre.
test('partie, son prénom pris là-bas : refus, et elle reste partie ; « Léa B. » est la même personne, « Bob » non', async t => {
  const { bar, scan, people } = await setup(t), lea = bar.phone();
  const first = await lea.join('1', 'Léa');
  await lea.choose(first, bar.songs[0]);
  await bar.phone().join('2', 'Léa');
  await bar.staff('person/leave', { personId: first.id });
  const refused = await scan(lea, '2');
  assert.deepEqual([refused.code, refused.me], ['NAME_TAKEN', true]);
  assert.deepEqual(await people(), [['Léa', '1', false], ['Léa', '2', true]]);
  const at = await bar.table('2');
  assert.notEqual((await lea.ok('/api/join', { ...at, name: 'Bob', me: true })).id, first.id, 'un tout autre prénom : quelqu’un d’autre');
  assert.equal((await people()).find(([name, table]) => name === 'Léa' && table === '1')[2], false);
  await bar.newEvening();
  const again = await lea.join('1', 'Léa');
  await bar.phone().join('2', 'Léa');
  assert.equal((await scan(lea, '2')).code, 'NAME_TAKEN');
  assert.equal((await lea.ok('/api/join', { ...await bar.table('2'), name: 'Léa B.', me: true })).id, again.id);
});

test('jamais Mamie à la place de JP ; une personne reprise par code ne suit pas ; les personnes parties restent', async t => {
  const { bar, scan, solo, soloQr, people, person } = await setup(t), jp = bar.phone(), zoe = bar.phone();
  const one = await jp.join('1', 'JP');
  await jp.ok('/api/table/person', { table: '1', access: one.access, name: 'Mamie', noPhone: true });
  await solo(jp, await soloQr());
  await bar.staff('person/leave', { personId: (await person('JP')).id });
  assert.equal((await scan(jp, '3')).name, 'JP');
  assert.deepEqual(await people(), [['JP', '3', true], ['Mamie', '1', true]]);

  await bar.newEvening();
  const me = await jp.join('1', 'JP'), her = await zoe.join('1', 'Zoé'), gone = await bar.phone().join('1', 'Max');
  await bar.staff('person/leave', { personId: gone.id });
  const { code } = await zoe.ok('/api/table/person/share', zoe.who(her));
  await jp.ok('/api/table/person/claim', { table: '1', access: me.access, personId: her.id, code });
  assert.equal((await scan(jp, '2')).id, me.id);
  assert.deepEqual(await people(), [['JP', '2', true], ['Max', '1', false], ['Zoé', '1', true]]);
  await jp.join('1', 'JP');
  await bar.staff('person/leave', { personId: her.id });
  await scan(jp, '2');
  assert.deepEqual(await people(), [['JP', '2', true], ['Max', '1', false], ['Zoé', '1', false]]);
});

test('téléphone prêté puis rendu : le scan ne déplace ni l’emprunteur ni sa propriétaire ; chacun redonne son prénom', async t => {
  const { bar, scan, undo, people } = await setup(t), phone = bar.phone();
  const lea = await phone.join('1', 'Léa');
  assert.equal((await undo(phone, await scan(phone, '2'))).status, 200);
  const bob = await phone.join('2', 'Bob');
  await scan(phone, '3');
  assert.deepEqual(await people(), [['Bob', '2', true], ['Léa', '1', true]]);
  assert.equal((await phone.join('3', 'Bob')).id, bob.id, 'Bob écrit le sien : sa place suit');
  await scan(phone, '4');
  assert.deepEqual(await people(), [['Bob', '3', true], ['Léa', '1', true]], 'le téléphone reste prêté');
  assert.equal((await phone.join('4', 'Léa')).id, lea.id, 'Léa redonne le sien');
  await scan(phone, '5');
  assert.deepEqual(await people(), [['Bob', '3', true], ['Léa', '5', true]]);
});

test('« Jonathan » n’est pas « Jo » qui précise son prénom', async t => {
  const { bar, scan } = await setup(t), phone = bar.phone(), jo = await phone.join('1', 'Jo');
  await bar.phone().join('2', 'Jo');
  assert.equal((await scan(phone, '2')).code, 'NAME_TAKEN');
  assert.notEqual((await phone.ok('/api/join', { ...await bar.table('2'), name: 'Jonathan', me: true })).id, jo.id);
});
