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
const FILES = { '/t/1/secret': ['client.html', 'text/html'], '/app.css': ['app.css', 'text/css'], '/client-i18n.js': ['client-i18n.js', 'text/javascript'], '/alerts.js': ['alerts.js', 'text/javascript'] };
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
  // `cut` : lignes cachées par la limite, comptées sans elle (les lettres d'une
  // police dépassent parfois leur ligne d'un pixel sans être coupées).
  const header = page => page.evaluate(() => {
    const box = id => { const node = document.getElementById(id); if (!node?.getClientRects().length) return null; const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const cut = id => { const node = document.getElementById(id), kept = node.clientHeight; node.style.webkitLineClamp = 'none'; const whole = node.clientHeight; node.style.webkitLineClamp = ''; return whole > kept + 2; };
    return { height: document.getElementById('topBar').getBoundingClientRect().height, wide: document.documentElement.scrollWidth,
      logo: box('brandMark'), name: box('barName'), table: box('tableName'), lang: box('langSwitch'), info: box('infoBar'), cut: cut('brand') || cut('tableName') };
  });

  // Essai du 26 décembre 2026 : une page restée ouverte pendant une mise à jour gardait les anciens textes.
  test('application mise à jour : la page se recharge seule, jamais pendant une saisie ou une recherche', async () => {
    const state = stateOf(), { page, context } = await open(state, 390, 664);
    let loads = 0;
    page.on('load', () => { loads++; });
    const poll = async () => { const read = page.waitForResponse(/api\/state/); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await read; await page.waitForTimeout(150); };
    await poll();
    state.page = 'avant'; await poll(); await poll();
    assert.equal(loads, 0, 'ancien serveur, puis première empreinte');
    state.page = null; await poll();
    assert.equal(loads, 0, 'serveur qui vient de démarrer : il ne dit pas encore sa version');
    await page.locator('[data-tab="catalog"]').first().click();
    await page.locator('#searchInput').fill('reine');
    state.page = 'apres'; await poll();
    assert.deepEqual([loads, await page.inputValue('#searchInput')], [0, 'reine'], 'recherche gardée');
    await page.locator('[data-tab="table"]').first().click();
    await poll();
    await page.waitForFunction(() => document.getElementById('conn').hidden);
    assert.equal(loads, 1);
    await poll(); await poll();
    assert.equal(loads, 1, 'une seule fois');
    await context.close();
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

  // Lettres de la même largeur sur toutes les machines, quelle que soit leur
  // police : 0,50 em en gras, comme sur un iPhone ou un Android, ou 0,60 em, la
  // police large de la CI, qui a montré un nom coupé seulement à côté du logo.
  const PHONE = .5, WIDE = .6;
  const letters = (page, name, em) => page.evaluate(([name, em]) => {
    const title = document.getElementById('brand'), font = getComputedStyle(title), pen = document.createElement('canvas').getContext('2d');
    pen.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
    title.style.letterSpacing = `${em * parseFloat(font.fontSize) - pen.measureText(name).width / name.length}px`;
  }, [name, em]);

  test('nom de table long : entier à côté du logo s’il l’était sans lui, même dans une police large', async () => {
    let compared = 0;
    for (const width of [320, 390]) for (const em of [PHONE, WIDE]) for (const name of ['Anniversaire de Marie-Claude', 'Famille Vandenbroucke-Lefebvre']) {
      const measure = async bar => {
        const { page, context } = await open(stateOf({ table: { id: '1', name, headcount: 4 }, ...(bar ? { bar } : {}) }), width, 568);
        await letters(page, name, em);
        const now = await header(page);
        await context.close();
        return now;
      };
      if ((await measure(null)).cut) continue;
      for (const logo of ['/logo/haut', '/logo/large']) {
        const now = await measure({ name: 'Le Bar à Thym', logo }), at = `« ${name} », ${width} px, ${em} em, ${logo} : ${JSON.stringify(now)}`;
        assert.equal(now.cut, false, at);
        assert.equal(now.wide, width, at);
        compared++;
      }
    }
    assert.ok(compared >= 8, `${compared} noms comparés`);
  });

  // À 62 px en dur, la barre d'infos cachait la fin d'un nom de table long.
  test('page défilée : la barre d’infos se colle sous l’en-tête, quelle que soit sa hauteur', async () => {
    const lea = person('lea', 'Léa', { inbox: [{ id: 'm1', at: 1, kind: 'duoAdded', params: { name: 'Max', title: 'Sous le vent' } }] });
    const heights = [];
    for (const name of ['Table 12', 'Anniversaire de Marie-Claude']) {
      const { page, context } = await open(stateOf({ table: { id: '1', name, headcount: 4 }, tablePeople: [lea], bar: { name: 'Le Bar à Thym', logo: '/logo/large' } }), 320, 568);
      await letters(page, name, WIDE);
      await page.addStyleTag({ content: 'body { min-height: 2000px; }' });
      await page.waitForSelector('#infoBar:not([hidden]) .info-item');
      await page.evaluate(() => new Promise(done => { scrollTo(0, 400); requestAnimationFrame(() => requestAnimationFrame(done)); }));
      const now = await header(page);
      heights.push(now.height);
      assert.ok(Math.abs(now.info.top - now.height) <= 1, `« ${name} » : ${JSON.stringify(now)}`);
      assert.ok(await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) >= document.getElementById('infoBar').getBoundingClientRect().bottom),
        `« ${name} » : un champ atteint au clavier s’arrête dessous`);
      await context.close();
    }
    assert.ok(heights[1] > heights[0] + 10, `en-têtes de hauteurs différentes : ${heights}`);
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
