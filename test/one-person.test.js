'use strict';
// Un téléphone qui a déjà une clé de ce bar ne mène jamais à deux personnes, ni ce soir ni
// dans « Habitués » (demande du propriétaire du 30 décembre 2026), sur le vrai serveur et
// le faux KaraFun.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startBar, until } = require('./evening-bar');
const { phoneKeys } = require('./phone-key');

async function setup(t, { autoplay = false, ...more } = {}) {
  const bar = await startBar(t, { autoplay, ...more }), origin = `http://localhost:${bar.port}`;
  // KaraFun qui ne lance rien : rien n'y part non plus. Une chanson partie ferait attendre la
  // réunion, et sur une machine lente elle partait avant.
  await bar.staff('settings', { baseUrl: origin, auto: autoplay });
  const known = async (phone, p) => (await phone.state(p)).known || null;
  const post = (phone, route, body) => phone.http(`/api/table/known/${route}`, { body });
  const ask = (phone, p) => phone.ok('/api/table/known/ask', phone.who(p));
  const accept = async (phone, p, device) => phone.ok('/api/table/known/keep', { ...phone.who(p), credential: device.create(await ask(phone, p)) });
  // « On te retrouve », depuis la page d'une personne déjà inscrite ; `key` : la clé choisie.
  async function find(phone, p, device, key) {
    const options = await phone.ok('/api/table/known/look', { table: p.table, access: p.access });
    return phone.ok('/api/table/known/find', { ...phone.who(p), credential: device.get(options, key ? { key } : {}) });
  }
  const same = (phone, p, yes = true) => phone.ok('/api/table/known/same', { ...phone.who(p), yes });
  const row = async name => (await bar.state()).people.find(p => p.name === name && !p.nameRequired) || null;
  const names = async () => (await bar.state()).people.filter(p => !p.nameRequired).map(p => [p.name, p.active]).sort();
  const leave = async name => bar.staff('person/leave', { personId: (await row(name)).id });
  const regulars = async () => (await bar.staff('regulars')).people;
  const songs = async (phone, p) => (await phone.state(p)).tablePeople.find(one => one.id === p.id).songs.map(song => song.title);
  // KaraFun est pris par d'autres : ce qui suit reste dans la file.
  const busy = async () => { await bar.staff('settings', { auto: true }); for (const [i, name] of ['Zoé', 'Tom'].entries()) { const phone = bar.phone(); await phone.choose(await phone.solo(name), bar.songs[4 + i]); } await until(async () => (await bar.state()).tracked.length, 'KaraFun occupé'); };
  return { bar, origin, known, post, ask, accept, find, same, row, names, leave, regulars, songs, busy };
}

// Une place « En solo » ouverte par un QR neuf, encore sans prénom.
async function place(bar, phone) {
  const url = new URL((await bar.staff('solo-invite', {})).url), [, , table, access] = url.pathname.split('/');
  return { table, access, ...await phone.ok('/api/table/solo/open', { table, access, invitation: url.searchParams.get('invitation') }) };
}

// Ses gestes : JP dans un navigateur, « Oui », noté parti ; Jean-Pierre dans l'autre, « Oui ».
for (const [manager, respects] of [['respecte', true], ['ignore', false]]) {
  test(`JP dans un navigateur, Jean-Pierre dans l’autre, un gestionnaire qui ${manager} la liste des clés : une seule personne`, async t => {
    const { bar, origin, known, ask, accept, find, same, names, leave, regulars, songs } = await setup(t), device = phoneKeys({ origin });
    const brave = bar.phone(), safari = bar.phone(), [a, b] = bar.songs;
    const jp = await brave.solo('JP');
    await brave.choose(jp, a);
    await accept(brave, jp, device);
    const first = device.kept[0];
    await new Promise(done => setTimeout(done, 6000)); // son attente, gardée à son départ : plus longue que celle de Jean-Pierre, même sur une machine lente
    await leave('JP');

    const jean = await safari.solo('Jean-Pierre');
    await safari.choose(jean, b);
    assert.deepEqual(await known(safari, jean), { person: jean.id, name: 'Jean-Pierre', others: true, ready: true });
    const options = await ask(safari, jean);
    assert.deepEqual(options.excludeCredentials.map(item => item.id), [first.id], 'le téléphone sait qu’il a déjà une clé d’ici');
    if (!respects) {
      // Une deuxième clé, à côté de la première.
      await accept(safari, jean, device);
      assert.deepEqual((await names()).length, 2);
      assert.deepEqual(await known(safari, jean), { person: jean.id, name: 'Jean-Pierre', key: 'here', others: true, ready: true });
    }
    assert.deepEqual(await find(safari, jean, device, first), { ask: 'JP', name: 'Jean-Pierre' });
    assert.deepEqual(await names(), [['JP', false], ['Jean-Pierre', true]], 'rien ne change avant sa réponse');
    await same(safari, jean);

    assert.deepEqual(await names(), [['Jean-Pierre', true]]);
    assert.deepEqual(await songs(safari, jean), [a.title, b.title], 'les titres des deux, celui qui attendait d’abord');
    const [one, ...more] = await regulars();
    assert.deepEqual([more, one.name, one.others, one.evenings], [[], 'Jean-Pierre', ['JP'], 1]);
    assert.equal((await known(safari, jean)).key, 'here');
  });
}

