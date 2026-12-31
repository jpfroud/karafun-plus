'use strict';
// « On te reconnaît la prochaine fois » dans de vrais navigateurs. Chromium : le vrai
// chemin, avec un téléphone virtuel qui garde les clés. WebKit : les écrans, avec un
// téléphone qui dit savoir le faire. CLE_PHOTOS=<dossier> garde une photo de chaque écran.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startBar, until } = require('./evening-bar');
const { startDemo } = require('./demo-server');
const { phoneKeys } = require('./phone-key');
const { findPlaywright, hasEngine, skipped } = require('./playwright-browser');

const playwright = findPlaywright();
const ENGINES = playwright ? ['webkit', 'chromium'].filter(name => hasEngine(playwright, name)) : [];
const photo = (page, name) => process.env.CLE_PHOTOS ? page.screenshot({ path: path.join(process.env.CLE_PHOTOS, `${name}.png`) }) : null;
const plain = text => text.replace(/\s/g, ' ').trim();
const toast = (page, text) => page.waitForFunction(wanted => { const node = document.querySelector('#toast'); return !node.hidden && node.textContent.includes(wanted); }, text);
const seen = (page, selector) => page.locator(selector).isVisible();

async function setup(t, engine) {
  const bar = await startBar(t, { autoplay: false }), errors = [], browser = await playwright[engine].launch();
  t.after(() => browser.close());
  const origin = `http://localhost:${bar.port}`;
  await bar.staff('settings', { baseUrl: origin });
  // Un navigateur à lui. Le même téléphone : les mêmes clés (`keys`) d'un navigateur à l'autre.
  async function phone({ width = 375, height = 667, locale = 'fr-FR', able = true, keys = [], ready = false } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, locale, ...(engine === 'webkit' ? {} : { hasTouch: true }) });
    if (engine === 'webkit' && able) await context.addInitScript(() => {
      const yes = async () => true;
      Object.defineProperty(window, 'PublicKeyCredential', { value: { isUserVerifyingPlatformAuthenticatorAvailable: yes, isConditionalMediationAvailable: yes }, configurable: true });
      const closed = () => Promise.reject(new DOMException('fermée', 'NotAllowedError'));
      Object.defineProperty(navigator, 'credentials', { value: { create: closed, get: options => options.mediation ? new Promise(() => {}) : closed() }, configurable: true });
      if (!window.isSecureContext) Object.defineProperty(window, 'isSecureContext', { value: true });
    });
    const self = { context, sessions: [] };
    self.scan = async url => {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      if (engine === 'chromium' && able) {
        const cdp = await context.newCDPSession(page);
        await cdp.send('WebAuthn.enable', { enableUI: false });
        const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: ready } });
        for (const credential of keys) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential });
        self.touch = enabled => cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled });
        // Ce que le téléphone garde, pour ses autres navigateurs.
        self.keep = async () => { keys.splice(0, keys.length, ...(await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials); };
      }
      await page.goto(url);
      return page;
    };
    return self;
  }
  const soloQr = async () => origin + new URL((await bar.staff('solo-invite', {})).url).href.replace(/^https?:\/\/[^/]+/, '');
  const people = async () => (await bar.state()).people.filter(p => !p.nameRequired).map(p => [p.name, p.active]).sort();
  const leave = async name => bar.staff('person/leave', { personId: (await bar.state()).people.find(p => p.name === name && p.active).id });
  return { bar, origin, phone, soloQr, people, leave, errors };
}
async function name(page, value) {
  await page.waitForSelector('#nameGate:not([hidden])');
  await page.fill('#nameGateInput', value);
  await page.click('#nameGateForm button[type=submit]');
  await toast(page, `Bienvenue, ${value}`);
}
// Une chanson demandée depuis cette page, avec ses témoins et sa clé de soirée.
async function choose(bar, phone, page, who, song) {
  const person = (await bar.state()).people.find(p => p.name === who && p.active);
  const token = await page.evaluate(id => Object.entries(localStorage).filter(([key]) => key.startsWith('kfPeople')).map(([, value]) => JSON.parse(value)[id]).find(Boolean), person.id);
  const [, , table, access] = new URL(page.url()).pathname.split('/');
  const cookie = (await phone.context.cookies()).map(item => `${item.name}=${item.value}`).join('; ');
  const answer = await bar.http('/api/table/song', { body: { table, access, personId: person.id, token, song }, headers: { cookie } });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}
