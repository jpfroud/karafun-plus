'use strict';
// « Déjà chantées » (demande du propriétaire du 28 décembre 2026) sur le vrai
// serveur et le faux KaraFun, soirée après soirée (evening-bar.js). Les numéros
// sont ceux des seize cas de la mission ; les bornes du module seul sont dans
// sung-songs.test.js, les écrans dans sung-songs-screens.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startBar, until, sleep } = require('./evening-bar');

const folder = bar => path.join(bar.dir, 'data', 'deja-chantees');
const secretOf = async phone => new URL((await phone.ok('/api/table/sung/link')).url).hash.slice(1);
const link = (phone, secret) => phone.http('/api/table/sung/link', { body: { secret } });
// Chanson demandée, chantée jusqu'au bout.
async function sing(bar, phone, person, song, times = 1) {
  await phone.choose(person, song);
  return bar.finished(song, times);
}
// Titre ajouté et lancé directement dans KaraFun : il n'est dans aucune liste.
async function karafunSong(bar, song) {
  bar.fake.manualAdd(song.songId, 'Bar');
  await bar.staff('kf', { action: 'play' });
  await until(() => bar.fake.state().state === 'playing', 'titre de KaraFun sur scène');
}
// Duo accepté pendant qu'un titre de KaraFun occupe la scène.
async function duet(bar, [phone, owner], [other, guest], song) {
  await karafunSong(bar, bar.songs[20]);
  await phone.ok('/api/table/duet', { ...phone.who(owner), song, partnerId: guest.id });
  const invite = (await bar.state()).duoInvites[0];
  if (invite) await other.ok('/api/table/duet/answer', { ...other.who(guest), accept: true, entryId: invite.entryId });
}

test('1, 2, 4 : une liste par téléphone, retrouvée une autre soirée sous un autre nom à une autre table, et redemandée', async t => {
  const bar = await startBar(t), [a, b, c] = bar.songs;
  const max = bar.phone(), julie = bar.phone(), other = bar.phone();
  const here = await max.join('1', 'Max');
  assert.deepEqual(await max.list(), { songs: [], others: 0 });
  assert.equal((await max.state(here)).sung, undefined, 'liste vide : la page n’en sait rien');
  await sing(bar, max, here, { ...a, title: 'Titre inventé par un téléphone' });
  const [sung] = (await max.list()).songs;
  assert.deepEqual([sung.songId, sung.title, sung.artist], [a.songId, a.title, a.artist], 'texte de KaraFun, jamais celui du téléphone');
  assert.ok(Math.abs(sung.at - Date.now()) < 60000);
  assert.equal((await max.state(here)).sung, 1);

  await sing(bar, julie, await julie.join('2', 'Julie'), b);
  await sing(bar, other, await other.join('3', 'Julie'), c);
  assert.deepEqual(await julie.titles(), [b.title]);
  assert.deepEqual(await other.titles(), [c.title]);
  assert.deepEqual(await max.titles(), [a.title]);

  await bar.newEvening();
  const later = await max.join('4', 'Dédé');
  assert.equal((await max.state(later)).sung, 1);
  await max.choose(later, (await max.list()).songs[0]);
  await bar.finished(a);
  assert.deepEqual(await max.titles(), [a.title], 'une ligne par chanson');
  assert.ok((await max.list()).songs[0].at > sung.at);

  // Déplacé et renommé par le bar, puis parti et inscrit ailleurs.
  await bar.table('5');
  await bar.staff('people/move', { from: '4', to: '5', personIds: [later.id] });
  const moved = { ...later, ...await bar.table('5') };
  await max.rename(moved, 'Maxou');
  await sing(bar, max, moved, b);
  assert.deepEqual(await max.titles(), [b.title, a.title]);
  await bar.staff('person/leave', { personId: later.id });
  await sing(bar, max, await max.join('6', 'Max'), c);
  assert.deepEqual(await max.titles(), [c.title, b.title, a.title]);

  // Rien de la liste n'est montré au bar, ni gardé avec la soirée.
  const [{ hash }] = JSON.parse(fs.readFileSync(path.join(folder(bar), fs.readdirSync(folder(bar)).find(name => name.startsWith('liste-'))), 'utf8')).phones;
  assert.ok(!JSON.stringify(await bar.state()).includes(hash));
  assert.ok(!/homePhone|stageSong|sungBy|deja-chantees/.test(JSON.stringify(await bar.state())));
  for (const name of fs.readdirSync(path.join(bar.dir, 'journal'))) assert.ok(!fs.readFileSync(path.join(bar.dir, 'journal', name), 'utf8').includes(hash));
  for (const evening of fs.readdirSync(path.join(bar.dir, 'data', 'soirees'), { recursive: true })) {
    const file = path.join(bar.dir, 'data', 'soirees', evening);
    if (fs.statSync(file).isFile()) assert.ok(!fs.readFileSync(file, 'utf8').includes(hash), evening);
  }
});

