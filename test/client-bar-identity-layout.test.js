'use strict';
// Nom et logo du bar sur la page des chanteurs (demande du gérant du 24 décembre
// 2026 : visibles, bien intégrés, « sans gêner les utilisateurs »). Mesuré dans
// un vrai navigateur : l'en-tête ne grandit pas, rien ne se chevauche ni ne
// dépasse, le nom de la table ou du chanteur reste entier, et la fenêtre du
// prénom, qui recouvre l'en-tête, les montre au même endroit.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { loadPlaywright, skipped } = require('./playwright-browser');

const root = path.join(__dirname, '..');
const ORIGIN = 'http://karaoke.test';
const FILES = { '/t/1/secret': ['client.html', 'text/html'], '/app.css': ['app.css', 'text/css'], '/client-i18n.js': ['client-i18n.js', 'text/javascript'] };
const LOGOS = { '/logo/large': [480, 144], '/logo/haut': [144, 144] };
const person = (id, name, extra = {}) => ({ id, name, active: true, songs: [], invites: [], inKaraFun: [], joinRequests: [],
  sentJoinRequests: [], canDefer: false, deferral: null, inbox: [], guestDuos: [], ...extra });
const stateOf = (extra = {}) => ({
  table: { id: '1', name: 'Table 12', headcount: 4, activeCount: 1 }, tablePeople: [person('lea', 'Léa')], managedIds: ['lea'], people: [], queue: [],
  waiting: [], closing: null, battle: { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [], minVoters: 2, registered: 4 },
  catalogAvailable: true, stage: null, next: null, rules: {}, ...extra,
});

const chromium = loadPlaywright();
if (!chromium) skipped('Nom et logo du bar sur la page des chanteurs');
else {
  let browser;
  test.before(async () => { browser = await chromium.launch(); });
  test.after(() => browser.close());
  async function open(state, width, height) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, locale: 'fr-FR' });
    await context.addInitScript(() => localStorage.setItem('kfPeople:1:secret', JSON.stringify({ lea: 'jeton' })));
    const page = await context.newPage();
    await page.route(`${ORIGIN}/**`, route => {
      const { pathname } = new URL(route.request().url()), file = FILES[pathname];
      if (file) return route.fulfill({ contentType: `${file[1]}; charset=utf-8`, body: fs.readFileSync(path.join(root, 'public', file[0])) });
      const logo = LOGOS[pathname];
      if (logo) return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${logo[0]}" height="${logo[1]}"><path fill="#fff" d="M0 0h999v999H0z"/></svg>` });
      if (pathname.startsWith('/logo/')) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ json: pathname === '/api/state' ? state : {} });
    });
    await page.goto(`${ORIGIN}/t/1/secret`);
    await page.waitForFunction(() => document.getElementById('conn').hidden);
    await page.waitForFunction(() => [...document.querySelectorAll('#brandMark img, #gateMark img')].every(img => img.complete));
    return { page, context };
  }
  const header = page => page.evaluate(() => {
    const box = id => { const node = document.getElementById(id); if (!node?.getClientRects().length) return null; const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const table = document.getElementById('tableName');
    return { height: document.getElementById('topBar').getBoundingClientRect().height, wide: document.documentElement.scrollWidth,
      logo: box('brandMark'), name: box('barName'), table: box('tableName'), lang: box('langSwitch'),
      cut: table.scrollWidth > table.clientWidth + 1 || table.scrollHeight > table.clientHeight + 1 };
  });

  test('en-tête : le logo et le nom tiennent dans la hauteur d’avant, sans toucher au nom de la table ni à FR/EN', async () => {
    for (const [width, height] of [[320, 568], [390, 664], [412, 915]]) {
      const plain = await open(stateOf(), width, height);
      const before = await header(plain.page);
      assert.equal(before.name, null, 'rien de réglé : aucune ligne de plus');
      await plain.context.close();
      for (const [bar, what] of [[{ name: 'Le Bar à Thym', logo: '/logo/large' }, 'logo large et nom'], [{ name: 'Le Bar à Thym', logo: '/logo/haut' }, 'logo carré et nom'],
        [{ name: 'Le Grand Café-Karaoké de la Place du Marché', logo: '/logo/large' }, 'nom très long'], [{ name: 'Le Bar à Thym', logo: null }, 'nom seul'], [{ name: null, logo: '/logo/large' }, 'logo seul']]) {
        const { page, context } = await open(stateOf({ bar }), width, height);
        const now = await header(page), at = `${width}x${height}, ${what} : ${JSON.stringify(now)}`;
        assert.equal(now.height, before.height, `même hauteur, ${at}`);
        assert.equal(now.wide, width, `rien ne dépasse, ${at}`);
        assert.equal(now.cut, false, `« Table 12 » entier, ${at}`);
        assert.ok(now.logo.right <= now.table.left && now.table.right <= now.lang.left, `de gauche à droite, ${at}`);
        assert.equal(!!now.name, !!bar.name, at);
        if (now.name) assert.ok(now.name.bottom <= now.table.top + 1 && now.name.right <= now.lang.left, `le bar au-dessus de la table, ${at}`);
        await context.close();
      }
    }
  });

  test('nom de table long : lisible en entier sous le nom du bar', async () => {
    const { page, context } = await open(stateOf({ table: { id: '1', name: 'Anniversaire de Marie-Claude', headcount: 4 }, bar: { name: 'Le Bar à Thym', logo: '/logo/haut' } }), 320, 568);
    const now = await header(page);
    assert.equal(now.cut, false, JSON.stringify(now));
    assert.equal(now.wide, 320);
    await context.close();
  });

  test('fenêtre du prénom : le bar en haut à gauche, sur la ligne de FR/EN, sans pousser le champ hors de l’écran', async () => {
    const solo = bar => stateOf({ table: { id: 'Comptoir', name: 'En solo', individual: true }, tablePeople: [person('lea', 'Invité 1', { nameRequired: true })], ...(bar ? { bar } : {}) });
    const measure = page => page.evaluate(() => {
      const box = node => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
      return { brand: document.getElementById('gateBrand').hidden ? null : box(document.getElementById('gateBrand')), lang: box(document.getElementById('nameGateLang')),
        button: box(document.querySelector('#nameGateForm button')), text: document.getElementById('gateBrand').textContent.trim(), wide: document.documentElement.scrollWidth };
    });
    for (const [width, height] of [[320, 568], [390, 664]]) {
      const plain = await open(solo(null), width, height);
      assert.equal((await measure(plain.page)).brand, null);
      await plain.context.close();
      const { page, context } = await open(solo({ name: 'Le Bar à Thym', logo: '/logo/large' }), width, height);
      const now = await measure(page), at = `${width}x${height} ${JSON.stringify(now)}`;
      assert.equal(now.text, 'Le Bar à Thym', at);
      assert.ok(now.brand.right <= now.lang.left && Math.abs((now.brand.top + now.brand.bottom) - (now.lang.top + now.lang.bottom)) <= 2, `même ligne, ${at}`);
      assert.ok(now.button.bottom <= height && now.wide === width, `« Valider » à l’écran, ${at}`);
      await context.close();
    }
  });

  test('logo introuvable : le micro revient, pas d’image cassée', async () => {
    const { page, context } = await open(stateOf({ bar: { name: 'Le Bar à Thym', logo: '/logo/perdu' } }), 390, 664);
    await page.waitForFunction(() => !document.querySelector('#brandMark img'));
    assert.equal((await page.textContent('#brandMark')).trim(), '🎤');
    await context.close();
  });
}
