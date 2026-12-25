'use strict';
// Regression: audit côté participant du 20 décembre 2026, sur un écran
// d'iPhone 13 (390x664). Signalé par le gérant : le bloc « Battle : toute la
// salle chante », en bas de « Ma table », est collé au bloc qui le précède.
// Mesuré :
//  - 0 px entre la carte de bienvenue et le bloc Battle (écran d'arrivée),
//    0 px entre « Ajouter une personne sans téléphone », replié ou ouvert, et
//    le bloc Battle (« Ma table ») ;
//  - 0 px entre l'aide des notifications et « Faire scanner ma table », replié
//    ou déplié en carte du QR ;
//  - la carte de bienvenue à 24 px de la scène, le premier bloc de « Ma
//    table » à 12 px ;
//  - dans « La file », les lignes de sa table décalées de 10 px : rang,
//    pochette, texte et heure pas alignés d'une ligne à l'autre.
// Cause des trois premiers : `.card + .card { margin-top: 12px }` ne sépare
// que deux cartes voisines, masquées ou non ; #tableBox, entre la carte de
// bienvenue et le bloc Battle, n'est pas une carte.
// Attendu : 12 px entre deux blocs affichés qui se suivent dans un onglet, le
// premier bloc toujours à la même distance de la scène, et les colonnes de
// « La file » alignées, la mise en valeur de sa table restant dans la carte.
//
// Le DOM simulé de client-ui-coverage.test.js ne calcule pas la mise en page :
// seul un vrai navigateur mesure ces écarts. Aucun serveur ni port : la vraie
// page (client.html, app.css, client-i18n.js) est servie par Playwright.
// Sans Playwright ou son Chromium, le test est ignoré (playwright-browser.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPlaywright, skipped } = require('./playwright-browser');

const root = path.join(__dirname, '..');
const ORIGIN = 'http://karaoke.test';
const FILES = { '/t/1/secret': ['client.html', 'text/html'], '/app.css': ['app.css', 'text/css'],
  '/client-i18n.js': ['client-i18n.js', 'text/javascript'], '/alerts.js': ['alerts.js', 'text/javascript'] };
// L'écart entre deux cartes de la page (`.card + .card`).
const GAP = 12;

const person = (id, name, extra = {}) => ({ id, name, active: true, songs: [], invites: [], inKaraFun: [], joinRequests: [],
  sentJoinRequests: [], canDefer: false, deferral: null, inbox: [], guestDuos: [], ...extra });
const stateOf = (extra = {}) => ({
  table: { id: '1', name: 'Table 1', headcount: 4, activeCount: 2 },
  tablePeople: [person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi' }] }), person('bob', 'Bob')],
  managedIds: ['alice'], people: [], queue: [], waiting: [], closing: null,
  battle: { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [], minVoters: 2, registered: 4 },
  catalogAvailable: true, stage: null, next: null, rules: {}, ...extra,
});
const line = (pos, id, extra = {}) => ({ pos, source: 'helper', id, ids: [id], name: id, singer: `${id} · Table ${id === 'alice' ? 1 : 2}`,
  title: `Titre ${pos}`, eta: Date.now() + pos * 240000, ...extra });

async function openPage(browser, { width, height, state, ready }) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, locale: 'fr-FR' });
  // Son et vibration déjà réglés : pas de fenêtre de bienvenue par-dessus.
  await context.addInitScript(() => { try { localStorage.setItem('kfAlerts', '1'); } catch (_) { /* privé */ } });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, route => {
    const url = new URL(route.request().url());
    const file = FILES[url.pathname];
    if (file) return route.fulfill({ contentType: `${file[1]}; charset=utf-8`, body: fs.readFileSync(path.join(root, 'public', file[0])) });
    if (url.pathname === '/api/state') return route.fulfill({ json: state });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(`${ORIGIN}/t/1/secret`);
  await page.waitForSelector(ready);
  return { page, context };
}

// Écarts verticaux entre blocs affichés de « Ma table » (null : un des deux
// blocs n'est pas affiché) et distance de la scène au premier bloc.
const gaps = page => page.evaluate(() => {
  const round = value => Math.round(value * 10) / 10;
  const rect = id => { const el = document.getElementById(id); return el && el.getClientRects().length ? el.getBoundingClientRect() : null; };
  const gap = (above, below) => { const a = rect(above), b = rect(below); return a && b ? round(b.top - a.bottom) : null; };
  const stage = document.querySelector('#stageBox .stage').getBoundingClientRect();
  const first = id => { const box = rect(id); return box ? round(box.top - stage.bottom) : null; };
  return { joinToBattle: gap('joinBox', 'battleBox'), addToBattle: gap('addPersonBox', 'battleBox'), signalsToInvite: gap('signalsBox', 'inviteBox'),
    inviteToPeople: gap('inviteBox', 'peopleCard'), firstJoin: first('joinBox'), firstSignals: first('signalsBox'),
    firstQueue: (() => { const card = document.querySelector('#tab-queue .card'); return card.getClientRects().length ? round(card.getBoundingClientRect().top - stage.bottom) : null; })() };
});

// « La file » : bords des colonnes de chaque ligne, et repère « 1re fois ».
const columns = page => page.evaluate(() => {
  const round = value => Math.round(value * 10) / 10;
  const card = document.querySelector('#tab-queue .card').getBoundingClientRect();
  return { card: [round(card.left), round(card.right)], rows: [...document.querySelectorAll('#queueList > li')].map(li => {
    const box = li.getBoundingClientRect();
    const left = selector => round(li.querySelector(selector).getBoundingClientRect().left);
    return { me: li.classList.contains('me'), late: li.classList.contains('after-closing'), left: round(box.left), right: round(box.right),
      num: left('.num'), cover: left('.cover'), text: left('.grow'), end: round(li.lastElementChild.getBoundingClientRect().right),
      bar: li.classList.contains('first') ? round(box.left + parseFloat(getComputedStyle(li, '::before').left)) : null };
  }) };
});
const same = values => values.every(value => Math.abs(value - values[0]) <= 0.5);

