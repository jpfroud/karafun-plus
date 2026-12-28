'use strict';
// Regression: chasse aux défauts du 28 décembre 2026 — un prénom de 24 lettres
// sans espace (la limite) élargissait « La file » à 505 px sur TOUS les
// téléphones de la salle : la barre d'onglets sortait de l'écran. Même défaut
// sur « Scène » de la page du bar, et dans « Plus » avec un nom de bar long.
// Mesuré dans un vrai navigateur, sur la démo.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { startDemo } = require('./demo-server');
const { loadPlaywright, skipped } = require('./playwright-browser');

const NAMES = ['Wolfeschlegelsteinhausen', 'Mwolfeschlegelsteinhause', 'Hubertblainewolfeschlegm', 'Maximilienalexandrewwwww']; // 24 lettres
const BAR = 'Le Grand Café-Karaoké des Amis du Port W'; // 40 caractères

const chromium = loadPlaywright();
if (!chromium) skipped('Prénoms longs sur le téléphone et la page du bar');
else test('prénoms de 24 lettres et nom de bar long : aucune page plus large que l’écran', { timeout: 120000 }, async t => {
  const demo = await startDemo(3960);
  let browser;
  t.after(async () => { await browser?.close(); await demo.stop(); });
  browser = await chromium.launch();
  assert.equal((await demo.staff('/api/staff/bar', { name: BAR })).status, 200);
  await demo.staff('/api/staff/tables-create', { count: 2, headcount: 4 });
  const phones = [await demo.tablePath('1'), await demo.tablePath('2')];
  for (const [index, name] of NAMES.entries()) {
    const [, , table, access] = phones[index % 2].split('/');
    const post = async (route, body) => {
      const answer = await fetch(demo.base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ table, access, ...body }) });
      assert.equal(answer.status, 200, `${route} : ${await answer.clone().text()}`);
      return answer.json();
    };
    const person = await post('/api/table/person', { name });
    await post('/api/table/song', { personId: person.id, token: person.token, song: { songId: 900 + index, title: `Titre ${index}`, artist: 'Artiste', duration: 200 } });
  }
  const queued = (await demo.staff('/api/staff/state')).body;
  assert.ok(NAMES.every(name => JSON.stringify(queued.people).includes(name)), 'prénoms gardés entiers');

  for (const width of [320, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 700 }, isMobile: true, hasTouch: true, locale: 'fr-FR' });
    const visit = async (url, tabs) => {
      const page = await context.newPage();
      await page.goto(url);
      for (const [tab, shown] of tabs) {
        // La fenêtre du prénom couvre la page du téléphone : les onglets s'ouvrent dessous.
        await page.locator(`button[data-tab="${tab}"], button[data-tab-btn="${tab}"]`).first().evaluate(button => button.click());
        await page.locator(shown).first().waitFor({ state: 'visible' });
        const got = await page.evaluate(() => {
          const limit = document.documentElement.clientWidth;
          return { wide: document.documentElement.scrollWidth, out: [...document.querySelectorAll('body *')]
            .filter(node => node.getClientRects().length && node.getBoundingClientRect().right > limit + 1).slice(-5)
            .map(node => `${node.tagName}#${node.id}.${node.className} ${Math.round(node.getBoundingClientRect().right)}`) };
        });
        await t.test(`« ${tab} », ${width} px`, () => assert.ok(got.wide <= width, JSON.stringify(got)));
      }
      await page.close();
    };
    await visit(demo.base + phones[0], [['queue', '.qlist .name'], ['catalog', '#searchInput']]);
    await visit(`${demo.base}/staff?key=${demo.key}`, [['scene', '.live-singer'], ['file', '.queue-panel'], ['accueil', '.tables-panel'], ['reperes', '.identity-panel'], ['plus', '#barPreviewName']]);
    await context.close();
  }
});
