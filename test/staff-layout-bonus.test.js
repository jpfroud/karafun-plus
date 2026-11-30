'use strict';
// Regression: relecture (passe 4) — l'écran « Repères » de la page du bar
// écrivait la phrase complète du bonus (jusqu'à 170 caractères) sous le nom
// de chaque personne qui en a un, et sous chaque personne d'une table qui en
// a un : dans la colonne étroite du nom, la ligne devenait deux à trois fois
// plus haute (86 px, 222 px avec le bonus de la table) et la même phrase se
// répétait pour toute la table ; la liste, bornée à 560 px, montrait environ
// 2,5 personnes au lieu de 6.
// Attendu : une étiquette courte sur la ligne d'une personne qui a son propre
// bonus (la phrase complète au survol, comme dans le menu du bonus), rien de
// plus pour le bonus de la table, dont la phrase s'écrit une seule fois, sous
// le nom de la table.
// Le DOM simulé de staff-ui-coverage.test.js ne calcule pas la mise en page :
// un vrai navigateur mesure ici, au téléphone (360 et 390 px) et sur PC. La
// page est servie sans serveur (routes interceptées), avec une salle
// factice : aucune démo, aucun KaraFun. Il faut Playwright et son Chromium
// (playwright-browser.js) : sans eux, le test est ignoré.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPlaywright, skipped } = require('./playwright-browser');

const root = path.join(__dirname, '..');
const BASE = 'http://bar.test';
const KEY = '123456'; // clé factice du bar

function world() {
  const person = (id, name, tableId, bonus = 0) => ({ id, name, tableId, active: true, songCount: 1, sung: 0, bonus });
  return {
    now: Date.now(), code: KEY, karafun: { connected: true, ready: true, demo: true },
    kf: { ready: true, connected: true, base: 'demo', code: KEY, queue: [], username: 'FileKaraoke', events: [] },
    settings: { gap: 4, cap: 2, requirePresence: false, pushDelaySec: 10, playDelaySec: 8, auto: true, autoPlay: false,
      tableRotation: false, weightedTables: false },
    tables: [{ id: 'T12', name: 'Table 12', headcount: 4, activeCount: 2, count: 2, bonus: 0 },
      { id: 'T4', name: 'Table 4', headcount: 4, activeCount: 3, count: 3, bonus: 1 }],
    people: [person('zoe', 'Zoé', 'T12'), person('bea', 'Bea', 'T12', 3),
      person('ines', 'Inès', 'T4'), person('maud', 'Maud', 'T4'), person('max', 'Max', 'T4', 3)],
    stage: null, next: null, tracked: [], ips: [], blocked: [], log: [], manualChanges: [], soloInvitations: [],
    presencePending: [], bootId: 'boot-1', restarting: false, closing: null, phoneBase: 'http://192.168.1.20:3000',
    port: 3000, avgSlotMin: 4.5, battle: { phase: 'idle' }, spotify: null, queue: [],
  };
}

const measure = page => page.evaluate(() => {
  const rows = Object.fromEntries([...document.querySelectorAll('#identityBody .identity-row')].map(row => {
    const help = row.querySelector('[data-person-bonus-help]');
    return [row.dataset.identityPerson, { h: Math.round(row.getBoundingClientRect().height),
      help: help ? { text: help.textContent, title: help.title } : null }];
  }));
  const tables = [...document.querySelectorAll('#identityBody .identity-group')].map(group => ({
    name: group.querySelector('h4').firstChild.textContent.trim(),
    help: [...group.querySelectorAll('[data-table-bonus-help]')].map(node => node.textContent) }));
  const repeated = [...document.querySelectorAll('#identityBody *')].filter(node => node.children.length === 0 &&
    /chaque personne de la table|avec le bonus de la table/.test(node.textContent)).length;
  return { rows, tables, repeated, scroll: document.documentElement.scrollWidth, innerWidth };
});