const card = page => page.waitForSelector('#knownBox:not([hidden]) #knownYes');
// Deux boutons pareils, qui se touchent ; rien ne déborde ; aucun champ n'a le curseur.
async function fits(page) {
  const view = await page.evaluate(() => {
    const box = document.querySelector('#knownBox').getBoundingClientRect(), look = id => { const node = document.querySelector(id), css = getComputedStyle(node), rect = node.getBoundingClientRect();
      return [css.backgroundColor, css.color, css.borderColor, css.fontSize, Math.round(rect.width), Math.round(rect.height), Math.round(rect.top)]; };
    return { yes: look('#knownYes'), no: look('#knownNo'), top: box.top, bottom: innerHeight - box.bottom, over: document.documentElement.scrollWidth - innerWidth, focus: document.activeElement.tagName };
  });
  assert.deepEqual(view.yes, view.no);
  assert.ok(view.yes[5] >= 44 && view.over <= 0 && view.top >= 0 && view.focus !== 'INPUT', JSON.stringify(view));
}

if (ENGINES.length < 2) skipped('On te reconnaît la prochaine fois, écrans');
else {
  test('ses gestes : JP dit oui, est noté parti, revient par un autre navigateur sous un autre prénom, repart, revient par le premier, puis par un navigateur neuf', async t => {
    const { bar, phone, soloQr, people, leave, errors } = await setup(t, 'chromium'), [a, b] = bar.songs, keys = [];
    const brave = await phone({ keys }), safari = await phone({ keys });
    let page = await brave.scan(await soloQr());
    await name(page, 'JP');
    assert.equal(await seen(page, '#knownBox'), false, 'rien avant sa première chanson');
    await choose(bar, brave, page, 'JP', a);
    await card(page);
    // Fenêtre du téléphone fermée : pas une réponse, pas d'erreur.
    await page.evaluate(() => { const real = navigator.credentials.create.bind(navigator.credentials);
      navigator.credentials.create = async () => { navigator.credentials.create = real; window.closedOnce = true; throw new DOMException('fermée', 'NotAllowedError'); }; });
    await page.waitForFunction(() => document.querySelector('#toast').hidden);
    await page.click('#knownYes');
    await page.waitForFunction(() => window.closedOnce && !document.querySelector('#knownYes').disabled);
    assert.deepEqual([await seen(page, '#knownYes'), await seen(page, '#toast')], [true, false]);
    await brave.touch(true);
    await page.click('#knownYes');
    await page.waitForSelector('#knownDone:not([hidden])');
    assert.equal(plain(await page.textContent('#knownDone')), 'C’est fait. On te retrouve aussi sur un autre téléphone.');
    await page.waitForSelector('#knownBox', { state: 'hidden', timeout: 12000 });
    assert.equal(await seen(page, '#knownLine'), true);
    await brave.keep();
    assert.equal(keys.length, 1);
    await leave('JP');
    await page.close();

    // L'autre navigateur : il y écrit « Jean-Pierre », puis est noté parti.
    let other = await safari.scan(await soloQr());
    await name(other, 'Jean-Pierre');
    await leave('Jean-Pierre');
    await other.close();
    // Le premier, un QR neuf : de retour, sans rien toucher.
    page = await brave.scan(await soloQr());
    await toast(page, 'Te revoilà, JP.');
    await leave('JP');
    await page.close();
    assert.deepEqual(await people(), [['JP', false], ['Jean-Pierre', false]]);

    // Un navigateur neuf du même téléphone : le bouton, sans écrire son prénom.
    const third = await phone({ keys });
    other = await third.scan(await soloQr());
    await other.waitForSelector('#nameGate [data-known-find]:not([hidden])');
    assert.equal(await other.getAttribute('#nameGateInput', 'autocomplete'), 'given-name webauthn');
    assert.notEqual(await other.evaluate(() => document.activeElement.tagName), 'INPUT');
    await photo(other, '7-deja-venu-375');
    await third.touch(true);
    await other.click('#nameGate [data-known-find]');
    await toast(other, 'Te revoilà, JP.');
    assert.deepEqual(await people(), [['JP', true], ['Jean-Pierre', false]], 'la place neuve a disparu');
    assert.equal(await other.locator('#peopleList [data-song-row]').count(), 1);
    // La clé seule, au-dessus du clavier : le même retour, sans bouton.
    await leave('JP');
    await other.close();
    const fourth = await phone({ keys, ready: true });
    page = await fourth.scan(await soloQr());
    await toast(page, 'Te revoilà, JP.');

    // « Retirer » : la clé part du bar, les chansons restent.
    await page.click('#knownRemove');
    await toast(page, 'C’est retiré. Ici, un QR suffit toujours.');
    await page.waitForSelector('#knownLink:not([hidden])');
    assert.equal(await seen(page, '#knownBox'), false);
    // Le téléphone garde la vieille clé : dite simplement, puis son prénom.
    const fifth = await phone({ keys });
    await leave('JP');
    // Quelqu'un d'autre a une clé dans ce bar : le bouton reste proposé.
    const friend = await phone(), friendPage = await friend.scan(await soloQr());
    await name(friendPage, 'Léa');
    await choose(bar, friend, friendPage, 'Léa', b);
    await card(friendPage);
    await friend.touch(true);
    await friendPage.click('#knownYes');
    await friendPage.waitForSelector('#knownDone:not([hidden])');
    const late = await fifth.scan(await soloQr());
    await late.waitForSelector('#nameGate [data-known-find]:not([hidden])');
    await fifth.touch(true);
    await late.click('#nameGate [data-known-find]');
    await toast(late, 'On ne te retrouve pas sur ce téléphone. Donne ton prénom.');
    await name(late, 'Jean-Paul');
    assert.deepEqual(await people(), [['JP', false], ['Jean-Paul', true], ['Jean-Pierre', false], ['Léa', true]]);
    assert.deepEqual(errors, []);
  });

  // Ses gestes du 30 décembre 2026 : « Oui » dans un navigateur, puis « Oui » dans l'autre,
  // sous un autre prénom. Un gestionnaire de clés qui lit la liste refuse la deuxième ; un
  // autre l'ajoute sans rien dire, et la ligne visible y mène aussi.
  for (const [locale, respects] of [['fr-FR', true], ['en-GB', false]]) test(`déjà fait dans un autre navigateur : une seule personne (gestionnaire qui ${respects ? 'respecte' : 'ignore'} la liste, ${locale})`, async t => {
    const { bar, phone, soloQr, people, errors } = await setup(t, 'chromium'), [a, b] = bar.songs, keys = [], fr = locale === 'fr-FR', tag = fr ? 'fr' : 'en';
    const enter = async (page, who) => { await page.waitForSelector('#nameGate:not([hidden])'); await page.fill('#nameGateInput', who); await page.click('#nameGateForm button[type=submit]'); await toast(page, who); };
    const calm = page => page.waitForFunction(() => document.querySelector('#toast').hidden);
    // Deux autres d'abord : KaraFun est pris, leurs chansons attendent dans la file.
    for (const [i, who] of ['Zoé', 'Tom'].entries()) { const other = bar.phone(); await other.choose(await other.solo(who), bar.songs[4 + i]); }
    await until(async () => (await bar.state()).tracked.length, 'KaraFun occupé');
    const brave = await phone({ keys, locale }), first = await brave.scan(await soloQr());
    await enter(first, 'JP');
    await choose(bar, brave, first, 'JP', a);
    await card(first);
    assert.equal(await first.locator('#knownAsk [data-known-other]').isVisible(), false, 'personne d’autre n’a de clé ici');
    await brave.touch(true);
    await first.click('#knownYes');
    await first.waitForSelector('#knownDone:not([hidden])');
    await brave.keep();

    const safari = await phone({ keys, locale }), page = await safari.scan(await soloQr());
    await enter(page, 'Jean-Pierre');
    await choose(bar, safari, page, 'Jean-Pierre', b);
    await card(page);
    await page.waitForSelector('#knownAsk [data-known-other]:not([hidden])');
    await calm(page);
    await fits(page);
    await photo(page, `10-carte-avec-sa-ligne-${tag}`);
    await safari.touch(true);
    if (respects) {
      await page.click('#knownYes');
      await page.waitForSelector('#knownHere:not([hidden]) button');
      assert.equal(plain(await page.textContent('#knownHeading')), 'Ce téléphone est déjà connu ici.');
      await photo(page, `11-deja-connu-ici-${tag}`);
      await page.click('#knownHere button');
    } else {
      // « Oui » sans voir la ligne : une deuxième clé. La ligne reste, sous ses chansons.
      await page.evaluate(() => { const real = navigator.credentials.create.bind(navigator.credentials);
        navigator.credentials.create = ({ publicKey }) => real({ publicKey: { ...publicKey, excludeCredentials: [] } }); });
      await page.click('#knownYes');
      await page.waitForSelector('#knownDone:not([hidden])');
      await page.waitForSelector('#knownOther:not([hidden])', { timeout: 15000 });
      await page.locator('#knownOther').scrollIntoViewIfNeeded();
      await photo(page, `14-la-ligne-reste-${tag}`);
      // Il a les deux clés ; la demande ne nomme que celle de JP.
      await page.evaluate(() => { const real = navigator.credentials.get.bind(navigator.credentials);
        navigator.credentials.get = options => { window.named = (options.publicKey.allowCredentials || []).length; return real(options); }; });
      await page.click('#knownOther');
      await page.waitForFunction(() => window.named !== undefined);
      assert.equal(await page.evaluate(() => window.named), 1, 'la demande préparée avant sa deuxième clé ne sert plus');
    }
    await page.waitForSelector('#knownSame:not([hidden]) button');
    assert.equal(plain(await page.textContent('#knownHeading')), fr ? 'JP, c’est toi ?' : 'JP, is that you?');
    const box = await page.evaluate(() => { const { top, bottom } = document.querySelector('#knownBox').getBoundingClientRect(); return top >= 0 && bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth && document.activeElement.tagName !== 'INPUT'; });
    assert.equal(box, true, 'la question est à l’écran');
    await photo(page, `12-cest-toi-${tag}`);
    await page.reload();
    await page.click('#knownSame [data-known-same="yes"]');
    await page.waitForSelector('#knownDone:not([hidden])');
    assert.equal(plain(await page.textContent('#knownDone')), fr ? 'C’est fait. JP et Jean-Pierre ne font plus qu’une personne.' : 'Done. JP and Jean-Pierre are now one person.');
    await calm(page);
    await photo(page, `13-cest-fait-${tag}`);
    assert.deepEqual(await people(), [['Jean-Pierre', true], ['Tom', true], ['Zoé', true]]);
    await page.waitForFunction(() => document.querySelectorAll('#peopleList [data-song-row]').length === 2);
    // L'autre navigateur ouvert le dit, et ne tient plus personne.
    await first.waitForFunction(() => /autre téléphone|another phone/.test(document.body.innerText), null, { timeout: 20000 });
    await photo(first, `15-l-autre-navigateur-${tag}`);
    // Un QR neuf dans le premier : sa place y passe, sans prénom ni fenêtre du téléphone.
    await first.close();
    const again = await brave.scan(await soloQr());
    await toast(again, fr ? 'Te revoilà, Jean-Pierre.' : 'Jean-Pierre');
    assert.equal(await seen(again, '#nameGate'), false);
    await photo(again, `16-revenu-sans-rien-toucher-${tag}`);
    // Un QR de table dans l'autre : pareil.
    await page.close();
    const table = await bar.table('3'), last = await safari.scan(new URL(`/t/${table.table}/${table.access}`, page.url()).href);
    await last.waitForFunction(() => document.querySelectorAll('#peopleList [data-song-row]').length === 2);
    assert.deepEqual(await people(), [['Jean-Pierre', true], ['Tom', true], ['Zoé', true]]);
    assert.deepEqual(errors, []);
  });

  test('soirée fictive : la carte se voit et répond, rien n’est enregistré', async t => {
    const demo = await startDemo(38460), browser = await playwright.webkit.launch();
    t.after(async () => { await browser.close(); await demo.stop(); });
    const page = await (await browser.newContext({ viewport: { width: 375, height: 667 }, locale: 'fr-FR' })).newPage();
    page.setDefaultTimeout(15000);
    const asked = [];
    page.on('request', request => { if (request.url().includes('/known/')) asked.push(request.url()); });
    const id = (await demo.staff('/api/staff/state')).body.tables[0].id;
    await demo.staff('/api/staff/table', { id, headcount: 12 });
    await page.goto(demo.base + await demo.tablePath(id));
    await page.waitForSelector('#joinForm');
    await page.evaluate(() => { const [, , table, access] = location.pathname.split('/'); localStorage.setItem('kfOffer', `${decodeURIComponent(table)}:${access}`); });
    await page.reload();
    await page.fill('#firstName', 'Nino');
    await page.click('#joinSubmit');
    await toast(page, 'Nino');
    const song = await page.evaluate(async () => {
      const [, , table, access] = location.pathname.split('/'), kept = Object.entries(localStorage).find(([key]) => key.startsWith('kfPeople'))[1], [personId, token] = Object.entries(JSON.parse(kept))[0];
      const found = await (await fetch('/api/search?q=abba', { headers: { 'X-Table-Id': table, 'X-Table-Access': access } })).json();
      const body = JSON.stringify({ table: decodeURIComponent(table), access, personId, token, song: found[0] });
      const answer = await fetch('/api/table/song', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      return answer.ok ? 200 : answer.text();
    });
    assert.equal(song, 200);
    await card(page);
    await page.click('#knownYes');
    await page.waitForSelector('#knownDone:not([hidden])');
    assert.equal(plain(await page.textContent('#knownDone')), 'Soirée fictive : rien n’est enregistré dans ton téléphone.');
    assert.deepEqual(asked, []);
  });

  test('page cachée : plus aucune demande ; revenue à l’écran, elles reprennent', async t => {
    const { bar, phone, soloQr, origin, errors } = await setup(t, 'webkit'), mine = await phone(), asked = [];
    let page = await mine.scan(await soloQr());
    await name(page, 'JP');
    await page.evaluate(() => { const [, , table, access] = location.pathname.split('/'); localStorage.setItem('kfOffer', `${table}:${access}`); });
    page.on('request', request => { const { pathname } = new URL(request.url()); if (pathname.includes('/known/')) asked.push(pathname.split('/').pop()); });
    await page.reload();
    await choose(bar, mine, page, 'JP', bar.songs[0]);
    await card(page);
    await until(() => asked.includes('ask'), 'première demande');
    // L'heure avance de cinq minutes, page cachée ou non, puis deux relevés.
    const later = async (on, hidden) => {
      await on.evaluate(value => { Object.defineProperty(document, 'hidden', { get: () => value, configurable: true }); const real = Date.now.bind(Date); Date.now = () => real() + 5 * 60000; }, hidden);
      asked.length = 0;
      for (let i = 0; i < 2; i++) await on.waitForResponse(response => response.url().includes('/api/state'));
      await on.waitForTimeout(100);
    };
    await later(page, true);
    assert.deepEqual(asked, []);
    await later(page, false);
    assert.deepEqual(asked, ['ask']);
    await page.close();

    // Le même contrôle sur la case du prénom, dans un navigateur inconnu : il faut une clé dans ce bar.
    const friend = bar.phone(), lea = await friend.join('1', 'Léa');
    await friend.ok('/api/table/known/keep', { ...friend.who(lea), credential: phoneKeys({ origin }).create(await friend.ok('/api/table/known/ask', friend.who(lea))) });
    page = await (await phone()).scan(await soloQr());
    page.on('request', request => { const { pathname } = new URL(request.url()); if (pathname.includes('/known/')) asked.push(pathname.split('/').pop()); });
    await page.waitForSelector('#nameGate [data-known-find]:not([hidden])');
    await later(page, true);
    assert.deepEqual(asked, []);
    await later(page, false);
    assert.deepEqual(asked, ['look']);
    assert.deepEqual(errors, []);
  });

  for (const engine of ENGINES) test(`la carte : pastille, « Non merci », petit lien ; 375 et 320 (${engine})`, async t => {
    const { bar, phone, soloQr, origin, errors } = await setup(t, engine);
    for (const [index, [width, height, locale]] of [[375, 667, 'fr-FR'], [320, 568, 'fr-FR'], [320, 568, 'en-GB']].entries()) {
      const tag = `${engine}-${width}${locale === 'en-GB' ? '-en' : ''}`, mine = await phone({ width, height, locale });
      const at = await bar.table(String(index + 1)), page = await mine.scan(`${origin}/t/${at.table}/${at.access}`), who = `JP${index}`;
      await page.waitForSelector('#joinForm');
      await page.fill('#firstName', who);
      await page.click('#joinSubmit');
      await toast(page, who);
      await page.waitForFunction(() => document.querySelector('#toast').hidden);
      assert.equal(await seen(page, '#knownBox'), false);
      await photo(page, `1-pas-encore-${tag}`);
      // Il est dans le catalogue quand la carte arrive : une pastille, pas de changement d'onglet.
      await page.click('[data-tab="catalog"]');
      await choose(bar, mine, page, who, bar.songs[index]);
      // Sur WebKit, les notifications se proposent aussi : elles d'abord, la carte ensuite.
      if (engine === 'webkit') {
        await page.waitForResponse(response => response.url().includes('/api/state'));
        assert.equal(await seen(page, '#navTableBadge'), false, 'une proposition à la fois');
        await page.evaluate(place => localStorage.setItem('kfOffer', place), `${at.table}:${at.access}`);
      }
      await page.waitForSelector('#navTableBadge:not([hidden])');
      assert.equal(await page.textContent('#navTableBadge'), '1');
      assert.match(await page.getAttribute('#nav-table', 'aria-label'), locale === 'en-GB' ? /one question/ : /une question/);
      assert.equal(await page.getAttribute('#nav-catalog', 'aria-selected'), 'true');
      await photo(page, `3-autre-onglet-${tag}`);
      await page.click('#nav-table');
      await card(page);
      assert.equal(await seen(page, '#navTableBadge'), false);
      assert.match(plain(await page.textContent('#knownHeading')), new RegExp(`${who} \\?|${who}\\?`));
      await fits(page);
      await photo(page, `2-proposee-${tag}`);
      // Rechargée : elle attend toujours.
      await page.reload();
      await card(page);
      await page.click('#knownNo');
      await page.waitForSelector('#knownLink:not([hidden])');
      assert.equal(await seen(page, '#knownBox'), false);
      await page.locator('#knownLink').scrollIntoViewIfNeeded();
      await photo(page, `5-refusee-${tag}`);
      await page.reload();
      await page.waitForSelector('#knownLink:not([hidden])');
      assert.equal(await seen(page, '#knownBox'), false, 'refusé pour de bon');
      if (engine === 'chromium') {
        await mine.touch(true);
        await page.click('#knownLink');
        await toast(page, locale === 'en-GB' ? 'Done.' : 'C’est fait.');
        assert.equal(await seen(page, '#knownBox'), false);
        // Retirée, puis la carte de nouveau, comme sur un téléphone neuf.
        await page.click('#knownRemove');
        await page.waitForSelector('#knownLink:not([hidden])');
        await page.evaluate(() => { localStorage.removeItem('kfKnown'); scrollTo(0, 0); });
        await page.reload();
        await card(page);
        await page.waitForFunction(() => document.querySelector('#toast').hidden);
        await page.click('#knownYes');
        await page.waitForSelector('#knownDone:not([hidden])');
        await photo(page, `4-acceptee-${tag}`);
        await page.waitForSelector('#knownBox', { state: 'hidden', timeout: 12000 });
        await page.locator('#knownLine').scrollIntoViewIfNeeded();
        await photo(page, `6-deja-acceptee-${tag}`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 0), true);
      await mine.context.close();
    }
    // Un navigateur qui ne sait pas le faire : rien.
    const old = await phone({ able: false }), page = await old.scan(await soloQr());
    await page.waitForSelector('#nameGate:not([hidden])');
    if (engine === 'webkit') {
      await name(page, 'Ancien');
      await choose(bar, old, page, 'Ancien', bar.songs[3]);
      await until(async () => (await page.locator('#peopleList [data-song-row]').count()) > 0, 'sa chanson à l’écran');
      assert.deepEqual([await seen(page, '#knownBox'), await seen(page, '#knownLink')], [false, false]);
    }
    assert.deepEqual(errors, []);
  });
}