test('réuni, puis revenu par le premier navigateur : la même personne, sans question', async t => {
  const { bar, origin, accept, find, same, names, leave, regulars } = await setup(t), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone(), [a, b] = bar.songs;
  const jp = await brave.solo('JP');
  await brave.choose(jp, a);
  await accept(brave, jp, device);
  await leave('JP');
  const jean = await safari.solo('Jean-Pierre');
  await safari.choose(jean, b);
  await find(safari, jean, device);
  await same(safari, jean);
  const back = await place(bar, brave);
  assert.deepEqual([back.id, back.name, back.ask], [jean.id, 'Jean-Pierre', undefined]);
  assert.deepEqual(await names(), [['Jean-Pierre', true]]);
  assert.equal((await regulars()).length, 1);
});

// Sa situation du 30 décembre : deux listes, et il scanne un nouveau QR solo.
for (const [what, kept] of [['l’ancienne clé est encore là', 0], ['l’ancienne clé a été remplacée', 1]]) {
  test(`JP et Jean-Pierre, deux clés au bar, ${what} : un QR neuf dans l’un ou l’autre navigateur mène à une personne`, async t => {
    for (const from of ['safari', 'brave']) {
      const { bar, origin, accept, find, same, names, leave, regulars } = await setup(t), device = phoneKeys({ origin });
      const phones = { brave: bar.phone(), safari: bar.phone() }, [a, b] = bar.songs;
      const jp = await phones.brave.solo('JP');
      await phones.brave.choose(jp, a);
      await accept(phones.brave, jp, device);
      await leave('JP');
      const jean = await phones.safari.solo('Jean-Pierre');
      await phones.safari.choose(jean, b);
      await accept(phones.safari, jean, device);
      await leave('Jean-Pierre');
      const seat = await place(bar, phones[from]), back = await find(phones[from], seat, device, device.kept[kept]);
      const own = (from === 'safari') === (kept === 1);
      const me = { ...seat, ...(back.id ? { id: back.id, token: back.token } : {}) };
      if (own) {
        // La clé de ce navigateur : il retrouve sa place, l'autre fiche reste à part.
        assert.deepEqual([back.name, back.ask], [kept ? 'Jean-Pierre' : 'JP', undefined]);
        assert.equal((await names()).length, 2);
        continue;
      }
      // Ce navigateur a déjà retrouvé sa place au scan : elle garde son prénom.
      assert.deepEqual([back.name, back.ask], kept ? ['JP', 'Jean-Pierre'] : ['Jean-Pierre', 'JP'], from);
      await same(phones[from], me);
      assert.deepEqual(await names(), [[back.name, true]]);
      assert.equal((await regulars()).length, 1);
    }
  });
}

test('même prénom dans les deux navigateurs : aucune question ; table et solo', async t => {
  const { bar, origin, accept, find, names, songs, busy } = await setup(t), device = phoneKeys({ origin });
  await busy();
  const brave = bar.phone(), safari = bar.phone(), [a, b] = bar.songs;
  const jp = await brave.join('4', 'JP');
  await brave.choose(jp, a);
  await accept(brave, jp, device);
  const other = await safari.solo('jp');
  await safari.choose(other, b);
  assert.deepEqual(await find(safari, other, device), { same: true, name: 'jp' });
  assert.deepEqual(await names(), [['Tom', true], ['Zoé', true], ['jp', true]]);
  assert.deepEqual(await songs(safari, other), [a.title, b.title]);
  const gone = await brave.state(jp);
  assert.deepEqual([gone.me ?? null, gone.managedIds, gone.folded], [null, [], ['JP']], 'l’autre page ne gère plus personne, et le dit');
});

