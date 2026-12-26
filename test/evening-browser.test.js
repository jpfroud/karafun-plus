'use strict';
// Une soirée en petit, de bout en bout : deux téléphones et la page du bar, dans
// de vrais navigateurs, sur un vrai serveur en démo (faux KaraFun). Ailleurs, la
// chanson part par l'API ou un des deux côtés est simulé.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadPlaywright, skipped } = require('./playwright-browser');
const { startDemo } = require('./demo-server');

test('deux téléphones choisissent une chanson : le bar les voit, la première part dans KaraFun', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Soirée de bout en bout en navigateur');
  const demo = await startDemo(3560);
  let browser;
  t.after(async () => { await browser?.close(); await demo.stop(); });
  await demo.staff('/api/staff/tables-create', { count: 2, headcount: 4 });
  browser = await chromium.launch();
  const errors = [];
  const open = async options => {
    const page = await (await browser.newContext({ locale: 'fr-FR', reducedMotion: 'reduce', ...options })).newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    return page;
  };

  // Du QR de la table à la chanson ajoutée, comme un client.
  async function phoneSings(table, name, title) {
    const page = await open({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });
    await page.goto(demo.base + await demo.tablePath(table));
    await page.fill('#firstName', name);
    await page.tap('#joinSubmit');
    await page.getByRole('button', { name: `Ajouter une chanson pour ${name}` }).tap();
    await page.fill('#searchInput', title);
    await page.locator('.song-row', { hasText: title }).first().tap();
    await page.locator('#sheetTitle', { hasText: title }).waitFor();
    await page.tap('#appendSong');
    return page;
  }

  const bar = await open({ viewport: { width: 1280, height: 860 } });
  await bar.goto(`${demo.base}/?key=${demo.key}`);
  const first = await phoneSings('1', 'S01', 'Wannabe');
  // Sur scène : chez le bar, chez le chanteur, et dans KaraFun.
  await bar.locator('#stage', { hasText: 'S01' }).filter({ hasText: 'Wannabe' }).waitFor();
  const { stage } = (await demo.staff('/api/staff/state')).body;
  assert.deepEqual([stage.ours, stage.singer, stage.title], [true, 'S01 · Table 1', 'Wannabe']);

  const second = await phoneSings('2', 'S02', 'Zombie');
  // La suivante : annoncée au bar, et lue par les deux téléphones dans « La file ».
  await bar.locator('#qBody', { hasText: 'S02' }).filter({ hasText: 'Zombie' }).waitFor();
  for (const phone of [first, second]) {
    await phone.tap('#nav-queue');
    await phone.locator('#stageWho', { hasText: 'S01' }).waitFor();
    await phone.locator('#queueList', { hasText: 'S02' }).filter({ hasText: 'Zombie' }).waitFor();
  }
  assert.deepEqual(errors, [], 'aucune erreur dans les pages');
});
