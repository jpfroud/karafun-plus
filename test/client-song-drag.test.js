'use strict';
// Demande du 18 décembre 2026 : l'ordre de sa liste se change au doigt, « comme
// le fait KaraFun », plus en ouvrant une liste déroulante. Le DOM simulé de
// client-ui-coverage.test.js ne calcule pas la mise en page : ici, dans un
// vrai navigateur, la poignée ⠿ de chaque titre le déplace à la souris et au
// doigt (événements tactiles de Chromium : le geste n'est ni annulé ni pris
// pour un défilement), le titre tenu reste sous le doigt pendant que les
// autres s'écartent, le lâcher envoie sa nouvelle place, un retour à sa place
// n'envoie rien ; près du bas de l'écran, une longue liste défile sous le
// titre tenu ; un doigt posé sur le titre lui-même ne soulève rien ; ↑ et ↓
// sur la poignée déplacent d'un cran, le focus restant sur la poignée ; un
// toucher sans glisser rappelle le geste. À 320 px, la poignée tient dans la
// ligne avec ses 44 px de haut.
//
// Aucun serveur ni port : la vraie page (client.html, app.css,
// client-i18n.js) est servie par Playwright. Sans Playwright ou son Chromium,
// le test est ignoré (playwright-browser.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPlaywright, skipped } = require('./playwright-browser');

const root = path.join(__dirname, '..');
const ORIGIN = 'http://karaoke.test';
const FILES = { '/t/1/secret': ['client.html', 'text/html'], '/app.css': ['app.css', 'text/css'],
  '/client-i18n.js': ['client-i18n.js', 'text/javascript'], '/alerts.js': ['alerts.js', 'text/javascript'] };

const person = (id, name, extra = {}) => ({ id, name, active: true, songs: [], invites: [], inKaraFun: [], joinRequests: [],
  sentJoinRequests: [], canDefer: false, deferral: null, inbox: [], guestDuos: [], ...extra });
const TITLES = ['Je veux te voir', 'Bohemian Rhapsody', 'Tube de l’été', 'Respire', 'La Bohème', 'Africa', 'Toxic', 'Alors on danse',
  'Wannabe', 'Hier encore'];
const songsOf = (count, long) => TITLES.slice(0, count).map((title, index) => ({ entryId: `e${index + 1}`, songId: index + 1,
  title: long ? `${title} (version longue enregistrée en public)` : title, artist: long ? 'Orchestre philharmonique et chœurs' : 'Artiste' }));
const stateOf = songs => ({
  table: { id: '1', name: 'Table 1', headcount: 4, activeCount: 1 },
  tablePeople: [person('alice', 'Alice', { songs })],
  managedIds: ['alice'], people: [], queue: [], waiting: [], closing: null,
  battle: { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [], minVoters: 2, registered: 4 },
  catalogAvailable: true, stage: null, next: null, rules: {},
});