test('téléphone prêté : « Non », rien ne change et rien n’est redemandé ce soir', async t => {
  const { bar, origin, known, accept, find, same, names, regulars } = await setup(t), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone(), [a, b] = bar.songs;
  const jp = await brave.solo('JP');
  await brave.choose(jp, a);
  await accept(brave, jp, device);
  const lea = await safari.solo('Léa');
  await safari.choose(lea, b);
  assert.equal((await find(safari, lea, device)).ask, 'JP');
  // Une autre page ne répond pas à sa place.
  const max = bar.phone(), stranger = await max.solo('Max');
  assert.equal((await max.http('/api/table/known/same', { body: { ...max.who(stranger), yes: true } })).status, 403);
  await same(safari, lea, false);
  assert.deepEqual(await names(), [['JP', true], ['Léa', true], ['Max', true]]);
  assert.deepEqual(await known(safari, lea), { person: lea.id, name: 'Léa', apart: true, ready: true });
  assert.equal((await safari.http('/api/table/known/same', { body: { ...safari.who(lea), yes: true } })).status, 403, 'la question est finie');
  assert.equal((await regulars()).length, 1, 'Léa n’a pas de fiche');
});

test('les deux ont chanté : les passages des deux, le dernier passage le plus récent ; « Séparer » défait la fiche', async t => {
  const { bar, origin, accept, find, same, row, names, regulars } = await setup(t, { autoplay: true }), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone(), [a, b] = bar.songs;
  const jp = await brave.solo('JP');
  await brave.choose(jp, a);
  await accept(brave, jp, device);
  await until(async () => (await row('JP')).appearances === 1 && !(await bar.state()).tracked.length, 'JP a chanté');
  const jean = await safari.solo('Jean-Pierre');
  await safari.choose(jean, b);
  await until(async () => (await row('Jean-Pierre')).appearances === 1 && !(await bar.state()).tracked.length, 'Jean-Pierre a chanté');
  await find(safari, jean, device);
  await same(safari, jean);
  const one = await row('Jean-Pierre');
  assert.deepEqual([await names(), one.appearances, one.stages.solo], [[['Jean-Pierre', true]], 2, 2]);
  assert.ok((await bar.state()).stageHistory.every(item => item.people.every(one => one.id === jean.id)));
  const [card] = await regulars();
  assert.deepEqual([card.name, card.others, card.evenings], ['Jean-Pierre', ['JP'], 1]);
  assert.deepEqual((await safari.titles()).sort(), [a.title, b.title].sort());
  // « Séparer » au bar : deux fiches, chacune son prénom et ses chansons.
  await bar.staff('regular/split', { id: card.id });
  assert.deepEqual((await regulars()).map(one => one.name).sort(), ['JP', 'Jean-Pierre']);
  assert.deepEqual([await safari.titles(), await brave.titles()], [[b.title], [a.title]]);
});

test('l’autre est en scène : réunis dès que sa chanson est finie, avec son passage', async t => {
  const { bar, origin, accept, find, same, row, names } = await setup(t, { autoplay: true, songSeconds: 60 }), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone(), [a, b] = bar.songs;
  const jp = await brave.solo('JP');
  await accept(brave, jp, device);
  const jean = await safari.solo('Jean-Pierre');
  await brave.choose(jp, a);
  await until(async () => (await bar.state()).tracked.some(item => item.startedAt), 'JP en scène');
  await find(safari, jean, device);
  await same(safari, jean);
  assert.equal((await names()).length, 2, 'pendant sa chanson, rien ne bouge');
  bar.fake.skip(); // sa chanson finit quand l'essai le dit, jamais pendant les gestes du dessus
  await until(async () => (await names()).length === 1, 'une seule personne');
  const one = await row('Jean-Pierre');
  assert.deepEqual([one.id, one.appearances], [jean.id, 1]);
  await safari.choose(jean, b);
});

