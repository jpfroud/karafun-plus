'use strict';
// Scanner un QR dans l'application posée sur l'écran d'accueil (demande du
// gérant du 26 décembre 2026), de bout en bout : vrais serveurs, vraie page, et
// un vrai QR filmé par la fausse caméra de Chromium, qui rejoue un fichier. Deux
// bars, donc deux files : l'autre bar répond en https, relayé par l'essai.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');
const QRCode = require('qrcode');
const { startDemo } = require('./demo-server');
const { loadPlaywright, skipped } = require('./playwright-browser');

const OTHER_BAR = 'https://autre-bar.example.test';
const NOT_KARAOKE = 'Ce n’est pas le QR d’un karaoké.';
const chromium = loadPlaywright();
let folder, here, other;
const browsers = [];

before(async () => {
  if (!chromium) return;
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-scan-'));
  here = await startDemo(3390);
  other = await startDemo(3400);
  for (const bar of [here, other]) await bar.staff('/api/staff/tables-create', { count: 2, headcount: 6 });
  await here.staff('/api/staff/bar', { name: 'Le Comptoir du Port' });
  await other.staff('/api/staff/bar', { name: 'Chez <Zoé>' });
});
after(async () => {
  for (const browser of browsers) await browser.close();
  await Promise.all([here, other].filter(Boolean).map(bar => bar.stop()));
  if (folder) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
});

// Ce que voit une caméra devant un QR posé sur une table : de travers, gris sur
// gris, dans une image Y4M que Chromium rejoue sans fin.
function film(text, name) {
  const { modules: { size, data } } = QRCode.create(text), [width, height] = [640, 480];
  const luma = Buffer.alloc(width * height), scale = 300 / size, [cos, sin] = [Math.cos(0.2), Math.sin(0.2)];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [dx, dy] = [x - width / 2, y - height / 2];
      const [column, row] = [(dx * cos + dy * sin) / scale + size / 2, (dy * cos - dx * sin) / scale + size / 2].map(Math.floor);
      const paper = column >= -4 && row >= -4 && column < size + 4 && row < size + 4;
      const dark = column >= 0 && row >= 0 && column < size && row < size && data[row * size + column];
      luma[y * width + x] = dark ? 60 : paper ? 190 : 110;
    }
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, Buffer.alloc(width * height / 2, 128)]);
  const file = path.join(folder, `${name}.y4m`);
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420mpeg2\n`), ...Array(10).fill(frame)]));
  return file;
}

// L'icône d'un iPhone : page neuve, sans lecteur de QR du navigateur. `video` :
// ce que la caméra filme ; sans lui, elle est refusée, ou absente (`camera: false`).
async function icon({ video, camera = true, reader = '', standalone = true } = {}) {
  // Chromium complet : sa version allégée n'a pas de caméra.
  const browser = await chromium.launch({ channel: 'chromium', args: [
    ...(camera ? ['--use-fake-device-for-media-stream'] : []), ...(video ? [`--use-file-for-fake-video-capture=${video}`] : [])] });
  browsers.push(browser);
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'fr-FR' });
  if (video) await phone.grantPermissions(['camera'], { origin: `http://localhost:${here.port}` });
  await phone.addInitScript(({ native, iPhone, none }) => {
    if (iPhone) navigator.standalone = true;
    delete window.BarcodeDetector;
    if (native) window.BarcodeDetector = class { static async getSupportedFormats() { return ['qr_code']; } async detect() { if (native === 'panne') throw new Error('service absent'); return [{ rawValue: native }]; } };
    // La vraie caméra, seulement notée : l'essai regarde si elle s'éteint.
    window.streams = [];
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async options => {
      // Un PC d'essai peut avoir une vraie webcam : absente ici quand même.
      if (none) throw new DOMException('Requested device not found', 'NotFoundError');
      const stream = await ask(options); window.streams.push(stream); return stream; };
  }, { native: reader, iPhone: standalone, none: !camera });
  await phone.route(`${OTHER_BAR}/**`, async route => {
    const { pathname, search } = new URL(route.request().url());
    const answer = await fetch(`${other.base}${pathname}${search}`);
    await route.fulfill({ status: answer.status, contentType: answer.headers.get('content-type'), body: Buffer.from(await answer.arrayBuffer()) });
  });
  const page = await phone.newPage();
  page.setDefaultTimeout(15000);
  page.asked = [];
  page.on('request', request => page.asked.push(new URL(request.url()).pathname));
  return page;
}
const url = (bar, table) => `http://localhost:${bar.port}${table}`;
const DEAD = `/t/1/${'x'.repeat(22)}`; // adresse d'un autre soir, gardée par l'icône
const says = (page, words) => page.waitForFunction(text => document.querySelector('#scanText')?.textContent === text, words);
const lights = page => page.evaluate(() => window.streams.map(stream => stream.getTracks().some(track => track.readyState === 'live')));
const photo = async (page, text) => page.setInputFiles('#scanFile', { name: 'qr.png', mimeType: 'image/png', buffer: await QRCode.toBuffer(text, { width: 500 }) });

