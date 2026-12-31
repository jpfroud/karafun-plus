'use strict';
// QR de table imprimés une seule fois, dans un vrai navigateur : la page
// d'impression qui les prépare, le scan qui mène à la table sans une étape de
// plus, la page d'une soirée fermée qui s'ouvre toute seule, et le lecteur de
// l'application installée.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const QRCode = require('qrcode');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { startDemo } = require('./demo-server');
const { loadPlaywright, skipped } = require('./playwright-browser');

const chromium = loadPlaywright();
const PHONE = { viewport: { width: 390, height: 844 }, locale: 'fr-FR' };
async function browserFor(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  return async (options = {}) => {
    const context = await browser.newContext(options), page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.problems = [];
    page.on('pageerror', error => page.problems.push(error.message));
    page.posts = [];
    page.on('request', request => { if (request.method() === 'POST') page.posts.push(new URL(request.url()).pathname); });
    return page;
  };
}
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test('page « Imprimer » : préparer, nommer, choisir quoi imprimer, renouveler ; le scan mène à la table', async t => {
  if (!chromium) return skipped('QR imprimés une seule fois');
  const bar = await startDemo(3730), open = await browserFor(t);
  t.after(() => bar.stop());
  await bar.staff('/api/staff/tables-create', { count: 2, headcount: 6 });
  const phoneUrl = pathname => `http://localhost:${bar.port}${pathname}`;
  const cards = page => page.locator('#grid .card h2').allTextContents();
  const print = await open({ viewport: { width: 390, height: 844 }, locale: 'fr-FR' });
  await print.goto(`${bar.base}/print?key=${bar.key}`);
  await print.locator('#lastingTitle', { hasText: 'Imprime tes QR une seule fois' }).waitFor();
  // Le bar qui n'y touche pas : ses QR du soir, comme avant.
  assert.deepEqual(await cards(print), ['Table 1', 'Table 2']);
  assert.equal(await print.isVisible('#which'), false);
  // Sur le papier, les QR seuls : l'avis vert reste à l'écran.
  await print.evaluate(() => document.getElementById('accessNotice').classList.add('public'));
  assert.equal(await print.isVisible('#accessNotice'), true);
  await print.emulateMedia({ media: 'print' });
  assert.equal(await print.isVisible('#accessNotice'), false);
  await print.emulateMedia({ media: 'screen' });
  assert.ok(await fits(print));
  await print.fill('#lastingCount', '4');
  await print.fill('#lastingPlaces', '5');
  await print.click('#lastingSave');
  await print.locator('#lastingTitle', { hasText: 'Tes QR sont prêts pour toutes les soirées' }).waitFor();
  assert.deepEqual(await cards(print), ['Table 1', 'Table 2', 'Table 3', 'Table 4']);
  assert.deepEqual([await print.isDisabled('#printBtn'), await fits(print)], [true, true], 'l’accès se vérifie avant d’imprimer');
  await print.check('#confirmAccess');
  assert.equal(await print.isDisabled('#printBtn'), false);
  await print.waitForFunction(() => [...document.querySelectorAll('#grid img')].every(img => img.complete && img.naturalWidth > 0));
  await print.emulateMedia({ media: 'print' });
  for (const hidden of ['#lasting', '#which', '#printBtn']) assert.equal(await print.isVisible(hidden), false, `${hidden} ne s’imprime pas`);
  assert.equal(await print.locator('#grid .card').first().isVisible(), true);
  await print.emulateMedia({ media: 'screen' });
  await print.click('#showTonight');
  assert.deepEqual([await cards(print), await print.isDisabled('#printBtn')], [['Table 1', 'Table 2'], true]);
  await print.click('#showLasting');
  // La liste : une table renommée perd son QR, le bar le confirme.
  const second = await print.locator('#grid .url').nth(1).textContent();
  await print.click('#lastingSummary');
  assert.equal(await print.inputValue('#lastingNames'), 'Table 1\nTable 2\nTable 3\nTable 4');
  await print.fill('#lastingNames', 'Table 1\nTable 2\nTerrasse');
  const asked = [];
  print.on('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });
  await print.click('#lastingSave');
  await print.locator('#grid .card h2', { hasText: 'Terrasse' }).waitFor();
  assert.deepEqual([await cards(print), await print.locator('#grid .url').nth(1).textContent()], [['Table 1', 'Table 2', 'Terrasse'], second]);
  assert.match(asked[0], /^Les QR imprimés de ces tables ne marcheront plus : Table 3, Table 4\./);
  await print.click('#lastingSummary');
  await print.fill('#lastingNames', 'Table 1\ntable 1');
  await print.click('#lastingSave');
  await print.locator('#lastingProblem', { hasText: '« Table 1 » est deux fois dans la liste.' }).waitFor();

  // Un client : il scanne, il est sur la page de sa table. Rien à toucher.
  const terrace = new URL(await print.locator('#grid .url').nth(2).textContent()).pathname;
  const guest = await open(PHONE);
  await guest.goto(phoneUrl(terrace));
  await guest.waitForURL(/\/t\/Terrasse\//);
  await guest.waitForSelector('#firstName');
  const seen = await guest.evaluate(() => navigation.entries().map(entry => new URL(entry.url).pathname.split('/')[1]));
  assert.equal(seen.includes('q'), false, 'Retour ne repasse pas par la page du scan');
  await guest.fill('#firstName', 'Léa');
  await guest.click('#joinSubmit');
  await guest.waitForSelector('#peopleList .person-name');
  assert.equal(guest.posts.filter(name => name === '/api/table/scan').length, 1);
  assert.deepEqual((await bar.staff('/api/staff/state')).body.tables.find(table => table.id === 'Terrasse').headcount, 5);
  // Rouvert le même soir : Léa s'y retrouve.
  await guest.goto(phoneUrl(terrace));
  await guest.waitForURL(/\/t\/Terrasse\//);
  await guest.waitForSelector('#peopleList .person-name');
  assert.deepEqual(await guest.locator('#peopleList .person-name').allTextContents(), ['Léa']);

  // Page du bar : ce qui reste se dit ; puis tout renouveler.
  const staffPage = await open({ viewport: { width: 1280, height: 860 }, locale: 'fr-FR' });
  await staffPage.goto(`${bar.base}/staff?key=${bar.key}`);
  await staffPage.waitForFunction(() => document.querySelector('#lastingQrState').textContent.startsWith('3 tables ont un QR imprimé une seule fois'));
  await print.click('#lastingRenew');
  await print.waitForFunction(old => document.querySelectorAll('#grid .url')[1]?.textContent !== old, second);
  assert.match(asked.at(-1), /^Renouveler tous les QR \?/);
  const late = await open(PHONE);
  await late.goto(phoneUrl(terrace));
  await late.locator('#title', { hasText: 'Ce QR ne sert plus.' }).waitFor();
  assert.deepEqual([await late.textContent('#text'), await late.isVisible('#again'), await fits(late)], ['Demande le nouveau QR au bar.', false, true]);
  // Léa, déjà placée ce soir, y retourne quand même.
  await guest.goto(phoneUrl(terrace));
  await guest.waitForURL(/\/t\/Terrasse\//);
  const english = await open({ ...PHONE, locale: 'en-GB' });
  await english.goto(phoneUrl(terrace));
  await english.locator('#title', { hasText: 'This QR code no longer works.' }).waitFor();
  assert.equal(await english.evaluate(() => document.documentElement.lang), 'en');
  for (const page of [print, guest, staffPage, late, english]) assert.deepEqual(page.problems, []);

  // Dans l'application installée : le lecteur y va sans passer par la page du
  // scan ; karaoké pas commencé, il le dit et réessaie tout seul.
  const fresh = (await bar.staff('/api/staff/lasting-qr')).body.tables.find(table => table.id === '2');
  const app = await open(PHONE);
  await app.addInitScript(() => { navigator.standalone = true; delete window.BarcodeDetector; });
  const photo = async () => app.setInputFiles('#scanFile', { name: 'qr.png', mimeType: 'image/png', buffer: await QRCode.toBuffer(phoneUrl(new URL(fresh.url).pathname), { width: 500 }) });
  await app.goto(phoneUrl(`/t/1/${'x'.repeat(22)}`));
  await app.clock.install();
  await app.click('#fatalScan');
  let closed = true;
  await app.route('**/api/table/scan', route => closed ? route.fulfill({ status: 409, json: { code: 'NOT_OPEN', error: 'Le karaoké n’a pas encore commencé.' } }) : route.continue());
  await photo();
  await app.locator('#scanText', { hasText: 'Le karaoké n’a pas encore commencé.' }).waitFor();
  closed = false;
  const visited = [];
  app.on('framenavigated', frame => visited.push(new URL(frame.url()).pathname.split('/')[1]));
  await app.clock.fastForward(31000);
  await app.waitForURL(/\/t\/2\//);
  assert.equal(visited.includes('q'), false);
  assert.deepEqual(app.problems, []);
});

test('soirée pas encore ouverte : la page le dit, attend à l’écran seulement, et s’ouvre toute seule ; coupure : elle réessaie', async t => {
  if (!chromium) return skipped('Karaoké pas encore commencé');
  const host = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-hebergeur-'));
  t.after(() => fs.rmSync(host, { recursive: true, force: true, maxRetries: 3 }));
  const write = data => { fs.writeFileSync(path.join(host, 'n.json'), JSON.stringify(data)); fs.renameSync(path.join(host, 'n.json'), path.join(host, 'hebergeur.json')); };
  write({ barName: 'Bar d’essai', clientAccess: { open: false } });
  const port = await choosePorts(3740), env = serverEnv({ KARAOKE_HOST_DIR: host, KARAOKE_TRUSTED_PROXIES: '127.0.0.0/8' });
  const child = launch(['--no-open', '--port', String(port)], { env, cwd: sandboxCopy() });
  t.after(() => child.stop());
  const base = `http://127.0.0.1:${port}`, key = fs.readFileSync(env.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
  for (let i = 0; !await fetch(`${base}/healthz`).then(r => r.ok, () => false); i++) { assert.ok(i < 200, child.stderrText); await new Promise(resolve => setTimeout(resolve, 50)); }
  const { tables: [, row] } = await (await fetch(`${base}/api/staff/lasting-qr`, { method: 'POST', headers: { 'x-staff-key': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ count: 2, places: 4 }) })).json();
  const page = await (await browserFor(t))(PHONE);
  await page.clock.install();
  await page.goto(`http://localhost:${port + 1}${new URL(row.url).pathname}`);
  await page.locator('#title', { hasText: 'Le karaoké n’a pas encore commencé.' }).waitFor();
  assert.deepEqual([await page.textContent('#bar'), await page.textContent('#text'), await page.isVisible('#again'), await fits(page)],
    ['Bar d’essai', 'Garde cette page ouverte : ta table s’ouvrira toute seule.', false, true]);
  const scans = () => page.posts.filter(name => name === '/api/table/scan').length;
  const settled = () => page.waitForLoadState('networkidle');
  await page.clock.fastForward(19000);
  assert.equal(scans(), 1, 'pas de nouvel essai avant vingt secondes');
  await page.clock.fastForward(12000);
  await settled();
  assert.equal(scans(), 2);
  // Cachée : aucune demande ; regardée de nouveau : tout de suite.
  const hide = hidden => page.evaluate(value => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await hide(true);
  for (let i = 0; i < 5; i++) await page.clock.fastForward(31000);
  await settled();
  assert.equal(scans(), 2);
  await hide(false);
  await settled();
  assert.equal(scans(), 3);
  // Réseau coupé : elle le dit, sans perdre le QR.
  await page.route('**/api/table/scan', route => route.abort());
  await page.clock.fastForward(31000);
  await page.locator('#title', { hasText: 'Un instant…' }).waitFor();
  assert.equal(await page.isVisible('#again'), true);
  await page.unroute('**/api/table/scan');
  write({ barName: 'Bar d’essai', clientAccess: { open: true } });
  for (let i = 0; (await (await fetch(`${base}/api/staff/state?key=${key}`)).json()).hosted?.clientAccess?.open !== true; i++) { assert.ok(i < 100); await new Promise(resolve => setTimeout(resolve, 100)); }
  await page.clock.fastForward(5000);
  await page.waitForURL(/\/t\/2\//);
  await page.waitForSelector('#firstName');
  assert.deepEqual(page.problems, []);
});
