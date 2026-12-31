'use strict';
// Revenir et se faire reconnaître dans de vrais navigateurs (demande du propriétaire du
// 30 décembre 2026) : son scénario tel quel, un navigateur WebKit et un Chromium, puis
// la table et les petits écrans. RETOUR_PHOTOS=<dossier> garde une photo de chaque écran.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startBar } = require('./evening-bar');
const { findPlaywright, hasEngine, skipped } = require('./playwright-browser');

const playwright = findPlaywright();
const ENGINES = playwright ? ['webkit', 'chromium'].filter(name => hasEngine(playwright, name)) : [];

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
// La fiche tient à l'écran sans défiler ; chaque bouton se touche ; aucun champ n'a le curseur.
async function fits(page, box) {
  const seen = await page.evaluate(selector => {
    const panel = document.querySelector(selector), rect = panel.getBoundingClientRect();
    return { scroll: panel.scrollHeight - panel.clientHeight, top: rect.top, bottom: innerHeight - rect.bottom, over: document.documentElement.scrollWidth - innerWidth,
      small: [...panel.querySelectorAll('.btn')].filter(node => node.getClientRects().length && node.getBoundingClientRect().height < 43.5).length, focus: document.activeElement?.tagName };
  }, box);
  assert.ok(seen.scroll <= 1 && seen.top >= 0 && seen.bottom >= -0.5 && seen.over <= 0 && !seen.small && seen.focus !== 'INPUT', `${box} : ${JSON.stringify(seen)}`);
}
const plain = text => text.replace(/\s/g, ' ');
const asked = page => page.waitForSelector('#sheet:not([hidden]) #againYes');
const shows = (page, selector, text) => page.waitForFunction(([node, wanted]) => { const found = document.querySelector(node); return found.getClientRects().length > 0 && found.textContent.includes(wanted); }, [selector, text]);
// Une chanson demandée depuis cette page, avec ses témoins et sa clé.
async function choose(bar, context, page, who, song) {
  const person = (await bar.state()).people.find(p => p.name === who && p.active);
  const token = await page.evaluate(id => Object.entries(localStorage).filter(([key]) => key.startsWith('kfPeople')).map(([, value]) => JSON.parse(value)[id]).find(Boolean), person.id);
  const [, , table, access] = new URL(page.url()).pathname.split('/');
  const cookie = (await context.cookies()).map(item => `${item.name}=${item.value}`).join('; ');
  const answer = await bar.http('/api/table/song', { body: { table, access, personId: person.id, token, song }, headers: { cookie } });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return { table, access, token, cookie, id: person.id };
}
const titles = async (page, count) => { await page.waitForFunction(n => document.querySelectorAll('#peopleList [data-song-row]').length >= n, count); return page.locator('#peopleList [data-song-row]').allTextContents(); };

