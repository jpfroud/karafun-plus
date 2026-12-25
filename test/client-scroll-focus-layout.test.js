'use strict';
// Page des chanteurs : la page montre toujours l'endroit où la personne en est.
// Parcours complet d'un client (QR, prénom, chanson, duo) dans l'application,
// 24 décembre 2026, gabarits iPhone et Android. Défauts relevés alors :
// - « ← Sélections » et le bouton Retour ramenaient les playlists tout en haut,
//   quelle que soit celle qu'on venait d'ouvrir (700 px plus bas, par exemple) ;
// - la page défilait derrière une fiche ouverte (roulette ou doigt sur le fond,
//   ou fin de la liste de la fiche) ;
// - la pastille choisie du catalogue (« À découvrir ») restait coupée au bord ;
// - un message (« Bienvenue, Léo ! ») couvrait 4 s les boutons de la fiche ;
// - une chanson ajoutée, l'écran revenait en haut de « Ma table », sur le QR de
//   la table : la fiche avec la place et le titre était 500 px plus bas ;
// - « ⋯ » d'un titre proche des onglets dépliait ses actions dessous ;
// - quatre prénoms longs sous « Qui le garde ? » élargissaient la page ;
// - le focus tombait sur la page après le prénom, puis après la chanson : un
//   lecteur d'écran repartait du début ;
// - le QR de la table, arrivé un instant après le prénom, poussait tout ce qui
//   est dessous de 216 px : le doigt déjà parti touchait autre chose.
//
// Le DOM simulé de client-ui-coverage.test.js ne calcule ni mise en page ni
// défilement : seul un vrai navigateur les mesure. Aucun serveur ni port : la
// vraie page est servie par Playwright. Sans lui, le test est ignoré.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { loadPlaywright, skipped } = require('./playwright-browser');

const root = path.join(__dirname, '..');
const ORIGIN = 'http://karaoke.test';
const FILES = { '/t/1/secret': ['client.html', 'text/html'], '/app.css': ['app.css', 'text/css'],
  '/client-i18n.js': ['client-i18n.js', 'text/javascript'], '/alerts.js': ['alerts.js', 'text/javascript'] };
const QR = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path d="M0 0h9v9H0z" fill="#000"/></svg>')}`;

const person = (id, name, extra = {}) => ({ id, name, active: true, songs: [], invites: [], inKaraFun: [], joinRequests: [],
  sentJoinRequests: [], canDefer: false, deferral: null, inbox: [], guestDuos: [], ...extra });
const song = n => ({ entryId: `e${n}`, songId: n, title: `Titre ${n}`, artist: 'Artiste', duration: 200 });
const stateOf = (extra = {}) => ({
  table: { id: '1', name: 'Table 1', headcount: 4, activeCount: 1 }, tablePeople: [], managedIds: [], people: [], queue: [],
  waiting: [], closing: null, battle: { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [], minVoters: 2, registered: 4 },
  catalogAvailable: true, stage: null, next: null, rules: {}, ...extra,
});

