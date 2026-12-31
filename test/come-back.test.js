'use strict';
// Rescanner un QR du bar, c'est être de retour (demande du propriétaire du 30 décembre
// 2026 : marqué « parti », son nouveau QR le refusait). Vrai serveur, faux KaraFun
// (evening-bar.js). Le disque qui refuse est dans solo-access-routes.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startBar, until } = require('./evening-bar');

const personOf = async (bar, id) => (await bar.state()).people.find(p => p.id === id);
const leave = (bar, id) => bar.staff('person/leave', { personId: id });
async function invitation(bar) {
  const url = new URL((await bar.staff('solo-invite', {})).url), [, , table, access] = url.pathname.split('/');
  return { table, access, invitation: url.searchParams.get('invitation') };
}
const scan = (phone, qr, more = {}) => phone.http('/api/table/solo/open', { body: { ...qr, ...more } });
const refused = (answer, code, text) => assert.deepEqual([answer.status, answer.body.code, answer.body.error], [403, code, text]);
const SOLO_LEFT = 'Tu es noté parti. Si tu es là, demande un nouveau QR au bar.';

test('en solo : un QR neuf, ou le sien sur son téléphone, ramène la personne partie, passages gardés', async t => {
  const bar = await startBar(t), [a, b] = bar.songs, phone = bar.phone();
  const first = await invitation(bar), opened = (await scan(phone, first)).body, me = { ...first, ...opened };
  await phone.rename(me, 'JP');
  await phone.choose(me, a);
  await bar.finished(a);
  await phone.choose(me, b); // à la fin de la file ou déjà partie : elle s'en va avec lui
  const before = await personOf(bar, me.id);
  assert.ok(before.sung >= 1);
  await leave(bar, me.id);

  // Page rouverte sans nouveau scan : rien ne change, et elle dit quoi faire.
  refused(await scan(phone, first, { scan: false }), 'PERSON_LEFT', SOLO_LEFT);
  refused(await phone.http('/api/table/song', { body: { ...phone.who(me), song: b } }), 'PERSON_LEFT', SOLO_LEFT);

  const next = await invitation(bar), back = await scan(phone, next);
  assert.deepEqual([back.status, back.body.id, back.body.token, back.body.returned, back.body.name], [200, me.id, me.token, true, 'JP']);
  const now = await personOf(bar, me.id);
  assert.deepEqual([now.active, now.sung >= 1, now.songCount], [true, true, 1]);
  assert.equal((await bar.state()).soloInvitations.length, 0, 'le QR neuf a servi');
  assert.equal((await phone.state(me)).tablePeople[0].songs[0].songId, b.songId, 'sa chanson l’attendait');
  assert.ok((await bar.state()).log.some(line => /JP revient/.test(line.msg)));

  // Le QR neuf est sa clé vivante : ailleurs, « C'est bien toi ? » ; ici, la même personne.
  const other = bar.phone();
  assert.deepEqual((await scan(other, next)).body, { recover: { id: me.id, name: 'JP' } });
  assert.equal((await scan(phone, next)).body.id, me.id);

  // Son QR à lui, une fois parti : son téléphone le ramène, un autre navigateur non.
  await leave(bar, me.id);
  refused(await scan(other, next), 'PERSON_LEFT', SOLO_LEFT);
  refused(await other.http('/api/table/person/claim', { body: { table: next.table, access: next.access, key: next.invitation } }), 'PERSON_LEFT', SOLO_LEFT);
  assert.deepEqual([(await scan(phone, next)).body.id, (await personOf(bar, me.id)).active], [me.id, true]);
  // Cette clé est morte au départ : elle ne sert plus qu'à son téléphone.
  assert.equal((await scan(phone, next)).body.id, me.id);
  assert.equal((await scan(other, next)).body.code, 'SOLO_KEY_REVOKED');
  assert.equal((await bar.state()).people.length, 1);
});

test('ancien téléphone écarté : un QR neuf lui donne une place neuve, jamais celle de la personne', async t => {
  const bar = await startBar(t), old = bar.phone(), now = bar.phone();
  const me = await old.solo('JP');
  const share = await bar.staff('person/share', { personId: me.id });
  const claimed = await now.ok('/api/table/person/claim', { table: me.table, access: me.access, personId: me.id, code: share.code });
  // Présente : une seule place par personne, comme avant.
  assert.equal((await scan(old, await invitation(bar))).body.code, 'SOLO_DEVICE_USED');
  await leave(bar, me.id);
  const fresh = await scan(old, await invitation(bar));
  assert.deepEqual([fresh.status, fresh.body.nameRequired], [200, true]);
  assert.notEqual(fresh.body.id, me.id);
  assert.equal((await personOf(bar, me.id)).active, false);
  // Le téléphone actuel, lui, la ramène.
  const back = await scan(now, await invitation(bar));
  assert.deepEqual([back.body.id, back.body.token], [me.id, claimed.token]);
});