test('en duo tous les deux : il chante seul', async t => {
  const { bar, origin, accept, find, same, names, songs, busy } = await setup(t), device = phoneKeys({ origin });
  await busy();
  const brave = bar.phone(), safari = bar.phone(), [a] = bar.songs;
  const jp = await brave.join('2', 'JP');
  await accept(brave, jp, device);
  const jean = await safari.join('2', 'Jean-Pierre');
  await brave.ok('/api/table/duet', { ...brave.who(jp), song: a, partnerId: jean.id });
  await find(safari, jean, device);
  await same(safari, jean);
  assert.deepEqual([await names(), await songs(safari, jean)], [[['Jean-Pierre', true], ['Tom', true], ['Zoé', true]], [a.title]]);
  assert.equal((await safari.state(jean)).me.songs[0].duet ?? null, null);
});

test('sa place : jamais avant la meilleure des deux, ni avant la fin du dernier passage', () => {
  const { Scheduler } = require('../scheduler'), { fold, waitOf } = require('../lib/one-person');
  const song = id => ({ songId: id, title: `T${id}`, artist: 'A' });
  for (const [turnP, turnOther, waitedFrom] of [[0, 0, 0], [5000, 0, 1000], [0, 5000, 1000], [3000, 9000, 1000]]) {
    const sched = new Scheduler(), one = sched.join({ tableId: '1', name: 'JP', headcount: 4 }), other = sched.join({ tableId: '2', name: 'Jean-Pierre', headcount: 4 });
    sched.chooseSong(one, song(1));
    sched.chooseSong(other, song(2));
    if (turnP) one.placeTurn = turnP;
    if (turnOther) other.placeTurn = turnOther;
    other.readySince = waitedFrom || other.readySince;
    const before = Math.min(sched._lineBase(one.id), sched._lineBase(other.id)), last = Math.max(sched._linePlaceTurn(one), sched._linePlaceTurn(other));
    const wait = [waitOf(sched, one), waitOf(sched, other)].sort((a, b) => a.place - b.place)[0];
    fold(sched, one, other, wait);
    assert.equal(sched.people.has(other.id), false);
    assert.ok(sched._linePlaceTurn(one) >= last, 'le dernier passage des deux');
    assert.ok(sched._lineBase(one.id) >= before, 'jamais avant la meilleure des deux places');
  }
});

// Réunis dans Safari, puis un QR neuf dans l'autre navigateur : le bar sait déjà que c'est lui.
for (const [what, gone] of [['présent', false], ['parti', true]]) {
  test(`réuni, ${what}, un QR neuf dans un navigateur déjà prouvé : sa place y passe, sans prénom ni téléphone, dans les deux sens`, async t => {
    const { bar, origin, accept, find, same, names, leave } = await setup(t), device = phoneKeys({ origin });
    const brave = bar.phone(), safari = bar.phone(), [a, b] = bar.songs;
    const jp = await brave.solo('JP');
    await brave.choose(jp, a);
    await accept(brave, jp, device);
    const jean = await safari.solo('Jean-Pierre');
    await safari.choose(jean, b);
    await leave('JP');
    await find(safari, jean, device);
    await same(safari, jean);
    for (const phone of [brave, safari, brave]) {
      if (gone) await leave('Jean-Pierre');
      const seat = await place(bar, phone);
      assert.deepEqual([seat.id, seat.name, seat.returned], [jean.id, 'Jean-Pierre', true]);
      assert.deepEqual(await names(), [['Jean-Pierre', true]]);
      assert.equal((await bar.state()).people.length, 1, 'aucune place neuve');
    }
    // Un QR de table, dans l'autre navigateur : sa place y passe.
    const at = await bar.table('3'), page = await safari.ok(`/api/state?${new URLSearchParams(at)}`);
    assert.equal(page.direct, 'ready');
    const back = await safari.ok('/api/table/known/back', at);
    assert.deepEqual([back.id, back.returned, back.place], [jean.id, true, undefined]);
    assert.equal((await bar.state()).people[0].tableId, '3', 'sa place passe où est le QR');
    assert.deepEqual(await names(), [['Jean-Pierre', true]]);
  });
}