(async () => {
  const chromium = loadPlaywright();
  if (!chromium) { skipped('Bonus dans « Repères » de la page du bar en navigateur'); return; }
  const html = fs.readFileSync(path.join(root, 'public', 'staff.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public', 'app.css'), 'utf8');
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[360, 740], [390, 844], [1366, 900]]) {
      const phone = width < 700;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
      const page = await context.newPage();
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/staff') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
        if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: css });
        if (url.pathname === '/api/staff/state') return route.fulfill({ json: world() });
        return route.fulfill({ status: url.pathname.startsWith('/api/') ? 200 : 404, json: { ok: true } });
      });
      await page.goto(`${BASE}/staff?key=${KEY}#reperes`);
      await page.waitForSelector('#identityBody [data-identity-person="max"]');
      const box = await measure(page);
      const at = `${width} px`;
      const { rows } = box;
      // Bonus de la table seulement : la ligne garde la hauteur d'une ligne sans bonus.
      for (const id of ['ines', 'maud']) {
        assert.ok(rows[id].h <= rows.zoe.h + 2, `${at} : bonus de la table, ligne compacte (${id} ${rows[id].h} px contre ${rows.zoe.h} : ${JSON.stringify(box)})`);
        assert.equal(rows[id].help, null, `${at} : rien sous ${id}, la table le dit une fois`);
      }
      // Bonus personnel : une étiquette courte, au plus une ligne de plus ;
      // la phrase complète au survol.
      for (const id of ['bea', 'max']) {
        assert.ok(rows[id].h <= rows.zoe.h + 20, `${at} : bonus personnel, ligne compacte (${id} ${rows[id].h} px contre ${rows.zoe.h} : ${JSON.stringify(box)})`);
        assert.ok(rows[id].help.text.length <= 24, `${at} : étiquette courte (${JSON.stringify(rows[id].help)})`);
      }
      assert.equal(rows.bea.help.text, 'Bonus +3');
      assert.equal(rows.bea.help.title, '+3 : passe environ deux fois plus souvent ; passages en plus répartis dans le tour, après les premiers passages des nouveaux.');
      assert.equal(rows.max.help.text, 'Bonus +3 · table +1');
      assert.match(rows.max.help.title, /^\+3, avec le bonus de la table \(\+1\) : passe environ deux fois plus souvent \(pas plus de deux passages par tour\)/);
      // La phrase du bonus de la table, une seule fois, sous son nom.
      assert.deepEqual(box.tables, [{ name: 'Table 12', help: [] }, { name: 'Table 4', help: [
        'Bonus de la table +1 : chaque personne de la table passe un peu plus souvent (environ 5 passages pour 4) ; passages en plus répartis dans le tour, après les premiers passages des nouveaux.'] }]);
      assert.equal(box.repeated, 1, `${at} : phrase de la table écrite une fois (${JSON.stringify(box)})`);
      assert.ok(box.scroll <= width, `${at} : pas de défilement horizontal (${box.scroll} px)`);
      await context.close();
      console.log(`ok - bonus dans « Repères » à ${at} : lignes compactes, phrase de la table écrite une fois`);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

// Lot C (plan du 8 novembre, C4 et C6) : fenêtre « Détails » d'une table,
// mesurée dans un vrai navigateur. À 360×640, six personnes : rien ne
// déborde, chaque ligne fait 44 px au moins, « Déplacer vers… » s'atteint ;
// une case cochée, « Déplacer » est entier à l'écran sans défiler, à la même
// place quand la case « Fermer » apparaît ; neuf personnes, Tab jusqu'à la
// dernière ligne : l'élément focalisé reste au-dessus de la barre collée ;
// après un déplacement, la ligne d'état reste à l'écran. À 740×360, la barre
// ne colle pas, et « Déplacer » s'atteint en faisant défiler.
function moveWorld(count) {
  const base = world();
  const names = ['Jean-Baptiste Lefèvre', 'Léa', 'Max', 'Zoé', 'Inès', 'Maud', 'Tom', 'Ana', 'Bob'];
  base.tables = [{ id: '4', name: 'Table 4', headcount: 10, activeCount: count, count, bonus: 0, songCount: 3, sentCount: 1,
    url: 'http://192.168.1.20:3000/t/4/abc', qrUrl: '/qr/4.svg' },
  { id: '5', name: 'Table 5', headcount: 4, activeCount: 1, count: 1, bonus: 0, songCount: 0, sentCount: 0 }];
  base.people = names.slice(0, count).map((name, i) => ({ id: `p${i}`, name, tableId: '4', active: true, songCount: i ? 0 : 3, sentCount: i ? 0 : 1, sung: 0 }));
  base.people.push({ id: 'z', name: 'Zed', tableId: '5', active: true, songCount: 0, sentCount: 0, sung: 0 });
  base.nextTableId = '1';
  base.tableLimit = 60;
  return base;
}

