'use strict';
// Regression: D15-A (vérification de la relecture finale) — sur la file du bar,
// un duo dont un ou deux solistes sont sans nouvelles :
//  - les deux partenaires inactifs : à 390 px (et à 1366 px), le nom du duo et
//    les deux prénoms (« Marie… : », « Léa : ») tombaient à 0 px et la seconde
//    durée « inactif 52 min » était coupée de 8 à 13 px ;
//  - un seul partenaire inactif : à 390 px, « Léa : » devenait « L. ».
// Le DOM simulé de staff-ui-coverage.test.js ne calcule pas la mise en page, et
// staff-layout.regression-2.test.js ne rejoue que la cascade : seul un vrai
// navigateur mesure ces largeurs. La page du bar reçoit ici un état réel de la
// démo, avancé de 65 minutes et regroupé en duos.
//
// Lancé par run-offline.js sur la démo. Il faut Playwright et son Chromium
// (installation locale ou globale de npm) : sans eux, le test est ignoré, avec
// une annotation dans la CI (playwright-browser.js).
const assert = require('node:assert/strict');
const { staffRoute } = require('./staff-auth');
const { loadPlaywright, skipped } = require('./playwright-browser');
const BASE = process.env.BASE || 'http://127.0.0.1:3114';
const MIN = 60000;


