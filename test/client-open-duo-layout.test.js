'use strict';
// Regression: relecture du duo ouvert (« Qui veut chanter en duo avec moi ? »).
// Le bouton « Je chante avec {name} » ne passait jamais à la ligne
// (.info-actions en flex: none) : à 375x667, le texte du bandeau tenait dans
// une colonne de 27 à 60 px et un seul bandeau mesurait 230 à 545 px ; dans
// « La file », le même bouton (white-space: nowrap) écrasait le nom et le
// titre. Trois bandeaux s'affichaient toujours, avant l'annonce du passage
// de ce téléphone, et la barre collante dépassait l'écran.
// Attendu : les boutons passent sous le texte quand ils ne tiennent pas à
// côté, deux messages au plus (ceux de ce téléphone qui pressent d'abord,
// un seul duo ouvert), puis « +N » ; dépliés, chaque duo ouvert reste
// atteignable.
//
// Seconde relecture : dans « Ma table », « Chercher un duo » (ou « Fermer la
// demande ») ajouté à chaque titre poussait la rangée d'actions hors de la
// ligne (rangée en flex: none, jamais à la ligne) : page plus large que
// l'écran à 320 px, ✕ hors de la carte à 360 et 375 px. Le contrôle « pas de
// défilement horizontal » ne pouvait pas le voir : en isMobile, Chromium
// élargit innerWidth à la largeur du contenu ; il compare désormais avec la
// largeur fixée pour la page, et chaque bouton doit tenir dans l'écran.
//
// Relecture (passe 4) : sans personne d'autre pour un duo, la fiche « Duo
// sur … » s'ouvrait sous un toast d'erreur qui cachait son titre et son
// explication pendant 4 s ; la fiche le dit désormais elle-même.
//
// Relecture (passe 5) : « Chercher un duo », en toutes lettres sur chaque
// titre sans duo, ne tenait plus avec ♪, Réglages et ⇅ à 320, 360 et 375 px
// (et à 320 px en anglais) : la rangée passait sur deux lignes, le ✕ seul
// sur la troisième, chaque ligne de 106 à 151 px. C'est désormais une icône
// de la rangée ; chaque titre sans texte d'action garde ses actions sur une
// seule ligne, ✕ compris.
//
// Relecture (passe 6) : l'icône seule ne disait pas ce qu'elle faisait (pas
// d'infobulle au toucher) et, hors « Duos uniquement », un appui prévenait
// aussitôt toute la salle. Une ligne sous la liste la nomme, dans la carte,
// et un appui ouvre d'abord une confirmation qui tient dans l'écran.
//
// Demande du 6 décembre 2026 : une seule carte pour tous les duos ouverts
// (un bandeau par appel n'en laissait voir que deux ou trois), une ligne
// courte par appel dans une liste bornée qui défile, « Postuler » puis la
// fiche du niveau ; l'auteur choisit parmi les candidats dans une fenêtre.
// Le bouton « Postuler », court, tenait à côté du texte de la carte d'un seul
// appel et l'écrasait à 164 px (360 px de large) : le texte garde 200 px.
//
// Demande du 20 décembre 2026 : l'auteur d'un appel peut écrire un mot pour
// la salle (80 caractères au plus) et l'artiste suit le titre. Le mot le plus
// long, même sans une espace, reste dans sa carte, sa ligne ou sa fiche, et
// ne pousse aucun bouton hors de l'écran.
//
// Le DOM simulé de client-ui-coverage.test.js ne calcule pas la mise en page :
// seul un vrai navigateur mesure ces tailles. Aucun serveur ni port : la vraie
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

const person = (id, name, extra = {}) => ({ id, name, active: true, songs: [], invites: [], inKaraFun: [], joinRequests: [],
  sentJoinRequests: [], canDefer: false, deferral: null, inbox: [], guestDuos: [], ...extra });
const openDuet = (entryId, name, table, title, extra = {}) => ({ ownerId: `o-${entryId}`, ownerName: name, ownerLabel: `${name} · Table ${table}`,
  entryId, openedAt: 1000, song: { songId: 50, title, artist: 'Artiste' }, volunteerIds: ['alice'], ...extra });
