'use strict';
// Un scan suffit, dans de vrais navigateurs, à la largeur d'un téléphone : ce que voit la
// personne, sans rien écrire ni toucher. ENTREE_PHOTOS=<dossier> garde une photo des écrans.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startBar } = require('./evening-bar');
const { findPlaywright, hasEngine, skipped } = require('./playwright-browser');

const playwright = findPlaywright();
const plain = text => text.replace(/\s/g, ' ').trim();

if (!playwright) skipped('Entrée directe');
else for (const engine of ['chromium', 'webkit'].filter(name => hasEngine(playwright, name))) {
  test(`un scan suffit (${engine})`, async t => {
    const bar = await startBar(t, { autoplay: false }), browser = await playwright[engine].launch(), errors = [];
    t.after(() => browser.close());
    await bar.staff('settings', { baseUrl: bar.base });
    const phone = () => browser.newContext({ viewport: { width: 375, height: 667 }, locale: 'fr-FR' });
    // Ce qui s'est affiché, même un instant : fenêtre du prénom, champ, bouton.
    const scan = async (context, url) => {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        window.asked = [];
        const look = () => {
          for (const id of ['nameGate', 'joinForm', 'goneActions']) if (document.getElementById(id)?.getClientRects().length && !window.asked.includes(id) && window.watching) window.asked.push(id);
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
        window.watching = true;
      });
      await page.goto(url);
      return page;
    };
    const arrived = async (page, text) => {
      await page.waitForFunction(wanted => document.querySelector('#arrivedText')?.textContent.replace(/\s/g, ' ') === wanted, text);
      assert.deepEqual(await page.evaluate(() => window.asked), [], `rien demandé : ${text}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)), true);
    };
    const photo = (page, name) => process.env.ENTREE_PHOTOS ? page.screenshot({ path: path.join(process.env.ENTREE_PHOTOS, `${engine}-${name}.png`) }) : null;
    const soloQr = async () => (await bar.staff('solo-invite', {})).url;
    const tableQr = async id => { const at = await bar.table(id); return `${bar.base}/t/${at.table}/${at.access}`; };
    const people = async () => (await bar.state()).people.filter(p => !p.nameRequired).map(p => [p.name, p.tableId, p.active]).sort();

    // Premier soir : inscrit, rien chanté.
    const jp = await phone();
    let page = await scan(jp, await soloQr());
    await page.waitForSelector('#nameGate:not([hidden])');
    await page.fill('#nameGateInput', 'JP');
    await page.click('#nameGateForm button[type=submit]');
    await page.waitForFunction(() => !document.querySelector('#toast').hidden);
    assert.equal(await page.locator('#arrivedBox').isVisible(), false);
    await page.waitForSelector('#keptLine:not([hidden])');
    await page.close();

    // Soirée suivante : un scan. Puis la table, le même soir.
    await bar.newEvening();
    page = await scan(jp, await soloQr());
    await arrived(page, 'Te revoilà, JP.');
    await photo(page, 'solo');
    const table = await scan(jp, await tableQr('1'));
    await arrived(table, 'Te revoilà, JP. Tu es à la Table 1.');
    assert.deepEqual(await people(), [['JP', '1', true]]);
    await photo(table, 'table');
    // « Ce n'est pas toi ? » : comme avant, prénom vide.
    await table.click('#arrivedNot');
    await table.waitForSelector('#joinForm:not([hidden])');
    assert.equal(await table.inputValue('#firstName'), '');
    assert.deepEqual(await people(), [['JP', 'Comptoir', true]]);
    await photo(table, 'pas-toi');
    await table.close(); await page.close();

    // « Ce n'est pas toi ? » sur une place « En solo » neuve.
    await bar.newEvening();
    page = await scan(jp, await soloQr());
    await arrived(page, 'Te revoilà, JP.');
    await page.click('#arrivedNot');
    await page.waitForSelector('#nameGate:not([hidden])');
    assert.equal(await page.inputValue('#nameGateInput'), '');
    await page.close();

    // Touché par erreur : à une table, il scanne « En solo », dit non, puis redonne son prénom.
    await bar.newEvening();
    page = await scan(jp, await tableQr('1'));
    await arrived(page, 'Te revoilà, JP.');
    await page.close();
    page = await scan(jp, await soloQr());
    await arrived(page, 'Te revoilà, JP. Tu es en solo.');
    await page.click('#arrivedNot');
    await page.waitForSelector('#nameGate:not([hidden])');
    await page.fill('#nameGateInput', 'JP');
    await page.click('#nameGateForm button[type=submit]');
    await page.waitForFunction(() => document.querySelector('#tableName').textContent === 'JP');
    assert.deepEqual(await people(), [['JP', 'Comptoir', true]]);
    await page.close();

    // Un QR de table imprimé une seule fois.
    await bar.newEvening();
    const { places } = await bar.staff('lasting-qr', { names: ['Terrasse'], count: 0, places: 4 });
    const printed = (await bar.staff('lasting-qr')).tables[0].url;
    page = await scan(jp, bar.base + new URL(printed).pathname);
    await page.waitForURL(/\/t\/Terrasse\//);
    await arrived(page, 'Te revoilà, JP.');
    assert.equal(places, 4);
    await page.close();

    // Rechargé, rouvert avec ses onglets : la page d'aujourd'hui, prénom écrit, un bouton.
    await bar.newEvening();
    const at = await tableQr('2');
    page = await jp.newPage();
    await page.route(/known\/back/, route => route.abort());
    await page.addInitScript(() => sessionStorage.setItem(`kfOuverte:${location.pathname}${location.search}`, '1'));
    await page.goto(at);
    await page.waitForSelector('#joinForm:not([hidden])');
    assert.equal(await page.inputValue('#firstName'), 'JP');
    assert.equal(plain(await page.textContent('#joinHeading')), 'Te revoilà !');
    assert.deepEqual(await people(), []);
    await page.close();

    // Table complète : le message d'aujourd'hui ; une place se libère, il entre sans rien toucher.
    await bar.staff('table', { id: '3', headcount: 1 });
    const three = new URL((await bar.state()).tables.find(x => x.id === '3').url), full = { table: '3', access: three.pathname.split('/').pop() };
    await bar.phone().ok('/api/table/person', { ...full, name: 'Ana' });
    page = await scan(jp, `${bar.base}${three.pathname}`);
    await page.waitForSelector('#firstName');
    await page.waitForFunction(() => /compl/i.test(document.querySelector('#tab-table').innerText));
    await photo(page, 'complete');
    assert.deepEqual(await people(), [['Ana', '3', true]]);
    await bar.staff('table', { id: '3', headcount: 2 });
    await page.waitForSelector('#arrivedBox:not([hidden])');
    assert.deepEqual(await people(), [['Ana', '3', true], ['JP', '3', true]]);
    await page.close();

    // Une chanson chantée un autre soir : « Mes chansons déjà chantées » depuis l'accueil.
    await bar.newEvening();
    bar.fake.state(); // rien n'est lancé ici : la chanson vient du fichier du bar.
    const { createSungSongs } = require('../lib/sung-songs');
    const { createHash } = require('node:crypto');
    const device = (await jp.cookies()).find(item => item.name === 'karaoke_device').value;
    await bar.stop();
    createSungSongs({ dir: path.join(bar.dir, 'data', 'deja-chantees'), disk: require('node:fs') }).add(createHash('sha256').update(device).digest('hex'), { ...bar.songs[0], at: Date.now() - 864e5 }, 'JP');
    await bar.start();
    page = await scan(jp, await soloQr());
    await arrived(page, 'Te revoilà, JP.');
    await page.waitForSelector('#sungHome:not([hidden])');
    await photo(page, 'chansons');
    await page.click('#sungHome');
    await page.waitForFunction(title => document.querySelector('#tab-catalog').innerText.includes(title), bar.songs[0].title);
    await photo(page, 'liste');
    assert.deepEqual(errors, []);
  });
}