test('QR de l’événement : le même navigateur ramène la personne partie ; un QR coupé, non', async t => {
  const bar = await startBar(t), phone = bar.phone();
  const at = await bar.table('Comptoir'), event = new URL((await bar.staff('private-event', { enabled: true })).url).searchParams.get('evenement');
  const me = { ...at, ...await phone.ok('/api/table/enter', { ...at, event }) };
  await phone.rename(me, 'Eva');
  await leave(bar, me.id);
  const back = await phone.ok('/api/table/enter', { ...at, event });
  assert.deepEqual([back.id, back.token, back.returned, back.name], [me.id, me.token, true, 'Eva']);
  assert.equal((await personOf(bar, me.id)).active, true);
  await leave(bar, me.id);
  await bar.staff('private-event', { enabled: false });
  assert.equal((await phone.http('/api/table/enter', { body: { ...at, event } })).body.code, 'PRIVATE_EVENT');
  assert.equal((await personOf(bar, me.id)).active, false);
});

test('à une table : « Je suis toujours là » par prénom, tant qu’il reste une place, depuis son téléphone seulement', async t => {
  const bar = await startBar(t), phone = bar.phone(), other = bar.phone();
  const me = await phone.join('1', 'JP'), at = { table: me.table, access: me.access };
  const lea = { ...at, ...await phone.ok('/api/table/person', { ...at, name: 'Léa', noPhone: true }) };
  const gone = async who => (await who.ok(`/api/state?${new URLSearchParams(at)}`)).gone;
  assert.equal(await gone(phone), undefined);
  await leave(bar, me.id); await leave(bar, lea.id);
  assert.deepEqual(await gone(phone), [{ id: me.id, name: 'JP' }, { id: lea.id, name: 'Léa' }]);
  assert.equal(await gone(other), undefined, 'un autre téléphone n’en sait rien');
  refused(await phone.http('/api/table/song', { body: { ...phone.who(me), song: bar.songs[0] } }), 'PERSON_LEFT', 'Tu es noté parti. Si tu es là, touche « Je suis toujours là » sur la page de ta table.');
  const back = (who, id) => who.http('/api/table/person/return', { body: { ...at, personId: id } });
  assert.equal((await back(other, me.id)).body.code, 'PERSON_ACCESS');

  await bar.staff('table', { id: '1', headcount: 2 });
  assert.deepEqual([(await back(phone, me.id)).body.token, (await back(phone, me.id)).body.token], [me.token, me.token], 'touché deux fois : une seule fois de retour');
  assert.deepEqual(await gone(phone), [{ id: lea.id, name: 'Léa' }]);
  // Table pleine : quelqu'un a pris la place de Léa.
  await bar.staff('table', { id: '1', headcount: 3 });
  await other.join('1', 'Max'); // `join` remet six places
  await bar.staff('table', { id: '1', headcount: 2 });
  const full = await back(phone, lea.id);
  assert.deepEqual([full.status, full.body.code, full.body.error], [400, 'TABLE_FULL', 'Table complète. Demande au bar d’ajouter une place.']);
  assert.equal((await personOf(bar, lea.id)).active, false);
  // Même téléphone, même prénom dans le formulaire : c'est elle qui revient.
  await bar.table('1');
  const again = await phone.ok('/api/table/person', { ...at, name: 'léa' });
  assert.deepEqual([again.id, again.returned], [lea.id, true]);
  assert.equal((await bar.state()).people.length, 3);
});

test('un prénom par téléphone : la personne partie ne revient pas en plus d’une autre', async t => {
  const bar = await startBar(t), phone = bar.phone();
  const me = await phone.join('1', 'JP'), at = { table: me.table, access: me.access };
  await leave(bar, me.id);
  await bar.staff('settings', { onePersonPerPhone: true });
  await phone.join('1', 'Léa');
  assert.equal((await phone.http('/api/table/person/return', { body: { ...at, personId: me.id } })).body.code, 'PHONE_LIMIT');
});

