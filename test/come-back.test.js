'use strict';
// Rescanner un QR du bar, c'est être de retour (demande du propriétaire du 30 décembre
// 2026 : marqué « parti », son nouveau QR le refusait). Vrai serveur, faux KaraFun
// (evening-bar.js). Le disque qui refuse est dans solo-access-routes.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startBar } = require('./evening-bar');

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
  assert.deepEqual([now.active, now.sung >= 1, now.songCount], [true, true, 0]);
  assert.equal((await bar.state()).soloInvitations.length, 0, 'le QR neuf a servi');
  assert.equal((await phone.state(me)).tablePeople[0].songs.length, 0, 'ses anciens titres ne reviennent pas');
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

test('à une table : « Je suis de retour » par prénom, tant qu’il reste une place, depuis son téléphone seulement', async t => {
  const bar = await startBar(t), phone = bar.phone(), other = bar.phone();
  const me = await phone.join('1', 'JP'), at = { table: me.table, access: me.access };
  const lea = { ...at, ...await phone.ok('/api/table/person', { ...at, name: 'Léa', noPhone: true }) };
  const gone = async who => (await who.ok(`/api/state?${new URLSearchParams(at)}`)).gone;
  assert.equal(await gone(phone), undefined);
  await leave(bar, me.id); await leave(bar, lea.id);
  assert.deepEqual(await gone(phone), [{ id: me.id, name: 'JP' }, { id: lea.id, name: 'Léa' }]);
  assert.equal(await gone(other), undefined, 'un autre téléphone n’en sait rien');
  refused(await phone.http('/api/table/song', { body: { ...phone.who(me), song: bar.songs[0] } }), 'PERSON_LEFT', 'Tu es noté parti. Si tu es là, touche « Je suis de retour » sur la page de ta table.');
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