// Petit serveur de la page : l'état change comme sur le vrai (inscription, chanson).
async function openPage(browser, { width = 390, height = 664, state = stateOf(), locale = 'fr-FR', tokens = {} } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, locale, reducedMotion: 'reduce' });
  await context.addInitScript(people => {
    try { localStorage.setItem('kfAlerts', '1'); localStorage.setItem('kfPeople:1:secret', people); } catch (_) { /* privé */ }
  }, JSON.stringify(tokens));
  const page = await context.newPage();
  const asked = [];
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const file = FILES[url.pathname];
    if (file) return route.fulfill({ contentType: `${file[1]}; charset=utf-8`, body: fs.readFileSync(path.join(root, 'public', file[0])) });
    asked.push(url.pathname + url.search);
    const body = JSON.parse(route.request().postData() || '{}');
    if (url.pathname === '/api/state') return route.fulfill({ json: state });
    if (url.pathname === '/api/table/invite') return route.fulfill({ json: { url: `${ORIGIN}/t/1/secret`, qr: QR } });
    if (url.pathname === '/api/join') {
      state.tablePeople = [person('lea', body.name)];
      state.managedIds = ['lea'];
      return route.fulfill({ json: { id: 'lea', token: 'jeton-lea' } });
    }
    if (url.pathname === '/api/table/song') { state.tablePeople[0].songs.push(song(state.tablePeople[0].songs.length + 1)); return route.fulfill({ json: { ok: true } }); }
    if (url.pathname === '/api/catalog/categories') {
      return route.fulfill({ json: Array.from({ length: 24 }, (_, k) => ({ name: `Playlist ${k + 1}`, filter: `pl_${k + 1}` })) });
    }
    if (url.pathname === '/api/catalog/songs' || url.pathname === '/api/catalog/highlights') {
      const offset = Number(url.searchParams.get('offset')) || 0;
      const songs = Array.from({ length: 30 }, (_, k) => ({ songId: 100 + offset + k, title: `Chanson ${offset + k + 1}`, artist: 'Artiste', duration: 200 }));
      return route.fulfill({ json: url.pathname.endsWith('songs') ? { songs, total: 60 } : songs });
    }
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(`${ORIGIN}/t/1/secret`);
  await page.waitForFunction(() => document.getElementById('conn').hidden);
  return { page, context, asked };
}
const top = page => page.evaluate(() => Math.round(window.scrollY));
// Deux images : la position rendue par le navigateur lui-même est passée.
const settle = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 60)))));
const openPlaylist = async (page, name) => {
  await page.getByRole('button', { name, exact: true }).tap();
  await page.waitForSelector('#catalogContent [data-song-index="0"]');
  await settle(page);
};
// Bande libre entre l'en-tête et les onglets : ce que la personne voit vraiment.
const seen = (page, selector) => page.evaluate(wanted => {
  const node = [...document.querySelectorAll(wanted)].filter(item => item.getBoundingClientRect().height).pop();
  if (!node) return null;
  const box = node.getBoundingClientRect();
  return { top: Math.round(box.top), bottom: Math.round(box.bottom), from: Math.round(document.getElementById('topBar').getBoundingClientRect().bottom),
    to: Math.round(document.getElementById('tabsNav').getBoundingClientRect().top) };
}, selector);
const assertSeen = async (page, selector, message) => {
  const box = await seen(page, selector);
  assert.ok(box && box.top >= box.from && box.bottom <= box.to, `${message} (${JSON.stringify(box)})`);
};
const focused = page => page.evaluate(() => {
  const node = document.activeElement;
  return { body: !node || node === document.body, card: node?.closest?.('[data-person-card]')?.dataset.personCard || null, text: node?.textContent?.trim().slice(0, 60) };
});