test('un navigateur réuni par le bar, ou inconnu, n’y a pas droit', async t => {
  const { bar, origin, accept } = await setup(t), device = phoneKeys({ origin });
  const one = bar.phone(), two = bar.phone();
  const jp = await one.solo('JP');
  await accept(one, jp, device);
  const max = await two.join('2', 'Max');
  await two.choose(max, bar.songs[0]);
  await bar.staff('regular/join', { one: { person: jp.id }, other: { person: max.id } });
  await bar.staff('person/leave', { personId: max.id });
  assert.deepEqual([(await place(bar, two)).id, (await place(bar, two)).name], [max.id, 'Max'], 'la sienne, jamais celle de JP');
  const at = await bar.table('3');
  assert.equal((await bar.phone().http('/api/table/known/back', { body: at })).status, 403);
});

test('deux clés dans le téléphone : « On te retrouve » ne demande que l’autre ; la phrase dit qui est réuni', async t => {
  const { bar, origin, accept, find, leave, names } = await setup(t), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone(), [a, b] = bar.songs;
  const jp = await brave.solo('JP');
  await brave.choose(jp, a);
  await accept(brave, jp, device);
  await leave('JP');
  const jean = await safari.solo('Jean-Pierre');
  await safari.choose(jean, b);
  await accept(safari, jean, device);
  const [first, second] = device.kept;
  const look = async (phone, p) => (await phone.ok('/api/table/known/look', phone.who(p))).allowCredentials?.map(item => item.id);
  assert.deepEqual(await look(safari, jean), [first.id]);
  // Il commence par le premier navigateur : redevenu JP, puis la ligne.
  await leave('Jean-Pierre');
  const back = await place(bar, brave), me = { ...back };
  assert.deepEqual([back.name, back.returned], ['JP', true]);
  assert.deepEqual(await look(brave, me), [second.id], 'même si la première a été remplacée');
  assert.deepEqual(await find(brave, me, device, second), { ask: 'Jean-Pierre', name: 'JP' });
  assert.deepEqual(await brave.ok('/api/table/known/same', { ...brave.who(me), yes: true }), { ok: true, joined: 'Jean-Pierre' });
  assert.deepEqual(await names(), [['JP', true]]);
  const unknown = bar.phone(), seat = await place(bar, unknown);
  assert.equal((await unknown.ok('/api/table/known/look', { table: seat.table, access: seat.access })).allowCredentials, undefined, 'page du prénom : sans liste');
});

test('l’autre attendait depuis longtemps, mais lui vient de chanter : il ne passe pas devant', async t => {
  const { bar, origin, accept, find, same } = await setup(t, { autoplay: true }), device = phoneKeys({ origin }), phones = {}, people = {};
  for (const [i, name] of ['JP', 'Zoé', 'Jean', 'Ana', 'Bob', 'Tom'].entries()) {
    phones[name] = bar.phone();
    people[name] = await phones[name].solo(name);
    await phones[name].choose(people[name], bar.songs[i]);
    await bar.finished(bar.songs[i]);
  }
  await until(async () => !(await bar.state()).tracked.length, 'scène libre');
  await accept(phones.JP, people.JP, device);
  await bar.staff('settings', { auto: false });
  await phones.Zoé.choose(people.Zoé, bar.songs[7]);
  await phones.JP.choose(people.JP, bar.songs[6]);
  await find(phones.Jean, people.Jean, device);
  await same(phones.Jean, people.Jean);
  const queue = (await bar.state()).queue.map(line => line.ids[0]);
  assert.deepEqual(queue, [people.Zoé.id, people.Jean.id]);
});

test('téléphone prêté un autre soir : « Max, c’est toi ? » Non, et sa liste lui revient quand même', async t => {
  const { bar, origin, accept, find, same, names, known } = await setup(t), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone();
  await accept(brave, await brave.join('1', 'JP'), device);
  await bar.newEvening();
  await brave.join('1', 'Max');
  const jp = await safari.join('2', 'JP');
  assert.equal((await find(safari, jp, device)).ask, 'Max');
  await same(safari, jp, false);
  assert.deepEqual(await names(), [['JP', true], ['Max', true]]);
  assert.deepEqual(await known(safari, jp), { person: jp.id, name: 'JP', key: 'here', apart: true });
});

