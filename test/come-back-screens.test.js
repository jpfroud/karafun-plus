'use strict';
// Revenir et se faire reconnaître dans de vrais navigateurs (demande du propriétaire du
// 30 décembre 2026) : son scénario tel quel, un navigateur WebKit et un Chromium, puis
// la table et les petits écrans. RETOUR_PHOTOS=<dossier> garde une photo de chaque écran.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startBar, until } = require('./evening-bar');
const { findPlaywright, hasEngine, skipped } = require('./playwright-browser');
const { createSungSongs } = require('../lib/sung-songs');

const playwright = findPlaywright();
const ENGINES = playwright ? ['webkit', 'chromium'].filter(name => hasEngine(playwright, name)) : [];
const DAY = 24 * 3600 * 1000;

async function setup(t, options) {
  const bar = await startBar(t, options), browsers = new Map(), errors = [];
  t.after(async () => { for (const browser of browsers.values()) await browser.close(); });
  // Un navigateur à lui : ses témoins et sa mémoire.
  async function browser(engine, { width = 375, height = 667, locale = 'fr-FR' } = {}) {
    if (!browsers.has(engine)) browsers.set(engine, await playwright[engine].launch());
    const context = await browsers.get(engine).newContext({ viewport: { width, height }, locale, ...(engine === 'webkit' ? {} : { hasTouch: true }) });
    context.scan = async url => {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(url);
      return page;
    };
    return context;
  }
  const soloQr = async () => new URL((await bar.staff('solo-invite', {})).url).href.replace(/^https?:\/\/[^/]+/, bar.base);
  const people = async () => (await bar.state()).people.map(p => [p.name, p.active]).sort();
  const leave = async name => bar.staff('person/leave', { personId: (await bar.state()).people.find(p => p.name === name && p.active).id });
  return { bar, browser, soloQr, people, leave, errors };
}
const photo = (page, name) => process.env.RETOUR_PHOTOS ? page.screenshot({ path: path.join(process.env.RETOUR_PHOTOS, `${name}.png`) }) : null;
const toast = (page, text) => page.waitForFunction(wanted => { const node = document.querySelector('#toast'); return !node.hidden && node.textContent.includes(wanted); }, text);
async function name(page, value) {
  await page.waitForSelector('#nameGate:not([hidden])');
  await page.fill('#nameGateInput', value);
  await page.click('#nameGateForm button[type=submit]');
}
const known = page => page.waitForSelector('#sheet:not([hidden]) #knownSongs');
const pick = (page, title) => page.locator('#knownSongs button', { hasText: title }).first().click();
// La feuille tient à l'écran sans défiler ; rien ne dépasse, chaque bouton se touche.
async function fits(page, what) {
  const seen = await page.evaluate(() => {
    const panel = document.querySelector('#sheetPanel'), box = panel.getBoundingClientRect();
    return { scroll: panel.scrollHeight - panel.clientHeight, top: box.top, bottom: innerHeight - box.bottom, over: document.documentElement.scrollWidth - innerWidth,
      small: [...panel.querySelectorAll('.known-songs button, .known-none')].filter(node => node.getBoundingClientRect().height < 43.5).length,
      focus: document.activeElement?.tagName };
  });
  assert.ok(seen.scroll <= 1, `${what} : défile de ${seen.scroll} px`);
  assert.ok(seen.top >= 0 && seen.bottom >= -0.5 && seen.over <= 0, `${what} : ${JSON.stringify(seen)}`);
  assert.deepEqual([seen.small, seen.focus === 'INPUT'], [0, false], what);
}