const lea = (count = 1) => stateOf({ tablePeople: [person('lea', 'Léa', { songs: Array.from({ length: count }, (_, k) => song(k + 1)) })], managedIds: ['lea'] });
const chromium = loadPlaywright();
if (!chromium) skipped('Défilement et focus de la page des chanteurs en navigateur');
else {
  let browser;
  const onEachScreen = (title, body) => test(title, async () => {
    for (const [width, height] of [[320, 568], [390, 664], [412, 915]]) {
      await body({ width, height, at: `${width}x${height}` });
    }
  });
  test.before(async () => { browser = await chromium.launch(); });
  test.after(() => browser.close());

  onEachScreen('sélections : retour à l’endroit quitté, par le bouton et par Retour', async ({ width, height, at }) => {
    const { page, context, asked } = await openPage(browser, { width, height, state: lea() });
    await page.locator('#nav-catalog').tap();
    await page.waitForSelector('#catalogContent [data-category-index="0"]');
    for (const [back, how] of [[() => page.locator('#catalogContent [data-back]').tap(), '« ← Sélections »'], [() => page.goBack(), 'Retour']]) {
      await page.getByRole('button', { name: 'Playlist 20', exact: true }).scrollIntoViewIfNeeded();
      await settle(page);
      const left = await top(page);
      assert.ok(left > 200, `${at} : « Playlist 20 » est plus bas dans la page (${left})`);
      await openPlaylist(page, 'Playlist 20');
      assert.equal(await top(page), 0, `${at} : une sélection s’ouvre en haut de sa liste`);
      await back();
      await page.waitForSelector('#catalogContent [data-category-index="0"]');
      await settle(page);
      assert.equal(await top(page), left, `${at}, ${how} : les sélections reviennent où elles étaient`);
    }
    assert.equal(asked.filter(url => url.startsWith('/api/catalog/categories')).length, 1, `${at} : sélections pas redemandées`);
    await context.close();
  });

  onEachScreen('QR de la table : sa place est prise avant son arrivée, rien ne descend sous le doigt', async ({ width, height, at }) => {
    const { page, context } = await openPage(browser, { width, height });
    let arrive;
    const held = new Promise(done => { arrive = done; });
    await page.route('**/api/table/invite?**', async route => { await held; await route.fallback(); });
    await page.fill('#firstName', 'Léa');
    await page.locator('#joinSubmit').tap();
    await page.getByRole('button', { name: 'Ajouter une chanson pour Léa' }).waitFor();
    const under = () => page.locator('#addPersonBox > summary').evaluate(node => Math.round(node.getBoundingClientRect().top + window.scrollY));
    const before = await under();
    arrive();
    await page.locator('#inviteQr img').waitFor();
    await settle(page);
    assert.equal(await under(), before, `${at} : « Ajouter une personne sans téléphone » reste où elle était`);
    await context.close();
  });

  onEachScreen('pastille choisie du catalogue : entière dans sa bande, sans que la page bouge', async ({ width, height, at }) => {
    const { page, context } = await openPage(browser, { width, height, state: lea() });
    await page.locator('#nav-catalog').tap();
    for (const [type, side] of [['featured', 'left'], ['playlist', 'right']]) {
      // Seuls 30 px de la pastille dépassent, et le doigt touche là (locator.tap
      // la ferait défiler lui-même avant de la toucher).
      const spot = await page.evaluate(([name, side]) => {
        const strip = document.querySelector('.catalog-filters'), chip = document.querySelector(`[data-catalog="${name}"]`);
        const from = strip.getBoundingClientRect();
        strip.scrollLeft += side === 'left' ? chip.getBoundingClientRect().left - from.right + 30 : chip.getBoundingClientRect().right - from.left - 30;
        const box = chip.getBoundingClientRect();
        return { x: (Math.max(box.left, from.left) + Math.min(box.right, from.right)) / 2, y: box.top + box.height / 2 };
      }, [type, side]);
      await page.touchscreen.tap(spot.x, spot.y);
      await settle(page);
      assert.ok(await page.locator(`[data-catalog="${type}"]`).evaluate(node => node.classList.contains('on')), `${at} : « ${type} » choisi`);
      const chip = await page.evaluate(name => {
        const box = document.querySelector(`[data-catalog="${name}"]`).getBoundingClientRect(), strip = document.querySelector('.catalog-filters').getBoundingClientRect();
        return { left: box.left - strip.left, right: strip.right - box.right, scrollY: window.scrollY };
      }, type);
      assert.ok(chip.left >= -0.5 && chip.right >= -0.5, `${at} : pastille « ${type} » entière (${JSON.stringify(chip)})`);
      assert.equal(chip.scrollY, 0, `${at} : la page ne bouge pas`);
    }
    await context.close();
  });

  onEachScreen('fiche ouverte : la page derrière ne bouge plus, la fiche défile, tout revient en place', async ({ width, height, at }) => {
    const { page, context } = await openPage(browser, { width, height, state: lea() });
    await page.locator('#nav-catalog').tap();
    await page.waitForSelector('#catalogContent [data-category-index="0"]');
    await openPlaylist(page, 'Playlist 1');
    await page.evaluate(() => window.scrollTo(0, 600));
    await page.locator('#catalogContent [data-song-index="12"]').tap();
    await page.waitForSelector('#appendSong');
    const opened = await top(page);
    for (const [x, y, where] of [[width / 2, 40, 'le fond'], [width / 2, height - 60, 'la fiche']]) {
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, 500);
      await settle(page);
      assert.equal(await top(page), opened, `${at} : la page ne défile pas derrière la fiche (roulette sur ${where})`);
    }
    assert.ok(await page.evaluate(() => document.getElementById('topBar').getBoundingClientRect().top) === 0, `${at} : l’en-tête reste en haut`);
    // Un message arrivé avec la fiche : visible, sans couvrir un bouton.
    await page.locator('#songMoreChoices summary').tap();
    await page.evaluate(() => { const node = document.getElementById('toast'); node.textContent = 'Bienvenue, Léa !'; node.className = 'toast'; node.hidden = false; });
    const covered = await page.evaluate(() => {
      const toast = document.getElementById('toast').getBoundingClientRect();
      return { inside: toast.top >= 0 && toast.bottom <= innerHeight, buttons: [...document.querySelectorAll('#sheetPanel button, #sheetPanel summary')].filter(button => {
        const box = button.getBoundingClientRect();
        return box.height && box.top < toast.bottom && box.bottom > toast.top && box.left < toast.right && box.right > toast.left;
      }).map(button => button.textContent.trim()) };
    });
    assert.deepEqual(covered, { inside: true, buttons: [] }, `${at} : le message laisse les boutons de la fiche libres`);
    await page.locator('#sheetPanel [data-close-sheet]').tap();
    await settle(page);
    assert.equal(await top(page), opened, `${at} : la page est où on l’avait laissée`);
    await page.mouse.move(width / 2, height / 2);
    await page.mouse.wheel(0, 100);
    await settle(page);
    assert.ok(await top(page) > opened, `${at} : fiche fermée, la page défile de nouveau`);
    // Le message ne prend jamais un appui destiné à ce qu'il recouvre.
    assert.equal(await page.evaluate(() => { const box = document.getElementById('toast').getBoundingClientRect(); return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.id; }) === 'toast', false,
      `${at} : un appui traverse le message`);
    await context.close();
  });

  onEachScreen('prénom puis chanson : la fiche de la personne, visible et annoncée', async ({ width, height, at }) => {
    const { page, context } = await openPage(browser, { width, height });
    await page.fill('#firstName', 'Léa');
    await page.locator('#joinSubmit').tap();
    await page.waitForSelector('#inviteQr img');
    await settle(page);
    assert.equal((await focused(page)).card, 'lea', `${at}, prénom validé : le focus va à sa fiche (${JSON.stringify(await focused(page))})`);
    assert.equal(await top(page), 0, `${at}, prénom validé : l’écran d’accueil de la table reste en haut`);
    await page.locator('#peopleList [data-add-song="lea"]').tap();
    await page.waitForSelector('#catalogContent [data-category-index="0"]');
    await openPlaylist(page, 'Playlist 3');
    await page.locator('#catalogContent [data-song-index="4"]').tap();
    await page.locator('#appendSong').tap();
    await page.waitForSelector('#peopleList [data-song-row]');
    await settle(page);
    await assertSeen(page, '#peopleList [data-song-row]', `${at} : la chanson ajoutée est à l’écran`);
    assert.equal((await focused(page)).card, 'lea', `${at}, chanson ajoutée : le focus va à la fiche`);
    // Relevé suivant : la liste redessinée garde le focus et la position.
    const before = await top(page);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await settle(page);
    assert.deepEqual([await top(page), (await focused(page)).card], [before, 'lea'], `${at} : le relevé suivant ne bouge rien`);
    await context.close();
  });

  onEachScreen('« Qui le garde ? » avec quatre prénoms longs : la page ne défile pas de côté, chaque bouton est à l’écran', async ({ width, height, at }) => {
    const names = ['Maximilien-Alexandre', 'Marie-Christine', 'Jean-Emmanuel', 'Anne-Charlotte'];
    const solo = { id: 'Comptoir', name: 'En solo', individual: true };
    const { page, context } = await openPage(browser, { width, height, tokens: Object.fromEntries(names.map((_, k) => [`p${k}`, `jeton-${k}`])),
      state: stateOf({ relocated: names.map((name, k) => ({ personId: `p${k}`, name, table: solo })) }) });
    const boxes = await page.locator('[data-follow-keep]').evaluateAll(buttons => buttons.map(button => {
      const box = button.getBoundingClientRect();
      return { name: button.textContent.trim(), left: box.left, right: box.right, height: box.height, cut: button.scrollWidth > button.clientWidth + 1 };
    }));
    assert.deepEqual(boxes.map(box => box.name), names, at);
    for (const box of boxes) assert.ok(box.left >= 0 && box.right <= width && box.height >= 44 && !box.cut, `${at} : ${JSON.stringify(box)}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${at} : rien ne dépasse`);
    await context.close();
  });

  onEachScreen('« ⋯ » d’un titre au ras des onglets : ses actions se déplient à l’écran', async ({ width, height, at }) => {
    const { page, context } = await openPage(browser, { width, height, state: lea(8) });
    await page.evaluate(() => {
      const more = document.querySelectorAll('#peopleList [data-song-more]')[5];
      window.scrollTo(0, window.scrollY + more.getBoundingClientRect().bottom - document.getElementById('tabsNav').getBoundingClientRect().top + 4);
    });
    // « Chanson ajoutée » encore affiché : il couvrirait les actions qu'on vient de demander.
    await page.evaluate(() => { const node = document.getElementById('toast'); node.textContent = 'Chanson ajoutée à la liste.'; node.className = 'toast'; node.hidden = false; });
    await page.locator('#peopleList [data-song-more]').nth(5).tap();
    await settle(page);
    await assertSeen(page, '#peopleList .song-menu:not([hidden])', `${at} : actions du titre visibles`);
    assert.equal(await page.locator('#toast').isVisible(), false, `${at} : aucun message par-dessus`);
    await context.close();
  });
}
