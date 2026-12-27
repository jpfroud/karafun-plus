'use strict';
// « Prochain karaoké » dans un vrai navigateur : la carte du bar, ce que lisent
// les téléphones et l'écran de salle, puis l'affiche.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { loadPlaywright, skipped } = require('./playwright-browser');
const { serverEnv } = require('./server-mode-startup.test');
const { start } = require('./real-bar');

const plain = text => text.replace(/\u00a0/g, ' ');

test('du réglage à l’affiche : le bar touche un jour, tout le monde lit la même date', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Prochain karaoké en navigateur');
  const host = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-hebergeur-')), ahead = Date.parse('2032-01-07T19:00:00+01:00') - Date.now();
  t.after(() => fs.rmSync(host, { recursive: true, force: true, maxRetries: 3 }));
  const open = async is => {
    fs.writeFileSync(path.join(host, 'n.json'), JSON.stringify({ clientAccess: { open: is }, ...(is ? { serviceEndsAt: '2032-01-08T02:00:00+01:00' } : {}) }));
    fs.renameSync(path.join(host, 'n.json'), path.join(host, 'hebergeur.json'));
    for (let i = 0; bar && ((await bar.scan(row)).status === 200) !== is; i++) { assert.ok(i < 100); await new Promise(resolve => setTimeout(resolve, 100)); }
  };
  let bar, row;
  await open(true);
  bar = await start(t, { env: { ...serverEnv({ KARAOKE_HOST_DIR: host, KARAOKE_TRUSTED_PROXIES: '127.0.0.0/8' }), TZ: 'Europe/Paris' }, ahead });
  [row] = (await bar.staff('/api/staff/lasting-qr', { count: 1, places: 4 })).body.tables;
  const lea = await bar.sing(row, 'Léa');
  const clients = bar.base.replace(/127.0.0.1:(\d+)/, (_, port) => `localhost:${+port + 1}`);
  const browser = await chromium.launch(), problems = [];
  t.after(() => browser.close());
  const page = async (url, { locale = 'fr-FR', width = 390, cookie } = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, locale }), it = await context.newPage();
    it.setDefaultTimeout(15000);
    it.on('pageerror', error => problems.push(error.message));
    if (cookie) await context.addCookies(cookie.split('; ').map(pair => ({ name: pair.split('=')[0], value: pair.slice(pair.indexOf('=') + 1), url: clients })));
    await it.clock.install({ time: Date.now() + ahead });
    await it.goto(url);
    return it;
  };
  const says = async (it, id, text) => {
    await it.waitForFunction(([at, wanted]) => { const node = document.getElementById(at); return !node.hidden && node.textContent.replace(/\u00a0/g, ' ') === wanted; }, [id, text]);
    assert.ok(await it.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${id} : rien ne déborde`);
  };
  const singer = await page(clients + new URL(lea.url, clients).pathname, { cookie: lea.cookie });
  await singer.waitForSelector('#peopleList .person-name');
  assert.equal(await singer.isHidden('#nextEvening'), true, 'rien de réglé : rien');

  // Le bar : un seul geste, enregistré tout seul.
  const staff = await page(`${bar.base}/staff?key=${bar.key}#plus`, { width: 320 });
  await staff.click('[data-tab="plus"]');
  assert.deepEqual([plain(await staff.textContent('#nextLine')), await staff.isHidden('#posterLink')], ['Rien de réglé : rien n’est annoncé.', true]);
  await staff.click('[data-next-day="4"]');
  await says(staff, 'nextLine', 'Prochain karaoké : vendredi 9 janvier, 21 h');
  await staff.fill('#nextTime', '20:30');
  await staff.press('#nextTime', 'Tab');
  await says(staff, 'nextLine', 'Prochain karaoké : vendredi 9 janvier, 20 h 30');
  // Léa, en pleine soirée, la lit sans recharger sa page.
  await says(singer, 'nextEvening', 'Prochain karaoké : vendredi 9 janvier, 20 h 30');
  assert.ok(await singer.evaluate(() => document.getElementById('nextEvening').getBoundingClientRect().top > document.getElementById('peopleList').getBoundingClientRect().bottom), 'tout en bas');
  await says(await page(`${clients}/t/1/${'x'.repeat(22)}`), 'fatalNext', 'Prochain karaoké : vendredi 9 janvier, 20 h 30');
  await says(await page(`${clients}/t/1/${'x'.repeat(22)}`, { locale: 'en-GB' }), 'fatalNext', 'Next karaoke: Friday 9 January, 8:30 pm');

  // Soirée fermée : le QR collé sur la table, et l'écran de salle.
  await open(false);
  const scanned = await page(clients + new URL(row.url).pathname, { width: 320 });
  await says(scanned, 'title', 'Le karaoké est fini pour ce soir.');
  await says(scanned, 'next', 'Prochain karaoké : vendredi 9 janvier, 20 h 30');
  const screen = await page(`${clients}/ecran`, { width: 1280 });
  await screen.waitForFunction(() => /^[A-Z]{4}$/.test(document.getElementById('code').textContent));
  assert.equal((await bar.staff('/api/staff/room-screen', { action: 'link', code: await screen.textContent('#code') })).status, 200);
  await screen.clock.runFor(5000);
  await says(screen, 'soon', 'Prochain karaoké : vendredi 9 janvier, 20 h 30');

  // L'affiche : une feuille A4 et une image pour les réseaux, du même dessin.
  assert.equal((await bar.staff('/api/staff/bar', { name: 'Brasserie du Grand Théâtre de Villefranc', logo: null })).status, 200);
  const poster = await page(`${bar.base}/affiche?key=${bar.key}`, { width: 320 });
  await poster.waitForSelector('#posters:not([hidden])');
  assert.ok(await poster.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await poster.evaluate(() => Promise.all(['paper', 'image'].map(async id => { const image = document.getElementById(id); await image.decode(); return [image.naturalWidth, image.naturalHeight]; }))), [[2480, 3508], [1080, 1350]]);
  const [file] = await Promise.all([poster.waitForEvent('download'), poster.click('#download')]);
  const png = fs.readFileSync(await file.path());
  assert.deepEqual([path.extname(file.suggestedFilename()), png.readUInt32BE(16), png.readUInt32BE(20)], ['.png', 1080, 1350]);
  const pdf = (await poster.pdf({ preferCSSPageSize: true })).toString('latin1');
  assert.equal(pdf.match(/\/Type\s*\/Page\b/g).length, 1, 'une seule feuille');
  assert.deepEqual(problems, []);
});