test('réuni, puis réinscrit sous son ancien prénom dans le premier navigateur : la ligne y mène encore', async t => {
  const { bar, origin, accept, find, same, names, known } = await setup(t), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone();
  await accept(brave, await brave.join('1', 'JP'), device);
  const jean = await safari.join('1', 'Jean-Pierre');
  await find(safari, jean, device);
  await same(safari, jean);
  const again = await brave.join('1', 'JP');
  assert.deepEqual(await known(brave, again), { person: again.id, name: 'JP', others: true, lent: true });
  assert.equal((await brave.http('/api/table/known/ask', { body: brave.who(again) })).status, 403, 'pas de clé à créer');
  // Une autre cliente a une clé : la demande ne doit pas écarter la sienne.
  const zoe = bar.phone();
  await accept(zoe, await zoe.join('5', 'Zoé'), phoneKeys({ origin }));
  const { allowCredentials } = await brave.ok('/api/table/known/look', brave.who(again));
  assert.ok(!allowCredentials || allowCredentials.some(item => item.id === device.kept[0].id));
  assert.equal((await find(brave, again, device)).ask, 'Jean-Pierre');
  await same(brave, again);
  assert.deepEqual(await names(), [['JP', true], ['Zoé', true]]);
});

test('trois navigateurs, l’un en scène : la réunion en attente suit la personne', async t => {
  const { bar, origin, accept, find, same, names } = await setup(t, { autoplay: true, songSeconds: 60 }), device = phoneKeys({ origin });
  const [a, b, c] = [bar.phone(), bar.phone(), bar.phone()];
  const jp = await a.solo('JP');
  await accept(a, jp, device);
  const jean = await b.solo('Jean-Pierre'), pierrot = await c.solo('Pierrot');
  await a.choose(jp, bar.songs[0]);
  await until(async () => (await bar.state()).tracked.some(item => item.startedAt), 'JP en scène');
  await find(b, jean, device);
  assert.deepEqual(await b.ok('/api/table/known/same', { ...b.who(jean), yes: true }), { ok: true, joined: 'JP', later: true });
  await find(c, pierrot, device);
  await same(c, pierrot);
  bar.fake.skip();
  await until(async () => (await names()).length === 1, 'une seule personne');
  assert.deepEqual(await names(), [['Pierrot', true]]);
});

test('parti, puis inscrit à une autre table sous le même prénom : la même personne, sa clé ne sert plus à rien', async t => {
  const { bar, origin, known, accept, leave, names } = await setup(t), device = phoneKeys({ origin });
  const brave = bar.phone(), zoe = bar.phone();
  await accept(zoe, await zoe.join('5', 'Zoé'), phoneKeys({ origin }));
  const jp = await brave.join('1', 'JP');
  await accept(brave, jp, device);
  await leave('JP');
  const more = await brave.join('4', 'JP');
  assert.equal(more.id, jp.id);
  assert.equal((await known(brave, more)).key, 'here');
  assert.equal((await names()).filter(([name]) => name === 'JP').length, 1);
});

test('place reprise dans un navigateur où il s’appelait autrement : le premier navigateur le reconnaît toujours', async t => {
  const { bar, origin, accept, same, leave, names } = await setup(t), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone();
  const jp = await brave.join('1', 'JP');
  await accept(brave, jp, device);
  await safari.join('2', 'Jean-Pierre');
  await leave('Jean-Pierre');
  const at = await bar.table('3'), options = await safari.ok('/api/table/known/look', at);
  const back = await safari.ok('/api/table/known/find', { ...at, credential: device.get(options) });
  assert.deepEqual([back.id, back.ask], [jp.id, 'Jean-Pierre']);
  await same(safari, { ...jp, token: back.token });
  assert.deepEqual(await names(), [['JP', true]]);
  assert.deepEqual([(await place(bar, brave)).id, (await names()).length], [jp.id, 1]);
});

test('« Max, c’est toi ? » Non, puis « JP, c’est toi ? » Oui : sa liste, et Max reste', async t => {
  const { bar, origin, accept, find, same, names, known, regulars } = await setup(t), device = phoneKeys({ origin });
  const brave = bar.phone(), safari = bar.phone();
  await accept(brave, await brave.join('1', 'JP'), device);
  await bar.newEvening();
  await brave.join('1', 'Max');
  const jean = await safari.join('2', 'Jean-Pierre');
  assert.equal((await find(safari, jean, device)).ask, 'Max');
  await same(safari, jean, false);
  assert.equal((await known(safari, jean)).ask, 'JP');
  await same(safari, jean);
  assert.deepEqual([await names(), (await known(safari, jean)).key], [[['Jean-Pierre', true], ['Max', true]], 'here']);
  assert.ok((await regulars()).some(one => one.name === 'Jean-Pierre'));
});
