'use strict';
// « Habitués » dans un vrai navigateur (cas 18 de la mission) : la partie de « Repères »
// avec 0, 1 et 200 fiches, la fiche, le choix de l'autre, la réunion, et les phrases du
// chanteur en français et en anglais, à 360, 390 et 1280 px, dans Chromium et WebKit.
// HABITUES_PHOTOS=<dossier> garde une photo de chaque écran.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startBar, until } = require('./evening-bar');
const { findPlaywright, hasEngine, skipped } = require('./playwright-browser');
const { createSungSongs } = require('../lib/sung-songs');

const playwright = findPlaywright();
const DAY = 24 * 3600 * 1000;
const LONG = 'Maximilien-Alexandre-Barthélemy de Prune', HTML = '<img src=x onerror=boom()>&"\'';

if (!playwright) skipped('Habitués, écrans');
else for (const engine of ['chromium', 'webkit'].filter(name => hasEngine(playwright, name))) {
  test(`écrans des habitués (${engine})`, async t => {
    const bar = await startBar(t, { songSeconds: 600, autoplay: false });
    const browser = await playwright[engine].launch();
    t.after(() => browser.close());
    const dir = path.join(bar.dir, 'data', 'deja-chantees');
    const hashOf = value => crypto.createHash('sha256').update(value).digest('hex');
    const come = (hash, name, ...nights) => nights.forEach(days => { const at = Date.now() - days * DAY; createSungSongs({ dir, disk: fs, now: () => at }).add(hash, { ...bar.songs[days % 30], at }, name); });
    const errors = [];
    async function open(width, locale = 'fr-FR', device = null) {
      const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 740 }, locale, ...(engine === 'webkit' || width > 600 ? {} : { hasTouch: true }) });
      t.after(() => context.close());
      if (device) await context.addCookies([{ name: 'karaoke_device', value: device, url: bar.base, httpOnly: true, sameSite: 'Lax' }]);
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      return page;
    }
    const photo = (page, name) => process.env.HABITUES_PHOTOS ? page.screenshot({ path: path.join(process.env.HABITUES_PHOTOS, `${engine}-${name}.png`) }) : null;
    // Rien ne dépasse, chaque bouton se touche, aucun champ n'a pris le curseur.
    async function fits(page, chosen, what) {
      const seen = await page.evaluate(selector => ({ over: document.documentElement.scrollWidth - innerWidth, focus: /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName),
        small: [...document.querySelectorAll(selector)].filter(node => node.offsetParent).map(node => ({ text: node.textContent.trim().slice(0, 30), box: node.getBoundingClientRect(), inner: node.scrollWidth - node.clientWidth }))
          .filter(({ box, inner }) => box.height < 43.5 || box.left < -0.5 || box.right > innerWidth + 0.5 || inner > 1).map(({ text, box }) => `${text} ${Math.round(box.left)}-${Math.round(box.right)} h${Math.round(box.height)}`) }), chosen);
      assert.ok(seen.over <= 0, `${what} : dépasse de ${seen.over} px`);
      assert.deepEqual(seen.small, [], what);
      assert.equal(seen.focus, false, `${what} : un champ a pris le curseur`);
    }
    const staff = async width => {
      const page = await open(width);
      await page.goto(`${bar.base}/staff?key=${encodeURIComponent(bar.key)}#reperes`);
      await page.waitForSelector('#regulars:not([hidden])');
      await page.locator('#regulars').scrollIntoViewIfNeeded();
      await page.waitForFunction(() => !/Lecture/.test(document.querySelector('#regularsCount').textContent));
      return page;
    };

    for (const width of [360, 390, 1280]) {
      const page = await staff(width);
      assert.match(await page.textContent('#regularsCount'), /Personne pour l’instant/);
      assert.equal(await page.locator('#regularsTools').isVisible(), false);
      await photo(page, `bar-${width}-0`);
    }
    come(hashOf('un'), 'Max', 7);
    assert.equal((await (await staff(390)).textContent('#regularsCount')).trim(), '1 chanteur connu, aucun n’est encore revenu.');

    // Inscrit ce soir, il est revenu ; les autres, non.
    const again = crypto.randomBytes(24).toString('base64url');
    come(hashOf(again), 'Zoé', 7); come(hashOf('neuve'), 'Léa', 2);
    assert.equal((await (await staff(390)).textContent('#regularsCount')).trim(), '3 chanteurs connus, aucun n’est encore revenu.');
    const zoe = bar.phone(); zoe.jar.set('karaoke_device', again);
    await zoe.join('30', 'Zoé');
    const counted = await staff(390);
    assert.equal((await counted.textContent('#regularsCount')).trim(), '3 chanteurs connus, 1 est revenu.');
    assert.match(await counted.locator('#regularsList .regular-row', { hasText: 'Zoé' }).textContent(), /1 soirée, le/);
    await photo(counted, 'bar-390-revenue');

    const ghost = crypto.randomBytes(24).toString('base64url');
    come(hashOf('un'), 'Dédé', 1);
    come(hashOf('long'), LONG, 3, 9, 16); come(hashOf('html'), HTML, 4, 11);
    for (let i = 0; i < 197; i++) come(hashOf(`p${i}`), `Prénom ${i}`, 20 + i % 5, ...(i % 3 ? [] : [40]));
    const fresh = bar.phone(), me = await fresh.join('1', 'Max');
    for (const width of [360, 390, 1280]) {
      const page = await staff(width), what = `bar-${width}`;
      assert.match(await page.textContent('#regularsCount'), /^202 chanteurs connus, \d+ sont revenus\.$/);
      assert.equal(await page.locator('#regularsList .regular-row').count(), 50);
      await fits(page, `.regular-row, #regularsMore${width < 600 ? ', #regularsSort, #regularsSearch' : ''}`, what);
      await photo(page, `${what}-200`);
      await page.click('#regularsMore');
      assert.equal(await page.locator('#regularsList .regular-row').count(), 100);
      await page.selectOption('#regularsSort', 'last');
      assert.match(await page.locator('.regular-row').first().textContent(), /Dédé.*aussi Max/);
      await page.fill('#regularsSearch', 'DEDE');
      assert.equal(await page.locator('#regularsList .regular-row').count(), 1, 'sans accent ni majuscule');
      await page.fill('#regularsSearch', '');
      for (const [name, shot] of [[LONG, 'long'], [HTML, 'html']]) {
        await page.fill('#regularsSearch', name.slice(0, 12));
        await page.evaluate(() => document.activeElement.blur());
        await page.click('#regularsList .regular-row');
        await page.waitForSelector('#regularSheet[open]');
        assert.equal(await page.textContent('#regularTitle'), name);
        await fits(page, '#regularSheet .btn', `${what} ${shot}`);
        await photo(page, `${what}-fiche-${shot}`);
        await page.click('[data-regular-close]');
        await page.waitForSelector('#regularSheet', { state: 'hidden' });
      }
      // Depuis la ligne de ce soir : « j'ai changé de téléphone ».
      const badge = page.locator(`[data-identity-person="${me.id}"] [data-regular-person]`);
      assert.equal(await badge.textContent(), '1re soirée');
      await badge.scrollIntoViewIfNeeded();
      await photo(page, `${what}-ce-soir`);
      await badge.click();
      await page.waitForSelector('#regularSheet[open]');
      await page.click('[data-regular-pick]');
      await page.waitForSelector('#regularPicks .regular-row');
      assert.match(await page.locator('#regularPicks .regular-row').first().textContent(), /Dédé.*aussi Max/, 'le même prénom d’abord');
      await fits(page, '#regularSheet .regular-row, #regularSheet .btn', `${what} choix`);
      await photo(page, `${what}-choix`);
      await page.locator('#regularPicks .regular-row').first().click();
      await page.waitForSelector('[data-regular-join]');
      assert.match(await page.textContent('#regularBody'), /Chacun des deux téléphones verra aussi les chansons de l’autre/);
      await fits(page, '#regularSheet .btn', `${what} réunir`);
      await photo(page, `${what}-reunir`);
      await page.click('[data-regular-join]');
      await page.waitForSelector('.regular-parts');
      await fits(page, '#regularSheet .btn', `${what} fiche réunie`);
      await photo(page, `${what}-fiche-reunie`);
      await until(async () => await badge.textContent() === '3e soirée', 'le nombre suit');
      await page.click('[data-regular-rename]');
      await fits(page, '#regularSheet .btn', `${what} prénom`);
      await photo(page, `${what}-prenom`);
      await page.fill('#regularName', 'Maxou');
      await page.click('#regularNameForm [type="submit"]');
      await page.waitForFunction(() => document.querySelector('#regularTitle').textContent === 'Maxou');
      page.once('dialog', dialog => dialog.accept());
      await page.click('[data-regular-split]');
      await page.waitForFunction(() => !document.querySelector('.regular-parts'));
      // Son téléphone n'a rien chanté : sa part est partie, la fenêtre reste sur la personne de ce soir.
      assert.match(await page.textContent('#regularTitle'), /^Max$/);
      assert.match(await page.textContent('#regularBody'), /N’a encore rien chanté ici/);
      assert.equal(await page.locator('[data-regular-erase]').count(), 0);
      // Retour du navigateur : la fenêtre se ferme, l'onglet reste.
      await page.goBack();
      await page.waitForSelector('#regularSheet', { state: 'hidden' });
      assert.match(page.url(), /#reperes$/);
    }
    // Le même soir pour les deux : dit avant ; effacer ferme la fiche.
    const page = await staff(390);
    await page.fill('#regularsSearch', 'Prénom 0');
    await page.click('#regularsList .regular-row');
    await page.click('[data-regular-pick]');
    await page.fill('#regularPick', 'Prénom 5');
    await page.locator('#regularPicks .regular-row').first().click();
    await page.waitForSelector('#regularBody .notice.warn');
    await photo(page, 'bar-390-meme-soir');
    await page.locator('#regularBody [data-regular-pick]').click();
    await page.click('#regularBody [data-regular-back]');
    page.once('dialog', dialog => dialog.accept());
    await page.click('[data-regular-erase]');
    await page.waitForSelector('#regularSheet', { state: 'hidden' });
    await page.waitForFunction(() => /^201 /.test(document.querySelector('#regularsCount').textContent));

    // Une part dont le chanteur a retiré la dernière chanson garde son soir : séparée, elle part, et la fenêtre reste sur l'autre.
    come(hashOf('vide'), 'Nora', 6); come(hashOf('pleine'), 'Nora', 8);
    const cards = createSungSongs({ dir, disk: fs });
    cards.join({ hash: hashOf('vide') }, { hash: hashOf('pleine') });
    cards.remove(hashOf('vide'), bar.songs[6].songId);
    const nora = await staff(390);
    await nora.fill('#regularsSearch', 'Nora');
    await nora.click('#regularsList .regular-row');
    nora.once('dialog', dialog => dialog.accept());
    await nora.click('[data-regular-split]');
    await nora.waitForFunction(() => !document.querySelector('.regular-parts'));
    assert.match(await nora.textContent('#regularSheet[open] .regular-songs'), new RegExp(bar.songs[8].title.replace(/[^\p{L}\d ]/gu, '.'), 'u'));
    assert.equal(cards.view(hashOf('vide')).songs.length + cards.view(hashOf('pleine')).songs.length, 1);

    // Le chanteur.
    let table = 1;
    for (const locale of ['fr-FR', 'en-US']) for (const width of [360, 390, 1280]) {
      const device = crypto.randomBytes(24).toString('base64url'), fr = locale === 'fr-FR', what = `chanteur-${locale.slice(0, 2)}-${width}`;
      come(hashOf(device), 'Ana', 5, 12);
      const phone = await open(width, locale, device), at = await bar.table(String(++table));
      // Une page rouverte, pas un scan : le prénom se valide.
      await phone.addInitScript(() => sessionStorage.setItem(`kfOuverte:${location.pathname}${location.search}`, '1'));
      await phone.goto(`${bar.base}/t/${at.table}/${at.access}`);
      await phone.waitForSelector('#joinForm .kept-note:visible');
      assert.equal(await phone.textContent('#joinForm .kept-note'), fr ? 'Le bar garde ton prénom et tes chansons pour ta prochaine venue.' : 'The bar keeps your name and your songs for your next visit.');
      await fits(phone, '#joinSubmit', `${what} inscription`);
      await photo(phone, `${what}-inscription`);
      await phone.fill('#firstName', 'Ana');
      await phone.click('#joinSubmit');
      await phone.waitForFunction(() => document.querySelector('#peopleList')?.textContent.includes('Ana'));
      come(hashOf(`${ghost}${table}`), 'Ana', 6);
      const list = createSungSongs({ dir, disk: fs });
      await bar.staff('regular/join', { one: { id: list.card({ hash: hashOf(device) }).id }, other: { id: list.card({ hash: hashOf(`${ghost}${table}`) }).id } });
      await phone.click('#nav-catalog');
      await phone.click('#sungFilter');
      await phone.waitForSelector('[data-sung-split]');
      assert.equal(await phone.locator('.sung-list li').count(), 3);
      await fits(phone, '.sung-joined .btn, .sung-tools .btn', `${what} liste réunie`);
      await photo(phone, `${what}-liste-reunie`);
      await phone.locator('[data-sung-refuse]').scrollIntoViewIfNeeded();
      await photo(phone, `${what}-liste-bas`);
      await phone.click('[data-sung-erase]');
      await phone.waitForSelector('#sungConfirmMore');
      await fits(phone, '#sheetPanel .btn:not(.small)', `${what} effacer`);
      assert.match(await phone.locator('#sheetPanel').textContent(), fr ? /Touche d’abord « Ce n’est pas moi »/ : /Tap “That’s not me” first/);
      await photo(phone, `${what}-effacer`);
      await phone.locator('#sheetPanel .sheet-actions [data-close-sheet]').click();
      await phone.click('[data-sung-split]');
      await phone.waitForFunction(() => document.querySelectorAll('.sung-list li').length === 2 && !document.querySelector('[data-sung-split]'));
      await phone.click('[data-sung-refuse]');
      await phone.waitForSelector('#sungConfirm');
      await photo(phone, `${what}-refuser`);
      await phone.click('#sungConfirm');
      await phone.waitForSelector('[data-sung-keep]');
      await fits(phone, '.sung-tools .btn', `${what} refusé`);
      await photo(phone, `${what}-refuse`);
      await phone.reload();
      await phone.click('#nav-catalog');
      await phone.click('#sungFilter');
      await phone.click('[data-sung-keep]');
      await phone.waitForFunction(() => document.querySelector('#sungFilter').hidden);
      await phone.context().close();
    }
    assert.deepEqual(errors, []);
  });
}

