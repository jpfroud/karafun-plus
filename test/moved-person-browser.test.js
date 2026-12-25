'use strict';
// Le bar déplace des personnes de table : leur téléphone les suit seul, sans rien
// rescanner. Le parcours entier, avec un vrai navigateur et un vrai serveur en
// démo : ailleurs, chaque côté s'essaie avec l'autre simulé (la page dans
// client-ui-coverage, les routes dans server-table-routes).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadPlaywright, skipped } = require('./playwright-browser');
const { startDemo } = require('./demo-server');

const chromium = loadPlaywright();
if (!chromium) skipped('Téléphone qui suit une personne déplacée');
else {
  let browser, demo;
  test.before(async () => {
    browser = await chromium.launch();
    demo = await startDemo(3420);
    await demo.staff('/api/staff/tables-create', { count: 3, headcount: 6 });
  });
  test.after(async () => { await browser?.close(); await demo?.stop(); });

  const errors = [];
  test.afterEach(() => assert.deepEqual(errors.splice(0), [], 'aucune erreur dans la page'));

  // Un téléphone scanne le QR de la table, inscrit la première personne, puis les autres.
  async function phoneAt(table, [first, ...others]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true, locale: 'fr-FR', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(demo.base + await demo.tablePath(table));
    await page.fill('#firstName', first);
    await page.tap('#joinSubmit');
    await page.getByRole('button', { name: `Ajouter une chanson pour ${first}` }).waitFor();
    for (const name of others) {
      if (!await page.locator('#newName').isVisible()) await page.tap('#addPersonBox > summary');
      await page.fill('#newName', name);
      await page.tap('#addPersonSubmit');
      await page.getByRole('button', { name: `Ajouter une chanson pour ${name}` }).waitFor();
    }
    return page;
  }
  const move = async (from, to, names) => {
    const { people } = (await demo.staff('/api/staff/state')).body;
    const personIds = names.map(name => people.find(person => person.name === name).id);
    const answer = await demo.staff('/api/staff/people/move', { from, to, personIds });
    assert.equal(answer.status, 200, answer.body.error);
  };
  // Prénoms des fiches que ce téléphone gère, et jetons gardés pour chaque table.
  const managed = page => page.locator('#peopleList .person-name').allTextContents();
  const tokens = page => page.evaluate(() => Object.fromEntries(Object.entries(localStorage)
    .filter(([key]) => key.startsWith('kfPeople:')).map(([key, value]) => [key.split(':')[1], Object.keys(JSON.parse(value)).length])));

  test('deux personnes d’un téléphone passent à une autre table : leur page s’ouvre seule, et tient après un rechargement', async () => {
    const page = await phoneAt('1', ['Léa', 'Tom']);
    assert.deepEqual(await tokens(page), { 1: 2 });

    await move('1', '2', ['Léa', 'Tom']);
    await page.waitForURL(demo.base + await demo.tablePath('2'));
    for (const name of ['Léa', 'Tom']) await page.getByRole('button', { name: `Ajouter une chanson pour ${name}` }).waitFor();
    assert.equal(await page.locator('#tableName').textContent(), 'Table 2');
    assert.deepEqual(await tokens(page), { 1: 0, 2: 2 }, 'rien ne reste sous l’ancienne table');

    await page.reload();
    await page.getByRole('button', { name: 'Ajouter une chanson pour Tom' }).waitFor();
    assert.deepEqual(await managed(page), ['Léa', 'Tom']);
    await page.context().close();
  });

  test('une seule des deux change de table : la page reste, et propose d’ouvrir la sienne', async () => {
    const page = await phoneAt('1', ['Inès', 'Karim']);
    const here = page.url();
    await move('1', '3', ['Karim']);
    await page.getByRole('button', { name: 'Ouvrir sa page' }).waitFor();
    assert.match(await page.locator('#infoBar').innerText(), /Karim est maintenant à Table 3/);
    assert.equal(page.url(), here);
    assert.deepEqual(await tokens(page), { 1: 1, 3: 1 });
    assert.deepEqual(await managed(page), ['Inès']);

    const [other] = await Promise.all([page.context().waitForEvent('page'), page.getByRole('button', { name: 'Ouvrir sa page' }).tap()]);
    await other.getByRole('button', { name: 'Ajouter une chanson pour Karim' }).waitFor();
    assert.equal(other.url(), demo.base + await demo.tablePath('3'));
    await page.context().close();
  });

  test('deux personnes passent « En solo » : « Qui le garde ? » ne laisse qu’un soliste au téléphone', async () => {
    const page = await phoneAt('1', ['Ana', 'Bob']);
    const here = page.url();
    await move('1', 'Comptoir', ['Ana', 'Bob']);
    const keeps = page.locator('#infoBar [data-follow-keep]');
    await keeps.first().waitFor();
    assert.match(await page.locator('#infoBar').innerText(), /Ana et Bob passent en solo : ce téléphone ne garde qu’une personne\. Qui le garde\s\?/);
    assert.deepEqual(await keeps.allTextContents(), ['Ana', 'Bob']);
    // La question attend sa réponse : aucun des deux n'est suivi d'office.
    assert.equal(page.url(), here);
    assert.deepEqual(await tokens(page), { 1: 2 });

    await keeps.filter({ hasText: 'Bob' }).tap();
    await page.waitForURL(demo.base + await demo.tablePath('Comptoir'));
    await page.locator('#peopleList .person-name').first().waitFor();
    assert.deepEqual(await managed(page), ['Bob']);
    assert.deepEqual(await tokens(page), { 1: 0, Comptoir: 1 }, 'le jeton d’Ana est oublié');
    await page.context().close();
  });
}