test('3 : une personne ajoutée sans téléphone ne remplit pas la liste ; leur duo y entre une fois ; une vieille page suit la règle « première présente »', async t => {
  const bar = await startBar(t), [a, b, c, d, e] = bar.songs;
  const max = bar.phone();
  const lea = await max.join('1', 'Léa', { noPhone: true });
  await sing(bar, max, lea, a);
  assert.deepEqual(await max.titles(), [], 'même inscrite la première');
  const me = await max.join('1', 'Max'), old = await max.join('1', 'Zoé');
  await sing(bar, max, old, b);
  assert.deepEqual(await max.titles(), [], 'Max est inscrit avant elle');
  await duet(bar, [max, me], [max, lea], c);
  assert.equal((await bar.finished(c)).people.length, 2);
  assert.deepEqual(await max.titles(), [c.title]);
  await bar.staff('person/leave', { personId: me.id });
  await sing(bar, max, old, d);
  assert.deepEqual(await max.titles(), [d.title, c.title], 'Max parti, la suivante de la vieille page remplit la liste');
  await sing(bar, max, lea, e);
  assert.deepEqual(await max.titles(), [d.title, c.title]);
});

test('5 : QR individuel, puis passage à une table ; événement privé ; place jamais nommée', async t => {
  const bar = await startBar(t), [a, b, c, d] = bar.songs;
  const solo = bar.phone(), me = await solo.solo('Sam');
  await sing(bar, solo, me, a);
  assert.deepEqual(await solo.titles(), [a.title]);
  await bar.table('1');
  await bar.staff('people/move', { from: 'Comptoir', to: '1', personIds: [me.id] });
  await sing(bar, solo, { ...me, ...await bar.table('1') }, b);
  assert.deepEqual(await solo.titles(), [b.title, a.title]);

  const { url } = await bar.staff('private-event', { enabled: true });
  const [, , table, access] = new URL(url).pathname.split('/'), event = new URL(url).searchParams.get('evenement');
  const guest = bar.phone();
  const place = { table, access, ...await guest.ok('/api/table/enter', { table, access, event }) };
  await guest.rename(place, 'Ana');
  await sing(bar, guest, place, c);
  assert.deepEqual(await guest.titles(), [c.title]);
  // QR de l'événement ouvert sans donner de prénom, puis inscription à une table.
  const shy = bar.phone();
  await shy.ok('/api/table/enter', { table, access, event });
  await sing(bar, shy, await shy.join('1', 'Lou'), d);
  assert.deepEqual(await shy.titles(), [d.title], 'la place sans prénom ne compte pas');
});

test('6 : reprise par un autre téléphone, ou « Continuer dans Safari » : ses chansons vont dans sa liste à lui', async t => {
  const bar = await startBar(t), [a, b, c] = bar.songs;
  const max = bar.phone(), helper = bar.phone(), safari = bar.phone();
  const me = await max.join('1', 'Max');
  const { url } = await bar.staff('person/share', { personId: me.id });
  const claimed = { ...me, ...await helper.ok('/api/table/person/claim', { table: me.table, access: me.access, link: new URL(url).searchParams.get('reprise') }) };
  await sing(bar, helper, claimed, a);
  assert.deepEqual([await max.titles(), await helper.titles()], [[a.title], []]);
  await sing(bar, helper, await helper.join('1', 'Bob'), b);
  assert.deepEqual([await max.titles(), await helper.titles()], [[a.title], [b.title]]);

  const { code } = await helper.ok('/api/table/phone/link', { table: me.table, access: me.access, tokens: [claimed.token] });
  await safari.ok(`/api/state?${new URLSearchParams({ table: me.table, access: me.access, suite: code })}`);
  await sing(bar, safari, claimed, c);
  assert.deepEqual([await max.titles(), await helper.titles(), await safari.titles()], [[c.title, a.title], [b.title], []]);
});