test('même bar, autre soir : le QR filmé ouvre la table dans l’application, et l’icône y revient ensuite', async () => {
  if (!chromium) return skipped('QR scanné dans l’application');
  const tonight = await here.tablePath('2');
  const page = await icon({ video: film(url(here, tonight), 'ce-soir') });
  await page.goto(url(here, DEAD));
  await page.waitForSelector('#fatalBox');
  assert.match(await page.textContent('#fatalHint'), /Scanne le QR de ta table : elle s’ouvre ici\. Dans un autre bar, son QR ouvre sa propre page\./);
  assert.equal(page.asked.some(name => name.startsWith('/qr/')), false, 'le lecteur ne se charge qu’au scan');
  await page.click('#fatalScan');
  await page.waitForURL(url(here, tonight));
  assert.deepEqual(['/qr/decode.js', '/qr/index.js'].map(name => page.asked.includes(name)), [true, true]);
  await page.fill('#firstName', 'Alice');
  await page.click('#joinSubmit');
  await page.waitForSelector('#peopleList .person-name');
  await page.goto(url(here, DEAD));
  await page.waitForURL(url(here, tonight));
  await page.waitForSelector('#peopleList .person-name');
  assert.deepEqual(await page.locator('#peopleList .person-name').allTextContents(), ['Alice']);
});

test('autre bar : adresse montrée, jamais ouverte d’office ; sa page s’ouvre dans le navigateur et porte son nom', async () => {
  if (!chromium) return skipped('QR d’un autre bar');
  const link = `${OTHER_BAR}${await other.tablePath('1')}`;
  const video = film(link, 'autre-bar');
  const page = await icon({ video });
  await page.goto(url(here, DEAD));
  await page.click('#fatalScan');
  await page.waitForSelector('#scanOpen');
  assert.deepEqual([await page.textContent('#scanAddress'), await page.getAttribute('#scanOpen', 'href'), await page.getAttribute('#scanOpen', 'target')],
    ['autre-bar.example.test', `x-safari-${link}`, null], 'iPhone : dans Safari, pas dans l’application');
  assert.equal(page.url(), url(here, DEAD));
  assert.deepEqual(await lights(page), [false], 'caméra éteinte');

  const android = await icon({ video, standalone: false });
  await android.goto(url(here, await here.tablePath('1')));
  assert.equal(await android.isVisible('#scanLink'), false, 'dans un navigateur : rien de plus');
  await android.addInitScript(() => {
    const ask = window.matchMedia.bind(window);
    window.matchMedia = query => query === '(display-mode: standalone)' ? { matches: true } : ask(query);
  });
  await android.reload();
  await android.fill('#firstName', 'Bob');
  await android.click('#joinSubmit');
  await android.click('#scanLink');
  await android.waitForSelector('#scanOpen');
  const [opened] = await Promise.all([android.context().waitForEvent('page'), android.click('#scanOpen')]);
  await opened.waitForSelector('#firstName');
  assert.equal(opened.url(), link);
  assert.equal(await opened.getAttribute('meta[name="apple-mobile-web-app-title"]', 'content'), 'Chez <Zoé>');
});

