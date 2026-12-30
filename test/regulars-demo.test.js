'use strict';
// « Habitués » dans une soirée fictive (`--demo`) : une douzaine de fiches fictives, en
// mémoire seulement, et un chanteur à réunir à son ancienne fiche. Les écrans, dans
// Chromium et WebKit à 390 et 1280 px. HABITUES_PHOTOS=<dossier> garde les photos.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startDemo } = require('./demo-server');
const { sandboxCopy } = require('./server-mode-startup.test');
const { startBar, addClients, until, MIN } = require('./evening-bar');
const { findPlaywright, hasEngine, skipped } = require('./playwright-browser');
const { CATALOG } = require('../fake-karafun');

const kept = dir => path.join(dir, 'data', 'deja-chantees');
async function demo(t, more = ['--song-seconds', '600']) {
  const dir = sandboxCopy(), file = path.join(dir, 'server.js'), source = fs.readFileSync(file, 'utf8');
  assert.equal(source.split(MIN).length, 2);
  fs.writeFileSync(file, source.replace(MIN, 'const SUNG_MIN_MS = 800;'));
  const bar = await startDemo(3400, dir, more);
  t.after(() => bar.stop());
  return addClients(bar);
}
const list = async bar => (await bar.staff('regulars')).people;
const evenings = async (bar, me) => (await bar.state()).people.find(p => p.id === me.id).evenings;
const card = async (bar, params) => (await bar.http(`/api/staff/regular?${new URLSearchParams({ ...params, key: bar.key })}`)).body;

test('soirée fictive : douze habitués, deux qui reviennent, un à réunir puis à séparer', async t => {
  const bar = await demo(t);
  assert.equal((await bar.state()).regulars, true);
  const people = await list(bar);
  assert.equal(people.length, 12);
  assert.equal(new Set(people.map(row => row.name)).size, 12);
  assert.ok(people.every(row => row.evenings >= 1) && people.some(row => row.others.length));
  const titles = new Set(CATALOG.map(song => song.title));
  for (const row of people) {
    const { songs, days } = await card(bar, { id: row.id });
    assert.ok(songs.length && songs.every(song => titles.has(song.title)), row.name);
    assert.ok(days.every(day => day < new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10)), 'des soirs passés');
  }

  // Les adresses normales, sans rien de plus : un prénom connu retrouve sa fiche.
  const lea = bar.phone(), meLea = await lea.join('2', 'Léa');
  assert.equal(await evenings(bar, meLea), 5);
  assert.equal((await lea.list()).others, 0, 'un seul téléphone : le sien');
  assert.ok((await lea.titles()).includes('Dancing Queen'));
  assert.equal((await list(bar)).length, 12);
  const other = bar.phone();
  assert.equal(await evenings(bar, await other.join('3', 'lea')), 1, 'le premier inscrit seulement');
  assert.deepEqual(await other.titles(), []);
  assert.equal(await evenings(bar, await bar.phone().join('5', 'Inès')), 1);

  // Hugo a changé de téléphone.
  const hugo = bar.phone(), meHugo = await hugo.join('9', 'Hugo');
  assert.equal(await evenings(bar, meHugo), 1);
  assert.deepEqual(await hugo.titles(), []);
  const old = people.find(row => row.name === 'Hugo');
  await bar.staff('regular/join', { one: { person: meHugo.id }, other: { id: old.id } });
  assert.equal(await evenings(bar, meHugo), old.evenings + 1);
  const joined = await hugo.list();
  assert.ok(joined.joined && joined.songs.length > 1);
  await hugo.ok('/api/table/sung/split', {});
  assert.deepEqual(await hugo.titles(), [], '« Ce n’est pas moi »');
  await bar.staff('regular/join', { one: { person: meHugo.id }, other: { id: old.id } });
  await bar.staff('regular/split', { id: old.id });
  assert.equal(await evenings(bar, meHugo), 1);
  assert.equal((await list(bar)).length, 12);

  await bar.staff('regular/rename', { id: old.id, name: 'Hugues' });
  assert.equal((await card(bar, { id: old.id })).name, 'Hugues');
  await bar.staff('regular/erase', { id: old.id, parts: [] });
  assert.equal((await list(bar)).length, 11);

  // « Ne plus rien garder », puis un prénom connu : le refus tient.
  const quiet = bar.phone(), at = await bar.table('12');
  await quiet.join('12', 'Zoé');
  await quiet.ok('/api/table/sung/keep', { keep: false });
  const karim = await quiet.ok('/api/table/person', { table: at.table, access: at.access, name: 'Karim' });
  assert.equal(await evenings(bar, karim), undefined);

  // Rien sur le disque, et tout s'efface à la fin de la soirée.
  assert.equal(fs.existsSync(kept(bar.dir)), false);
  await bar.newEvening();
  assert.deepEqual(await lea.titles(), []);
  assert.deepEqual((await list(bar)).map(row => row.name).sort(), people.map(row => row.name).sort());
  assert.equal(await evenings(bar, await bar.phone().join('9', 'Hugo')), 1);
});