async function request(route, body, cookie = '') {
  const response = await fetch(BASE + await staffRoute(BASE, route), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${route}: ${value.error || response.status}`);
  return { value, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
}

// Neuf solistes du comptoir, chacun avec un titre.
// Les trois derniers restent actifs, seuls, sans repère « inactif ».
const NAMES = ['Marie-Charlotte Vanden', 'Léa', 'Bob', 'Maximilien-Alexandre B.', 'Noé', 'Zoé', 'Anne-Sophie Delacroix', 'Jean-Baptiste Lemercier', 'Ana'];
// Duos : deux partenaires inactifs (prénom long puis court, puis l'inverse avec
// « inactif depuis 21:04 », le repère le plus long), et un seul partenaire
// inactif, le second.
const DUOS = [['Léa', 'Marie-Charlotte Vanden'], ['Maximilien-Alexandre B.', 'Bob'], ['Noé', 'Zoé']];

// Réponse de /api/staff/state : 65 min plus tard, Léa et Zoé à 52 min, Bob
// jamais revenu depuis l'ouverture de son QR, Noé actif, et trois duos. Le
// titre de Noé et Zoé dépasse la durée maximale (5:00) : repère « trop long ».
// Restent trois lignes de soliste inactif (Marie-Charlotte, Bob, Zoé) : le
// titre de Bob est trop long lui aussi, celui de Zoé non.
function reshape(state) {
  state.now += 65 * MIN;
  const by = name => state.people.find(p => p.name === name && p.tableId === 'Comptoir');
  for (const name of NAMES) Object.assign(by(name), { joinedAt: state.now - 80 * MIN, lastActiveAt: state.now - 65 * MIN });
  by('Léa').lastActiveAt = by('Zoé').lastActiveAt = state.now - 52 * MIN;
  Object.assign(by('Bob'), { joinedAt: state.now - 50 * MIN, lastActiveAt: state.now - 50 * MIN });
  by('Noé').lastActiveAt = state.now;
  // Regression: D3-1 bis (vérification de la troisième relecture) — deux
  // solistes actifs au nom long, l'un avec un repère privé (✎) et une table.
  by('Anne-Sophie Delacroix').lastActiveAt = state.now;
  Object.assign(by('Jean-Baptiste Lemercier'), { lastActiveAt: state.now, privateNote: 'habitué' });
  state.queue.find(q => q.ids?.length === 1 && q.ids[0] === by('Jean-Baptiste Lemercier').id).table = 'Terrasse';
  // Regression: U4 (quatrième relecture) — prénom court et table courte.
  by('Ana').lastActiveAt = state.now;
  state.queue.find(q => q.ids?.length === 1 && q.ids[0] === by('Ana').id).table = 'Terrasse';
  // Demande du 1er décembre 2026 : solos et duos d'Ana, 35 min et 1 h 20 avant
  // le début de la minute de l'horloge du serveur.
  const minuteStart = state.now - state.now % MIN;
  by('Ana').stages = { solo: 2, duo: 1, soloAt: minuteStart - 35 * MIN, duoAt: minuteStart - 80 * MIN };
  // Seconde relecture du 2 décembre 2026 : une ligne du milieu de la file a
  // son détail aussi, son menu s'ouvre vers le bas (menuClear).
  by('Anne-Sophie Delacroix').stages = { solo: 1, duo: 0, soloAt: minuteStart - 20 * MIN };
  for (const [first, second] of DUOS) {
    const [a, b] = [by(first), by(second)];
    const line = state.queue.find(q => q.ids?.length === 1 && q.ids[0] === a.id);
    line.ids = [a.id, b.id];
    line.singers = [a, b].map(p => ({ id: p.id, name: p.name, table: 'En solo', individual: true }));
    line.name = line.singer = `${a.name} & ${b.name}`;
    if (first === 'Noé') line.tooLongSec = 372;
    // Un seul repère, court : le titre qui tient à côté y reste.
    if (first === 'Léa') Object.assign(line, { repeat: { earlier: [1] } }, { song: { ...line.song, title: 'Hey' } });
  }
  // Regression: D3-2 (troisième relecture) — titre de Bob trop long ET déjà
  // chanté : avec « trop long » et « ⚠ Chanté 21:04 » au début de la cellule,
  // le titre ne gardait que 18 à 24 px.
  const bob = state.queue.find(q => q.ids?.length === 1 && q.ids[0] === by('Bob').id);
  Object.assign(bob, { tooLongSec: 400, repeat: { playedAt: state.now - 40 * MIN } });
  bob.song = { ...bob.song, title: 'Bohemian Rhapsody (version longue remasterisée)' };
  state.tooLong = { limitSec: 300, count: 2 };
  // Limite active : « Retirer les 2 titres trop longs » s'affiche dans « Plus ».
  state.settings = { ...state.settings, maxSongSec: 300 };
  return state;
}

// Boîtes de la cellule « chanteur » de chaque ligne qui porte un repère.
const measure = page => page.evaluate(() => {
  const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, scroll: el.scrollWidth, client: el.clientWidth, text: el.textContent }; };
  return {
    overflow: document.documentElement.scrollWidth - innerWidth,
    rows: [...document.querySelectorAll('#qBody .queue-item')].filter(row => row.querySelector('.idle-tag')).map(row => ({
      cell: box(row.querySelector('.person-cell')),
      name: box(row.querySelector('.person')),
      song: box(row.querySelector('.song-cell')),
      title: box(row.querySelector('.song-title')),
      main: box(row.querySelector('.song-main')),
      artist: row.querySelector('.song-artist') ? box(row.querySelector('.song-artist')) : null,
      repeat: row.querySelector('.song-cell .badge.repeat') ? box(row.querySelector('.song-cell .badge.repeat')) : null,
      tags: box(row.querySelector('.queue-tags')),
      tooLong: row.querySelector('.too-long-tag') ? box(row.querySelector('.too-long-tag')) : null,
      who: [...row.querySelectorAll('.idle-tag .idle-who')].map(box),
      for: [...row.querySelectorAll('.idle-tag .idle-for')].map(box),
    })),
    badges: [...document.querySelectorAll('#qBody .queue-item')].map(row => ({
      tags: box(row.querySelector('.queue-tags')), list: [...row.querySelectorAll('.queue-tags .badge')].map(box),
    })),
    active: [...document.querySelectorAll('#qBody .queue-item')].filter(row => !row.querySelector('.idle-tag')).map(row => ({
      cell: box(row.querySelector('.person-cell')),
      name: box(row.querySelector('.person')),
      table: box(row.querySelector('.table-tag')),
    })),
  };
});

const inside = (part, cell) => part.width > 0 && part.left >= cell.left - 0.5 && part.right <= cell.right + 0.5
  && part.top >= cell.top - 0.5 && part.bottom <= cell.bottom + 0.5;

// Seconde relecture du 2 décembre 2026 : sous 900 px, le menu ⋯ ouvert d'une
// ligne du milieu de la file couvrait la fin de son détail (100 px à droite,
// à 360 et 390 px comme de 651 à 768 px). Il s'ouvre sous la ligne, détail
// compris ; les deux dernières lignes, au-dessus (`.up`).
async function menuClear(page, name, at) {
  const row = page.locator('#qBody .queue-item').filter({ has: page.locator('.person', { hasText: name }) });
  const label = `${at}, ${name}`;
  assert.equal(await row.locator('.row-actions.up').count(), 0, `${label} : ligne du milieu, menu ouvert vers le bas`);
  await row.locator('.row-menu-toggle').tap();
  const info = row.locator('.row-info');
  await info.scrollIntoViewIfNeeded();
  const menu = row.locator('.queue-actions');
  assert.ok(await menu.isVisible(), `${label} : menu de la ligne ouvert`);
  const [box, menuBox] = [await info.boundingBox(), await menu.boundingBox()];
  assert.ok(menuBox.y >= box.y + box.height - 0.5 || menuBox.y + menuBox.height <= box.y + 0.5,
    `${label} : le menu ne couvre pas le détail (menu ${JSON.stringify(menuBox)}, détail ${JSON.stringify(box)})`);
  await row.locator('.row-menu-toggle').tap();
  assert.equal(await row.locator('.row-info').count(), 0, `${label} : refermé avec le menu`);
}

(async () => {
  const chromium = loadPlaywright();
  if (!chromium) { skipped('Repères « inactif » de la file en navigateur'); return; }
  await request('/api/staff/settings', { auto: false });
  const tables = (await request('/api/staff/state')).value.tables;
  const access = new URL(tables.find(t => t.id === 'Comptoir').url).pathname.split('/').pop();
  const songs = [];
  for (const q of ['Queen', 'the', 'me']) for (const song of (await request(`/api/search?q=${q}`)).value) if (!songs.some(s => s.songId === song.songId)) songs.push(song);
  assert.ok(songs.length >= NAMES.length, `catalogue de démo : ${songs.length} titres`);
  // Relancé sur une démo déjà utilisée : les solistes déjà inscrits avec un titre servent tels quels.
  const before = (await request('/api/staff/state')).value;
  for (const [i, name] of NAMES.entries()) {
    const known = before.people.find(p => p.name === name && p.tableId === 'Comptoir');
    if (known && before.queue.some(q => q.ids?.length === 1 && q.ids[0] === known.id)) continue;
    const invitation = new URL((await request('/api/staff/solo-invite', { tableId: 'Comptoir' })).value.url).searchParams.get('invitation');
    const opened = await request('/api/table/solo/open', { table: 'Comptoir', access, invitation });
    const own = { table: 'Comptoir', access, personId: opened.value.id, token: opened.value.token };
    await request('/api/table/person/rename', { ...own, name }, opened.cookie);
    await request('/api/table/song', { ...own, song: songs[i] }, opened.cookie);
  }
  const staff = BASE + await staffRoute(BASE, '/staff');
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[390, 844], [360, 740], [1280, 800], [1366, 900]]) {
      const phone = width < 700;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
      const page = await context.newPage();
      await page.route('**/api/staff/state**', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: reshape(await response.json()) });
      });
      await page.goto(staff + '#file');
      if (phone) await page.locator('[data-tab-btn="file"]').tap();
      await page.waitForFunction(() => document.querySelectorAll('#qBody .idle-tag .idle-who').length === 5);
      const { overflow, rows, badges, active } = await measure(page);
      const at = `${width} px`;
      assert.equal(overflow, 0, `${at} : pas de défilement horizontal`);
      const duos = rows.filter(row => row.who.length);
      assert.deepEqual(duos.map(row => row.who.length), [2, 2, 1], `${at} : trois duos avec repère`);
      for (const row of rows) {
        const label = `${at}, ${row.name.text}`;
        // La durée est toujours entière et visible dans la cellule.
        for (const part of row.for) {
          assert.ok(part.scroll <= part.client + 1, `${label} : « ${part.text} » coupé (${JSON.stringify(part)})`);
          assert.ok(inside(part, row.cell), `${label} : « ${part.text} » hors de la cellule (${JSON.stringify({ part, cell: row.cell })})`);
        }
      }
      // Regression: U1 (seconde relecture) — sur PC, « plus long que 5:00 »,
      // dernier badge de .queue-tags, était coupé à « p » ; le repère court était
      // caché au-delà de 650 px. Un seul repère, entier, au début du titre.
      const long = rows.filter(row => row.tooLong);
      assert.deepEqual(long.map(row => row.who.length).sort(), [0, 1], `${at} : deux titres trop longs, d'un duo et de Bob`);
      for (const row of long) {
        assert.ok(row.tooLong.width > 0 && row.tooLong.scroll <= row.tooLong.client + 1, `${at} : « trop long » visible et entier (${JSON.stringify(row.tooLong)})`);
        assert.ok(inside(row.tooLong, row.song), `${at} : « trop long » dans la cellule du titre`);
        assert.ok(row.tooLong.left - row.song.left < 2, `${at} : « trop long » au début du titre`);
      }
      // Regression: D3-2 (troisième relecture) — « trop long » et « ⚠ Chanté »
      // au début du titre : quand ils ne laissent pas la place au titre, ils
      // restent sur leur ligne et le titre passe dessous, sur toute la largeur.
      const marked = rows.filter(row => row.repeat);
      assert.deepEqual(marked.map(row => !!row.tooLong), [false, true], `${at} : « ⚠ Doublon » sur le premier duo, deux repères sur la ligne de Bob`);
      for (const row of marked) {
        const label = `${at}, titre de ${row.name.text}`;
        const marks = [row.tooLong, row.repeat].filter(Boolean);
        for (const mark of marks) assert.ok(inside(mark, row.song) && mark.scroll <= mark.client + 1, `${label} : « ${mark.text} » entier dans la cellule`);
        const last = marks.at(-1);
        const visible = Math.min(row.title.right, row.song.right) - row.title.left;
        if (row.title.right > row.song.right + 0.5) {
          assert.ok(row.title.top >= last.bottom - 1 && row.title.left - row.song.left < 2,
            `${label} : coupé à côté des repères (${Math.round(visible)} px visibles sur ${Math.round(row.song.width)})`);
        }
        assert.ok(visible >= Math.min(row.title.width, row.song.width - 1), `${label} : ${Math.round(visible)} px visibles`);
        // Au téléphone, l'interprète suit le titre sur sa ligne, jamais seul sur
        // une ligne de plus. Sur PC (demande du 18 décembre 2026), il a sa ligne
        // sous le titre (deux lignes au plus, .song-main), au bord de la case.
        if (row.artist && phone) assert.ok(row.artist.top < row.title.bottom && row.artist.bottom > row.title.top, `${label} : interprète passé sous le titre (${JSON.stringify({ artist: row.artist, title: row.title })})`);
        if (row.artist && !phone) {
          assert.ok(row.artist.top >= row.main.bottom - 1 && row.artist.left - row.song.left < 2 && inside(row.artist, row.song),
            `${label} : interprète sous le titre (${JSON.stringify({ artist: row.artist, main: row.main, song: row.song })})`);
          assert.ok(row.main.bottom - row.main.top <= 2 * 19 + 1, `${label} : titre sur deux lignes au plus (${JSON.stringify(row.main)})`);
        }
        // Un titre qui tient à côté du dernier repère y reste (l'interprète ne le fait pas passer dessous).
        if (last.right + 5 + row.title.width <= row.song.right - 1) assert.ok(row.title.top < last.bottom, `${label} : passé sous « ${last.text} » alors qu'il tenait à côté`);
      }
      // Regression: U1 (vérification de la seconde relecture) — sur une ligne de
      // soliste inactif, .queue-tags (et la durée) prenaient la place du nom :
      // « Bob » réduit à « B » à 360 et 1366 px, avec ou sans « trop long ».
      const solos = rows.filter(row => !row.who.length);
      assert.deepEqual(solos.map(row => row.name.text).sort(), ['Bob', 'Marie-Charlotte Vanden', 'Zoé'], `${at} : trois solistes inactifs`);
      for (const row of solos) {
        const label = `${at}, soliste ${row.name.text}${row.tooLong ? ' (trop long)' : ''}`;
        assert.ok(inside(row.name, row.cell), `${label} : nom hors de la cellule`);
        if (row.name.text.length <= 8) assert.ok(row.name.scroll <= row.name.client + 1, `${label} : nom coupé à ${Math.round(row.name.width)} px (${JSON.stringify(row.name)})`);
        else assert.ok(row.name.width >= 40, `${label} : nom réduit à ${Math.round(row.name.width)} px`);
        // Regression: D3-1 (troisième relecture) — la durée passée à la ligne,
        // le nom restait borné à 45 % : « Marie… » à 360 px. Coupé, il prend
        // toute la largeur de la cellule, comme le nom d'un duo.
        if (row.name.scroll > row.name.client + 1) assert.ok(row.name.width >= row.cell.width - 1, `${label} : nom coupé à ${Math.round(row.name.width)} px sur ${Math.round(row.cell.width)}`);
      }
      // Regression: D3-1 bis (vérification de la troisième relecture) — au
      // téléphone, les badges sont cachés : le nom d'un soliste actif restait
      // borné à 45 % (60 % avec ✎), « Anne-… » suivi de 68 px vides à 360 px,
      // alors que le même nom s'allongeait une fois le soliste inactif.
      // Il prend toute la place que la table lui laisse ; la table garde sa
      // part (entière jusqu'à 27 % de la colonne, le nom passe d'abord).
      if (phone) {
        const longNames = active.filter(row => row.name.text.length > 20);
        assert.equal(longNames.length, 2, `${at} : deux solistes actifs au nom long`);
        for (const row of longNames) {
          const label = `${at}, soliste actif ${row.name.text.trim()}`;
          assert.ok(inside(row.name, row.cell), `${label} : nom hors de la cellule`);
          if (row.table.width > 0) {
            assert.ok(inside(row.table, row.cell) && row.table.width >= Math.min(row.table.scroll, 0.27 * row.cell.width) - 1, `${label} : table « ${row.table.text} » réduite (${JSON.stringify(row.table)})`);
          }
          const room = row.cell.width - (row.table.width > 0 ? row.table.width + 5 : 0);
          if (row.name.scroll > row.name.client + 1) assert.ok(row.name.width >= room - 1, `${label} : nom coupé à ${Math.round(row.name.width)} px sur ${Math.round(room)}`);
          // Regression: U4 (quatrième relecture) — un nom coupé garde la
          // priorité : sa table n'a alors que sa part, jamais davantage.
          if (row.table.width > 0 && row.name.scroll > row.name.client + 1) {
            assert.ok(row.table.width <= Math.min(row.table.scroll, 0.27 * row.cell.width) + 1, `${label} : la table « ${row.table.text} » (${Math.round(row.table.width)} px) passe devant le nom coupé`);
          }
        }
        // Regression: U4 (quatrième relecture) — la table, bornée à 27 % de la
        // colonne, était coupée (« Terra… ») avec 60 à 84 px vides dans la
        // cellule : elle prend la place que le prénom lui laisse.
        const ana = active.find(row => row.name.text.trim() === 'Ana');
        assert.ok(ana && ana.table.text === 'Terrasse', `${at} : ligne « Ana · Terrasse » dans la file`);
        assert.ok(ana.name.scroll + 5 + ana.table.scroll <= ana.cell.width, `${at} : la cellule d'Ana a la place (${JSON.stringify(ana)})`);
        assert.ok(inside(ana.table, ana.cell) && ana.table.scroll <= ana.table.client + 1, `${at} : table « Terrasse » coupée à ${Math.round(ana.table.width)} px dans une cellule qui a la place (${JSON.stringify(ana)})`);
        assert.ok(ana.name.scroll <= ana.name.client + 1, `${at} : prénom d'Ana entier`);
      }
      // Sur PC, les badges d'une ligne avec repère ont leur propre ligne, entiers.
      if (!phone) for (const row of rows) assert.ok(row.tags.width >= row.cell.width - 1, `${at}, ${row.name.text} : badges réduits à ${Math.round(row.tags.width)} px`);
      // Demande du 18 décembre 2026 : sur PC, « Premier passage » était réduit à
      // « Pr » au bout de la ligne du nom. Les badges de chaque ligne sont
      // entiers, dans leur case sous le nom, qu'ils remplissent ligne après ligne.
      if (!phone) {
        assert.ok(badges.some(row => row.list.some(badge => badge.text === 'Premier passage')), `${at} : premiers passages dans la file`);
        for (const row of badges) for (const badge of row.list) {
          assert.ok(badge.scroll <= badge.client + 1 && inside(badge, row.tags), `${at} : badge « ${badge.text} » coupé (${JSON.stringify({ badge, tags: row.tags })})`);
        }
      }
      for (const row of duos) {
        const label = `${at}, duo ${row.name.text}`;
        assert.ok(row.name.width >= 40, `${label} : nom du duo réduit à ${Math.round(row.name.width)} px`);
        // Regression: U2 (seconde relecture) — dans la cellule qui passe à la
        // ligne, le nom seul sur sa ligne restait borné à 45 % et coupé.
        if (row.name.scroll > row.name.client + 1) assert.ok(row.name.width >= row.cell.width - 1, `${label} : nom coupé à ${Math.round(row.name.width)} px sur ${Math.round(row.cell.width)}`);
        // Regression: D3-4 (troisième relecture) — la table vide du duo (span
        // .table-tag sans texte) passait à la ligne avant le premier repère et
        // le décalait de l'écart (5 px) : chaque ligne de repère part du bord.
        for (const who of row.who) if (who.top >= row.name.bottom - 1 && !row.who.some(other => other !== who && Math.abs(other.top - who.top) < 1 && other.left < who.left)) {
          assert.ok(who.left - row.cell.left < 1, `${label} : « ${who.text} » décalé de ${(who.left - row.cell.left).toFixed(1)} px`);
        }
        for (const who of row.who) {
          assert.ok(inside(who, row.cell), `${label} : « ${who.text} » hors de la cellule`);
          // Un prénom court reste entier ; un prénom plus long que la colonne garde sa première partie.
          if (who.text.length <= 8) assert.ok(who.scroll <= who.client + 1, `${label} : « ${who.text} » abrégé (${JSON.stringify(who)})`);
          else assert.ok(who.width >= 40, `${label} : « ${who.text} » réduit à ${Math.round(who.width)} px`);
        }
      }
      // Regression: vérification de la troisième relecture (suite fusionnée) —
      // « Bob : inactif depuis 21:04 » affiche l'heure réelle : selon ses
      // chiffres, la durée s'élargissait et « Bob : » devenait « Bo… » à
      // 1280 px, car la ligne du duo ne passait à la ligne que sous 380 px.
      // Durée élargie quelle que soit l'heure : un prénom court reste entier.
      const widened = await page.evaluate(() => {
        for (const el of document.querySelectorAll('#qBody .idle-tag.duo .idle-for')) el.textContent = 'inactif depuis 22:22 · 00:00';
        return [...document.querySelectorAll('#qBody .idle-tag.duo .idle-who')].filter(el => el.textContent.trim().length <= 8)
          .map(el => ({ text: el.textContent, scroll: el.scrollWidth, client: el.clientWidth }));
      });
      assert.ok(widened.length >= 2, `${at} : prénoms courts de duo mesurés`);
      for (const who of widened) assert.ok(who.scroll <= who.client + 1, `${at} : « ${who.text} » abrégé quand la durée s'allonge (${JSON.stringify(who)})`);
      // Demande du 1er décembre 2026 : au téléphone, sans survol, le ⋯ d'une
      // ligne ouvre ses solos et duos (heure et durée du dernier) sous elle, sur
      // toute sa largeur, entiers à l'écran ; sur PC, le badge et son infobulle.
      // Relecture du 2 décembre 2026 : dans le menu, le détail tenait dans
      // 48 px (seize lignes) et le menu passait sous les onglets. Un relevé de
      // la page peut tomber à la minute suivante.
      const ana = page.locator('#qBody .queue-item').filter({ has: page.locator('.person', { hasText: /^Ana$/ }) });
      const detail = /^Ana : 2 solos \(dernier à \d\d:\d\d, il y a 3[56] min\) · 1 duo \(dernier à \d\d:\d\d, il y a 1 h 2[01]\)$/;
      if (phone) {
        await ana.locator('.row-menu-toggle').tap();
        const info = ana.locator('.row-info');
        await info.scrollIntoViewIfNeeded();
        assert.match(await info.textContent(), detail, `${at} : détail des solos et duos sous la ligne`);
        const box = await info.boundingBox();
        const lines = await info.evaluate(el => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
        assert.ok(box && box.width >= width * 0.8 && box.x >= 0 && box.x + box.width <= width + 0.5 &&
          box.y >= 0 && box.y + box.height <= height + 0.5 && lines <= 3,
        `${at} : détail sur toute la largeur, en ${lines} lignes, entier à l'écran (${JSON.stringify(box)})`);
        await ana.locator('.row-menu-toggle').tap();
        assert.equal(await ana.locator('.row-info').count(), 0, `${at} : refermé avec le menu`);
        await menuClear(page, 'Anne-Sophie Delacroix', at);
      } else {
        assert.equal(await ana.locator('.row-info').count(), 0, `${at} : sur PC, le détail n'est pas dans la ligne`);
        assert.match(await ana.locator('.stage-count').getAttribute('title'), detail, `${at} : infobulle du badge`);
      }
      // Regression: U1 (quatrième relecture) — Repères au téléphone : la règle
      // .identity-panel .identity-row (deux classes) gardait ses trois colonnes
      // et celle du téléphone (une classe) ne s'appliquait jamais. Prénom et
      // dernière activité tenaient dans 88 à 98 px, 170 px vides à côté
      // (« Pas revenu depuis l'ouverture du QR (21:06) » sur trois lignes,
      // « Anne-So… »). Ils prennent la largeur de la ligne ; le repère et les
      // boutons passent dessous, entiers et dans la ligne.
      if (phone) await page.locator('[data-tab-btn="reperes"]').tap();
      const identities = await page.evaluate(() => [...document.querySelectorAll('#identityBody .identity-row')].filter(row => row.querySelector('.activity')).map(row => {
        const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, scroll: el.scrollWidth, client: el.clientWidth, text: el.textContent }; };
        const activity = row.querySelector('.activity');
        const range = document.createRange();
        range.selectNodeContents(activity);
        return { row: box(row), who: box(row.querySelector('.identity-who')), name: box(row.querySelector('.identity-who > strong')), activity: box(activity),
          lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size, note: box(row.querySelector('[data-identity-note]')),
          actions: box(row.querySelector('.identity-actions')), controls: [...row.querySelectorAll('.identity-actions select, .identity-actions button')].map(box) };
      }));
      assert.equal(identities.length, NAMES.length, `${at} : dernière activité des ${NAMES.length} solistes dans les Repères`);
      for (const one of identities) {
        const label = `${at}, Repères de ${one.name.text}`;
        for (const part of [one.who, one.note, one.actions, ...one.controls]) assert.ok(inside(part, one.row), `${label} : « ${part.text.trim().slice(0, 30)} » hors de la ligne (${JSON.stringify({ part, row: one.row })})`);
        assert.ok(one.actions.scroll <= one.actions.client + 1, `${label} : boutons coupés (${JSON.stringify(one.actions)})`);
        if (!phone) continue;
        assert.ok(one.who.right >= one.row.right - 1, `${label} : prénom et activité dans ${Math.round(one.who.width)} px, ${Math.round(one.row.right - one.who.right)} px vides à côté`);
        assert.ok(one.name.scroll <= one.name.client + 1, `${label} : prénom coupé à ${Math.round(one.name.width)} px`);
        assert.ok(one.lines <= 2, `${label} : « ${one.activity.text} » sur ${one.lines} lignes dans ${Math.round(one.activity.width)} px`);
        assert.ok(one.note.top >= one.who.bottom - 1 && one.actions.top >= one.note.bottom - 1, `${label} : repère puis boutons sous le prénom`);
        for (const control of one.controls) assert.ok(control.height >= 40, `${label} : « ${control.text.trim().slice(0, 20)} » de ${control.height} px`);
      }
      // Regression: U2 et U3 (quatrième relecture) — « Limiter la durée des
      // chansons » s'affichait en graisse normale (400) entre les autres
      // interrupteurs de règle (700), et « Retirer les titres trop longs »
      // touchait (0 px) « Exiger « Je suis là » », au lieu des 14 px entre blocs.
      if (phone) await page.locator('[data-tab-btn="plus"]').tap();
      // Lot D (D2) : « Retirer les titres trop longs » est le dernier bloc du
      // repli « Durée et réglages des titres » : ouvert, le même écart au-dessus
      // et jusqu'au bas du repli.
      await page.evaluate(() => { document.getElementById('tooLongActions').closest('details').open = true; });
      const rules = await page.evaluate(() => {
        const weight = id => getComputedStyle(document.getElementById(id).closest('label')).fontWeight;
        const actions = document.getElementById('tooLongActions');
        const gap = (a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().bottom;
        const fold = actions.closest('details').getBoundingClientRect();
        return { weights: ['singerSongSettings', 'maxSongOn', 'requirePresence'].map(weight), hidden: actions.hidden,
          above: gap(actions.previousElementSibling, actions), below: Math.round(fold.bottom - actions.getBoundingClientRect().bottom) };
      });
      assert.deepEqual(rules.weights, ['700', '700', '700'], `${at} : interrupteurs des règles de la soirée en gras`);
      assert.equal(rules.hidden, false, `${at} : « Retirer les 2 titres trop longs » affiché`);
      assert.ok(Math.abs(rules.below - rules.above) <= 1, `${at} : ${rules.below} px sous « Retirer les titres trop longs », ${rules.above} px au-dessus`);
      if (phone) {
        // Regression: U5 (seconde relecture) — « Envoi et lecture automatiques
        // coupés » (bouton de la Scène) faisait moins de 44 px au téléphone.
        await page.locator('[data-tab-btn="scene"]').tap();
        const warn = await page.locator('#autoWarn').boundingBox();
        assert.ok(warn && warn.height >= 44, `${at} : pastille « automatiques coupés » de ${warn?.height} px`);
        // Regression: U4 (seconde relecture) — le disque des initiales de
        // « Solistes » avait le fond du panneau : invisible. Vérification : un
        // fond à peine différent (1,10:1) ne suffit pas ; le contour du disque
        // doit se voir sur le panneau (contraste d'au moins 2:1).
        await page.locator('[data-tab-btn="accueil"]').tap();
        await page.waitForSelector('#soloistList .soloist-row .identity-photo');
        const disc = await page.evaluate(() => {
          const style = getComputedStyle(document.querySelector('#soloistList .soloist-row .identity-photo'));
          // Premier fond non transparent de #soloistList ou de ses ancêtres (lot D : les solistes ont quitté .solo-invite-panel).
          let host = document.querySelector('#soloistList');
          while (host && /rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(host).backgroundColor)) host = host.parentElement;
          const panel = getComputedStyle(host || document.body).backgroundColor;
          const rgba = text => { const [r, g, b, a = 1] = text.match(/[\d.]+/g).map(Number); return { r, g, b, a }; };
          const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a) });
          const lum = c => [c.r, c.g, c.b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
          const ratio = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((m, n) => n - m); return (hi + 0.05) / (lo + 0.05); };
          const under = rgba(panel);
          const edge = parseFloat(style.borderTopWidth) > 0 ? over(rgba(style.borderTopColor), under) : over(rgba(style.backgroundColor), under);
          return { border: style.borderTopWidth, contrast: ratio(edge, under) };
        });
        assert.ok(disc.contrast >= 2, `${at} : bord du disque des initiales visible sur le panneau (${JSON.stringify(disc)})`);
      }
      await context.close();
    }
    // Tablette (768 px) : même menu ⋯ que le téléphone (menuClear).
    {
      const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true });
      const page = await context.newPage();
      await page.route('**/api/staff/state**', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: reshape(await response.json()) });
      });
      await page.goto(staff + '#file');
      await page.locator('[data-tab-btn="file"]').tap();
      await page.waitForFunction(() => document.querySelectorAll('#qBody .idle-tag .idle-who').length === 5);
      await menuClear(page, 'Anne-Sophie Delacroix', '768 px');
      await context.close();
    }
    // Fin de soirée automatique (A2, X1) : « Voir les statistiques » du bandeau
    // et « Statistiques des soirées » (#statsLink) ont la couleur et le
    // soulignement d'un bouton, texte centré dans leur case ; #previousDialog
    // avec neuf personnes : boutons entiers à l'écran à 360×740, non collés et
    // atteints en faisant défiler à 740×360 (téléphone tenu en largeur).
    const now = Date.now();
    const people = Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, name: `Personne ${i + 1}`, tableId: '1', table: 'Table 1', titles: i % 3, inKaraFun: i % 2 }));
    const banner = kind => ({ kind, at: now - 60000, closedAt: now - 3600000, eveningId: '2026-11-06_2100_ab12', openedAt: now - 12 * 3600000,
      titles: 37, singers: 18, autoStopped: false, privateEvent: false });
    for (const [width, height, kind] of [[390, 844, 'reset'], [1280, 800, 'reset'], [360, 740, 'split'], [740, 360, 'split']]) {
      const phone = width < 700 || height < 480;
      const at = `${width}×${height}`;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
      const page = await context.newPage();
      await page.route('**/api/staff/state**', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), autoClose: banner(kind), previousEvening: kind === 'split' ? people : [] } });
      });
      await page.goto(staff + '#plus');
      await page.waitForSelector('[data-alert="x1"] .alert-actions');
      if (kind === 'reset') {
        const look = await page.evaluate(() => {
          const style = el => { const s = getComputedStyle(el); return { color: s.color, line: s.textDecorationLine }; };
          const centered = el => {
            const box = el.getBoundingClientRect(), range = document.createRange();
            range.selectNodeContents(el);
            const text = range.getBoundingClientRect();
            return Math.abs((text.left + text.right) / 2 - (box.left + box.right) / 2) <= 2 && Math.abs((text.top + text.bottom) / 2 - (box.top + box.bottom) / 2) <= 2;
          };
          const link = document.querySelector('[data-banner-stats]'), stats = document.getElementById('statsLink');
          return { button: style(document.querySelector('[data-banner-ack]')), link: style(link), stats: style(stats), linkCentered: centered(link), statsCentered: centered(stats) };
        });
        assert.deepEqual(look.link, look.button, `${at} : « Voir les statistiques » comme un bouton (${JSON.stringify(look)})`);
        assert.deepEqual(look.stats, look.button, `${at} : « Statistiques des soirées » comme un bouton`);
        assert.ok(look.linkCentered && look.statsCentered, `${at} : texte centré dans sa case (${JSON.stringify(look)})`);
      } else {
        await page.locator('[data-banner-leave]').click();
        await page.waitForSelector('#previousDialog[open]');
        const view = () => page.evaluate(() => {
          const inView = el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; };
          const confirm = document.getElementById('previousConfirm');
          return { position: getComputedStyle(document.getElementById('previousFooter')).position, label: confirm.textContent,
            confirm: inView(confirm), cancel: inView(document.getElementById('previousCancel')) };
        });
        const shown = await view();
        assert.equal(shown.label, 'Retirer ces 9 personnes');
        if (height >= 480) {
          assert.deepEqual(shown, { position: 'sticky', label: 'Retirer ces 9 personnes', confirm: true, cancel: true }, `${at} : boutons entiers à l'écran sans défiler`);
        } else {
          assert.equal(shown.position, 'static', `${at} : boutons non collés`);
          assert.equal(shown.confirm, false, `${at} : boutons sous la liste`);
          await page.locator('#previousCancel').scrollIntoViewIfNeeded();
          const scrolled = await view();
          assert.ok(scrolled.confirm && scrolled.cancel, `${at} : boutons atteints en faisant défiler (${JSON.stringify(scrolled)})`);
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  console.log('Repères « inactif » des solistes et des duos, « trop long » en navigateur : prénoms, noms, tables, durées et badges entiers, titre sous ses repères à 360, 390, 1280 et 1366 px, solos et duos sous la ligne au toucher du ⋯ au téléphone, Repères et règles de la soirée, pastille de 44 px et contour du disque des solistes visible ; liens du bandeau X1 comme des boutons et boutons de #previousDialog à 360×740 et 740×360 OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