const stateOf = (extra = {}) => ({
  table: { id: '1', name: 'Table 1', headcount: 4, activeCount: 1 },
  tablePeople: [person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi' }] })],
  managedIds: ['alice'], people: [], queue: [], waiting: [], closing: null,
  battle: { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [], minVoters: 2, registered: 4 },
  catalogAvailable: true, stage: null, next: null, rules: {}, ...extra,
});

// `replies` : réponses simulées d'autres routes (chemin → JSON).
// `storage` : clés posées dans localStorage avant le chargement ; `control.hold`
// laisse sans réponse les lectures de /api/state qui suivent (rotation, E7).
async function openPage(browser, { width, height, locale = 'fr-FR', state, ready = '#infoBar:not([hidden]) .info-item', replies = {}, storage = {} }) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, locale });
  // Son et vibration déjà réglés : pas de fenêtre de bienvenue par-dessus.
  await context.addInitScript(entries => {
    try { localStorage.setItem('kfAlerts', '1'); for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value); } catch (_) { /* privé */ }
  }, storage);
  const page = await context.newPage();
  const joined = [], opened = [], control = { hold: false };
  await page.route(`${ORIGIN}/**`, route => {
    const url = new URL(route.request().url());
    const file = FILES[url.pathname];
    if (file) return route.fulfill({ contentType: `${file[1]}; charset=utf-8`, body: fs.readFileSync(path.join(root, 'public', file[0])) });
    if (url.pathname === '/api/state' && control.hold) return undefined;
    if (url.pathname === '/api/state') return route.fulfill({ json: state });
    if (url.pathname in replies) return route.fulfill({ json: replies[url.pathname] });
    const body = () => JSON.parse(route.request().postData() || '{}');
    if (url.pathname === '/api/table/duet/join') joined.push([body().entryId, body().level]);
    if (url.pathname === '/api/table/duet/open') opened.push([body().entryId, body().level]);
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(`${ORIGIN}/t/1/secret`);
  await page.waitForSelector(ready);
  return { page, context, joined, opened, control };
}

// Débordement horizontal, mesuré contre la largeur fixée pour la page (pas
// innerWidth, qui suit le contenu en isMobile) : largeur de la page, et
// boutons affichés de `scope` qui sortent de l'écran.
const overflowX = (page, width, scope) => page.evaluate(([width, scope]) => ({
  scroll: document.documentElement.scrollWidth,
  outside: [...document.querySelectorAll(`${scope} button`)].map(button => [button, button.getBoundingClientRect()])
    .filter(([, box]) => box.width && (box.left < -0.5 || box.right > width + 0.5))
    .map(([button, box]) => `${button.textContent.trim()} [${Math.round(box.left)}, ${Math.round(box.right)}]`),
}), [width, scope]);
const assertNoOverflowX = async (page, width, scope, at) => {
  const box = await overflowX(page, width, scope);
  assert.ok(box.scroll <= width, `${at} : pas de défilement horizontal (page de ${box.scroll} px pour ${width})`);
  assert.deepEqual(box.outside, [], `${at} : aucun bouton hors de l'écran`);
};

const barBox = page => page.evaluate(() => {
  const bar = document.getElementById('infoBar').getBoundingClientRect();
  const items = [...document.querySelectorAll('#infoBar .info-item')].map(item => {
    const box = item.getBoundingClientRect();
    return { h: Math.round(box.height), text: Math.round(item.querySelector('p').getBoundingClientRect().width),
      p: item.querySelector('p').textContent };
  });
  return { top: Math.round(bar.top), bottom: Math.round(bar.bottom), items,
    nav: Math.round(document.getElementById('tabsNav').getBoundingClientRect().top),
    more: document.querySelector('#infoBar [data-info-more]')?.textContent || null };
});

(async () => {
  const chromium = loadPlaywright();
  if (!chromium) { skipped('Bandeau du duo ouvert en navigateur'); return; }
  const browser = await chromium.launch();
  // Mesures relevées, écrites à la fin (RAPPORT-TEST.md les reprend).
  const measures = [];
  try {
    // Un appel : texte lisible et carte compacte, même avec un long prénom et
    // ses candidats ; « Postuler » de 44 px.
    for (const [width, height] of [[320, 568], [360, 640], [375, 667]]) {
      for (const [name, locale, extra] of [['Léa', 'fr-FR', {}], ['Maximilien', 'fr-FR', {}], ['Marie-Christine', 'fr-FR', {}],
        ['Marie-Christine', 'en-GB', {}], ['Marie-Christine', 'fr-FR', { applicants: 2 }]]) {
        const at = `${width}x${height}, ${name}, ${locale}${extra.applicants ? ', candidats' : ''}`;
        const { page, context } = await openPage(browser, { width, height, locale,
          state: stateOf({ openDuets: [openDuet('o1', name, 12, 'Je veux te voir', extra)] }) });
        const box = await barBox(page);
        assert.equal(box.items.length, 1, at);
        assert.ok(box.items[0].text >= 200, `${at} : texte de la carte lisible (${JSON.stringify(box)})`);
        assert.ok(box.items[0].h <= (extra.applicants ? 170 : 150), `${at} : carte compacte (${JSON.stringify(box)})`);
        const join = await page.locator('#infoBar [data-open-join="o1"]').boundingBox();
        assert.ok(join.height >= 44, `${at} : « Postuler » de 44 px (${JSON.stringify(join)})`);
        await assertNoOverflowX(page, width, '#infoBar', at);
        await context.close();
      }
    }

    // Téléphone occupé : son passage imminent, la fermeture et quatre duos
    // ouverts. L'annonce du passage d'abord, puis la carte des quatre appels
    // (une ligne chacun, dans une liste bornée qui défile), puis « +N » ; la
    // barre reste au-dessus des onglets ; chaque appel se touche, la fiche du
    // niveau tient dans l'écran et la candidature part avec son niveau.
    const opens = [openDuet('o1', 'Marie-Christine', 12, 'Je veux te voir'), openDuet('o2', 'Maximilien', 4, 'Rock'),
      openDuet('o3', 'Anne-Sophie', 7, 'Slow'), openDuet('o4', 'Jean-Baptiste', 9, 'Tube')];
    const listBox = page => page.evaluate(() => {
      const list = document.querySelector('#infoBar .open-calls'), box = list.getBoundingClientRect();
      const rows = [...list.querySelectorAll('li')].map(li => li.getBoundingClientRect());
      return { h: Math.round(box.height), scroll: list.scrollHeight > list.clientHeight + 1,
        visible: rows.filter(row => row.top >= box.top - 0.5 && row.bottom <= box.bottom + 0.5).length,
        rows: rows.map(row => Math.round(row.height)),
        buttons: [...list.querySelectorAll('button')].map(button => Math.round(button.getBoundingClientRect().height)) };
    });
    for (const [width, height, locale] of [[320, 568, 'fr-FR'], [375, 667, 'fr-FR'], [320, 568, 'en-GB']]) {
      const at = `${width}x${height}, quatre duos ouverts, ${locale}`;
      const { page, context, joined } = await openPage(browser, { width, height, locale, state: stateOf({
        next: { ours: true, ids: ['alice'], song: { entryId: 'e1' }, title: 'Mon titre' },
        closing: { at: Date.now() + 3600000, full: false, passed: false }, openDuets: opens }) });
      const box = await barBox(page);
      assert.match(box.items[0].p, /Alice passe juste après la chanson en cours : prépare-toi|Alice is up right after the current song/, `${at} : ce téléphone d'abord (${JSON.stringify(box)})`);
      // Moins de 600 px de haut (E7) : une seule info, puis « +2 » ; au-dessus, deux.
      if (height < 600) {
        assert.equal(box.items.length, 1, `${at} : une info sur un petit écran`);
        assert.match(box.more, /^(\+2 autres messages|\+2 more messages)$/, at);
        await page.locator('#infoBar [data-info-more]').click();
      } else {
        assert.equal(box.items.length, 2, `${at} : deux messages au plus`);
        assert.equal(box.more, '+1 autre message', at);
      }
      const card = (await barBox(page)).items[1];
      assert.match(card.p, /^(4 duos cherchent un partenaire|4 duets are looking for a partner)$/, `${at} : une seule carte pour les quatre (${JSON.stringify(card)})`);
      const list = await listBox(page);
      measures.push(`${at} : ${list.visible} appels visibles sur 4, lignes de ${list.rows.join('/')} px`);
      assert.ok(list.h <= 164, `${at} : liste bornée (${JSON.stringify(list)})`);
      assert.ok(list.visible >= 2, `${at} : deux appels au moins sans défiler (${JSON.stringify(list)})`);
      assert.ok(list.scroll, `${at} : les autres défilent dans la carte (${JSON.stringify(list)})`);
      assert.ok(list.buttons.every(h => h >= 44), `${at} : « Postuler » de 44 px (${JSON.stringify(list)})`);
      const expanded = await barBox(page);
      assert.ok(expanded.bottom <= expanded.nav, `${at} : barre au-dessus des onglets (${JSON.stringify(expanded)})`);
      await assertNoOverflowX(page, width, '#infoBar', at);
      // Chaque « Postuler » se touche (Playwright fait défiler la liste et
      // vérifie que rien ne le recouvre) ; la fiche du niveau s'ouvre, ses
      // réponses de 48 px dans l'écran, et la candidature part. On attend la
      // réponse, pas le départ : la route simulée doit l'avoir notée.
      for (const [index, open] of opens.entries()) {
        await page.locator(`#infoBar [data-open-join="${open.entryId}"]`).click();
        await page.waitForSelector('#sheetPanel [data-level="3"]');
        if (index === 0) {
          const levels = await page.evaluate(() => [...document.querySelectorAll('#sheetPanel [data-level]')].map(button => Math.round(button.getBoundingClientRect().height)));
          assert.ok(levels.length === 3 && levels.every(h => h >= 48), `${at} : trois niveaux de 48 px (${levels})`);
          await assertNoOverflowX(page, width, '#sheetPanel', `${at}, fiche du niveau`);
        }
        await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/table/duet/join')),
          page.locator(`#sheetPanel [data-level="${(index % 3) + 1}"]`).click()]);
        await page.waitForSelector('#sheet', { state: 'hidden' });
      }
      assert.deepEqual(joined, opens.map((open, index) => [open.entryId, (index % 3) + 1]), `${at} : chaque appel reçoit sa candidature`);
      await context.close();
    }

    // « La file » : la ligne d'un duo ouvert garde une colonne nom et titre lisible.
    for (const [width, height] of [[320, 568], [375, 667]]) {
      for (const name of ['Léa', 'Marie-Christine']) {
        const at = `${width}x${height}, file, ${name}`;
        const line = { source: 'helper', id: 'o', ids: ['o'], name, pos: 1, title: 'Je veux te voir', eta: Date.now() + 600000,
          song: { entryId: 'o1', songId: 50, title: 'Je veux te voir', artist: 'Artiste', duet: { state: 'open', kind: 'duo' } } };
        const { page, context } = await openPage(browser, { width, height,
          state: stateOf({ queue: [line], openDuets: [openDuet('o1', name, 12, 'Je veux te voir')] }) });
        await page.locator('#nav-queue').click();
        await page.waitForSelector('#queueList [data-open-join="o1"]');
        const row = await page.evaluate(() => {
          const li = document.querySelector('#queueList li');
          return { grow: Math.round(li.querySelector('.grow').getBoundingClientRect().width),
            h: Math.round(li.getBoundingClientRect().height) };
        });
        assert.ok(row.grow >= 110, `${at} : nom et titre lisibles (${JSON.stringify(row)})`);
        assert.ok(row.h <= 140, `${at} : ligne compacte (${JSON.stringify(row)})`);
        await assertNoOverflowX(page, width, '#queueList', at);
        await context.close();
      }
    }

    // Mot de l'auteur d'un appel : 80 caractères, en phrase ou d'un seul
    // tenant. Carte d'un appel, liste de plusieurs, ligne de « La file »,
    // fiche du niveau : le mot reste dans son cadre, « Postuler » garde ses
    // 44 px (40 dans la file) dans l'écran.
    const inside = (page, selector, frame) => page.evaluate(([selector, frame]) => [...document.querySelectorAll(selector)].map(node => {
      const box = node.getBoundingClientRect(), outer = node.closest(frame).getBoundingClientRect();
      return { w: Math.round(box.width), h: Math.round(box.height), ok: box.width > 0 && box.left >= outer.left - 0.5 && box.right <= outer.right + 0.5 };
    }), [selector, frame]);
    const notes = { phrase: 'cherche une voix aiguë pour le refrain, débutant bienvenu, on répète avant !', bloc: 'a'.repeat(80) };
    for (const [width, height] of [[320, 568], [375, 667]]) {
      for (const [label, note] of Object.entries(notes)) {
        const at = `${width}x${height}, mot de l'auteur (${label})`;
        const noted = openDuet('o1', 'Marie-Christine', 12, 'Je veux te voir', { note });
        const line = { source: 'helper', id: 'o', ids: ['o'], name: 'Marie-Christine', pos: 1, title: 'Je veux te voir', eta: Date.now() + 600000,
          song: { entryId: 'o1', songId: 50, title: 'Je veux te voir', artist: 'Artiste', duet: { state: 'open', kind: 'duo', note } } };
        const { page, context } = await openPage(browser, { width, height, state: stateOf({ queue: [line], openDuets: [noted] }) });
        const box = await barBox(page);
        assert.ok(box.items[0].text >= 200, `${at} : texte de la carte lisible (${JSON.stringify(box)})`);
        assert.deepEqual((await inside(page, '#infoBar .open-note', '.info-item')).map(note => note.ok), [true], `${at} : le mot dans la carte`);
        assert.ok((await page.locator('#infoBar [data-open-join="o1"]').boundingBox()).height >= 44, `${at} : « Postuler » de 44 px`);
        await assertNoOverflowX(page, width, '#infoBar', `${at}, carte`);
        measures.push(`${at} : carte de ${box.items[0].h} px`);
        // « La file » : le mot à côté de « Postuler », sous le nom et le titre.
        await page.locator('#nav-queue').click();
        await page.waitForSelector('#queueList [data-open-join="o1"]');
        assert.deepEqual((await inside(page, '#queueList .open-note', 'li')).map(note => note.ok), [true], `${at} : le mot dans la ligne de la file`);
        const join = await page.locator('#queueList [data-open-join="o1"]').boundingBox();
        assert.ok(join.height >= 40 && join.width >= 60, `${at} : « Postuler » entier dans la file (${JSON.stringify(join)})`);
        await assertNoOverflowX(page, width, '#queueList', `${at}, file`);
        // Fiche du niveau : le mot, attribué à son auteur, dans la fiche.
        await page.locator('#queueList [data-open-join="o1"]').click();
        await page.waitForSelector('#sheetPanel [data-level="3"]');
        assert.deepEqual((await inside(page, '#sheetPanel .open-note', '#sheetPanel')).map(note => note.ok), [true], `${at} : le mot dans la fiche du niveau`);
        await page.locator('#sheetPanel [data-level="3"]').click({ trial: true, timeout: 2000 });
        await assertNoOverflowX(page, width, '#sheetPanel', `${at}, fiche du niveau`);
        await context.close();
        // Plusieurs appels : chaque mot dans sa ligne, la liste reste bornée et défile.
        const several = await openPage(browser, { width, height, ready: '#infoBar .open-calls li',
          state: stateOf({ openDuets: [noted, openDuet('o2', 'Maximilien', 4, 'Rock', { note }), openDuet('o3', 'Anne-Sophie', 7, 'Slow')] }) });
        assert.deepEqual((await inside(several.page, '#infoBar .open-calls .open-note', 'li')).map(note => note.ok), [true, true], `${at} : chaque mot dans sa ligne`);
        const list = await listBox(several.page);
        assert.ok(list.h <= 164 && list.scroll, `${at} : liste bornée, qui défile (${JSON.stringify(list)})`);
        assert.ok(list.buttons.every(h => h >= 44), `${at} : « Postuler » de 44 px (${JSON.stringify(list)})`);
        await assertNoOverflowX(several.page, width, '#infoBar', `${at}, liste d'appels`);
        await several.context.close();
        // Son auteur : le mot sous son titre, dans la carte ; la fiche de
        // l'appel porte le champ, dans l'écran, sans que le clavier s'ouvre
        // (le focus reste sur ✕).
        const own = await openPage(browser, { width, height, ready: '#peopleList .song-stack li', state: stateOf({ tablePeople: [person('alice', 'Alice', { songs: [
          { entryId: 'e1', songId: 1, title: 'Je veux te voir', artist: 'Artiste', duet: { state: 'open', kind: 'duo', note } },
          { entryId: 'e2', songId: 2, title: 'Tube', artist: 'Groupe' }] })] }) });
        assert.deepEqual((await inside(own.page, '#peopleList .open-note', '.person-card')).map(note => note.ok), [true], `${at} : le mot sous le titre de son auteur`);
        await assertNoOverflowX(own.page, width, '#peopleList', `${at}, Ma table`);
        await own.page.locator('#peopleList [data-song-more="r:alice:e2"]').click();
        await own.page.locator('#peopleList [data-duet-open="e2"]').click();
        await own.page.waitForSelector('#sheetPanel #openNote');
        const field = (await inside(own.page, '#sheetPanel #openNote, #sheetPanel label[for="openNote"]', '#sheetPanel'));
        assert.deepEqual(field.map(node => node.ok), [true, true], `${at} : libellé et champ dans la fiche (${JSON.stringify(field)})`);
        assert.ok(field.some(node => node.h >= 44), `${at} : champ de 44 px de haut au moins (${JSON.stringify(field)})`);
        assert.equal(await own.page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName), 'BUTTON', `${at} : le focus n'est pas dans le champ`);
        await own.page.locator('#openNote').fill(note);
        await own.page.locator('#sheetPanel [data-open-call]').click({ trial: true, timeout: 2000 });
        await assertNoOverflowX(own.page, width, '#sheetPanel', `${at}, fiche de l'appel`);
        await Promise.all([own.page.waitForResponse(response => response.url().endsWith('/api/table/duet/open')),
          own.page.locator('#sheetPanel [data-open-call]').click()]);
        assert.deepEqual(own.opened, [['e2', undefined]], `${at} : l'appel part`);
        await own.context.close();
      }
    }

    // « Ma table » (lot E, E1) : chaque titre a un seul « ⋯ » de 44 × 44 px,
    // dans sa ligne ; déplié, ses boutons à texte (44 px de haut) forment une
    // rangée sous le titre, dans la carte et dans l'écran, un seul « ⋯ »
    // déplié à la fois ; « Chercher un duo » (ou « Fermer la demande »,
    // « Annuler duo », « Changer de partenaire » et « Chanter seul » d'un duo
    // né d'un appel) y est, et demande confirmation avant de prévenir la salle.
    // Plus de ligne d'aide sous la liste.
    const songs = duet => [{ entryId: 'e1', songId: 1, title: 'Je veux te voir', artist: 'Artiste', ...(duet ? { duet } : {}) },
      { entryId: 'e2', songId: 2, title: 'Bohemian Rhapsody', artist: 'Queen' }, { entryId: 'e3', songId: 3, title: 'Tube', artist: 'Groupe' }];
    const duets = { aucun: null, ouvert: { state: 'open', kind: 'duo' }, proposé: { state: 'pending', kind: 'duo', partnerName: 'Max', seen: true },
      appel: { state: 'accepted', kind: 'duo', partnerName: 'Marie-Christine', call: true } };
    const toggleOf = entry => `#peopleList [data-song-more="r:alice:${entry}"]`;
    const unfolded = (page, entry) => page.evaluate(selector => {
      const toggle = document.querySelector(selector), card = toggle.closest('.person-card').getBoundingClientRect();
      const menu = document.getElementById(toggle.getAttribute('aria-controls'));
      return { open: document.querySelectorAll('#peopleList [aria-expanded="true"]').length, expanded: toggle.getAttribute('aria-expanded'),
        card: [Math.round(card.left), Math.round(card.right)],
        buttons: [...menu.querySelectorAll('button')].map(button => { const box = button.getBoundingClientRect();
          return { text: button.textContent.trim(), left: Math.round(box.left), right: Math.round(box.right), h: Math.round(box.height) }; }) };
    }, toggleOf(entry));
    for (const [width, height] of [[320, 568], [360, 640], [375, 667], [1024, 768]]) {
      for (const locale of width === 1024 ? ['fr-FR'] : ['fr-FR', 'en-GB']) {
        for (const [label, duet] of Object.entries(duets)) {
          const at = `${width}x${height}, Ma table, duo ${label}, ${locale}`;
          const { page, context, opened } = await openPage(browser, { width, height, locale, ready: '#peopleList .song-stack li',
            state: stateOf({ tablePeople: [person('alice', 'Alice', { songs: songs(duet) })] }) });
          const rows = await page.evaluate(() => [...document.querySelectorAll('#peopleList .song-stack li')].map(li => {
            const row = li.getBoundingClientRect(), card = li.closest('.person-card').getBoundingClientRect();
            const more = li.querySelector('.song-more').getBoundingClientRect();
            return { row: [Math.round(row.left), Math.round(row.right)], card: [Math.round(card.left), Math.round(card.right)],
              more: { w: Math.round(more.width), h: Math.round(more.height), left: Math.round(more.left), right: Math.round(more.right) } };
          }));
          assert.equal(rows.length, 3, at);
          for (const row of rows) {
            assert.ok(row.more.w === 44 && row.more.h === 44, `${at} : « ⋯ » de 44 × 44 px (${JSON.stringify(row)})`);
            assert.ok(row.more.left >= row.row[0] && row.more.right <= row.row[1] && row.row[1] <= row.card[1], `${at} : « ⋯ » dans la ligne et la carte (${JSON.stringify(row)})`);
          }
          for (const entry of ['e1', 'e2', 'e3']) {
            await page.locator(toggleOf(entry)).click();
            const menu = await unfolded(page, entry);
            assert.equal(menu.open, 1, `${at} : un seul « ⋯ » déplié`);
            assert.equal(menu.expanded, 'true', at);
            for (const button of menu.buttons) {
              assert.ok(button.left >= menu.card[0] && button.right <= menu.card[1], `${at} : « ${button.text} » dans la carte (${JSON.stringify(menu)})`);
              assert.ok(button.h >= 44, `${at} : « ${button.text} » de 44 px de haut au moins (${JSON.stringify(menu)})`);
            }
            const texts = menu.buttons.map(button => button.text);
            if (entry === 'e1' && label === 'ouvert') assert.ok(texts.some(text => /^(Fermer la demande|Close the request)$/.test(text)), `${at} : « Fermer la demande »`);
            if (entry === 'e1' && label === 'proposé') assert.ok(texts.some(text => /^(Annuler duo|Cancel duet)$/.test(text)), `${at} : « Annuler duo »`);
            if (entry === 'e1' && (label === 'proposé' || label === 'appel')) {
              assert.ok(texts.some(text => /^(Changer de partenaire|Change partner)$/.test(text)), `${at} : « Changer de partenaire »`);
            }
            if (entry === 'e1' && label === 'appel') {
              assert.ok(texts.some(text => /^(Chanter seul|Sing solo)$/.test(text)), `${at} : « Chanter seul »`);
            }
            if (label === 'aucun') assert.ok(texts.some(text => /^(Chercher un duo|Find a duet)$/.test(text)), `${at} : « Chercher un duo » à texte`);
            assert.match(texts.at(-1), /^(Retirer|Remove)$/, `${at} : « Retirer » en dernier`);
            await assertNoOverflowX(page, width, '#peopleList', `${at}, ⋯ de ${entry} déplié`);
          }
          assert.equal(await page.locator('#peopleList .duo-hint, #peopleList .order-hint').count(), 0, `${at} : plus de ligne d'aide`);
          // « Chercher un duo » ne prévient pas la salle : la fiche de
          // confirmation s'ouvre et dit que toute la salle sera prévenue,
          // « Lancer l'appel » de 44 px dans l'écran ; ✕ n'envoie rien. Pas de
          // niveau : ce sont les candidats qui le donnent (7 décembre 2026).
          if (label === 'aucun' && width !== 1024) {
            await page.locator(toggleOf('e2')).click();
            await page.locator('#peopleList [data-duet-open="e2"]').click();
            await page.waitForSelector('#sheetPanel [data-open-call]');
            assert.deepEqual(opened, [], `${at} : rien d'envoyé avant la confirmation`);
            assert.match(await page.locator('#sheetPanel').textContent(), /toute la salle|whole room/, `${at} : la salle sera prévenue`);
            assert.equal(await page.locator('#sheetPanel [data-level]').count(), 0, `${at} : pas de niveau`);
            const confirm = await page.locator('#sheetPanel [data-open-call]').boundingBox();
            assert.ok(confirm.height >= 44, `${at} : « Lancer l'appel » de 44 px (${JSON.stringify(confirm)})`);
            await page.locator('#sheetPanel [data-open-call]').click({ trial: true, timeout: 2000 });
            await assertNoOverflowX(page, width, '#sheetPanel', `${at}, fiche de l'appel`);
            await page.locator('#sheetPanel [data-close-sheet]').click();
            await page.waitForSelector('#sheet', { state: 'hidden' });
            assert.deepEqual(opened, [], `${at} : fermée, rien d'envoyé`);
            if (!await page.locator('#peopleList [data-duet-open="e2"]').isVisible()) await page.locator(toggleOf('e2')).click();
            await page.locator('#peopleList [data-duet-open="e2"]').click();
            await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/table/duet/open')),
              page.locator('#sheetPanel [data-open-call]').click()]);
            assert.deepEqual(opened, [['e2', undefined]], `${at} : envoyé, sans niveau`);
          }
          await context.close();
        }
      }
    }

    // Personne d'autre pour un duo (début de soirée, « Duos uniquement ») :
    // la fiche « Duo sur … » s'ouvre. Un toast d'erreur rouge (z-index 30, à
    // 88 px du bas) se posait dessus 4 s : il cachait le titre et
    // l'explication de la fiche, et à 320 px le haut de son seul bouton. La
    // fiche dit elle-même qu'il n'y a personne, sans toast.
    const tube = { songId: 50, title: 'Je veux te voir', artist: 'Artiste' };
    const replies = { '/api/catalog/categories': [{ name: 'Tubes', filter: 'tubes' }], '/api/catalog/highlights': [tube],
      '/api/catalog/songs': { songs: [tube], total: 1 }, '/api/search': [tube],
      '/api/duo/partners': [{ id: 'alice', name: 'Alice', tableId: '1', table: 'Table 1' }] };
    for (const [width, height] of [[320, 568], [360, 640], [375, 667]]) {
      for (const [rules, locale, alone] of [[{ duoOnly: true }, 'fr-FR', /^Aucun partenaire disponible pour l’instant\.$/],
        [{}, 'fr-FR', /^Aucun partenaire disponible pour l’instant\.$/], [{ duoOnly: true }, 'en-GB', /^No one is available for a duet yet\.$/]]) {
        const at = `${width}x${height}, personne pour un duo${rules.duoOnly ? ', Duos uniquement' : ''}, ${locale}`;
        const { page, context } = await openPage(browser, { width, height, locale, ready: '#peopleList [data-duet-song="alice"]', replies,
          state: stateOf({ rules, tablePeople: [person('alice', 'Alice')] }) });
        await page.locator('#peopleList [data-duet-song="alice"]').click();
        await page.waitForSelector('#catalogContent [data-song-index="0"], #catalogContent [data-category-index="0"]');
        if (await page.locator('#catalogContent [data-category-index="0"]').count()) await page.locator('#catalogContent [data-category-index="0"]').click();
        await page.locator('#catalogContent [data-song-index="0"]').click();
        await page.waitForSelector('#openDuetInstead');
        const box = await page.evaluate(() => {
          const toast = document.getElementById('toast'), sheet = document.getElementById('sheetPanel');
          const rect = el => { const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
          return { toast: toast.hidden ? null : { text: toast.textContent, at: rect(toast) }, sheet: rect(sheet),
            alone: sheet.querySelector('[data-duo-alone]')?.textContent || null };
        });
        assert.equal(box.toast, null, `${at} : aucun toast par-dessus la fiche (${JSON.stringify(box)})`);
        assert.match(box.alone || '', alone, `${at} : la fiche dit qu'il n'y a personne (${JSON.stringify(box)})`);
        // Le seul bouton de la fiche se touche (Playwright vérifie que rien ne le recouvre).
        await page.locator('#openDuetInstead').click({ trial: true, timeout: 2000 });
        await assertNoOverflowX(page, width, '#sheetPanel', at);
        await context.close();
      }
    }
    // Fenêtre de l'auteur d'un appel (6 décembre 2026) : cinq candidats, le
    // plus que le serveur en garde (DUET_JOIN_MAX), un bouton chacun avec son
    // niveau en étoiles, de 44 px, dans la fenêtre et dans l'écran ; le dernier
    // candidat et « Plus tard » se touchent (Playwright fait défiler la fenêtre).
    const applicants = ['Marie-Christine', 'Jean-Baptiste', 'Anne-Sophie', 'Maximilien', 'Léa'].map((name, index) => ({ open: true,
      fromId: `c${index}`, fromName: name, fromLabel: `${name} · Table ${index + 3}`, entryId: 'e1', song: { title: 'Je veux te voir' },
      level: (index % 3) + 1, at: 1000 + index }));
    for (const [width, height, locale] of [[320, 568, 'fr-FR'], [360, 640, 'fr-FR'], [375, 667, 'fr-FR'], [390, 844, 'fr-FR'], [412, 915, 'fr-FR'], [320, 568, 'en-GB']]) {
      const at = `fenêtre de l'auteur, ${width}x${height}, ${locale}`;
      const { page, context } = await openPage(browser, { width, height, locale, ready: '#attention:not([hidden]) [data-attn="pick"]',
        state: stateOf({ tablePeople: [person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Je veux te voir', artist: 'Moi',
          duet: { state: 'open', kind: 'duo' } }], joinRequests: applicants })] }) });
      const box = await page.evaluate(() => [...document.querySelectorAll('#attentionChoices button')].map(button => {
        const r = button.getBoundingClientRect();
        return { text: button.textContent.trim(), h: Math.round(r.height) };
      }));
      assert.equal(box.length, 6, `${at} : cinq candidats et « Plus tard » (${JSON.stringify(box)})`);
      assert.ok(box.every(button => button.h >= 44), `${at} : boutons de 44 px (${JSON.stringify(box)})`);
      await assertNoOverflowX(page, width, '#attentionPanel', at);
      await page.locator('#attentionChoices [data-attn="pick"]').last().click({ trial: true, timeout: 2000 });
      await page.locator('#attentionChoices [data-attn="later"]').click({ trial: true, timeout: 2000 });
      // « Plus tard » : la carte de « Ma table » garde les cinq candidats ;
      // chacun a une ligne de texte lisible (150 px au moins, les boutons
      // passent dessous s'il le faut) et ses deux boutons de 44 px, côte à
      // côte (relecture, passe 9 : de 360 à 412 px, « Refuser » passait seul
      // à la ligne).
      await page.locator('#attentionChoices [data-attn="later"]').click();
      await page.waitForSelector('#attention', { state: 'hidden' });
      const rows = await page.evaluate(() => [...document.querySelectorAll('#peopleList .applicants li')].map(li => {
        const name = li.querySelector('.grow');
        return { text: name.textContent, w: Math.round(name.getBoundingClientRect().width),
          buttons: [...li.querySelectorAll('button')].map(button => Math.round(button.getBoundingClientRect().height)),
          tops: [...li.querySelectorAll('button')].map(button => Math.round(button.getBoundingClientRect().top)) };
      }));
      assert.equal(rows.length, 5, `${at} : cinq candidats dans la carte (${JSON.stringify(rows)})`);
      assert.ok(rows.every(row => row.w >= 150), `${at} : prénom, table et niveau lisibles (${JSON.stringify(rows)})`);
      assert.ok(rows.every(row => row.buttons.length === 2 && row.buttons.every(h => h >= 44)), `${at} : « Choisir » et « Refuser » de 44 px (${JSON.stringify(rows)})`);
      assert.ok(rows.every(row => Math.abs(row.tops[0] - row.tops[1]) <= 1), `${at} : « Choisir » et « Refuser » sur la même ligne (${JSON.stringify(rows)})`);
      await assertNoOverflowX(page, width, '#peopleList', at);
      await context.close();
    }

    // Refus motivé (plan du 8 novembre, B3 et B4) : après le focus du champ,
    // le petit mot et « Envoyer » restent visibles, sur une même ligne (même
    // haut à 1 px près), « Envoyer » à sa largeur et à la hauteur du champ ;
    // écran bas (375×400, puis 740×360 tenu en largeur) compris.
    for (const [width, height] of [[320, 568], [375, 667], [375, 400], [740, 360]]) {
      const at = `étape du refus, ${width}x${height}`;
      const { page, context } = await openPage(browser, { width, height, ready: '#attention:not([hidden]) [data-attn="no"]',
        state: stateOf({ tablePeople: [person('alice', 'Alice', { invites: [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }] })] }) });
      await page.locator('#attentionChoices [data-attn="no"]').click();
      await page.waitForSelector('#declineNote');
      await page.locator('#declineNote').focus();
      await page.locator('#declineNote').fill('Une autre fois ?');
      const box = await page.evaluate(() => {
        const field = document.getElementById('declineNote').getBoundingClientRect();
        const send = document.querySelector('#attentionChoices [data-attn="note"]').getBoundingClientRect();
        const seen = r => r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= document.documentElement.clientWidth;
        return { field: [field.top, field.height, field.width], send: [send.top, send.height, send.width], visible: seen(field) && seen(send),
          panel: document.getElementById('attentionPanel').getBoundingClientRect().width };
      });
      assert.ok(box.visible, `${at} : champ et « Envoyer » visibles (${JSON.stringify(box)})`);
      assert.ok(Math.abs(box.field[0] - box.send[0]) <= 1, `${at} : même ligne (${JSON.stringify(box)})`);
      assert.ok(Math.abs(box.field[1] - box.send[1]) <= 1, `${at} : « Envoyer » à la hauteur du champ (${JSON.stringify(box)})`);
      assert.ok(box.send[2] < box.panel / 2, `${at} : « Envoyer » à sa largeur (${JSON.stringify(box)})`);
      await assertNoOverflowX(page, width, '#attentionPanel', at);
      await context.close();
    }

    // ------------------------------------------------------------ lot E (E1 à E7)
    const now = Date.now();
    const playing = (singer, title) => ({ singer, title, artist: 'Groupe', progress: { durationSec: 200, elapsedSec: 60, rate: 1 } });
    // État proche du scénario des captures : quelqu'un sur scène, « Ensuite »,
    // deux personnes sur ce téléphone, la première 3e dans la file.
    const scenario = (extra = {}) => stateOf({ now, stage: playing('Emma · Table 2', 'Tube'),
      next: { singer: 'Léa · Table 4', title: 'Slow', eta: now + 240000 },
      queue: [{ pos: 1, source: 'helper', id: 'lea', ids: ['lea'], name: 'Léa', title: 'Slow', eta: now + 240000 },
        { pos: 3, source: 'helper', id: 'alice', ids: ['alice'], name: 'Alice', title: 'Mon titre', eta: now + 720000, song: { entryId: 'e1', title: 'Mon titre' } }],
      tablePeople: [person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi' }, { entryId: 'e2', songId: 2, title: 'Second', artist: 'Moi' }] }),
        person('bob', 'Bob', { songs: [{ entryId: 'b1', songId: 3, title: 'Rock', artist: 'R' }] })],
      managedIds: ['alice', 'bob'], ...extra });
    const soloist = (extra = {}) => stateOf({ now, stage: playing('Emma · Table 2', 'Tube'), next: { singer: 'Léa · Table 4', title: 'Slow', eta: now + 240000 },
      table: { id: '1', name: 'En solo', individual: true, count: 3 }, tablePeople: [person('alice', 'Alice')], managedIds: ['alice'], ...extra });
    const bottomOf = (page, selector) => page.evaluate(selector => {
      const node = document.querySelector(selector);
      return node ? Math.round(node.getBoundingClientRect().bottom) : null;
    }, selector);
    // Critères absolus d'E8 : visibles sans défiler (bas ≤ 773 px à 390×844,
    // ≤ 569 px à 360×640, barre d'infos comprise).
    for (const [width, height, limit] of [[390, 844, 773], [360, 640, 569]]) {
      const at = `${width}x${height}`;
      if (width === 390) {
        const table = await openPage(browser, { width, height, ready: '#peopleList [data-add-song="alice"]', state: scenario() });
        const plus = await bottomOf(table.page, '#peopleList [data-add-song="alice"]');
        assert.ok(plus <= limit, `${at} : premier « ＋ Chanson » au premier écran (bas ${plus} px)`);
        measures.push(`${at} « ＋ Chanson » ${plus} px`);
        await table.context.close();
        const strict = await openPage(browser, { width, height, ready: '#peopleList [data-duet-song="alice"]', state: scenario({ rules: { duoOnly: true } }) });
        const duo = await bottomOf(strict.page, '#peopleList [data-duet-song="alice"]');
        assert.ok(duo <= limit, `${at} : premier « ＋ Duo » en « Duos uniquement » au premier écran (bas ${duo} px)`);
        measures.push(`${at} « ＋ Duo » ${duo} px`);
        await strict.context.close();
      } else {
        const table = await openPage(browser, { width, height, ready: '#peopleList .person-state', state: scenario() });
        const first = await bottomOf(table.page, '#peopleList .person-state');
        assert.ok(first <= limit, `${at} : prénom et position de la première personne au premier écran (bas ${first} px)`);
        measures.push(`${at} position ${first} px`);
        assert.match(await table.page.locator('#peopleList .person-state').first().textContent(), /dans la file/, `${at} : la position`);
        await table.context.close();
      }
      const solo = await openPage(browser, { width, height, ready: '#quickSongActions [data-quick-song]', state: soloist() });
      const choose = await bottomOf(solo.page, '#quickSongActions [data-quick-song]');
      assert.ok(choose <= limit, `${at} : la soliste voit « Choisir une chanson » (bas ${choose} px)`);
      measures.push(`${at} soliste ${choose} px`);
      await solo.context.close();
    }

    // Carte « Sur scène » compacte (E4) : 150 px au plus avec un chanteur sur une
    // ligne, 176 px avec un nom de deux lignes ; le titre sur une ligne.
    for (const width of [320, 360, 390]) {
      for (const [label, stage, cap] of [['court', playing('Emma · Table 2', 'Tube'), 150],
        ['long', playing('Marie-Christine & Jean-Baptiste · Anniv Julie + Table 12', 'Un titre vraiment très long qui ne tient jamais sur une seule ligne'), 176]]) {
        const at = `carte « Sur scène » ${label}, ${width} px`;
        const { page, context } = await openPage(browser, { width, height: 700, ready: '#stageProgress:not([hidden])',
          state: stateOf({ now, stage, next: { singer: 'Léa · Table 4', title: 'Slow', eta: now + 240000 } }) });
        const box = await page.evaluate(() => {
          const lines = node => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight));
          return { h: Math.round(document.getElementById('stageBox').getBoundingClientRect().height),
            who: lines(document.getElementById('stageWho')), what: lines(document.getElementById('stageWhat')) };
        });
        assert.ok(box.h <= cap, `${at} : ${box.h} px pour ${cap} au plus (${JSON.stringify(box)})`);
        measures.push(`scène ${label} ${width} px : ${box.h} px`);
        assert.ok(box.who <= 2 && box.what === 1, `${at} : chanteur sur deux lignes au plus, titre sur une (${JSON.stringify(box)})`);
        await assertNoOverflowX(page, width, '#stageBox', at);
        await context.close();
      }
    }

    // Pastille de « Ma table » (E7) dans son bouton, à 390 et à 1024 px, avec
    // un contraste de 4,5:1 au moins ; liens de la fiche, « Faire scanner ma
    // table » replié et titres de repli de 44 px ; libellé de recherche 1 × 1 px.
    const contrast = (page, selector) => page.evaluate(selector => {
      const rgb = value => value.match(/[\d.]+/g).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const node = document.querySelector(selector), style = getComputedStyle(node);
      const [a, b] = [lum(rgb(style.color)), lum(rgb(style.backgroundColor))].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    }, selector);
    for (const [width, height] of [[390, 844], [1024, 768]]) {
      const at = `pastille, ${width}x${height}`;
      const { page, context } = await openPage(browser, { width, height, ready: '#attention:not([hidden]) [data-attn="later"]',
        state: stateOf({ tablePeople: [person('alice', 'Alice', { invites: [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }] })] }) });
      await page.locator('#attentionChoices [data-attn="later"]').click();
      await page.waitForSelector('#navTableBadge:not([hidden])');
      const box = await page.evaluate(() => {
        const badge = document.getElementById('navTableBadge').getBoundingClientRect(), tab = document.getElementById('nav-table').getBoundingClientRect();
        return { inside: badge.left >= tab.left && badge.right <= tab.right && badge.top >= tab.top && badge.bottom <= tab.bottom,
          name: document.getElementById('nav-table').getAttribute('aria-label') };
      });
      assert.ok(box.inside, `${at} : dans le bouton « Ma table » (${JSON.stringify(box)})`);
      assert.equal(box.name, 'Ma table, 1 demande en attente', at);
      const ratio = await contrast(page, '#navTableBadge');
      assert.ok(ratio >= 4.5, `${at} : contraste ${ratio.toFixed(2)}:1`);
      measures.push(`${at} contraste ${ratio.toFixed(1)}:1`);
      await context.close();
    }
    {
      const { page, context } = await openPage(browser, { width: 390, height: 844, ready: '#peopleList [data-share-person="alice"]',
        state: stateOf({ table: { id: '1', name: 'Table 1', headcount: 6, activeCount: 1 } }),
        replies: { '/api/table/invite': { url: `${ORIGIN}/t/1/secret`, qr: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' } } });
      const sizes = await page.evaluate(() => {
        const h = node => node ? Math.round(node.getBoundingClientRect().height) : null;
        return { share: h(document.querySelector('#peopleList [data-share-person]')), invite: h(document.getElementById('inviteToggle')),
          summary: h(document.querySelector('#addPersonBox summary')), display: getComputedStyle(document.querySelector('#addPersonBox summary')).display };
      });
      assert.ok(sizes.share >= 44 && sizes.invite >= 44 && sizes.summary >= 44, `liens et titres de repli de 44 px (${JSON.stringify(sizes)})`);
      assert.equal(sizes.display, 'list-item', 'titre de repli en list-item');
      await page.locator('#nav-catalog').click();
      const label = await page.evaluate(() => { const box = document.querySelector('label[for="searchInput"]').getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height)]; });
      assert.deepEqual(label, [1, 1], 'libellé de recherche masqué à l’écran');
      assert.equal(await page.getByRole('searchbox', { name: 'Rechercher un titre ou un artiste' }).count(), 1, 'le libellé nomme le champ');
      await context.close();
    }

    // Suivi d'une personne déplacée (C3), seule info à 320×568 : ses boutons
    // font 44 px au moins, sans débordement (E7).
    const followed = { storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'tok-a', bob: 'tok-b' }) },
      replies: { '/api/table/person/follow': { url: '/t/2/acc2' } } };
    const relocated = extra => stateOf({ relocated: [{ personId: 'bob', name: 'Bob', table: { id: '2', name: 'Table 2' } }], ...extra });
    {
      const { page, context } = await openPage(browser, { width: 320, height: 568, ready: '#infoBar [data-follow-open="bob"]', state: relocated(), ...followed });
      const heights = await page.evaluate(() => [...document.querySelectorAll('#infoBar .info-item button')].map(button => Math.round(button.getBoundingClientRect().height)));
      assert.ok(heights.length && heights.every(h => h >= 44), `boutons du suivi de 44 px au moins (${heights})`);
      await assertNoOverflowX(page, 320, '#infoBar', 'suivi, 320x568');
      await context.close();
    }

    // Petits téléphones (E7) : passage imminent et message du suivi. Une info
    // sous 600 px de haut, puis « +1 autre message » ; la partie collée en haut
    // finit avant la moitié de l'écran ; deux infos au-dessus.
    const imminent = { next: { ours: true, ids: ['alice'], song: { entryId: 'e1' }, title: 'Mon titre' } };
    for (const [width, height, count] of [[320, 568, 1], [360, 640, 2], [375, 667, 2], [740, 360, 1]]) {
      const at = `petit écran ${width}x${height}`;
      const { page, context } = await openPage(browser, { width, height, ready: '#infoBar [data-follow-open="bob"], #infoBar [data-info-more]',
        state: relocated(imminent), ...followed });
      await page.waitForFunction(() => /passe juste après/.test(document.getElementById('infoBar').textContent));
      const box = await barBox(page);
      assert.equal(box.items.length, count, `${at} : ${count} info(s) (${JSON.stringify(box)})`);
      assert.match(box.items[0].p, /passe juste après/, `${at} : le passage d'abord`);
      if (count === 1) {
        assert.equal(box.more, '+1 autre message', at);
        if (height === 568) { assert.ok(box.bottom <= 284, `${at} : barre finie avant la moitié de l'écran (${box.bottom} px)`); measures.push(`${at} barre ${box.bottom} px`); }
        await page.locator('#infoBar [data-info-more]').click();
        assert.equal((await barBox(page)).items.length, 2, `${at} : « +1 » déplie les deux`);
        await page.locator('#infoBar [data-info-less]').click();
        assert.equal((await barBox(page)).items.length, 1, `${at} : « Replier les messages » en rend une`);
      }
      await context.close();
    }
    // Rotation : le × de la seconde info (la carte des duos ouverts) a le
    // focus, l'état n'est plus relu ; en largeur, une info et « +2 », qui
    // reçoit le focus ; revenue en hauteur, deux infos, et « +1 » garde le focus.
    {
      const { page, context, control } = await openPage(browser, { width: 375, height: 667, state: stateOf({
        next: { ours: true, ids: ['alice'], song: { entryId: 'e1' }, title: 'Mon titre' },
        closing: { at: Date.now() + 3600000, full: false, passed: false }, openDuets: opens }) });
      await page.locator('#infoBar .info-item').nth(1).locator('[data-info-dismiss]').focus();
      control.hold = true;
      await page.setViewportSize({ width: 667, height: 375 });
      await page.waitForFunction(() => document.querySelector('#infoBar [data-info-more]')?.textContent === '+2 autres messages');
      assert.equal((await barBox(page)).items.length, 1, 'rotation : une info');
      assert.ok(await page.evaluate(() => document.activeElement?.hasAttribute('data-info-more')), 'rotation : focus sur « +2 »');
      await page.setViewportSize({ width: 375, height: 667 });
      await page.waitForFunction(() => document.querySelector('#infoBar [data-info-more]')?.textContent === '+1 autre message');
      assert.equal((await barBox(page)).items.length, 2, 'retour : deux infos');
      assert.ok(await page.evaluate(() => document.activeElement?.hasAttribute('data-info-more')), 'retour : « +1 » garde le focus');
      await context.close();
    }
    // Clavier qui réduit la fenêtre : le champ de recherche garde son focus et son texte.
    {
      const { page, context } = await openPage(browser, { width: 390, height: 844, state: stateOf({
        next: { ours: true, ids: ['alice'], song: { entryId: 'e1' }, title: 'Mon titre' }, openDuets: [openDuet('o1', 'Léa', 2, 'Slow')] }) });
      assert.equal((await barBox(page)).items.length, 2, 'clavier : deux infos avant');
      await page.locator('#nav-catalog').click();
      await page.locator('#searchInput').fill('abc');
      await page.setViewportSize({ width: 390, height: 500 });
      await page.waitForFunction(() => document.querySelectorAll('#infoBar .info-item').length === 1);
      assert.deepEqual(await page.evaluate(() => [document.activeElement?.id, document.getElementById('searchInput').value]), ['searchInput', 'abc'],
        'clavier : le champ garde son focus et son texte');
      await context.close();
    }
    console.log(`Mesures du lot E : ${measures.join(' ; ')}`);
  } finally {
    await browser.close();
  }
  console.log('Étape du refus de duo : champ et « Envoyer » sur une ligne à 320, 375 et en écran bas. Carte des duos ouverts en navigateur : texte lisible et carte compacte à 320, 360 et 375 px, passage de ce téléphone d’abord, une carte pour tous les appels puis « +N », liste bornée qui défile, chaque « Postuler » atteignable et sa fiche du niveau dans l’écran, fenêtre de l’auteur à cinq candidats, ligne de la file lisible, « ⋯ » de 44 px et ses boutons dans la carte (1024 px compris), « Chercher un duo » par la fiche du niveau avant l’envoi, fiche « personne pour un duo » sans toast par-dessus, critères du premier écran, carte « Sur scène » compacte, pastille de « Ma table », suivi, une info sous 600 px de haut, rotation et clavier, sans défilement horizontal OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