test('soirée fictive : une chanson chantée ce soir s’ajoute ; celle qui finit après la fin ne laisse rien', async t => {
  const bar = await demo(t, ['--song-seconds', '3']);
  const max = bar.phone(), me = await max.join('1', 'Max');
  await max.choose(me, CATALOG[5]);
  await until(async () => (await max.titles()).length === 1, 'la chanson dans la liste', 40000);
  assert.ok((await list(bar)).some(row => row.name === 'Max' && row.evenings === 1));
  await max.choose(me, CATALOG[6]);
  await bar.onStage(CATALOG[6]);
  await bar.newEvening();
  await new Promise(resolve => setTimeout(resolve, 6000));
  assert.deepEqual(await max.titles(), []);
  assert.equal((await list(bar)).length, 12);
  assert.equal(fs.existsSync(kept(bar.dir)), false);
});

test('soirée fictive : Hugo a changé de téléphone, une de ses chansons lui rend sa liste, en mémoire seulement', async t => {
  const bar = await demo(t), hugo = bar.phone(), me = await hugo.join('1', 'Hugo');
  await until(async () => (await hugo.state(me)).known, 'le bar connaît quelqu’un');
  const { question } = await hugo.ok('/api/table/known/ask', { ...hugo.who(me), auto: true });
  assert.equal(question.titles.length, 6);
  const titles = ['Je te promets', 'Quand la musique est bonne', 'L\'aventurier', 'Les lacs du Connemara'];
  const index = question.titles.findIndex(song => titles.includes(song.title));
  const answer = await hugo.ok('/api/table/known/answer', { ...hugo.who(me), index });
  assert.deepEqual([answer.found, answer.count], [true, 4]);
  assert.deepEqual((await hugo.titles()).sort(), [...titles].sort());
  assert.equal(fs.existsSync(kept(bar.dir)), false);
});

test('soirée fictive : le témoin du téléphone ne dure pas un an, et celui d’une vraie soirée n’est pas raccourci', async t => {
  const bar = await demo(t), at = await bar.table('1');
  const first = await bar.http('/api/table/person', { body: { ...at, name: 'Max' } });
  assert.equal(first.cookies.length, 2);
  for (const line of first.cookies) assert.ok(Number(/; Max-Age=(\d+);/.exec(line)[1]) <= 86400, line);
  const cookie = first.cookies.map(line => line.split(';')[0]).join('; ');
  const again = await bar.http('/api/table/person', { body: { ...at, name: 'Paul' }, headers: { cookie } });
  assert.deepEqual([again.status, again.cookies], [200, []]);
});