if (playwright) test('57 chanteurs ce soir : un geste dans « Repères » mène à « Habitués »', async t => {
  const bar = await startBar(t, { songSeconds: 600, autoplay: false });
  for (let i = 0; i < 57; i++) await bar.phone().join(String(1 + i % 12), `Chanteur ${i}`);
  const kept = createSungSongs({ dir: path.join(bar.dir, 'data', 'deja-chantees'), disk: fs });
  for (let i = 0; i < 30; i++) kept.add(crypto.createHash('sha256').update(`un ${i}`).digest('hex'), { ...bar.songs[0], at: Date.now() - 7 * DAY }, `Max ${i}`);
  for (const engine of ['chromium', 'webkit'].filter(name => hasEngine(playwright, name))) {
    const browser = await playwright[engine].launch();
    t.after(() => browser.close());
    for (const width of [360, 390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: width > 600 ? 900 : 740 } }), what = `${engine} ${width}`;
      page.setDefaultTimeout(15000);
      await page.goto(`${bar.base}/staff?key=${encodeURIComponent(bar.key)}#reperes`);
      await page.waitForFunction(() => document.querySelectorAll('[data-identity-person]').length === 57);
      const shot = name => process.env.HABITUES_PHOTOS ? page.screenshot({ path: path.join(process.env.HABITUES_PHOTOS, `${engine}-57-${width}-${name}.png`) }) : null;
      const before = await page.evaluate(() => ({ url: location.href, steps: history.length }));
      await shot('haut');
      const button = page.locator('#regularsGo'), box = await button.boundingBox();
      assert.ok(box && box.height >= 43.5 && box.x >= 0 && box.x + box.width <= width && box.y + box.height < 740, `${what} : ${JSON.stringify(box)}`);
      await button.click();
      await page.waitForFunction(() => !/Lecture/.test(document.querySelector('#regularsCount').textContent));
      const seen = await page.evaluate(() => {
        const title = document.querySelector('#regulars h3').getBoundingClientRect(), bar = document.querySelector('.staff-topbar');
        const top = getComputedStyle(bar).position === 'sticky' ? bar.getBoundingClientRect().bottom : 0;
        // En haut de l'écran, avec la liste dessous, même quand elle n'était pas encore lue.
        const rows = [...document.querySelectorAll('#regularsList .regular-row')].filter(row => row.getBoundingClientRect().bottom < innerHeight - 90).length;
        return { shown: title.top >= top && title.top < top + 120 && rows >= 3, typing: /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName), over: document.documentElement.scrollWidth - innerWidth, url: location.href, steps: history.length };
      });
      assert.deepEqual({ ...seen, over: seen.over > 0 }, { shown: true, typing: false, over: false, ...before }, what);
      await shot('habitues');
      await page.close();
    }
  }
});