if (ENGINES.length < 2) skipped('Revenir et se faire reconnaître, écrans');
else {
  test('le scénario du propriétaire : JP chante 13 s, part, revient par un autre navigateur, repart, revient par le premier', async t => {
    // La chanson compte après 60 s dans cette copie : celle de JP reste trop courte.
    const { bar, browser, soloQr, people, leave, errors } = await setup(t, { minMs: 60000 }), [a] = bar.songs;
    const brave = await browser('webkit'), safari = await browser('chromium');
    let page = await brave.scan(await soloQr());
    await page.waitForSelector('#nameGate:not([hidden])');
    assert.equal(await page.locator('#nameGate .known-note').isVisible(), false, 'personne n’est encore venu');
    await name(page, 'JP');
    await toast(page, 'Bienvenue, JP');
    assert.equal(await page.locator('#sheet').isVisible(), false, 'personne de ce prénom : aucune question');
    const jp = (await bar.state()).people.find(p => p.name === 'JP');
    const token = await page.evaluate(() => Object.values(JSON.parse(Object.entries(localStorage).find(([key]) => key.startsWith('kfPeople'))[1]))[0]);
    const [, , table, access] = new URL(page.url()).pathname.split('/');
    const cookie = (await brave.cookies()).map(item => `${item.name}=${item.value}`).join('; ');
    assert.equal((await bar.http('/api/table/song', { body: { table, access, personId: jp.id, token, song: a }, headers: { cookie } })).status, 200);
    await bar.finished(a);
    await leave('JP');

    // Sa page restée ouverte dit quoi faire, et ne le ramène pas toute seule.
    await page.waitForFunction(() => /demande un nouveau QR au bar/.test(document.querySelector('#noSingerText').textContent));
    await photo(page, 'solo-note-parti');
    await page.reload();
    await page.waitForFunction(() => /demande un nouveau QR au bar/.test(document.querySelector('#noSingerText').textContent));
    assert.deepEqual(await people(), [['JP', false]]);

    // Autre navigateur, même prénom : la question à la place du refus.
    let other = await safari.scan(await soloQr());
    await other.waitForSelector('#nameGate .known-note:not([hidden])');
    await photo(other, 'prenom-deja-venu');
    await name(other, 'JP');
    await known(other);
    await fits(other, 'question');
    await photo(other, 'question');
    assert.equal(await other.locator('#nameGate').evaluate(node => node.inert), true);
    await pick(other, a.title);
    await toast(other, 'Te revoilà, JP.');
    await other.waitForFunction(() => document.querySelector('#nameGate').hidden && document.querySelector('#tableName').textContent === 'JP');
    await photo(other, 'te-revoila');
    assert.deepEqual(await people(), [['JP', true]], 'une seule ligne dans « Repères »');
    assert.equal((await bar.state()).people[0].sung, 1, 'son passage compte toujours');
    await leave('JP');

    // Le premier navigateur, un nouveau QR : la même question, la même place.
    page = await brave.scan(await soloQr());
    await name(page, 'JP');
    await known(page);
    await pick(page, a.title);
    await toast(page, 'Te revoilà, JP.');
    assert.deepEqual(await people(), [['JP', true]]);
    await leave('JP');

    // Sous « Jean-Pierre », c'est une nouvelle personne ; parti aussi.
    other = await safari.scan(await soloQr());
    await name(other, 'Jean-Pierre');
    await toast(other, 'Bienvenue, Jean-Pierre');
    await other.waitForSelector('#knownOther:not([hidden])');
    await leave('Jean-Pierre');
    assert.deepEqual(await people(), [['JP', false], ['Jean-Pierre', false]]);

    // Le premier navigateur, un QR neuf : il revient, sans rien demander.
    page = await brave.scan(await soloQr());
    await toast(page, 'Te revoilà, JP.');
    await photo(page, 'solo-revenu');
    await page.waitForFunction(() => document.querySelector('#tableName').textContent === 'JP');
    assert.deepEqual(await people(), [['JP', true], ['Jean-Pierre', false]]);

    // JP est là : le bar ne connaît personne d'autre, rien n'est proposé à Jean-Pierre.
    other = await safari.scan(await soloQr());
    await toast(other, 'Te revoilà, Jean-Pierre.');
    assert.equal(await other.locator('#knownOther').isVisible(), false);
    // JP parti : « Déjà venu sous un autre prénom ? » réunit les deux, sous le prénom de ce soir.
    await leave('JP');
    await other.click('#knownOther');
    assert.equal(await other.evaluate(() => document.activeElement.tagName), 'BUTTON', 'le clavier ne s’ouvre pas tout seul');
    await photo(other, 'autre-prenom');
    await other.fill('#knownName', 'Léa');
    await other.click('#knownSubmit');
    await other.waitForFunction(() => /Rien trouvé/.test(document.querySelector('#knownNone').textContent));
    await other.fill('#knownName', 'jp');
    await other.click('#knownSubmit');
    await known(other);
    await pick(other, a.title);
    await toast(other, 'Te revoilà, Jean-Pierre.');
    assert.deepEqual(await people(), [['Jean-Pierre', true]]);
    assert.deepEqual(errors, []);
  });

  test('QR d’événement, « Aucune », et l’icône de l’iPhone', async t => {
    const { bar, browser, soloQr, people, leave, errors } = await setup(t, { minMs: 300 }), [a] = bar.songs;
    await bar.staff('private-event', { enabled: true });
    const event = async () => (await bar.state()).privateEvent.url.replace(/^https?:\/\/[^/]+/, bar.base);
    const iphone = await browser('webkit');
    let page = await iphone.scan(await event());
    await name(page, 'Eva');
    await toast(page, 'Bienvenue, Eva');
    await leave('Eva');
    await page.close();
    // L'invitation rescannée : la même personne, aussitôt.
    page = await iphone.scan(await event());
    await toast(page, 'Te revoilà, Eva.');
    assert.deepEqual(await people(), [['Eva', true]]);
    const [, , table, access] = new URL(page.url()).pathname.split('/');
    const eva = (await bar.state()).people[0], token = await page.evaluate(() => Object.values(JSON.parse(Object.entries(localStorage).find(([key]) => key.startsWith('kfPeople'))[1]))[0]);
    const cookie = (await iphone.cookies()).map(item => `${item.name}=${item.value}`).join('; ');
    assert.equal((await bar.http('/api/table/song', { body: { table, access, personId: eva.id, token, song: a }, headers: { cookie } })).status, 200);
    await bar.finished(a);

    // L'icône : d'autres témoins, la même personne ; sa liste y est, sans rien demander.
    const icon = await browser('webkit');
    await icon.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
    const link = await bar.http('/api/table/phone/link', { body: { table, access, tokens: [token] }, headers: { cookie } });
    const app = await icon.scan(`${bar.base}/t/${table}/${access}?suite=${link.body.code}`);
    await app.waitForSelector('#sungFilter:not([hidden])', { state: 'attached' });
    assert.equal(await app.locator('#knownSongs').count(), 0);
    await app.close(); await page.close();

    // « Aucune » à la place d'un prénom refusé : l'initiale est demandée, et suffit.
    await leave('Eva');
    const friend = await (await browser('chromium')).scan(await soloQr());
    await name(friend, 'Eva');
    await known(friend);
    await friend.locator('.known-none').click();
    await friend.waitForFunction(() => /Ajoute l’initiale/.test(document.querySelector('#nameGateError').textContent));
    await photo(friend, 'aucune-initiale');
    assert.equal(await friend.locator('#nameGate').evaluate(node => node.inert), false);
    await name(friend, 'Eva M.');
    await toast(friend, 'Bienvenue, Eva M.');
    await friend.waitForFunction(() => document.querySelector('#nameGate').hidden);
    assert.equal(await friend.locator('#sheet').isVisible(), false);
    assert.deepEqual(await people(), [['Eva M.', true], ['Eva', false]]);
    assert.deepEqual(errors, []);
  });

  for (const engine of ENGINES) test(`à une table, un habitué sur un nouveau téléphone, en français et en anglais, 375 et 320 px (${engine})`, async t => {
    const { bar, browser, people, leave, errors } = await setup(t, { autoplay: false }), [a, b] = bar.songs;
    const hash = crypto.randomBytes(32).toString('hex');
    for (const [days, song] of [[21, a], [7, b]]) {
      const at = Date.now() - days * DAY;
      createSungSongs({ dir: path.join(bar.dir, 'data', 'deja-chantees'), disk: fs, now: () => at }).add(hash, { ...song, at }, 'Zoé');
    }
    const at = await bar.table('1'), url = `${bar.base}/t/${at.table}/${at.access}`;
    const small = await browser(engine, { width: 320, height: 568, locale: 'en-GB' });
    const page = await small.scan(url);
    await page.waitForSelector('#joinForm .known-note:not([hidden])');
    await page.fill('#firstName', 'ZOE');
    await page.click('#joinSubmit');
    await known(page);
    await fits(page, '320 px');
    assert.match(await page.textContent('#sheetPanel'), /Been here before\?.*Tap a song you’ve already sung in this bar/s);
    await photo(page, `${engine}-question-320-en`);
    const titles = await page.locator('#knownSongs b').allTextContents();
    assert.equal(titles.length, 6);
    const mine = titles.find(title => [a.title, b.title].includes(title));
    await pick(page, titles.find(title => title !== mine));
    await page.waitForFunction(() => /Not that one\. One more try\./.test(document.querySelector('#knownMiss').textContent));
    await fits(page, '320 px, après une erreur');
    await photo(page, `${engine}-encore-un-essai-320-en`);
    await pick(page, mine);
    await toast(page, '2 songs are waiting for you');
    await page.waitForSelector('#sungFilter:not([hidden])', { state: 'attached' });
    // Sa liste : sans date, sans ✕, sans lien à donner.
    await page.click('[data-tab="catalog"]');
    await page.click('#sungFilter');
    await page.waitForSelector('.sung-list');
    assert.deepEqual([await page.locator('.sung-remove').count(), await page.locator('[data-sung-phone]').count(), await page.locator('.sung-list li').count()], [0, 0, 2]);
    assert.doesNotMatch(await page.textContent('.sung-list'), /\d (?:January|February|March|April|May|June|July|August|September|October|November|December)/);

    // Noté parti par le bar : un bouton, et il revient ; le formulaire reste pour quelqu'un d'autre.
    const phone = await browser(engine), second = await phone.scan(url);
    await second.waitForSelector('#joinForm');
    await second.fill('#firstName', 'Max');
    await second.click('#joinSubmit');
    await toast(second, 'Bienvenue, Max');
    await leave('Max');
    await second.waitForSelector('#goneBox:not([hidden])');
    assert.equal(await second.textContent('#goneHeading'), 'Le bar t’a noté parti');
    assert.equal(await second.locator('#joinForm').isVisible(), true);
    await photo(second, `${engine}-table-note-parti`);
    await bar.staff('table', { id: '1', headcount: 1 });
    await second.click('[data-come-back]');
    await toast(second, 'Table complète. Demande au bar d’ajouter une place.');
    await bar.staff('table', { id: '1', headcount: 6 });
    await second.click('[data-come-back]');
    await toast(second, 'Te revoilà, Max.');
    assert.equal(await second.locator('#goneBox').isVisible(), false);
    assert.deepEqual(await people(), [['Max', true], ['ZOE', true]]);

    // « Aucune » : la feuille se ferme et ne revient pas.
    const third = await (await browser(engine)).scan(url);
    await leave('ZOE');
    await third.fill('#firstName', 'Zoé');
    await third.click('#joinSubmit');
    await known(third);
    await photo(third, `${engine}-question-375`);
    await third.locator('.known-none').click();
    await third.waitForSelector('#sheet', { state: 'hidden' });
    await third.reload();
    await third.waitForSelector('#peopleList li');
    await until(async () => (await people()).some(([who]) => who === 'Zoé'), 'inscrite sans attendre');
    assert.equal(await third.locator('#sheet').isVisible(), false);
    assert.deepEqual(errors, []);
  });
}