(async () => {
  const chromium = loadPlaywright();
  if (!chromium) { skipped('Fenêtre « Détails » et « Déplacer vers… » en navigateur'); return; }
  const html = fs.readFileSync(path.join(root, 'public', 'staff.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public', 'app.css'), 'utf8');
  const browser = await chromium.launch();
  const open = async (width, height, count, reply = { ok: true }) => {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.on('dialog', dialog => dialog.accept());
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/staff') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
      if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: css });
      if (url.pathname === '/api/staff/state') return route.fulfill({ json: moveWorld(count) });
      if (url.pathname === '/api/staff/people/move') return route.fulfill({ json: reply });
      return route.fulfill({ status: url.pathname.startsWith('/api/') ? 200 : 404, json: { ok: true } });
    });
    await page.goto(`${BASE}/staff?key=${KEY}#accueil`);
    await page.click('[data-table-more="4"]');
    await page.waitForSelector('#tableSheet[open] [data-move-pick="p0"]');
    return { context, page };
  };
  const inView = (page, selector) => page.evaluate(sel => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
      inside: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth };
  }, selector);
  try {
    // 360×640, six personnes.
    let { context, page } = await open(360, 640, 6);
    const layout = await page.evaluate(() => {
      const dialog = document.getElementById('tableSheet');
      return { rows: [...dialog.querySelectorAll('.pick-row')].map(row => Math.round(row.getBoundingClientRect().height)),
        overflow: dialog.scrollWidth > dialog.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth,
        focus: document.activeElement?.id };
    });
    assert.equal(layout.overflow, false, '360×640 : rien ne déborde');
    assert.ok(layout.rows.length === 6 && layout.rows.every(h => h >= 44), `lignes de 44 px au moins : ${layout.rows}`);
    assert.equal(layout.focus, 'tableSheetTitle', 'focus au titre : pas de clavier');
    await page.locator('#tableMoveTarget').scrollIntoViewIfNeeded();
    assert.ok((await inView(page, '#tableMoveTarget')).inside, '« Déplacer vers… » s’atteint');
    await page.locator('[data-move-pick="p0"]').scrollIntoViewIfNeeded();
    await page.check('[data-move-pick="p0"]');
    await page.selectOption('#tableMoveTarget', '5');
    const before = await inView(page, '#tableMoveGo');
    assert.ok(before.inside, `une case cochée : « Déplacer » entier à l’écran (${JSON.stringify(before)})`);
    for (let i = 1; i < 6; i++) await page.check(`[data-move-pick="p${i}"]`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('tableMoveCloseRow')).visibility), 'visible');
    const after = await inView(page, '#tableMoveGo');
    assert.equal(after.top, before.top, '« Déplacer » ne bouge pas quand « Fermer » apparaît');
    await context.close();
    // Neuf personnes : filtre focalisé, puis Tab jusqu'à la dernière ligne.
    ({ context, page } = await open(360, 640, 9));
    await page.check('[data-move-pick="p0"]');
    await page.focus('#tableSheetFilter');
    for (let i = 0; i < 9; i++) await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const a = document.activeElement.getBoundingClientRect(), bar = document.getElementById('tableMoveBar').getBoundingClientRect();
      return { id: document.activeElement.dataset.movePick || document.activeElement.id, bottom: Math.round(a.bottom), barTop: Math.round(bar.top) };
    });
    assert.ok(focused.bottom <= focused.barTop + 1, `élément focalisé au-dessus de la barre collée (${JSON.stringify(focused)})`);
    await context.close();
    // Après un déplacement réussi, la ligne d'état reste à l'écran.
    ({ context, page } = await open(360, 640, 6, { ok: true, message: 'Jean-Baptiste Lefèvre est maintenant à Table 5.', target: { id: '5', created: false }, source: { id: '4', closed: false } }));
    await page.check('[data-move-pick="p0"]');
    await page.selectOption('#tableMoveTarget', '5');
    await page.click('#tableMoveGo');
    await page.waitForFunction(() => /maintenant à Table 5/.test(document.getElementById('tableMoveStatus').textContent));
    assert.ok((await inView(page, '#tableMoveStatus')).inside, 'ligne d’état à l’écran après le déplacement');
    await context.close();
    // 740×360 : la barre ne colle pas, « Déplacer » s'atteint en faisant défiler.
    ({ context, page } = await open(740, 360, 6));
    await page.check('[data-move-pick="p0"]');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('tableMoveBar')).position), 'static');
    await page.locator('#tableMoveGo').scrollIntoViewIfNeeded();
    assert.ok((await inView(page, '#tableMoveGo')).inside, '740×360 : « Déplacer » atteint en faisant défiler');
    await context.close();
    console.log('ok - « Détails » à 360×640 et 740×360 : lignes de 44 px, « Déplacer » à l’écran et immobile, focus au-dessus de la barre collée, ligne d’état visible');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