test('6 : QR individuel repris avant le prénom : la liste est celle du téléphone qui le donne', async t => {
  const bar = await startBar(t), [a] = bar.songs;
  const first = bar.phone(), second = bar.phone();
  const url = new URL((await bar.staff('solo-invite', {})).url), [, , table, access] = url.pathname.split('/'), invitation = url.searchParams.get('invitation');
  await first.ok('/api/table/solo/open', { table, access, invitation });
  const place = { table, access, ...await second.ok('/api/table/solo/open', { table, access, invitation }) };
  await second.rename(place, 'Sam');
  await sing(bar, second, place, a);
  assert.deepEqual([await first.titles(), await second.titles()], [[], [a.title]]);
});

test('7 : duo entre deux téléphones ; duo noté, corrigé puis annulé par le bar, pendant ou après la chanson', async t => {
  const bar = await startBar(t), [a, b, c] = bar.songs;
  const [max, lea, zoe] = [bar.phone(), bar.phone(), bar.phone()];
  const me = await max.join('1', 'Max'), her = await lea.join('2', 'Léa'), third = await zoe.join('3', 'Zoé');
  await duet(bar, [max, me], [lea, her], a);
  await bar.finished(a);
  assert.deepEqual([await max.titles(), await lea.titles()], [[a.title], [a.title]]);

  const passage = await sing(bar, max, me, b);
  assert.deepEqual(await lea.titles(), [a.title]);
  await bar.staff('duo-mark', { stageEntryId: passage.id, partnerId: her.id, replace: true });
  assert.deepEqual(await lea.titles(), [b.title, a.title]);
  await bar.staff('duo-mark', { stageEntryId: passage.id, partnerId: third.id, replace: true });
  assert.deepEqual([await lea.titles(), await zoe.titles(), await max.titles()], [[a.title], [b.title], [b.title, a.title]]);
  await bar.staff('duo-unmark', { stageEntryId: passage.id });
  assert.deepEqual([await zoe.titles(), await max.titles()], [[], [b.title, a.title]]);

  await max.choose(me, c);
  await bar.onStage(c);
  await bar.staff('duo-mark', { queueId: bar.fake.state().queue[0].queueId, partnerId: her.id });
  await bar.finished(c);
  assert.deepEqual([await lea.titles(), await max.titles()], [[c.title, a.title], [c.title, b.title, a.title]]);
});

test('7 : table partie pendant ou après la chanson : qui a chanté garde sa chanson, duo corrigé ensuite compris', async t => {
  const bar = await startBar(t, { songSeconds: 3 }), [a, b] = bar.songs;
  const [max, lea] = [bar.phone(), bar.phone()];
  const me = await max.join('1', 'Max'), her = await lea.join('2', 'Léa');
  const passage = await sing(bar, max, me, a);
  await bar.staff('duo-mark', { stageEntryId: passage.id, partnerId: her.id, replace: true });
  await bar.staff('table-left', { id: '1' });
  await bar.staff('duo-unmark', { stageEntryId: passage.id });
  assert.deepEqual([await max.titles(), await lea.titles()], [[a.title], []], 'le bar retire Léa ; Max, parti, garde la sienne');

  // Leurs deux téléphones réunis avant la correction du bar : la chanson reste.
  const zoe = bar.phone(), third = await zoe.join('3', 'Zoé'), c = bar.songs[2];
  const next = await sing(bar, zoe, third, c);
  await bar.staff('duo-mark', { stageEntryId: next.id, partnerId: her.id, replace: true });
  assert.equal((await link(lea, await secretOf(zoe))).status, 200);
  await bar.staff('duo-unmark', { stageEntryId: next.id });
  assert.deepEqual([await zoe.titles(), await lea.titles()], [[c.title], [c.title]]);

  await lea.choose(her, b);
  await bar.onStage(b);
  await bar.staff('table-left', { id: '2' });
  await bar.finished(b);
  assert.deepEqual(await lea.titles(), [b.title, c.title], 'finie après le départ de la table');
});

