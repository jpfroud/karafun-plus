'use strict';
// Toute table dont le bar peut montrer le QR accepte des inscriptions tout de
// suite : installation neuve, fichier ou soirée d'une version d'avant, table
// ajoutée sans nombre de places, table créée par un déplacement. Ce que le bar
// a réglé ne bouge pas.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { start } = require('./real-bar');
const { sandboxCopy, serverEnv } = require('./server-mode-startup.test');
const { pcEnv } = require('./demo-server');
const { NightStateStore } = require('../night-state');

const seats = async bar => Object.fromEntries((await bar.tables()).map(table => [table.id, table.headcount]));
// Le client scanne le QR que la page du bar montre, puis donne son prénom.
async function join(bar, id, name) {
  const [, , table, access] = new URL((await bar.tables()).find(row => row.id === id).url).pathname.split('/').map(decodeURIComponent);
  const answer = await bar.phone('/api/table/person', { table, access, name });
  return { status: answer.status, code: answer.body.code, id: answer.body.id };
}

for (const [mode, env] of [['mode serveur', () => serverEnv()], ['mode PC', pcEnv]]) {
  test(`${mode} : installation neuve, la table 1 inscrit sans aucun réglage, et la nuit d’après aussi`, async t => {
    const settings = env();
    let bar = await start(t, { env: settings });
    assert.deepEqual(await seats(bar), { 1: 4 });
    assert.equal((await bar.state()).firstSteps.auto, true, 'le guide s’ouvre toujours seul');
    assert.equal((await join(bar, '1', 'Léa')).status, 200);
    // Soirée d'une version d'avant, reprise : la table sans places en reçoit, l'autre garde les siennes.
    await bar.staff('/api/staff/table', { id: '2', headcount: 9 });
    await bar.stop();
    const store = new NightStateStore(path.join(bar.dir, 'data', 'soiree')), night = store.load();
    night.scheduler.tables.find(table => table.id === '1').headcount = null;
    store.save(night);
    bar = await start(t, { dir: bar.dir, env: settings });
    assert.deepEqual(await seats(bar), { 1: 4, 2: 9 });
    assert.equal((await bar.state()).people.length, 1);
    assert.equal((await join(bar, '1', 'Tom')).status, 200);
  });
}

test('fichier des tables d’une version d’avant : places données à celles qui n’en ont pas', async t => {
  const dir = sandboxCopy(), file = path.join(dir, 'data', 'tables.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const row = (id, headcount) => ({ id, name: id === '1' ? 'Terrasse' : null, headcount, individual: false, secret: id.repeat(22) });
  fs.writeFileSync(file, JSON.stringify({ version: 1, baseUrl: null, tables: [row('1', null), row('2', 2)] }));
  const bar = await start(t, { dir });
  assert.deepEqual(await seats(bar), { 1: 4, 2: 2 });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).tables;
  assert.deepEqual(saved.map(table => [table.id, table.headcount]), [['1', 4], ['2', 2], ['Comptoir', null]], 'écrit, et « En solo » reste sans nombre');
  assert.equal((await join(bar, '1', 'Léa')).status, 200);
  // Même règle au redémarrage suivant : rien ne bouge.
  await bar.staff('/api/staff/table', { id: '1', headcount: 7 });
  assert.deepEqual(await seats(bar), { 1: 7, 2: 2 });
});

test('table ajoutée sans places, ou créée en déplaçant quelqu’un : elle accepte du monde ; le nombre suit les QR imprimés', async t => {
  const bar = await start(t), post = async (route, body) => { const answer = await bar.staff(route, body); assert.equal(answer.status, 200, answer.text); return answer.body; };
  await post('/api/staff/table', { id: '2' });
  await post('/api/staff/tables-create', { count: 3 });
  assert.deepEqual(await seats(bar), { 1: 4, 2: 4, 3: 4 });
  const lea = await join(bar, '1', 'Léa');
  const { target } = await post('/api/staff/people/move', { from: '1', personIds: [lea.id], newTable: true });
  assert.equal((await seats(bar))[target.id], 4);
  assert.equal((await join(bar, target.id, 'Tom')).status, 200, 'ses amis s’inscrivent à côté d’elle');
  // Une table qui existe garde le nombre donné par le bar.
  await post('/api/staff/table', { id: '2', headcount: 1 });
  await post('/api/staff/people/move', { from: target.id, personIds: [lea.id], to: '2' });
  assert.equal((await seats(bar))['2'], 1);
  await post('/api/staff/table/rename', { tableId: '2', name: 'Bar' });
  assert.equal((await seats(bar))['2'], 1);
  // Places choisies pour les QR imprimés : le nombre d'usage de ce bar.
  await post('/api/staff/lasting-qr', { count: 5, places: 8 });
  await post('/api/staff/table', { id: 'Balcon' });
  assert.equal((await seats(bar)).Balcon, 8);
});