// `moves` : places envoyées ; la route les applique comme le serveur
// (Scheduler.reorderSongs), et l'état relu les montre.
async function openPage(browser, { width = 375, height = 667, count = 3, long = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, locale: 'fr-FR' });
  // Son et vibration déjà réglés : pas de fenêtre de bienvenue par-dessus.
  await context.addInitScript(() => { try { localStorage.setItem('kfAlerts', '1'); } catch (_) { /* privé */ } });
  const page = await context.newPage();
  const state = stateOf(songsOf(count, long));
  const moves = [];
  await page.route(`${ORIGIN}/**`, route => {
    const url = new URL(route.request().url());
    const file = FILES[url.pathname];
    if (file) return route.fulfill({ contentType: `${file[1]}; charset=utf-8`, body: fs.readFileSync(path.join(root, 'public', file[0])) });
    if (url.pathname === '/api/state') return route.fulfill({ json: state });
    if (url.pathname === '/api/table/song/reorder') {
      const body = JSON.parse(route.request().postData() || '{}');
      moves.push([body.entryId, body.toIndex]);
      const songs = state.tablePeople[0].songs;
      const [moved] = songs.splice(songs.findIndex(song => song.entryId === body.entryId), 1);
      songs.splice(body.toIndex, 0, moved);
    }
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(`${ORIGIN}/t/1/secret`);
  await page.waitForSelector('#peopleList [data-drag-song]');
  return { page, context, moves };
}

const HINT = 'Fais glisser ⠿ vers le haut ou le bas pour changer l’ordre.';
const handleOf = id => `#peopleList [data-drag-song="${id}"]`;
const rowOf = id => `#peopleList [data-song-row="r:alice:${id}"]`;
const order = page => page.$$eval('#peopleList [data-drag-song]', nodes => nodes.map(node => node.dataset.dragSong));
// Lu d'un seul coup dans la page : locator.boundingBox() trouve l'élément puis le
// mesure, et rend null si la liste est redessinée entre les deux.
async function centerOf(page, selector) {
  const box = await page.$eval(selector, node => { const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; });
  assert.ok(box.width > 0 && box.height > 0, `${selector} : affiché`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
// Le titre soulevé : sa boîte, et l'ordre de la liste pendant le geste.
const lifted = page => page.evaluate(() => {
  const row = document.querySelector('#peopleList li.dragging');
  const box = row?.getBoundingClientRect();
  return { id: row?.dataset.songRow || null, top: box?.top, bottom: box?.bottom,
    order: [...document.querySelectorAll('#peopleList [data-drag-song]')].map(node => node.dataset.dragSong) };
});
const saved = page => page.waitForResponse(response => response.url().endsWith('/api/table/song/reorder'));
const toastIs = (page, text) => page.waitForFunction(expected => {
  const node = document.getElementById('toast');
  return !node.hidden && node.textContent === expected;
}, text);
// Le message suit la liste relue et redessinée ; l'ordre affiché, lui, est déjà
// le bon pendant le geste. `count` : l'ancien message peut être encore à l'écran.
const SAVED = 'Ordre des chansons mis à jour.';
const redrawn = (page, count) => page.waitForFunction(([text, wanted]) =>
  window.toastsSeen.filter(seen => seen === text).length >= wanted, [SAVED, count]);
// Liste placée au milieu de l'écran : loin des zones où la page défile seule.
const centerList = page => page.evaluate(() => {
  document.querySelector('#peopleList .song-stack').scrollIntoView({ block: 'center' });
  return window.scrollY;
});

(async () => {
  const chromium = loadPlaywright();
  if (!chromium) { skipped('Glisser-déposer des titres en navigateur'); return; }
  const browser = await chromium.launch();
  const measures = [];
  try {
    // Souris : rien sous 6 px ; au-delà, le titre suit le pointeur, les autres
    // remontent, et le lâcher envoie sa place.
    {
      const { page, context, moves } = await openPage(browser);
      assert.deepEqual(await order(page), ['e1', 'e2', 'e3']);
      // Chaque message affiché, même remplacé aussitôt.
      await page.evaluate(() => {
        const node = document.getElementById('toast');
        window.toastsSeen = [];
        new MutationObserver(() => window.toastsSeen.push(node.textContent)).observe(node, { childList: true, characterData: true, subtree: true });
      });
      await centerList(page);
      const start = await centerOf(page, handleOf('e1'));
      const end = await centerOf(page, rowOf('e3'));
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x, start.y + 4);
      assert.equal((await lifted(page)).id, null, 'moins de 6 px : rien de soulevé');
      await page.mouse.move(start.x, end.y + 6, { steps: 12 });
      const during = await lifted(page);
      assert.equal(during.id, 'r:alice:e1', 'titre soulevé');
      assert.ok(during.top <= end.y + 6 && during.bottom >= end.y + 6, `titre tenu sous le pointeur (${JSON.stringify(during)})`);
      assert.deepEqual(during.order, ['e2', 'e3', 'e1'], 'les autres titres remontent');
      await Promise.all([saved(page), page.mouse.up()]);
      assert.deepEqual(moves, [['e1', 2]], 'nouvelle place envoyée');
      await toastIs(page, SAVED);
      assert.deepEqual(await order(page), ['e2', 'e3', 'e1']);
      assert.equal((await lifted(page)).id, null, 'plus rien de soulevé');
      assert.match(await page.locator(rowOf('e2')).textContent(), /prochain titre/, 'la liste redessinée dit le prochain titre');

      // Aller-retour : revenu à sa place, rien n'est envoyé.
      const back = await centerOf(page, handleOf('e3'));
      const below = await centerOf(page, rowOf('e1'));
      await page.mouse.move(back.x, back.y);
      await page.mouse.down();
      await page.mouse.move(back.x, below.y + 6, { steps: 8 });
      assert.deepEqual((await lifted(page)).order, ['e2', 'e1', 'e3']);
      await page.mouse.move(back.x, back.y, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(300);
      assert.deepEqual(moves, [['e1', 2]], 'aller-retour : aucun envoi');
      assert.equal((await page.evaluate(() => window.toastsSeen)).includes(HINT), false, 'aucun rappel du geste pendant ni après les glissements');
      assert.deepEqual(await order(page), ['e2', 'e3', 'e1']);

      // Doigt (événements tactiles de Chromium) : le dernier titre remonte en
      // premier ; la page ne défile pas sous la poignée, le geste n'est pas annulé.
      const cdp = await context.newCDPSession(page);
      const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      const scrolled = await centerList(page);
      const from = await centerOf(page, handleOf('e1'));
      const to = await centerOf(page, rowOf('e2'));
      await touch('touchStart', from.x, from.y);
      for (let step = 1; step <= 12; step++) await touch('touchMove', from.x, from.y + (to.y - 6 - from.y) * step / 12);
      assert.equal((await lifted(page)).id, 'r:alice:e1', 'titre soulevé au doigt');
      assert.equal(await page.evaluate(() => window.scrollY), scrolled, 'la page ne défile pas sous la poignée');
      await Promise.all([saved(page), touch('touchEnd')]);
      assert.deepEqual(moves.at(-1), ['e1', 0], 'place envoyée au doigt');
      await redrawn(page, 2);
      assert.deepEqual(await order(page), ['e1', 'e2', 'e3']);

      // Un doigt posé sur le titre lui-même ne soulève rien.
      const title = await centerOf(page, `${rowOf('e2')} .song-title`);
      await touch('touchStart', title.x, title.y);
      for (let step = 1; step <= 6; step++) await touch('touchMove', title.x, title.y - 12 * step);
      assert.equal((await lifted(page)).id, null, 'doigt hors de la poignée : rien de soulevé');
      await touch('touchEnd');
      await page.waitForTimeout(300);
      assert.equal(moves.length, 2, 'doigt hors de la poignée : aucun envoi');

      // Toucher sans glisser : le geste rappelé, rien d'envoyé.
      await page.locator(handleOf('e3')).tap();
      await toastIs(page, HINT);
      assert.equal(moves.length, 2);

      // Clavier : ↓ sur la poignée, un cran plus bas ; le focus reste sur elle.
      await page.locator(handleOf('e2')).focus();
      await Promise.all([saved(page), page.keyboard.press('ArrowDown')]);
      assert.deepEqual(moves.at(-1), ['e2', 2]);
      await page.waitForFunction(() => [...document.querySelectorAll('#peopleList [data-drag-song]')].map(node => node.dataset.dragSong).join() === 'e1,e3,e2');
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.dragSong), 'e2', 'focus rendu à la poignée du titre déplacé');
      await context.close();
    }

    // Longue liste : tenu près du bas de l'écran, le titre fait défiler la page
    // et se pose plus bas que ce qui était visible.
    {
      const { page, context, moves } = await openPage(browser, { count: 10 });
      await page.evaluate(() => {
        const row = document.querySelector('#peopleList [data-song-row="r:alice:e1"]');
        window.scrollBy(0, row.getBoundingClientRect().top - 140);
      });
      const before = await page.evaluate(() => window.scrollY);
      const start = await centerOf(page, handleOf('e1'));
      const edge = await page.evaluate(() => window.innerHeight - 100);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x, edge, { steps: 15 });
      await page.waitForTimeout(900);
      const after = await page.evaluate(() => window.scrollY);
      measures.push(`défilement sous le titre tenu : ${Math.round(after - before)} px en 0,9 s`);
      assert.ok(after > before + 100, `la page défile sous le titre tenu (${before} → ${after})`);
      // Bout de la liste atteint : le titre s'y arrête, toujours à l'écran.
      const during = await lifted(page);
      assert.equal(during.id, 'r:alice:e1');
      assert.ok(during.top >= 0 && during.bottom <= edge + 40, `titre tenu toujours à l'écran (${JSON.stringify(during)})`);
      await Promise.all([saved(page), page.mouse.up()]);
      const [[entry, place]] = moves;
      assert.equal(entry, 'e1');
      assert.ok(place >= 5, `posé plus bas que ce qui était visible (place ${place})`);
      await page.waitForFunction(expected => [...document.querySelectorAll('#peopleList [data-drag-song]')].indexOf(
        document.querySelector('#peopleList [data-drag-song="e1"]')) === expected, place);
      await context.close();
    }

    // Petits écrans, titres longs : la poignée tient dans la ligne, à gauche de
    // la pochette, avec ses 44 px de haut, sans défilement horizontal.
    for (const [width, height] of [[320, 568], [375, 667]]) {
      const at = `${width}x${height}`;
      const { page, context } = await openPage(browser, { width, height, long: true });
      const box = await page.evaluate(() => {
        const row = document.querySelector('#peopleList [data-song-row="r:alice:e1"]');
        const rect = node => node.getBoundingClientRect();
        const handle = rect(row.querySelector('.drag-handle')), cover = rect(row.querySelector('.cover')), card = rect(row.closest('.person-card'));
        return { handle: { w: Math.round(handle.width), h: Math.round(handle.height), left: Math.round(handle.left), right: Math.round(handle.right) },
          cover: Math.round(cover.left), card: [Math.round(card.left), Math.round(card.right)],
          title: Math.round(rect(row.querySelector('.grow')).width), scroll: document.documentElement.scrollWidth };
      });
      measures.push(`${at} : poignée ${box.handle.w}×${box.handle.h} px, titre sur ${box.title} px`);
      assert.ok(box.handle.h >= 44 && box.handle.w >= 30, `${at} : poignée assez grande pour le doigt (${JSON.stringify(box)})`);
      assert.ok(box.handle.left >= box.card[0] && box.handle.right <= box.cover, `${at} : poignée dans la carte, avant la pochette (${JSON.stringify(box)})`);
      assert.ok(box.title >= 120, `${at} : titre lisible (${JSON.stringify(box)})`);
      assert.ok(box.scroll <= width, `${at} : pas de défilement horizontal (${box.scroll} px)`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`Mesures du glisser-déposer : ${measures.join(' ; ')}`);
  console.log('Glisser-déposer des titres en navigateur : souris, doigt, aller-retour sans envoi, doigt hors de la poignée, rappel au toucher, clavier, longue liste qui défile, poignée de 44 px à 320 et 375 px OK');
})().catch(error => { console.error(error); process.exit(1); });