test('caméra éteinte dès qu’on ferme, qu’on revient en arrière ou que la page passe derrière', async () => {
  if (!chromium) return skipped('Caméra éteinte');
  const page = await icon({ video: film('https://example.test/menu', 'menu') });
  await page.goto(url(here, DEAD));
  await page.click('#fatalScan');
  await says(page, NOT_KARAOKE);
  assert.deepEqual(await lights(page), [true], 'un autre QR n’arrête pas la lecture');
  await page.click('#sheet [data-close-sheet]');
  assert.deepEqual(await lights(page), [false]);
  await page.click('#fatalScan');
  await says(page, NOT_KARAOKE);
  await page.goBack({ waitUntil: 'commit' }).catch(() => { /* même page */ });
  await page.waitForSelector('#sheet', { state: 'hidden' });
  assert.deepEqual([await lights(page), page.url()], [[false, false], url(here, DEAD)], 'Retour ferme le lecteur, pas l’application');
  await page.click('#fatalScan');
  await says(page, NOT_KARAOKE);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await says(page, 'La caméra est arrêtée.');
  assert.deepEqual(await lights(page), [false, false, false]);
  await page.click('#scanAgain');
  await says(page, NOT_KARAOKE);
  assert.deepEqual(await lights(page), [false, false, false, true]);
});

test('table fermée, suivi en attente : la page relue toutes les 4 s ne ferme pas le lecteur', async () => {
  if (!chromium) return skipped('Lecteur sur une table fermée');
  const page = await icon({ video: film('https://example.test/menu', 'table-fermee') });
  await page.goto(url(here, await here.tablePath('1')));
  await page.fill('#firstName', 'Chloé');
  await page.click('#joinSubmit');
  await page.waitForSelector('#peopleList .person-name');
  const personId = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem(Object.keys(localStorage).find(key => key.startsWith('kfPeople:1:')))))[0]);
  await page.route('**/api/table/person/follow', route => route.abort());
  await page.route('**/api/state?*', route => route.fulfill({ json: { relocated: [{ personId, name: 'Chloé', table: { id: '5', name: 'Table 5', individual: false } }], tableClosed: true } }));
  await page.click('#fatalScan');
  await says(page, NOT_KARAOKE);
  for (let reading = 0; reading < 2; reading++) await page.waitForResponse(/\/api\/state\?/);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
  assert.deepEqual([await page.isVisible('#sheet'), await lights(page)], [true, [true]]);
});

test('caméra refusée : la photo du QR ouvre tous les QR du bar ; un QR piégé ou d’un autre genre n’ouvre rien', async () => {
  if (!chromium) return skipped('Photo du QR');
  const tonight = await here.tablePath('2'), secret = tonight.split('/').pop(), port = here.port;
  const page = await icon();
  await page.goto(url(here, DEAD));
  await page.click('#fatalScan');
  await says(page, 'La caméra est refusée. Prends le QR en photo, ou scanne-le avec l’appareil photo de ton téléphone.');
  await page.setInputFiles('#scanFile', { name: 'chat.png', mimeType: 'image/png', buffer: fs.readFileSync(path.join(__dirname, '..', 'public', 'icon-192.png')) });
  await says(page, 'Aucun QR lisible sur cette photo. Rapproche-toi et recommence.');
  for (const trap of [`https://localhost:${port}@ailleurs.example.test${tonight}`, `http://ailleurs.example.test${tonight}`, `javascript:alert(1)//t/1/${secret}`,
    `https://ailleurs.example.test/connexion?suite=/t/1/${secret}`, `http://localhost:${port}/staff?key=x`, `http://localhost:${port}/t/2`, 'WIFI:S:Bar;T:WPA;P:secret;;', '12345']) {
    await page.evaluate(() => { document.querySelector('#scanText').textContent = ''; });
    await photo(page, trap);
    await says(page, NOT_KARAOKE);
  }
  assert.equal(page.url(), url(here, DEAD));
  for (const query of ['?invitation=abc', '?evenement=abc', '?reprise=abc']) {
    await page.goto(url(here, DEAD));
    await page.click('#fatalScan');
    const asked = page.waitForRequest(request => request.url() === url(here, tonight) + query);
    await photo(page, url(here, tonight) + query);
    await asked;
    await page.waitForURL(address => address.pathname === tonight);
  }
});

