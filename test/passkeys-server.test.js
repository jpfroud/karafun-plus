'use strict';
// « On te reconnaît la prochaine fois » (demande du propriétaire du 30 décembre 2026) sur
// le vrai serveur et le faux KaraFun : qui le voit, ce que la clé ouvre, ce qu'elle
// n'ouvre pas, et ce que le bar en garde.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startBar } = require('./evening-bar');
const { envEssai } = require('./evening-end-process.test');
const { phoneKeys } = require('./phone-key');
const { createSungSongs } = require('../lib/sung-songs');

async function setup(t, { base = true, env } = {}) {
  const bar = await startBar(t, { autoplay: false, env }), origin = env?.KARAOKE_PUBLIC_URL || `http://localhost:${bar.port}`;
  if (base && !env) await bar.staff('settings', { baseUrl: origin });
  const keys = () => phoneKeys({ origin });
  const known = async (phone, p) => (await phone.state(p)).known || null;
  const post = (phone, route, body) => phone.http(`/api/table/known/${route}`, { body });
  // « Oui », jusqu'au bout.
  async function accept(phone, p, device) {
    const options = await phone.ok('/api/table/known/ask', phone.who(p));
    return phone.ok('/api/table/known/keep', { ...phone.who(p), credential: device.create(options) });
  }
  const look = (phone, at) => phone.ok('/api/table/known/look', at);
  const place = p => ({ table: p.table, access: p.access });
  // Le bouton « Déjà venu ? » : la réponse entière.
  async function find(phone, at, device, more = {}, credential = {}) {
    return post(phone, 'find', { ...at, ...more, credential: device.get(await look(phone, at), credential) });
  }
  // Une place « En solo » ouverte par un QR neuf, encore sans prénom.
  async function seat(phone) {
    const url = new URL((await bar.staff('solo-invite', {})).url), [, , table, access] = url.pathname.split('/');
    return { table, access, ...await phone.ok('/api/table/solo/open', { table, access, invitation: url.searchParams.get('invitation') }) };
  }
  const people = async () => (await bar.state()).people.filter(p => !p.nameRequired).map(p => [p.name, p.active]).sort();
  const leave = async name => bar.staff('person/leave', { personId: (await bar.state()).people.find(p => p.name === name && p.active).id });
  const file = () => { try { return JSON.parse(fs.readFileSync(path.join(bar.dir, 'data', 'deja-chantees', 'cles.json'), 'utf8')).keys; } catch (_) { return []; } };
  return { bar, keys, known, post, accept, find, look, place, seat, people, leave, file };
}

const phoneHash = phone => crypto.createHash('sha256').update(phone.jar.get('karaoke_device')).digest('hex');

test('la proposition : à la première chanson choisie, pour la personne à qui est la liste ; rien d’une clé dans /api/state', async t => {
  const { bar, keys, known, accept, post, file } = await setup(t), phone = bar.phone(), device = keys();
  const me = await phone.join('1', 'JP');
  assert.deepEqual(await known(phone, me), { person: me.id, name: 'JP' });
  await phone.choose(me, bar.songs[0]);
  assert.deepEqual(await known(phone, me), { person: me.id, name: 'JP', ready: true });
  // La fiche posée par le bar, sans téléphone : jamais ; et personne d'autre ne la demande.
  const other = bar.phone(), lea = await other.join('1', 'Léa');
  assert.equal((await post(other, 'ask', { ...other.who(me), token: lea.token })).status, 403);
  assert.equal((await post(bar.phone(), 'ask', phone.who(me))).status, 403, 'sans le témoin du téléphone');

  assert.deepEqual(await accept(phone, me, device), { ok: true });
  assert.deepEqual(await known(phone, me), { person: me.id, name: 'JP', key: 'here', ready: true });
  assert.equal(file().length, 1);
  const secret = [file()[0].id, file()[0].user, file()[0].jwk.x];
  for (const text of [JSON.stringify(await phone.state(me)), JSON.stringify(await bar.state()), JSON.stringify(await other.state(lea))]) {
    for (const value of secret) assert.ok(!text.includes(value));
  }
  // Rien dans les fichiers de la soirée ni le journal.
  for (const name of fs.readdirSync(path.join(bar.dir, 'data'), { withFileTypes: true }).filter(item => item.isFile())) {
    const text = fs.readFileSync(path.join(bar.dir, 'data', name.name), 'utf8');
    for (const value of secret) assert.ok(!text.includes(value), name.name);
  }
  // « Retirer ».
  assert.deepEqual((await phone.ok('/api/table/known/remove', phone.who(me))).keys, [secret[0]]);
  assert.deepEqual([file(), await known(phone, me)], [[], { person: me.id, name: 'JP', ready: true }]);
});