(async () => {
  const chromium = loadPlaywright();
  if (!chromium) { skipped('Marges entre les blocs de la page des participants en navigateur'); return; }
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[320, 568], [375, 667], [390, 664]]) {
      const at = `${width}x${height}`;
      // Écran d'arrivée : personne de ce téléphone n'est inscrit.
      let arrival;
      {
        const { page, context } = await openPage(browser, { width, height, ready: '#joinBox:not([hidden])',
          state: stateOf({ managedIds: [], tablePeople: [person('bob', 'Bob')] }) });
        await page.waitForSelector('#battleBox:not([hidden])');
        arrival = await gaps(page);
        assert.equal(arrival.joinToBattle, GAP, `${at}, arrivée : ${GAP} px entre la carte de bienvenue et le bloc Battle (${JSON.stringify(arrival)})`);
        await context.close();
      }
      // « Ma table » : une personne gérée par ce téléphone, QR replié.
      {
        const { page, context } = await openPage(browser, { width, height, ready: '#peopleList li', state: stateOf() });
        await page.waitForSelector('#battleBox:not([hidden])');
        await page.waitForSelector('#inviteBox:not([hidden])');
        const folded = await gaps(page);
        assert.equal(folded.addToBattle, GAP, `${at}, « Ma table » : ${GAP} px entre « Ajouter une personne sans téléphone » et le bloc Battle (${JSON.stringify(folded)})`);
        assert.equal(folded.signalsToInvite, GAP, `${at}, « Ma table » : ${GAP} px entre les notifications et « Faire scanner ma table » (${JSON.stringify(folded)})`);
        assert.equal(folded.inviteToPeople, GAP, `${at}, « Ma table » : ${GAP} px entre « Faire scanner ma table » et « Mes chanteurs » (${JSON.stringify(folded)})`);
        assert.equal(arrival.firstJoin, folded.firstSignals,
          `${at} : le premier bloc est à la même distance de la scène à l'arrivée (${arrival.firstJoin} px) et sur « Ma table » (${folded.firstSignals} px)`);
        // Repli ouvert : le formulaire ne touche pas non plus le bloc Battle.
        await page.locator('#addPersonBox summary').click();
        await page.waitForSelector('#addPersonForm', { state: 'visible' });
        const opened = await gaps(page);
        assert.equal(opened.addToBattle, GAP, `${at}, repli ouvert : ${GAP} px entre « Ajouter » et le bloc Battle (${JSON.stringify(opened)})`);
        // QR déplié : sa carte ne touche pas l'aide des notifications.
        await page.locator('#inviteToggle').click();
        await page.waitForSelector('#invitePanel:not([hidden])');
        const unfolded = await gaps(page);
        assert.equal(unfolded.signalsToInvite, GAP, `${at}, QR déplié : ${GAP} px entre les notifications et la carte du QR (${JSON.stringify(unfolded)})`);
        assert.equal(unfolded.inviteToPeople, GAP, `${at}, QR déplié : ${GAP} px entre la carte du QR et « Mes chanteurs » (${JSON.stringify(unfolded)})`);
        await context.close();
      }
      // « La file » : lignes de sa table et des autres, avant et après la fermeture.
      {
        const queue = [line(1, 'lea', { isNew: true }), line(2, 'alice', { isNew: true }), line(3, 'max'), line(4, 'alice'),
          line(5, 'zoe', { afterClosing: true }), line(6, 'alice', { afterClosing: true })];
        const { page, context } = await openPage(browser, { width, height, ready: '#peopleList li', state: stateOf({ queue }) });
        await page.locator('#nav-queue').click();
        await page.waitForFunction(() => document.querySelectorAll('#queueList > li').length === 6);
        const first = (await gaps(page)).firstQueue;
        assert.equal(first, arrival.firstJoin, `${at}, « La file » : premier bloc à la même distance de la scène (${first} px, ${arrival.firstJoin} px à l'arrivée)`);
        const box = await columns(page);
        const detail = JSON.stringify(box);
        assert.deepEqual(box.rows.map(row => row.me), [false, true, false, true, false, true], `${at} : une ligne sur deux est de sa table (${detail})`);
        for (const [group, rows] of [['avant la fermeture', box.rows.filter(row => !row.late)], ['après la fermeture', box.rows.filter(row => row.late)]]) {
          for (const column of ['num', 'cover', 'text', 'end']) {
            assert.ok(same(rows.map(row => row[column])), `${at}, « La file », ${group} : colonne « ${column} » alignée d'une ligne à l'autre (${detail})`);
          }
        }
        assert.ok(same(box.rows.filter(row => row.bar !== null).map(row => row.bar)), `${at}, « La file » : repère « 1re fois » au même endroit (${detail})`);
        for (const row of box.rows.filter(row => row.me)) {
          assert.ok(row.left >= box.card[0] + 2 && row.right <= box.card[1] - 2, `${at}, « La file » : la mise en valeur de sa table reste dans la carte (${detail})`);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(overflow <= width, `${at}, « La file » : pas de défilement horizontal (page de ${overflow} px pour ${width})`);
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`Marges de la page des participants en navigateur : ${GAP} px entre le bloc Battle et le bloc précédent (arrivée, « Ma table », repli ouvert), entre les notifications et le QR de la table (replié, déplié), premier bloc à la même distance de la scène, colonnes de « La file » alignées, à 320, 375 et 390 px OK`);
})().catch(error => { console.error(error); process.exitCode = 1; });