test('téléphone sans caméra : la page le dit', async () => {
  if (!chromium) return skipped('Téléphone sans caméra');
  const page = await icon({ camera: false });
  await page.goto(url(here, DEAD));
  await page.click('#fatalScan');
  await says(page, 'Aucune caméra ici. Prends le QR en photo, ou scanne-le avec l’appareil photo de ton téléphone.');
});

test('Android : le lecteur du téléphone sert d’abord ; en panne, le nôtre prend la suite', async () => {
  if (!chromium) return skipped('Lecteur de QR du téléphone');
  const tonight = await here.tablePath('2');
  const page = await icon({ video: film('sans importance', 'android'), reader: url(here, tonight) });
  await page.goto(url(here, DEAD));
  await page.click('#fatalScan');
  await page.waitForURL(url(here, tonight));
  assert.equal(page.asked.some(name => name.startsWith('/qr/')), false, 'le nôtre ne se charge pas');

  const broken = await icon({ video: film(url(here, tonight), 'panne'), reader: 'panne' });
  await broken.goto(url(here, DEAD));
  await broken.click('#fatalScan');
  await broken.waitForURL(url(here, tonight));
});

test('lecteur jamais arrivé : la page le dit, et réessaie', async () => {
  if (!chromium) return skipped('Lecteur de QR absent');
  const tonight = await here.tablePath('2');
  const page = await icon({ video: film(url(here, tonight), 'coupure') });
  await page.route('**/qr/decode.js*', route => route.abort());
  await page.goto(url(here, DEAD));
  await page.click('#fatalScan');
  await says(page, 'Le lecteur de QR ne s’est pas chargé. Vérifie ta connexion et réessaie, ou scanne le QR avec l’appareil photo de ton téléphone.');
  assert.deepEqual(await lights(page), [false]);
  await page.unroute('**/qr/decode.js*');
  await page.click('#scanAgain');
  await page.waitForURL(url(here, tonight));
});

test('l’icône porte le nom du bar, et rien d’autre du manifeste ne change', async t => {
  const bar = here || await startDemo(3390);
  if (!here) { t.after(() => bar.stop()); await bar.staff('/api/staff/bar', { name: 'Le Comptoir du Port' }); }
  const read = async () => ({ page: await (await fetch(`${bar.base}${DEAD}`)).text(), manifest: await (await fetch(`${bar.base}/manifest.webmanifest`)).json() });
  const plain = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'manifest.webmanifest'), 'utf8'));
  const named = await read();
  assert.match(named.page, /<meta name="apple-mobile-web-app-title" content="Comptoir du Port">/, 'trop long pour une icône : sans son article');
  assert.deepEqual(named.manifest, { ...plain, name: 'Le Comptoir du Port', short_name: 'Comptoir du Port' });
  for (const [name, title] of [['Le 12', 'Le 12'], ['Chez "Zoé" & <Bob>', 'Chez &#34;Zoé&#34; &#38; &#60;Bob&#62;'], ['', 'Karaoké']]) {
    await bar.staff('/api/staff/bar', { name });
    const { page, manifest } = await read();
    assert.ok(page.includes(`<meta name="apple-mobile-web-app-title" content="${title}">`), name);
    assert.deepEqual(manifest, name ? { ...plain, name, short_name: name } : plain);
  }
});