test('revenu par un autre navigateur, noté parti : sa place, sans question ; la neuve disparaît', async t => {
  const { bar, keys, known, accept, find, place, seat, people, leave } = await setup(t), device = keys();
  const brave = bar.phone(), me = await brave.solo('JP');
  await brave.choose(me, bar.songs[0]);
  await accept(brave, me, device);
  await leave('JP');
  const safari = bar.phone(), fresh = await seat(safari);
  assert.deepEqual(await known(safari, fresh), { find: true });
  const back = await find(safari, place(fresh), device, { personId: fresh.id, token: fresh.token });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.deepEqual([back.body.id, back.body.name, back.body.returned, back.body.songs], [me.id, 'JP', true, 1]);
  assert.deepEqual(await people(), [['JP', true]]);
  assert.equal((await bar.state()).people.length, 1);
  const mine = { ...me, token: back.body.token };
  assert.equal((await known(safari, mine)).key, 'here');
  // L'ancien navigateur ne la gère plus.
  assert.equal((await brave.http('/api/table/song', { body: { ...brave.who(me), song: bar.songs[1] } })).status >= 400, true);
  // Toujours là, et de retour par le premier, déjà reconnu : le QR suffit.
  const again = await seat(brave);
  assert.deepEqual([again.id, again.name], [me.id, 'JP']);
  assert.deepEqual(await people(), [['JP', true]]);
});

test('à une table : reprise d’une autre table ; un autre soir, son prénom ; déjà inscrit ici, sa liste seulement', async t => {
  const { bar, keys, accept, find, people, known } = await setup(t), device = keys();
  const one = bar.phone(), me = await one.join('1', 'JP');
  await accept(one, me, device);
  const two = bar.phone(), at = await bar.table('2');
  const moved = await find(two, at, device);
  assert.deepEqual([moved.status, moved.body.id, moved.body.place], [200, me.id, `/t/1/${me.access}`]);
  assert.deepEqual(await people(), [['JP', true]]);

  await bar.newEvening();
  const three = bar.phone(), next = await bar.table('1');
  const found = (await find(three, next, device)).body;
  assert.deepEqual([found.name, !!found.id, await people()], ['JP', true, [['JP', true]]], 'inscrit aussitôt, sans valider son prénom');
  const page = await three.ok(`/api/state?${new URLSearchParams(next)}`);
  assert.equal(page.known?.find, undefined, 'reconnu : plus rien à proposer');
  const now = { ...next, ...found };
  assert.equal((await known(three, now)).key, 'here');

  // Un ami, inscrit sous son nom sur ce navigateur : la clé ne lui donne pas la place de JP,
  // elle demande d'abord (one-person.test.js).
  const four = bar.phone(), zoe = await four.join('2', 'Zoé');
  const list = await find(four, await bar.table('2'), device, { personId: zoe.id, token: zoe.token });
  assert.deepEqual([list.status, list.body], [200, { ask: 'JP', name: 'Zoé' }]);
  assert.deepEqual(await people(), [['JP', true], ['Zoé', true]]);
});