test('8 : passée tout de suite, retirée avant de partir, Battle, titre de KaraFun et chanson d’essai n’y entrent pas ; relancée, une fois', async t => {
  const bar = await startBar(t, { songSeconds: 3, minMs: 1500 }), [a, b, c, d, e, f] = bar.songs;
  const max = bar.phone(), me = await max.join('1', 'Max');
  await max.choose(me, a);
  await bar.onStage(a);
  bar.fake.skip();
  await bar.finished(a);
  assert.deepEqual(await max.titles(), [], 'passée tout de suite');

  await karafunSong(bar, b);
  await until(() => !bar.fake.state().queue.length, 'titre de KaraFun fini');
  await max.choose(me, c);
  await bar.onStage(c);
  await sleep(300);
  await bar.staff('kf', { action: 'restart' });
  await bar.finished(c);
  await bar.quiet();
  assert.deepEqual(await max.titles(), [c.title], 'relancée depuis le début : une ligne ; le titre de KaraFun, non');

  await max.choose(me, d);
  await bar.onStage(d);
  await max.choose(me, e);
  const waiting = (await max.state(me)).people?.find(p => p.id === me.id);
  const queued = (await bar.state()).queue.find(line => line.song?.title === e.title || line.title === e.title);
  const entryId = queued?.entryId || queued?.song?.entryId || waiting?.song?.entryId;
  assert.ok(entryId, 'titre en attente trouvé');
  await max.ok('/api/table/song/remove', { ...max.who(me), entryId });
  await bar.finished(d);
  assert.deepEqual(await max.titles(), [d.title, c.title], 'retirée avant de partir');

  await max.ok(`/api/search?${new URLSearchParams({ table: me.table, access: me.access, q: f.title })}`);
  await bar.staff('battle/launch', { song: f });
  await until(() => bar.fake.state().queue.some(item => item.songId === f.songId), 'Battle dans KaraFun');
  // Refusé tant que l'application n'a pas lu la confirmation de KaraFun.
  const play = `/api/staff/kf?key=${encodeURIComponent(bar.key)}`;
  await until(async () => (await bar.http(play, { body: { action: 'play' } })).status === 200, 'Battle lancée');
  await sleep(2200);
  bar.fake.skip();
  await sleep(400);
  assert.deepEqual(await max.titles(), [d.title, c.title], 'Battle');
});

test('8 : chanson d’essai des premiers pas', async t => {
  const bar = await startBar(t), [a] = bar.songs;
  await bar.staff('first-steps', { action: 'step', step: 'try' });
  const { trial } = (await bar.state()).firstSteps;
  const [, , table, access] = new URL(trial.url).pathname.split('/');
  const phone = bar.phone();
  const me = { table: decodeURIComponent(table), access, ...await phone.ok('/api/table/person', { table: decodeURIComponent(table), access, name: 'Essai' }) };
  await phone.choose(me, a);
  await until(() => bar.fake.state().state === 'playing', 'essai sur scène');
  await until(() => bar.fake.state().state !== 'playing', 'essai fini');
  await sleep(300);
  assert.deepEqual(await phone.titles(), []);
  assert.equal(fs.existsSync(folder(bar)), false);
});

test('9 : serveur redémarré au milieu d’une chanson, puis entre deux soirées ; soirée fermée pendant une chanson', async t => {
  const bar = await startBar(t, { songSeconds: 5, minMs: 1000 }), [a, b, c] = bar.songs;
  const max = bar.phone();
  let me = await max.join('1', 'Max');
  await max.choose(me, a);
  await bar.onStage(a);
  await bar.stop();
  await bar.start();
  await bar.finished(a);
  assert.deepEqual(await max.titles(), [a.title]);

  await max.choose(me, b);
  await bar.onStage(b);
  await bar.newEvening();
  assert.deepEqual(await max.titles(), [a.title], 'à peine commencée : elle attend sa fin');
  await until(async () => (await max.titles()).length === 2, 'chanson finie après la soirée');
  assert.deepEqual(await max.titles(), [b.title, a.title]);

  me = await max.join('2', 'Max');
  await max.choose(me, c);
  await bar.onStage(c);
  await sleep(1200);
  await bar.newEvening();
  assert.deepEqual(await max.titles(), [c.title, b.title, a.title], 'déjà chantée : tout de suite');
  await bar.stop();
  await bar.start();
  assert.deepEqual(await max.titles(), [c.title, b.title, a.title]);
});