// « Je suis toujours là » en solo : la page restée ouverte suffit, sur son téléphone actuel.
test('en solo : sa page restée ouverte propose le retour, celle d’un ancien téléphone non', async t => {
  const bar = await startBar(t), old = bar.phone(), now = bar.phone();
  const me = await old.solo('JP'), at = { table: me.table, access: me.access };
  const gone = async who => (await who.ok(`/api/state?${new URLSearchParams(at)}`)).gone;
  const back = who => who.http('/api/table/person/return', { body: { ...at, personId: me.id, token: me.token } });
  await leave(bar, me.id);
  assert.deepEqual(await gone(old), [{ id: me.id, name: 'JP' }]);
  assert.deepEqual([(await back(old)).body.id, (await personOf(bar, me.id)).active], [me.id, true]);
  const share = await bar.staff('person/share', { personId: me.id });
  await now.ok('/api/table/person/claim', { ...at, personId: me.id, code: share.code });
  await leave(bar, me.id);
  assert.equal(await gone(old), undefined);
  assert.equal((await back(old)).body.code, 'PERSON_ACCESS');
  assert.equal((await back(now)).body.name, 'JP');
});

test('ses chansons reviennent dans leur ordre, avec l’attente déjà faite ; l’absence ne compte pas', async t => {
  const bar = await startBar(t, { autoplay: false }), [a, b, c, d] = bar.songs, jp = bar.phone(), lea = bar.phone(), max = bar.phone();
  const me = await jp.join('1', 'JP');
  await jp.choose(me, a); await jp.choose(me, b); await jp.choose(me, c);
  const her = await lea.join('2', 'Léa');
  await lea.choose(her, d);
  const list = async () => (await jp.state(me)).tablePeople.find(p => p.id === me.id).songs.map(song => song.songId);
  await until(async () => (await list()).length === 2, 'le premier titre dans KaraFun');
  await leave(bar, me.id);
  // Arrivé pendant l'absence : il reste derrière.
  const him = await max.join('3', 'Max');
  await max.choose(him, d);
  const answer = await bar.staff('person/reactivate', { personId: me.id });
  assert.ok(answer.songs >= 2, '« Réactiver » rend aussi les chansons');
  await until(async () => (await list()).length === 3, 'le titre rendu par KaraFun');
  assert.deepEqual(await list(), [a, b, c].map(song => song.songId), 'celui que KaraFun avait déjà d’abord');
});

test('titre déjà parti dans KaraFun : rendu, il reprend la tête de sa liste ; joué, il ne revient pas', async t => {
  const bar = await startBar(t, { autoplay: false }), [a, b, c] = bar.songs, phone = bar.phone();
  const me = await phone.solo('JP');
  await phone.choose(me, a); await phone.choose(me, b); await phone.choose(me, c);
  const sent = () => bar.fake.state().queue.length;
  await until(sent, 'un titre dans KaraFun');
  await leave(bar, me.id);
  const at = { table: me.table, access: me.access };
  const answer = await phone.ok('/api/table/person/return', { ...at, personId: me.id });
  assert.ok(answer.songs >= 1);
  const all = async () => {
    const mine = (await phone.state(me)).tablePeople.find(p => p.id === me.id);
    return [...(mine.sentSongs || []), ...mine.songs].map(song => song.songId);
  };
  await until(async () => new Set([...await all(), ...bar.fake.state().queue.map(item => Number(item.songId ?? item.song?.id))]).size >= 3, 'ses trois titres');
  assert.equal((await bar.state()).people.length, 1);
});

test('« JP est parti tout à l’heure. C’est toi ? » : sa place de ce soir sur un autre navigateur, sans ses anciennes chansons', async t => {
  const bar = await startBar(t), [a, b] = bar.songs, phone = bar.phone(), other = bar.phone();
  const me = await phone.solo('JP');
  await phone.choose(me, a);
  await bar.finished(a);
  await phone.choose(me, b);
  await leave(bar, me.id);
  const qr = await invitation(bar), place = { ...qr, ...(await scan(other, qr)).body };
  const taken = await other.http('/api/table/person/rename', { body: { ...other.who(place), name: ' jp ' } });
  assert.deepEqual([taken.status, taken.body.code, taken.body.gone], [400, 'NAME_TAKEN', 'JP']);
  const back = await other.ok('/api/table/person/again', { ...other.who(place), name: 'jp' });
  assert.deepEqual([back.id, back.name, back.returned], [me.id, 'JP', true]);
  assert.notEqual(back.token, me.token);
  assert.deepEqual((await bar.state()).people.map(p => [p.id, p.active]), [[me.id, true]], 'la place neuve a disparu');
  const seen = await other.state({ ...qr, ...back });
  assert.deepEqual([seen.managedIds, seen.sung], [[me.id], undefined], 'ses anciennes chansons ne se montrent pas ici');
  // L'ancien téléphone ne gère plus rien ; le QR neuf est la clé vivante de sa place.
  assert.notEqual((await phone.http('/api/table/person/rename', { body: { ...phone.who(me), name: 'X' } })).status, 200);
  assert.deepEqual((await scan(bar.phone(), qr)).body, { recover: { id: me.id, name: 'JP' } });
  // Revenu : le prénom est pris, comme avant, et la question ne se pose plus.
  const third = bar.phone(), qr3 = await invitation(bar), place3 = { ...qr3, ...(await scan(third, qr3)).body };
  const now = await third.http('/api/table/person/rename', { body: { ...third.who(place3), name: 'JP' } });
  assert.deepEqual([now.body.code, now.body.gone], ['NAME_TAKEN', undefined]);
  assert.equal((await third.http('/api/table/person/again', { body: { ...third.who(place3), name: 'JP' } })).body.code, 'NAME_TAKEN');
});