// Lot D (plan du 8 novembre, D6) : critères absolus en vrai navigateur, sans
// bandeau. À 390×844 : bas de #battleStatus, de #closingTime (Plus), du bouton
// du QR individuel et de la première rangée de tables (Accueil) à 773 px au
// plus ; à 360×640 (écran utile jusqu'à 569 px) : le QR individuel, « Nouvelle
// table » et #battleStatus à 569 px au plus. À 390 et 360 px, chaque titre de
// repli visible fait 44 px au moins, en display: list-item. Dans la File, à
// 390 px : l'aide de glisser cachée sans poignée armée, #solverText caché sauf
// « Optimisation indisponible ».
(async () => {
  const chromium = loadPlaywright();
  if (!chromium) { skipped('Disposition du lot D de la page du bar en navigateur'); return; }
  const html = fs.readFileSync(path.join(root, 'public', 'staff.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public', 'app.css'), 'utf8');
  const browser = await chromium.launch();
  const state = () => {
    const base = world();
    base.tables = [1, 2, 3, 4].map(n => ({ id: String(n), name: `Table ${n}`, headcount: 4, activeCount: 2, count: 2, bonus: 0, songCount: n - 1, sentCount: n === 4 ? 1 : 0,
      url: `http://192.168.1.20:3000/t/${n}/abc`, qrUrl: `/qr/${n}.svg` }));
    base.tables.push({ id: 'Comptoir', name: 'En solo', individual: true, headcount: 40, activeCount: 1, count: 1, songCount: 0, sentCount: 0 });
    base.nextTableId = '5';
    base.solver = { configured: true, available: false, fallbackLastError: '' };
    return base;
  };
  const measure = (page, id) => page.evaluate(sel => Math.round(document.querySelector(sel).getBoundingClientRect().bottom), id);
  const line = (label, value, limit) => { console.log(`Mesure : ${label} : ${value} px pour ${limit} au plus (marge ${limit - value} px)`); assert.ok(value <= limit, `${label} : ${value} px pour ${limit} au plus`); };
  try {
    for (const [width, height, limit] of [[390, 844, 773], [360, 640, 569]]) {
      const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
      const page = await context.newPage();
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/staff') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
        if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: css });
        if (url.pathname === '/api/staff/state') return route.fulfill({ json: state() });
        return route.fulfill({ status: url.pathname.startsWith('/api/') ? 200 : 404, json: { ok: true } });
      });
      await page.goto(`${BASE}/staff?key=${KEY}#accueil`);
      await page.waitForSelector('#tBody [data-table-more="4"]');
      const at = `${width}×${height}`;
      line(`${at}, Accueil, QR individuel`, await measure(page, '#issueSoloInvitation'), limit);
      if (width === 360) line(`${at}, Accueil, « Nouvelle table »`, await measure(page, '#createTable'), limit);
      else line(`${at}, Accueil, première rangée de tables`, await page.evaluate(() => Math.round(Math.max(...[...document.querySelectorAll('#tBody .table-card')].slice(0, 2).map(card => card.getBoundingClientRect().bottom)))), limit);
      const folds = async tab => page.evaluate(() => [...document.querySelectorAll('summary')].filter(s => s.offsetParent)
        .map(s => ({ text: s.textContent.trim().slice(0, 30), h: Math.round(s.getBoundingClientRect().height), display: getComputedStyle(s).display })));
      for (const tab of ['accueil', 'plus', 'scene', 'file']) {
        await page.locator(`[data-tab-btn="${tab}"]`).tap();
        for (const fold of await folds(tab)) {
          assert.ok(fold.h >= 44 && fold.display === 'list-item', `${at}, ${tab} : repli « ${fold.text} » de ${fold.h} px en ${fold.display}`);
        }
        if (tab === 'plus') line(`${at}, Plus, bas de #battleStatus`, await measure(page, '#battleStatus'), limit);
        if (tab === 'plus' && width === 390) line(`${at}, Plus, champ « Heure » de la fermeture`, await measure(page, '#closingTime'), limit);
        if (tab === 'file' && width === 390) {
          const hints = await page.evaluate(() => ({ drag: getComputedStyle(document.getElementById('queueHint')).display,
            solver: getComputedStyle(document.getElementById('solverText')).display }));
          assert.ok(hints.drag === 'none' && hints.solver !== 'none', `${at} : aide de glisser cachée, phrase du solveur indisponible montrée (${JSON.stringify(hints)})`);
        }
      }
      await context.close();
    }
    console.log('ok - disposition du lot D : premiers écrans à 390×844 et 360×640, replis de 44 px, aides de la File');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