test('10, 11 : relier un téléphone, réunir deux listes, sixième téléphone, retirer et tout effacer', async t => {
  const bar = await startBar(t), [a, b, c] = bar.songs;
  const max = bar.phone(), fresh = bar.phone(), lea = bar.phone();
  const me = await max.join('1', 'Max');
  assert.equal((await max.http('/api/table/sung/link')).status, 400, 'rien à transmettre');
  await sing(bar, max, me, a);
  const secret = await secretOf(max), { url, qr } = await max.ok('/api/table/sung/link');
  assert.equal(new URL(url).pathname, '/deja-chantees');
  assert.equal(new URL(url).search, '', 'le secret n’est que derrière le #');
  assert.ok(secret.length >= 22 && qr.startsWith('data:image/png'));
  assert.equal(await secretOf(max), secret);

  // Robot d'aperçu : la page, sans témoin posé ni rien de relié.
  const seen = await bar.http('/deja-chantees');
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.cookies, []);
  assert.ok(!seen.body.includes(a.title));
  const look = await fresh.ok('/api/table/sung/look', { secret });
  assert.deepEqual([look.count, look.songs.map(song => song.title)], [1, [a.title]]);
  assert.equal(fresh.jar.size, 0, 'regarder ne pose aucun témoin');
  assert.deepEqual(await fresh.titles(), []);
  // Avant toute inscription : le témoin est posé là, et gardé ensuite.
  assert.equal((await link(fresh, secret)).body.place, null);
  assert.deepEqual([await fresh.titles(), (await max.list()).others], [[a.title], 1]);
  const device = fresh.jar.get('karaoke_device');
  await sing(bar, fresh, await fresh.join('2', 'Max'), b);
  assert.equal(fresh.jar.get('karaoke_device'), device);
  assert.deepEqual(await max.titles(), [b.title, a.title]);

  // Un téléphone inscrit ce soir, avec sa propre liste ; deux fois de suite.
  await sing(bar, lea, await lea.join('3', 'Léa'), c);
  for (let i = 0; i < 2; i++) {
    const answer = await link(lea, secret);
    assert.equal(answer.status, 200);
    assert.match(answer.body.place, /^\/t\/3\//);
    assert.deepEqual(await max.titles(), [c.title, b.title, a.title]);
    assert.equal((await max.list()).others, 2);
  }

  for (const bad of ['', secret.slice(0, 20), `${secret}x`, 'A'.repeat(32), '../../server.js', null, { a: 1 }, 'x'.repeat(100000)]) {
    for (const route of ['look', 'link']) {
      const answer = await bar.http(`/api/table/sung/${route}`, { body: { secret: bad } });
      assert.ok([400, 403, 413].includes(answer.status), `${route} ${String(bad).slice(0, 20)} : ${answer.status}`);
      assert.deepEqual(answer.cookies, [], 'lien mort : aucun témoin');
    }
  }
  const foreign = await bar.http('/api/table/sung/link', { body: { secret }, headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(foreign.status, 403);
  assert.deepEqual(foreign.cookies, []);

  await max.ok('/api/table/sung/remove', { songId: b.songId });
  assert.deepEqual(await lea.titles(), [c.title, a.title]);
  await max.ok('/api/table/sung/forget', {});
  assert.deepEqual(await max.titles(), []);
  assert.equal((await max.state(me)).sung, undefined);
  assert.deepEqual([await lea.titles(), (await lea.list()).others], [[c.title, a.title], 1]);

  const more = Array.from({ length: 4 }, () => bar.phone());
  for (const one of more) assert.equal((await link(one, secret)).status, 200);
  assert.deepEqual([await fresh.titles(), await more[3].titles()], [[], [c.title, a.title]], 'cinq au plus : le plus anciennement vu est parti');
  for (const one of [lea, ...more]) await one.ok('/api/table/sung/forget', {});
  assert.equal((await bar.http('/api/table/sung/look', { body: { secret } })).status, 400, 'liste effacée : lien mort');
  assert.deepEqual(fs.readdirSync(folder(bar)).filter(name => name.startsWith('liste-') && 'songs' in JSON.parse(fs.readFileSync(path.join(folder(bar), name), 'utf8'))), []);
});

test('12 : fichier abîmé, puis dossier impossible à écrire : la soirée continue, une ligne au journal technique', async t => {
  const bar = await startBar(t), [a, b, c, d] = bar.songs;
  const max = bar.phone(), me = await max.join('1', 'Max');
  await sing(bar, max, me, a);
  for (const name of fs.readdirSync(folder(bar))) fs.writeFileSync(path.join(folder(bar), name), '{"secret":"coup');
  await bar.stop(); await bar.start();
  assert.equal((await max.state(me)).sung, undefined);
  assert.deepEqual(await max.titles(), []);
  await sing(bar, max, me, b);
  assert.deepEqual(await max.titles(), [b.title]);
  // Un fichier à la place du dossier : ni lecture ni écriture possibles.
  fs.rmSync(folder(bar), { recursive: true, maxRetries: 3 });
  fs.writeFileSync(folder(bar), 'occupé');
  await sing(bar, max, me, c);
  await sing(bar, max, me, d);
  assert.equal((await max.state(me)).queue !== undefined, true);
  assert.equal((await bar.http('/readyz')).status, 200);
  const log = fs.readdirSync(path.join(bar.dir, 'journal')).filter(name => name.startsWith('serveur-')).map(name => fs.readFileSync(path.join(bar.dir, 'journal', name), 'utf8')).join('');
  const lines = log.split('\n').filter(line => line.includes('Déjà chantées'));
  assert.ok(lines.length >= 1 && lines.length <= 4, lines.join('\n'));
  assert.ok(lines.every(line => !/[0-9a-f]{12}/.test(line)));
});

test('13 : les deux témoins durent un an ; témoin mal formé : aucune liste', async t => {
  const bar = await startBar(t);
  const at = await bar.table('1');
  const { cookies } = await bar.http('/api/table/person', { body: { ...at, name: 'Max' } });
  assert.equal(cookies.length, 2);
  for (const line of cookies) assert.match(line, /; Max-Age=31536000;/);
  for (const bad of ['../../server', 'x'.repeat(5000), '', '%2e%2e']) {
    const answer = await bar.http('/api/table/sung', { headers: { cookie: `karaoke_device=${bad}` } });
    assert.deepEqual([answer.status, answer.body], [200, { songs: [], others: 0 }]);
  }
});

test('absente de la démonstration et d’une soirée unique', async t => {
  const bar = await startBar(t, { args: dir => ['--one-night', dir] }), [a] = bar.songs;
  const max = bar.phone(), me = await max.join('1', 'Max');
  await sing(bar, max, me, a);
  assert.deepEqual(await max.titles(), []);
  assert.equal((await max.state(me)).sung, undefined);
  assert.equal((await bar.http('/api/table/sung/look', { body: { secret: 'A'.repeat(32) } })).status, 400);
  assert.equal(fs.existsSync(folder(bar)), false);
});

test('16 : une soirée sans ces champs reprend ; un champ abîmé est oublié', () => {
  const { snapshotNight, restoreNight } = require('../night-state');
  const { Scheduler } = require('../scheduler'), { TableAccess } = require('../table-access');
  const night = homePhone => {
    const scheduler = new Scheduler(), access = new TableAccess();
    scheduler.table('1'); scheduler.setHeadcount('1', 2); access.issue('1');
    Object.assign(scheduler.join({ tableId: '1', name: 'Max' }), homePhone === undefined ? {} : { homePhone });
    const saved = JSON.parse(JSON.stringify(snapshotNight({ scheduler, access, pending: null, tracked: [], settings: { auto: true, autoPlay: false, baseUrl: '', pushDelaySec: 45, playDelaySec: 8 } })));
    const back = new Scheduler();
    restoreNight(saved, { scheduler: back, access: new TableAccess(), settings: {} });
    return [...back.people.values()][0].homePhone;
  };
  assert.equal(night('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(night(undefined), undefined);
  assert.equal(night('../x'), undefined);
});
