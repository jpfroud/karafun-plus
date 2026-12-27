'use strict';
// Démonstration (--demo) : le catalogue des chanteurs vient du faux KaraFun, jamais
// de karafun.com, et la page du bar ne parle pas d'un KaraFun à régler.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { startDemo } = require('./demo-server');
const { sandboxCopy } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');
const { CATALOG } = require('../fake-karafun');

const known = new Map(CATALOG.map(song => [song.songId, song.title]));

// Démo dont toute demande sortie de ce poste est écrite dans `sortie.txt` et refusée.
async function demo(t, from) {
  const dir = sandboxCopy(), left = path.join(dir, 'sortie.txt');
  fs.writeFileSync(path.join(dir, 'server.js'), `{ const real = globalThis.fetch; globalThis.fetch = (url, options) => {
    const { hostname } = new URL(url?.url || url);
    if (hostname === '127.0.0.1' || hostname === 'localhost') return real(url, options);
    require('node:fs').appendFileSync(${JSON.stringify(left)}, hostname + '\\n');
    return Promise.reject(new Error('sortie interdite')); }; }\n${fs.readFileSync(path.join(dir, 'server.js'), 'utf8')}`);
  const app = await startDemo(from, dir);
  t.after(() => app.stop());
  for (let i = 0; !(await app.staff('/api/staff/state')).body.kf?.ready; i++) {
    assert.ok(i < 100, 'démo jamais prête');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await app.staff('/api/staff/table', { id: '1', headcount: 4 });
  const [, , table, access] = (await app.tablePath('1')).split('/');
  const read = async route => {
    const r = await fetch(`${app.base}${route}`, { headers: { 'x-table-id': table, 'x-table-access': access } });
    return { status: r.status, body: await r.json() };
  };
  const until = async (check, what) => {
    for (let i = 0; i < 150; i++) {
      const now = (await app.staff('/api/staff/state')).body;
      if (check(now)) return now;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return assert.fail(what);
  };
  return { ...app, until, table, access, read, sorties: () => fs.existsSync(left) ? fs.readFileSync(left, 'utf8') : '' };
}

test('le faux KaraFun suit la langue du bar, comme les deux domaines du vrai', async t => {
  const { startFakeKaraFun } = require('../fake-karafun');
  const names = async (lang, port) => {
    const kf = await startFakeKaraFun({ port, lang });
    t.after(() => kf.close());
    return (await (await fetch(`${kf.base}/123456/?type=top`)).json()).map(list => list.name);
  };
  assert.deepEqual(await names('fr', 4411), ['Les plus chantées', 'Les plus chantées en français', 'Les plus chantées en anglais']);
  assert.deepEqual(await names('en', 4412), ['Top songs', 'Top English', 'Top French']);
});

test('catalogue de la démo : cinq onglets remplis par le faux KaraFun, rien vers karafun.com', async t => {
  const app = await demo(t, 3410);
  const state = await app.read(`/api/state?table=${app.table}&access=${app.access}`);
  assert.equal(state.body.catalogAvailable, true);
  const fromFake = songs => songs.every(song => known.get(song.songId) === song.title);
  for (const type of ['playlist', 'styles', 'top']) {
    const lists = await app.read(`/api/catalog/categories?type=${type}`);
    assert.equal(lists.status, 200, `${type} : ${JSON.stringify(lists.body)}`);
    assert.ok(lists.body.length >= 2, type);
    for (const { name, filter } of lists.body) {
      const page = await app.read(`/api/catalog/songs?filter=${filter}&offset=0`);
      assert.equal(page.status, 200, name);
      assert.ok(page.body.songs.length >= 5 && page.body.total >= page.body.songs.length && fromFake(page.body.songs), name);
      assert.deepEqual((await app.read(`/api/catalog/songs?filter=${filter}&offset=${page.body.total}`)).body.songs, [], `${name} : fin`);
    }
  }
  for (const type of ['news', 'featured']) {
    const songs = await app.read(`/api/catalog/highlights?type=${type}`);
    assert.equal(songs.status, 200, type);
    assert.ok(songs.body.length >= 5 && fromFake(songs.body), type);
  }
  assert.equal((await app.read('/api/catalog/songs?filter=pl_999&offset=0')).status, 502, 'liste inconnue');
  assert.equal(app.sorties(), '');
});

test('page du bar en démo : aucun réglage de KaraFun à vérifier', async t => {
  const app = await demo(t, 3420);
  const seen = (await app.staff('/api/staff/state')).body;
  assert.deepEqual([seen.startReminder, seen.settings.autoPlay], [null, true]);
});

test('en navigateur : une chanson ajoutée sans rien taper, deux titres proposés quand la recherche ne trouve rien', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Catalogue de la démo en navigateur');
  const app = await demo(t, 3430);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, locale: 'fr-FR' }), problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${app.base}/t/${app.table}/${app.access}`);
  await page.fill('#nameGateInput, #firstName', 'S01');
  await page.keyboard.press('Enter');
  await page.locator('[data-add-song]').first().click();
  await page.locator('[data-category-index]').first().click();
  await page.locator('[data-song-index]').first().click();
  await page.click('#appendSong');
  await app.until(now => now.people.some(person => person.name === 'S01' && (person.songCount || person.sentCount || now.stage?.ids?.includes(person.id))), 'chanson jamais ajoutée');

  await page.click('#nav-catalog');
  await page.fill('#searchInput', 'zzzz');
  await page.locator('.demo-empty').waitFor();
  assert.match(await page.textContent('.demo-empty'), /bar inventé.*une cinquantaine de titres/);
  assert.equal(await page.locator('#catalogContent [data-song-index]').count(), 2);
  await page.locator('#catalogContent [data-song-index]').first().click();
  assert.equal(await page.isVisible('#sheet'), true, 'le titre proposé se choisit');
  assert.deepEqual([problems, app.sorties()], [[], '']);
});