test('la clé rend sa place à lui, jamais celle d’une autre : liste partagée, fiches réunies, téléphone prêté', async t => {
  const { bar, keys, accept, find, known, people, leave } = await setup(t), device = keys();
  const phone = bar.phone(), jp = await phone.join('1', 'JP');
  await accept(phone, jp, device);
  await leave('JP');
  // Son téléphone prêté : Léa s'y inscrit. Rien à lui proposer, ni la clé de JP à retirer.
  const lea = await phone.join('1', 'Léa');
  assert.equal(await known(phone, lea), null);
  assert.equal((await phone.http('/api/table/known/remove', { body: phone.who(lea) })).status, 403);
  const other = bar.phone(), back = await find(other, await bar.table('1'), device);
  assert.deepEqual([back.body.id, back.body.name], [jp.id, 'JP']);
  assert.deepEqual(await people(), [['JP', true], ['Léa', true]]);
  assert.equal((await phone.http('/api/table/song', { body: { ...phone.who(lea), song: bar.songs[0] } })).status, 200, 'Léa garde la sienne');

  // JP est de retour ailleurs : Léa est peut-être lui, réinscrit. La ligne, aucune carte.
  assert.deepEqual(await known(phone, lea), { person: lea.id, name: 'Léa', others: true, lent: true });

  // Bob a une fiche à lui, réunie à celle de JP par le bar.
  await bar.newEvening();
  const bobs = bar.phone(), bob = await bobs.join('2', 'Bob');
  await accept(bobs, bob, keys());
  const now = await other.join('1', 'JP');
  const refs = (await bar.http(`/api/staff/regular/join?key=${encodeURIComponent(bar.key)}`, { body: { one: { person: bob.id }, other: { person: now.id } } }));
  assert.equal(refs.status, 200, JSON.stringify(refs.body));
  await leave('JP');
  const third = bar.phone(), again = await find(third, await bar.table('3'), device);
  assert.equal(again.status, 200);
  assert.notEqual(again.body.id, now.id, 'JP est parti d’une autre table : inscrit ici, à son prénom');
  assert.deepEqual(await people(), [['Bob', true], ['JP', false], ['JP', true]]);
  assert.equal((await bobs.http('/api/table/song', { body: { ...bobs.who(bob), song: bar.songs[1] } })).status, 200);
});

test('table changée dans la soirée : la même personne, sur ce téléphone et par sa clé ; la clé déjà dans le téléphone se dit', async t => {
  const { bar, keys, accept, find, known, people, leave, file } = await setup(t), device = keys();
  const phone = bar.phone(), first = await phone.join('1', 'JP');
  await accept(phone, first, device);
  await leave('JP');
  const now = await phone.join('2', 'JP');
  assert.equal((await known(phone, now)).key, 'here');
  const back = await find(bar.phone(), await bar.table('3'), device);
  assert.deepEqual([back.body.id, back.body.name, now.id], [first.id, 'JP', first.id]);
  assert.deepEqual(await people(), [['JP', true]]);

  // L'icône d'un iPhone : même téléphone, autres témoins, même liste.
  await bar.newEvening();
  const again = await phone.join('1', 'JP'), icon = bar.phone();
  await phone.choose(again, bar.songs[0]);
  icon.jar.set('karaoke_device', 'i'.repeat(32));
  const hash = phoneHash(icon);
  const lists = createSungSongs({ dir: path.join(bar.dir, 'data', 'deja-chantees'), disk: fs });
  lists.link(lists.secretOf(phoneHash(phone)), hash);
  const me = await icon.join('2', 'Jean');
  assert.equal((await known(icon, me)).key, 'elsewhere');
  const { excludeCredentials: [{ id }] } = await icon.ok('/api/table/known/ask', icon.who(me));
  assert.equal(id, device.kept[0].id, 'le téléphone répond qu’il l’a déjà');
  assert.deepEqual((await find(icon, await bar.table('2'), device, { personId: me.id, token: me.token })).body, { ask: 'JP', name: 'Jean' });
  await icon.ok('/api/table/known/same', { ...icon.who(me), yes: true });
  assert.equal((await known(icon, me)).key, 'here');
  await icon.ok('/api/table/sung/keep', { keep: false });
  assert.deepEqual(file(), []);
});