if (ENGINES.length < 2) skipped('Revenir et se faire reconnaître, écrans');
else {
  test('le scénario du propriétaire : JP, noté parti, revient par un autre navigateur, repart, revient par le premier', async t => {
    const { bar, browser, soloQr, people, leave, errors } = await setup(t, { autoplay: false }), [a, b, c] = bar.songs;
    const brave = await browser('webkit'), safari = await browser('chromium');
    let page = await brave.scan(await soloQr());
    await name(page, 'JP');
    await toast(page, 'Bienvenue, JP');
    for (const song of [a, b, c]) await choose(bar, brave, page, 'JP', song);
    await leave('JP');

    // Sa page restée ouverte : un bouton. Rechargée, elle ne le ramène pas toute seule.
    await shows(page, '#goneHeading', 'Le bar t’a noté parti.');
    await fits(page, '#goneBox');
    await photo(page, 'solo-note-parti');
    await page.click('[data-tab="catalog"]');
    await page.waitForSelector('#catalogAccessActions [data-come-back]');
    await photo(page, 'solo-note-parti-catalogue');
    await page.reload();
    await shows(page, '#goneHeading', 'Le bar t’a noté parti.');
    assert.deepEqual(await people(), [['JP', false]]);
    await page.click('#goneActions [data-come-back]');
    await toast(page, 'Te revoilà, JP.');
    await photo(page, 'solo-revenu');
    await titles(page, 2);
    await leave('JP');

    // Un nouveau QR sur le même navigateur : de retour, sans rien toucher.
    await page.close();
    page = await brave.scan(await soloQr());
    await toast(page, 'Te revoilà, JP.');
    assert.deepEqual(await people(), [['JP', true]]);
    await leave('JP');

    // Autre navigateur, même prénom : une seule question, à la place du refus.
    let other = await safari.scan(await soloQr());
    await name(other, 'jp');
    await asked(other);
    assert.match(plain(await other.textContent('#sheetPanel')), /JP est parti tout à l’heure\. C’est toi \?/);
    await fits(other, '#sheetPanel');
    await photo(other, 'cest-toi');
    await other.click('#againYes');
    await toast(other, 'Te revoilà, JP.');
    await other.waitForFunction(() => document.querySelector('#nameGate').hidden && document.querySelector('#tableName').textContent === 'JP');
    await titles(other, 2);
    assert.deepEqual(await people(), [['JP', true]], 'une seule ligne au bar');
    await leave('JP');

    // Le premier navigateur, un nouveau QR : la même question, la même place.
    await page.close();
    page = await brave.scan(await soloQr());
    await name(page, 'JP');
    await asked(page);
    await page.click('#againYes');
    await toast(page, 'Te revoilà, JP.');
    await leave('JP');

    // « Non » : l'initiale. Puis « Jean-Pierre » : une nouvelle personne, partie elle aussi.
    await other.close();
    other = await safari.scan(await soloQr());
    await name(other, 'JP');
    await asked(other);
    await other.locator('#sheetPanel [data-close-sheet]').click();
    await shows(other, '#nameGateError', 'Ajoute l’initiale');
    assert.equal(await other.locator('#nameGate').evaluate(node => node.inert), false);
    await photo(other, 'non-initiale');
    await name(other, 'Jean-Pierre');
    await toast(other, 'Bienvenue, Jean-Pierre');
    await leave('Jean-Pierre');

    // Le premier navigateur, un QR neuf : il revient.
    await page.close();
    page = await brave.scan(await soloQr());
    await toast(page, 'Te revoilà, JP.');
    await titles(page, 2);
    assert.deepEqual(await people(), [['JP', true], ['Jean-Pierre', false]]);
    assert.deepEqual(errors, []);
  });

  test('QR d’événement, icône de l’iPhone, puis un autre soir', async t => {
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

    // L'icône posée avant sa première chanson : d'autres témoins, la même personne.
    const at = await choose(bar, iphone, page, 'Eva', a);
    const icon = await browser('webkit');
    await icon.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
    const link = await bar.http('/api/table/phone/link', { body: { table: at.table, access: at.access, tokens: [at.token] }, headers: { cookie: at.cookie } });
    let app = await icon.scan(`${bar.base}/t/${at.table}/${at.access}?suite=${link.body.code}`);
    await app.waitForFunction(() => document.querySelector('#tableName').textContent === 'Eva');
    await bar.finished(a);
    await app.waitForSelector('#sungFilter:not([hidden])', { state: 'attached' });
    // Lancée par son icône, elle ne ramène personne toute seule.
    await leave('Eva');
    await app.close();
    app = await icon.scan(`${bar.base}/t/${at.table}/${at.access}`);
    await shows(app, '#goneHeading', 'Le bar t’a noté parti.');
    await app.click('#goneActions [data-come-back]');
    await toast(app, 'Te revoilà, Eva.');
    await app.close(); await page.close();

    // Un autre soir, le même navigateur, une page rouverte sans scanner : son prénom est écrit, un seul geste.
    await bar.newEvening();
    await iphone.addInitScript(() => sessionStorage.setItem(`kfOuverte:${location.pathname}${location.search}`, '1'));
    page = await iphone.scan(await soloQr());
    await page.waitForSelector('#nameGate:not([hidden])');
    assert.deepEqual([plain(await page.textContent('#nameGateTitle')), await page.inputValue('#nameGateInput')], ['Te revoilà !', 'Eva']);
    assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
    await photo(page, 'un-autre-soir');
    // Effacé, il reste effacé ; un autre prénom s'écrit comme avant.
    await page.fill('#nameGateInput', '');
    await page.waitForResponse(response => response.url().includes('/api/state'));
    assert.equal(await page.inputValue('#nameGateInput'), '');
    await name(page, 'Eva');
    await toast(page, 'Bienvenue, Eva');
    const friend = await (await browser('chromium')).scan(await soloQr());
    await friend.waitForSelector('#nameGate:not([hidden])');
    assert.deepEqual([plain(await friend.textContent('#nameGateTitle')), await friend.inputValue('#nameGateInput')], ['Bienvenue ! Quel est ton prénom ?', '']);
    assert.deepEqual(errors, []);
  });

  for (const engine of ENGINES) test(`à une table, 320 px en anglais et 375 px en français (${engine})`, async t => {
    const { bar, browser, people, leave, errors } = await setup(t, { minMs: 300 }), [a, b, c] = bar.songs;
    const at = await bar.table('1'), url = `${bar.base}/t/${at.table}/${at.access}`;
    const phone = await browser(engine);
    let page = await phone.scan(url);
    await page.waitForSelector('#joinForm');
    await page.fill('#firstName', 'Max');
    await page.click('#joinSubmit');
    await toast(page, 'Bienvenue, Max');
    await choose(bar, phone, page, 'Max', a);
    await bar.finished(a);
    for (const song of [b, c]) await choose(bar, phone, page, 'Max', song);
    await leave('Max');
    await shows(page, '#goneHeading', 'Le bar t’a noté parti.');
    assert.equal(await page.locator('#joinForm').isVisible(), true, 'quelqu’un d’autre peut s’inscrire');
    assert.equal(await page.inputValue('#firstName'), '');
    await photo(page, `${engine}-table-note-parti`);
    const lea = await bar.http('/api/table/person', { body: { ...at, name: 'Léa' } });
    assert.equal(lea.status, 200, JSON.stringify(lea.body));
    await bar.staff('table', { id: '1', headcount: 1 });
    await page.click('#goneActions [data-come-back]');
    await toast(page, 'Table complète. Demande au bar d’ajouter une place.');
    await bar.staff('table', { id: '1', headcount: 6 });
    // Le QR de la table rescanné : de retour, sans rien toucher.
    await page.close();
    page = await phone.scan(url);
    await toast(page, 'Te revoilà, Max.');
    await photo(page, `${engine}-table-revenu`);
    assert.equal(await page.locator('#goneBox').isVisible(), false);
    assert.deepEqual(await people(), [['Léa', true], ['Max', true]]);
    // Plus tard, sur cette page ouverte : jamais tout seul.
    await leave('Max');
    await shows(page, '#goneHeading', 'Le bar t’a noté parti.');
    await page.reload();
    await shows(page, '#goneHeading', 'Le bar t’a noté parti.');
    assert.deepEqual(await people(), [['Léa', true], ['Max', false]]);

    await bar.staff('table', { id: '1', headcount: 2 }); // complète, Max compris : c'est justement lui
    const small = await (await browser(engine, { width: 320, height: 568, locale: 'en-GB' })).scan(url);
    await small.waitForSelector('#joinForm');
    await small.fill('#firstName', 'max');
    await small.click('#joinSubmit');
    await asked(small);
    assert.match(await small.textContent('#sheetPanel'), /Max left earlier\. Is that you\?/);
    await fits(small, '#sheetPanel');
    await photo(small, `${engine}-cest-toi-320-en`);
    await small.click('#againYes');
    await toast(small, 'You’re back, Max.');
    assert.equal(await small.locator('#sungFilter').isVisible(), false, 'ses anciennes chansons ne se montrent pas ici');
    assert.deepEqual(await people(), [['Léa', true], ['Max', true]]);
    assert.deepEqual(errors, []);
  });
}