test('sans --demo : aucun habitué fictif, même avec un dossier vide', async t => {
  const bar = await startBar(t, { songSeconds: 600, autoplay: false });
  for (const name of ['Léa', 'Karim', 'Hugo']) assert.equal(await evenings(bar, await bar.phone().join('1', name)), 1, name);
  assert.deepEqual(await list(bar), []);
  await bar.newEvening();
  assert.deepEqual(await list(bar), []);
  assert.equal(await evenings(bar, await bar.phone().join('1', 'Léa')), 1);
});

const playwright = findPlaywright();
if (!playwright) skipped('Habitués, soirée fictive');
else for (const engine of ['chromium', 'webkit'].filter(name => hasEngine(playwright, name))) {
  test(`écrans de la soirée fictive (${engine})`, async t => {
    const bar = await demo(t);
    const browser = await playwright[engine].launch();
    t.after(() => browser.close());
    const errors = [], END = 'Soirée fictive : tout s’efface à la fin.';
    const open = async (width, locale = 'fr-FR') => {
      const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 }, locale });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      return page;
    };
    const photo = (page, name) => process.env.HABITUES_PHOTOS ? page.screenshot({ path: path.join(process.env.HABITUES_PHOTOS, `${engine}-demo-${name}.png`) }) : null;
    const fits = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${what} : rien ne dépasse`);
    const lea = await bar.phone().join('2', 'Léa');
    for (const [width, locale] of [[390, 'fr-FR'], [1280, 'fr-FR'], [390, 'en-US']]) {
      const fr = locale === 'fr-FR', what = `${width}-${locale.slice(0, 2)}`;
      // Hugo s'inscrit sur son nouveau téléphone.
      const phone = await open(width, locale), at = await bar.table(String(width + (fr ? 0 : 1)));
      await phone.goto(`${bar.base}/t/${at.table}/${at.access}`);
      await phone.waitForSelector('#joinForm .kept-note:visible');
      assert.deepEqual(await phone.locator('#joinForm .kept-note:visible').allTextContents(),
        [fr ? 'Soirée fictive : ton prénom et tes chansons s’effacent à la fin.' : 'Pretend evening: your name and your songs are cleared at the end.']);
      await photo(phone, `${what}-inscription`);
      await phone.fill('#firstName', 'Hugo');
      await phone.click('#joinSubmit');
      await phone.waitForFunction(() => document.querySelector('#peopleList')?.textContent.includes('Hugo'));
      const me = (await bar.state()).people.filter(p => p.name === 'Hugo').at(-1);

      const staff = await open(width);
      await staff.goto(`${bar.base}/staff?key=${encodeURIComponent(bar.key)}#reperes`);
      await staff.click('#regularsGo');
      await staff.waitForFunction(() => !/Lecture/.test(document.querySelector('#regularsCount').textContent));
      assert.ok((await staff.textContent('#regularsCount')).endsWith(END));
      await fits(staff, what);
      await photo(staff, `${what}-bar-liste`);
      const line = id => staff.locator(`[data-identity-person="${id}"] [data-regular-person]`);
      assert.equal(await line(lea.id).textContent(), '5e soirée');
      assert.equal(await line(me.id).textContent(), '1re soirée');
      await line(me.id).scrollIntoViewIfNeeded();
      await photo(staff, `${what}-bar-ce-soir`);
      await line(me.id).click();
      await staff.click('[data-regular-pick]');
      await staff.waitForSelector('#regularPicks [data-pick]');
      await staff.locator('#regularPicks [data-pick]').first().click();
      await staff.waitForSelector('[data-regular-join]');
      await photo(staff, `${what}-bar-reunir`);
      await staff.click('[data-regular-join]');
      await staff.waitForSelector('.regular-parts');
      await photo(staff, `${what}-bar-reunies`);

      await phone.click('#nav-catalog');
      await phone.click('#sungFilter');
      await phone.waitForSelector('[data-sung-split]');
      const text = await phone.textContent('#catalogContent');
      assert.match(text, fr ? /Soirée fictive : tout s’efface à la fin\./ : /Pretend evening: it’s all cleared at the end\./);
      assert.doesNotMatch(text, /douze mois|twelve months/);
      await fits(phone, what);
      await photo(phone, `${what}-deja-chantees`);
      await phone.locator('[data-sung-refuse]').scrollIntoViewIfNeeded();
      await photo(phone, `${what}-deja-chantees-bas`);
      await phone.click('[data-sung-refuse]');
      await phone.waitForSelector('#sungConfirm');
      assert.doesNotMatch(await phone.textContent('#sheetPanel'), /autres soirs|other evenings/);
      await photo(phone, `${what}-refuser`);
      await phone.locator('#sheetPanel .sheet-actions [data-close-sheet]').click();
      await phone.click('[data-sung-phone]');
      await phone.waitForSelector('#sungSend');
      assert.match(await phone.textContent('#sheetPanel'), fr ? /Soirée fictive : ce lien marche jusqu’à la fin\./ : /Pretend evening: this link works until the end\./);
      assert.doesNotMatch(await phone.textContent('#sheetPanel'), /en photo|a photo/);
      await photo(phone, `${what}-lien`);
      await phone.locator('#sheetPanel [data-close-sheet]').first().click();

      staff.once('dialog', dialog => dialog.accept());
      await staff.click('[data-regular-split]');
      await staff.waitForFunction(() => !document.querySelector('.regular-parts'));
      await phone.waitForFunction(() => document.querySelector('#sungFilter').hidden);
      await staff.click('[data-regular-close]');
      await staff.context().close(); await phone.context().close();
    }
    assert.deepEqual(errors, []);
  });

  test(`« le 1er décembre » dans « Habitués » et « Déjà chantées » (${engine})`, async t => {
    const bar = await demo(t);
    const browser = await playwright[engine].launch();
    t.after(() => browser.close());
    const read = async (route, answer, locale, act) => {
      const context = await browser.newContext({ locale }), page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.route(route, async to => { const response = await to.fetch(); return to.fulfill({ response, json: answer(await response.json()) }); });
      try { return await act(page); } finally { await context.close(); }
    };
    const year = new Date().getFullYear() - 1;
    const rows = await read('**/api/staff/regulars*', body => ({ ...body, people: [{ ...body.people[0], evenings: 2, last: `${year}-12-01` }, { ...body.people[1], evenings: 2, last: `${year}-12-11` }] }), 'fr-FR', async page => {
      await page.goto(`${bar.base}/staff?key=${encodeURIComponent(bar.key)}#reperes`);
      await page.click('#regularsGo');
      await page.waitForSelector('#regularsList .regular-row');
      return page.locator('#regularsList .regular-row').allTextContents();
    });
    assert.ok(rows.some(row => row.endsWith(`la dernière le 1er décembre ${year}`)), rows.join('|'));
    assert.ok(rows.some(row => row.endsWith(`la dernière le 11 décembre ${year}`)));
    let table = 20;
    for (const [locale, wanted] of [['fr-FR', [`1er décembre ${year}`, `21 décembre ${year}`]], ['en-US', [`1 December ${year}`, `21 December ${year}`]]]) {
      const at = await bar.table(String(++table));
      const dates = await read('**/api/table/sung', body => ({ ...body, songs: [1, 21].map((day, i) => ({ ...CATALOG[i], at: new Date(year, 11, day, 22).getTime() })) }), locale, async page => {
        await page.goto(`${bar.base}/t/${at.table}/${at.access}`);
        await page.fill('#firstName', table === 21 ? 'Karim' : 'Thomas');
        await page.click('#joinSubmit');
        await page.click('#nav-catalog');
        await page.click('#sungFilter');
        await page.waitForSelector('.sung-list li');
        return page.locator('.sung-list .song-artist:last-child').allTextContents();
      });
      assert.deepEqual(dates, wanted);
    }
  });
}