test('refusés : autre site, signature fausse, défi rejoué, clé retirée ; rien ne change', async t => {
  const { bar, keys, accept, find, post, look, people, known, file } = await setup(t), device = keys();
  const phone = bar.phone(), me = await phone.join('1', 'JP');
  await accept(phone, me, device);
  const at = await bar.table('2'), other = bar.phone();
  for (const more of [{ spoil: true }, { origin: 'https://pirate.fr' }, { rp: 'pirate.fr' }]) {
    const answer = await find(other, at, device, {}, more);
    assert.deepEqual([answer.status, answer.body.code], [403, 'KEY_REFUSED'], JSON.stringify(more));
  }
  // Liste illisible sur le disque : un message simple, jamais un chemin.
  const list = path.join(bar.dir, 'data', 'deja-chantees', `liste-${file()[0].list}.json`), text = fs.readFileSync(list, 'utf8');
  fs.rmSync(list); fs.mkdirSync(list);
  const broken = await find(other, at, device);
  assert.deepEqual([broken.status, /répond pas/.test(broken.body.error)], [503, true]);
  fs.rmdirSync(list); fs.writeFileSync(list, text);
  const credential = device.get(await look(other, at));
  assert.equal((await other.http('/api/table/known/find', { body: { ...at, credential }, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await post(other, 'find', { ...at, access: 'faux', credential })).status, 403);
  assert.equal((await post(other, 'find', { ...at, credential })).status, 200);
  assert.equal((await post(bar.phone(), 'find', { ...at, credential })).body.code, 'KEY_REFUSED', 'déjà servi');
  // Reprise par `other` : c'est lui qui retire, depuis sa place.
  const mine = (await bar.state()).people.find(p => p.name === 'JP');
  assert.equal(mine.active, true);
  const back = await find(phone, await bar.table('3'), device);
  await phone.ok('/api/table/known/remove', phone.who({ ...me, token: back.body.token }));
  const gone = await find(bar.phone(), at, device);
  assert.deepEqual([gone.status, gone.body.code, gone.body.error], [403, 'KEY_UNKNOWN', 'On ne te retrouve pas sur ce téléphone. Donne ton prénom.']);
  assert.deepEqual(await people(), [['JP', true]]);
  assert.equal(await known(phone, { ...me, token: back.body.token }).then(view => view.key), undefined);
});

test('une page oubliée redemande ses défis toute seule : pas une activité ; une réponse, si', async t => {
  // Le rapport d'activité n'existe que sur un serveur.
  const { bar, keys, look } = await setup(t, { env: envEssai('server') }), phone = bar.phone(), device = keys(), me = await phone.join('1', 'JP');
  const lastAt = async () => (await bar.staff('report')).activity.lastAt;
  const before = await lastAt();
  await new Promise(resolve => { setTimeout(resolve, 20); });
  const options = await phone.ok('/api/table/known/ask', phone.who(me));
  await look(bar.phone(), await bar.table('Comptoir'));
  assert.equal(await lastAt(), before);
  await phone.ok('/api/table/known/keep', { ...phone.who(me), credential: device.create(options) });
  assert.ok(Date.parse(await lastAt()) > Date.parse(before));
});

test('sans HTTPS, ou un bar qui ne garde rien : rien n’est proposé ni accepté', async t => {
  const { bar, known, post } = await setup(t, { base: false }), phone = bar.phone(), me = await phone.join('1', 'JP');
  await phone.choose(me, bar.songs[0]);
  assert.equal(await known(phone, me), null, 'adresse du Wi-Fi, sans HTTPS');
  assert.equal((await post(phone, 'ask', phone.who(me))).status, 403);
  await bar.staff('settings', { baseUrl: `http://localhost:${bar.port}` });
  assert.ok(await known(phone, me));
  await phone.ok('/api/table/sung/keep', { keep: false });
  assert.equal(await known(phone, me), null, '« Ne plus rien garder »');
  assert.equal((await post(phone, 'ask', phone.who(me))).status, 403);
});
