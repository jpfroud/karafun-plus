'use strict';
// « Déjà chantées » dans un vrai navigateur (cas 14 et 15 de la mission) : la
// rubrique, la liste d'une et de cent chansons, la fiche du lien, la page qui
// l'ouvre, en français et en anglais, à 360, 390 et 1280 px, dans Chromium et
// WebKit. SUNG_PHOTOS=<dossier> garde une photo de chaque écran.
const { test } = require('node:test');
const QRCode = require('qrcode');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startBar, until } = require('./evening-bar');
const { findPlaywright, hasEngine, skipped } = require('./playwright-browser');
const { createSungSongs } = require('../lib/sung-songs');

const playwright = findPlaywright();
const LONG = { title: 'Une chanson au titre interminable qui ne tient sur aucune ligne d’un petit téléphone (version longue)', artist: 'Le Grand Orchestre Philharmonique des Très Longs Noms de Groupe avec invités' };
const DAY = 24 * 3600 * 1000;

if (!playwright) skipped('Déjà chantées, écrans');
else for (const engine of ['chromium', 'webkit'].filter(name => hasEngine(playwright, name))) {
  test(`écrans de « Déjà chantées » (${engine})`, async t => {
    const bar = await startBar(t, { songSeconds: 600, autoplay: false });
    const browser = await playwright[engine].launch();
    t.after(() => browser.close());
    const sung = createSungSongs({ dir: path.join(bar.dir, 'data', 'deja-chantees'), disk: fs });
    const songs = bar.songs;
    // Un téléphone déjà venu : son témoin et sa liste, avant sa première demande au serveur.
    async function phone({ width = 390, locale = 'fr-FR', list = [] } = {}) {
      const context = await browser.newContext({ viewport: { width, height: width > 600 ? 800 : 740 }, locale, ...(engine === 'webkit' || width > 600 ? {} : { hasTouch: true }) });
      t.after(() => context.close());
      const value = crypto.randomBytes(24).toString('base64url'), hash = crypto.createHash('sha256').update(value).digest('hex');
      list.forEach((song, index) => sung.add(hash, { ...song, at: Date.now() - (index + 1) * DAY }));
      await context.addCookies([{ name: 'karaoke_device', value, url: bar.base, httpOnly: true, sameSite: 'Lax' }]);
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      return { context, page, hash, errors, secret: () => sung.secretOf(hash) };
    }
    async function enter({ page }, table, name) {
      const at = await bar.table(table);
      await page.goto(`${bar.base}/t/${at.table}/${at.access}`);
      await page.fill('#firstName', name);
      await page.click('#joinSubmit');
      await page.waitForFunction(who => document.querySelector('#peopleList')?.textContent.includes(who), name);
    }
    const openList = async page => { await page.click('#nav-catalog'); await page.click('#sungFilter'); await page.waitForSelector('.sung-list li'); };
    const photo = (page, name, full = false) => process.env.SUNG_PHOTOS ? page.screenshot({ path: path.join(process.env.SUNG_PHOTOS, `${engine}-${name}.png`), fullPage: full }) : null;
    // Rien ne dépasse, et chaque bouton de l'écran se touche.
    async function fits(page, selector, what) {
      const seen = await page.evaluate(chosen => ({ over: document.documentElement.scrollWidth - innerWidth,
        small: [...document.querySelectorAll(chosen)].filter(node => node.offsetParent).map(node => ({ text: node.textContent.trim().slice(0, 30), box: node.getBoundingClientRect() }))
          .filter(({ box }) => box.height < 44 || box.left < -0.5 || box.right > innerWidth + 0.5).map(({ text, box }) => `${text} ${Math.round(box.left)}-${Math.round(box.right)} h${Math.round(box.height)}`) }), selector);
      assert.ok(seen.over <= 0, `${what} : dépasse de ${seen.over} px`);
      assert.deepEqual(seen.small, [], what);
    }

    let table = 0;
    for (const locale of ['fr-FR', 'en-US']) for (const width of [360, 390, 1280]) {
      const lang = locale.slice(0, 2), what = `${lang}-${width}`;
      const many = [{ songId: 1, ...LONG }, ...songs.slice(0, 40), ...Array.from({ length: 59 }, (_, i) => ({ songId: 500 + i, title: `Chanson ${i}`, artist: 'Artiste' }))];
      const one = await phone({ width, locale, list: many });
      await enter(one, String(++table), 'Max');
      await openList(one.page);
      assert.equal(await one.page.locator('.sung-list li').count(), 100);
      assert.equal(await one.page.locator('.sung-tools p').textContent(), /^en/.test(locale) ?
        'The bar sees your name, your evenings and this list. It’s all cleared after twelve months without a visit.' : 'Le bar voit ton prénom, tes soirées et cette liste. Tout s’efface après douze mois sans visite.');
      assert.equal(await one.page.locator('[data-catalog]').first().textContent(), lang === 'fr' ? 'Déjà chantées' : 'Already sung');
      await fits(one.page, '.sung-list button, .sung-tools button', what);
      await photo(one.page, `${what}-liste-100`);
      await one.page.click('[data-sung-phone]');
      await one.page.waitForSelector('#sungSend');
      await fits(one.page, '#sheetPanel .sheet-actions button, #sheetPanel .transfer-qr', `${what} lien`);
      await photo(one.page, `${what}-lien`);
      await one.page.click('[data-close-sheet]');
      await one.page.click('[data-sung-erase]');
      await photo(one.page, `${what}-effacer`);
      await one.page.locator('#sheetPanel .btn.ghost').last().click();

      const fresh = await phone({ width, locale });
      await fresh.page.goto(`${bar.base}/deja-chantees#${one.secret()}`);
      await fresh.page.waitForSelector('#go:visible');
      assert.equal(await fresh.page.locator('#songs li').count(), 3);
      await fits(fresh.page, 'main .btn', `${what} page du lien`);
      await photo(fresh.page, `${what}-page-du-lien`);
      await fresh.page.click('#go');
      await fresh.page.waitForFunction(() => /C’est fait|Done/.test(document.querySelector('#title').textContent));
      await photo(fresh.page, `${what}-c-est-fait`);
      assert.equal(await fresh.page.locator('#place').isVisible(), false);
      await fresh.page.goto(`${bar.base}/deja-chantees#${'x'.repeat(32)}`);
      await fresh.page.reload();
      await fresh.page.waitForFunction(() => /aucune liste|no list/.test(document.querySelector('#title').textContent));
      await photo(fresh.page, `${what}-lien-mort`);

      const single = await phone({ width, locale, list: [songs[0]] });
      await enter(single, String(table), 'Zoé');
      await openList(single.page);
      await fits(single.page, '.sung-list button, .sung-tools button', `${what} une chanson`);
      await photo(single.page, `${what}-liste-1`);
      // La page du lien : la même phrase pour une chanson et pour plusieurs.
      for (const [from, title] of [[single, lang === 'fr' ? '1 chanson déjà chantée ici' : '1 song already sung here'],
        [one, lang === 'fr' ? '100 chansons déjà chantées ici' : '100 songs already sung here']]) {
        await fresh.page.goto(`${bar.base}/deja-chantees#${from.secret()}`);
        await fresh.page.reload();
        await fresh.page.waitForSelector('#go:visible');
        assert.deepEqual([await fresh.page.textContent('#title'), await fresh.page.textContent('#text')],
          [title, lang === 'fr' ? 'Cette liste sera aussi sur ce téléphone.' : 'This list will be on this phone too.']);
      }
      for (const { errors } of [one, fresh, single]) assert.deepEqual(errors, []);
    }

    // Les gestes : redemander, titre disparu de KaraFun, recherche en panne, retirer, effacer.
    const me = await phone({ list: [songs[2], { songId: 999999, title: 'Titre disparu', artist: 'Personne' }, songs[3], songs[4]] });
    const { page } = me;
    await enter(me, '10', 'Max');
    await openList(page);
    // Réponse lente : l'onglet touché entre-temps reste ouvert.
    let slow = null;
    await page.route('**/api/state?*', async route => { slow ||= new Promise(done => setTimeout(done, 1500)); await slow; await route.continue(); });
    const added = page.waitForResponse('**/api/table/song');
    await page.click('.sung-list [data-song-index="0"]');
    await page.click('#appendSong');
    await added;
    await until(() => bar.fake.state().queue.some(item => item.songId === songs[2].songId), 'la chanson redemandée est dans KaraFun');
    await page.click('#nav-catalog');
    await page.waitForFunction(() => /Chanson ajoutée/.test(document.querySelector('#toast').textContent));
    await page.unroute('**/api/state?*');
    assert.equal(await page.getAttribute('#nav-catalog', 'aria-selected'), 'true', 'il a rouvert le catalogue : la page ne le ferme pas');
    assert.equal(await page.locator('.sung-list li').count(), 4, 'la rubrique est restée ouverte');
    await page.click('.sung-list [data-song-index="1"]');
    await page.waitForFunction(() => /KaraFun n’a plus « Titre disparu »/.test(document.querySelector('#toast').textContent));
    assert.equal(await page.locator('#sheet').isVisible(), false);
    await page.route('**/api/search?*', route => route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"en panne"}' }));
    await page.click('.sung-list [data-song-index="2"]');
    await page.waitForSelector('#appendSong');
    await page.click('[data-close-sheet]');
    await page.unroute('**/api/search?*');
    // Vérification lente : la personne est passée ailleurs, rien ne s'ouvre par surprise.
    // La réponse part après le changement d'onglet, si lente que soit la machine.
    let answered = 0, answer;
    const left = new Promise(resolve => { answer = resolve; });
    await page.route('**/api/search?*', async route => { await left; await route.fallback(); answered++; });
    await page.click('.sung-list [data-song-index="0"]');
    await page.click('#nav-table');
    answer();
    await until(() => answered, 'recherche rendue');
    await page.waitForTimeout(400);
    assert.equal(await page.locator('#sheet').isVisible(), false, 'fiche ouverte sur un autre onglet');
    await page.unroute('**/api/search?*');
    await page.click('#nav-catalog');
    // Retour (Android) depuis une recherche : la liste revient.
    await page.fill('#searchInput', songs[7].title);
    await page.waitForFunction(() => !document.querySelector('.sung-list') && document.querySelector('.catalog-list'));
    await page.goBack();
    await page.waitForSelector('.sung-list li');

    for (let left = 3; left >= 1; left--) {
      await page.click('.sung-list [data-sung-remove="0"]');
      await page.click('#sungConfirm');
      await page.waitForFunction(count => document.querySelectorAll('.sung-list li').length === count, left);
    }
    const other = await phone();
    await enter(other, '11', 'Max');
    await other.page.goto(`${bar.base}/deja-chantees#${me.secret()}`);
    await other.page.click('#go');
    await other.page.waitForSelector('#place[href]');
    assert.match(await other.page.locator('#place').getAttribute('href'), /^\/t\/11\//);
    await other.page.click('#place');
    await openList(other.page);
    await page.click('#nav-table'); await page.click('#nav-catalog');
    await page.waitForTimeout(300);
    await page.click('[data-sung-erase]');
    assert.match(await page.locator('#sheetPanel').textContent(), /reste sur l’autre/);
    await page.click('#sungConfirm');
    await page.waitForFunction(() => document.querySelector('#sungFilter').hidden && document.querySelector('[data-catalog="playlist"]').classList.contains('on'));
    assert.equal(await other.page.locator('.sung-list li').count(), 1);

    // Application installée, sans bouton Retour : le QR personnel lu par son lecteur, puis le chemin du retour.
    const app = await phone(), dead = `/t/1/${'x'.repeat(22)}`;
    await app.context.addInitScript(() => { navigator.standalone = true; });
    await app.page.goto(bar.base + dead);
    await app.page.click('#fatalScan');
    await app.page.setInputFiles('#scanFile', { name: 'qr.png', mimeType: 'image/png', buffer: await QRCode.toBuffer(`${bar.base}/deja-chantees#${me.secret() || other.secret()}`, { width: 500 }) });
    await app.page.waitForURL(/deja-chantees#/);
    await app.page.click('#go');
    await app.page.waitForFunction(() => /C’est fait/.test(document.querySelector('#title').textContent));
    assert.equal(await app.page.locator('#place').getAttribute('href'), dead);
    assert.deepEqual([...me.errors, ...other.errors, ...app.errors], []);
  });
}