test('la même question à une table, dans la limite des places', async t => {
  const bar = await startBar(t), phone = bar.phone(), other = bar.phone();
  const me = await phone.join('1', 'JP'), at = { table: me.table, access: me.access };
  await leave(bar, me.id);
  const taken = await other.http('/api/join', { body: { ...at, name: 'JP' } });
  assert.deepEqual([taken.body.code, taken.body.gone], ['NAME_TAKEN', 'JP']);
  await phone.join('1', 'Max');
  await bar.staff('table', { id: '1', headcount: 1 });
  const full = await other.http('/api/join', { body: { ...at, name: 'JP' } });
  assert.deepEqual([full.body.code, full.body.gone], ['NAME_TAKEN', 'JP'], 'complète en le comptant : la même question');
  assert.equal((await other.http('/api/table/person/again', { body: { ...at, name: 'JP' } })).body.code, 'TABLE_FULL');
  assert.equal((await personOf(bar, me.id)).active, false);
  await bar.staff('table', { id: '1', headcount: 2 });
  assert.equal((await other.ok('/api/table/person/again', { ...at, name: 'JP' })).id, me.id);
  assert.equal((await bar.state()).people.length, 2);
});

test('même navigateur, un autre soir : son prénom habituel, à lui seul', async t => {
  const bar = await startBar(t), phone = bar.phone(), me = await phone.solo('JP');
  await phone.choose(me, bar.songs[0]);
  await bar.finished(bar.songs[0]);
  await until(async () => (await phone.state(me)).sung === 1, 'sa liste');
  await leave(bar, me.id);
  const look = who => who.ok(`/api/state?${new URLSearchParams({ table: me.table, access: me.access })}`);
  assert.equal((await look(phone)).usualName, 'JP');
  assert.equal((await look(bar.phone())).usualName, undefined);
});

test('place reprise par « C’est toi ? » : son QR rouvert dans un troisième navigateur ne montre pas l’ancienne liste', async t => {
  const bar = await startBar(t), phone = bar.phone(), other = bar.phone(), third = bar.phone(), me = await phone.solo('JP');
  await phone.choose(me, bar.songs[0]);
  await bar.finished(bar.songs[0]);
  await until(async () => (await phone.state(me)).sung === 1, 'sa liste');
  await leave(bar, me.id);
  const qr = await invitation(bar), place = { ...qr, ...(await scan(other, qr)).body };
  await other.ok('/api/table/person/again', { ...other.who(place), name: 'JP' });
  const claimed = await third.ok('/api/table/person/claim', { table: qr.table, access: qr.access, key: qr.invitation });
  assert.equal((await third.state({ ...qr, ...claimed })).sung, undefined);
  assert.deepEqual(await third.titles(), []);
});

test('passée d’« En solo » à une table, puis reprise ailleurs : l’ancien téléphone ne la gère plus', async t => {
  const bar = await startBar(t), old = bar.phone(), other = bar.phone(), me = await old.solo('JP'), at = await bar.table('1');
  await bar.staff('people/move', { from: me.table, to: '1', personIds: [me.id] });
  await leave(bar, me.id);
  const back = await other.ok('/api/table/person/again', { ...at, name: 'JP' });
  const seen = await old.ok(`/api/state?${new URLSearchParams(at)}`);
  assert.ok(!JSON.stringify(seen).includes(back.token), 'son nouvel accès ne part pas à l’ancien téléphone');
  assert.equal((await old.http('/api/table/person/return', { body: { ...at, personId: me.id } })).body.code, 'PERSON_ACCESS');
});

test('« Vider toutes les chansons » : celles d’une personne partie aussi', async t => {
  const bar = await startBar(t, { autoplay: false }), phone = bar.phone(), me = await phone.solo('JP');
  for (const song of bar.songs.slice(0, 3)) await phone.choose(me, song);
  await leave(bar, me.id);
  await bar.staff('queue-clear', { confirmation: 'VIDER TOUTES LES CHANSONS' });
  assert.equal((await bar.staff('person/reactivate', { personId: me.id })).songs, undefined);
});
