'use strict';
// Notifications du téléphone de bout en bout (demande du gérant du 25 décembre
// 2026) : vrai serveur, vraie page et vrai service worker dans Chromium. Alice
// les active, ferme sa page ; Zoé l'invite ; le message part, et le téléphone
// d'Alice l'affiche. Faute de pouvoir joindre Google ici, deux relais sont
// tenus par l'essai : l'abonnement que rend le navigateur, et l'envoi, que le
// serveur écrit sur sa sortie et que les outils de développement remettent au
// service worker.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { sandboxCopy } = require('./server-mode-startup.test');
const { startDemo } = require('./demo-server');
const { loadPlaywright, skipped } = require('./playwright-browser');

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/telephone-fictif';
const plain = text => String(text).replace(/\u00a0/g, ' ');
async function until(what, ready) {
  for (const limit = Date.now() + 25000; Date.now() < limit;) {
    const value = await ready();
    if (value) return value;
    await new Promise(resolve => { setTimeout(resolve, 200); });
  }
  return assert.fail(`${what} : rien après 25 secondes`);
}

test('téléphone d’Alice, page fermée : l’invitation de Zoé s’affiche quand même ; son icône la suit d’une soirée à l’autre', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Notifications du téléphone en navigateur');
  const dir = sandboxCopy();
  fs.appendFileSync(path.join(dir, 'lib', 'web-push.js'),
    '\nmodule.exports.send = async (phone, message) => { console.log(`ENVOI ${JSON.stringify([phone.endpoint, message])}`); return 201; };\n');
  const { child, port, base, staff, tablePath, stop } = await startDemo(3350, dir);
  t.after(stop);
  const sent = () => [...child.stdoutText.matchAll(/^ENVOI (.*)$/gm)].map(([, line]) => JSON.parse(line));
  await staff('/api/staff/tables-create', { count: 2, headcount: 6 });
  await staff('/api/staff/settings', { auto: false }); // la chanson de Zoé attend, l'invitation aussi
  const [alicePath, zoePath] = [await tablePath('1'), await tablePath('2')];

  // Chromium complet : sa version allégée refuse toute notification.
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const origin = `http://localhost:${port}`; // contexte sûr, comme en HTTPS
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'fr-FR' });
  await phone.grantPermissions(['notifications'], { origin });
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  await phone.addInitScript(subscription => {
    PushManager.prototype.subscribe = async () => ({ toJSON: () => subscription });
  }, { endpoint: ENDPOINT, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
  const page = await phone.newPage();
  await page.goto(`${origin}${alicePath}`);
  page.setDefaultTimeout(10000);
  await page.fill('#firstName', 'Alice');
  await page.click('#joinSubmit');
  await page.click('#alertsToggle');
  await page.waitForFunction(() => document.querySelector('#alertsHelp').textContent.startsWith('Tu peux verrouiller'));
  assert.equal(await page.textContent('#toast'), 'Notifications activées, même téléphone verrouillé.');
  const [[to, hello]] = sent();
  assert.deepEqual([to, hello.notification.title], [ENDPOINT, 'Notifications activées']);

  // Remise d'un message au téléphone, page ouverte ou non ; rend ce qu'il affiche.
  const tools = await phone.newCDPSession(await phone.newPage());
  const registration = new Promise(resolve => { tools.on('ServiceWorker.workerRegistrationUpdated', ({ registrations: [first] }) => { if (first) resolve(first.registrationId); }); });
  await tools.send('ServiceWorker.enable');
  const registrationId = await registration;
  const [worker] = phone.serviceWorkers();
  // Liste demandée pendant l'affichage : Chromium oublie parfois la notification
  // (5 fois sur 150). Elle n'est donc lue qu'une fois celle-ci affichée.
  await worker.evaluate(() => {
    const show = ServiceWorkerRegistration.prototype.showNotification;
    self.shown = 0;
    ServiceWorkerRegistration.prototype.showNotification = async function (...notice) { await show.apply(this, notice); self.shown++; };
  });
  const displayed = () => worker.evaluate(async () => (await self.registration.getNotifications()).map(({ title, body, tag, data }) => ({ title, body, tag, url: data.url })));
  const deliver = async message => {
    await tools.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data: JSON.stringify(message) });
    await until('affichage', () => worker.evaluate(() => self.shown));
    return displayed();
  };

  await page.close();
  const post = async (url, body) => (await fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const [, , table, access] = zoePath.split('/');
  const zoe = await post('/api/table/person', { table, access, name: 'Zoé' });
  const alice = (await staff('/api/staff/state')).body.people.find(({ name }) => name === 'Alice');
  const invited = await post('/api/table/duet', { table, access, personId: zoe.id, token: zoe.token, partnerId: alice.id,
    song: { songId: 1, title: 'Shallow', artist: 'Lady Gaga' } });
  assert.equal(invited.ok, true, invited.error);
  const [, invite] = await until('envoi', () => sent()[1]);
  const [notice, ...others] = await deliver(invite);
  assert.deepEqual([plain(notice.title), notice.url, others.length], ['Zoé propose un duo à Alice', alicePath, 0]);
  assert.equal(notice.body, 'Sur « Shallow ». Réponds avant le tour de Zoé.');

  const again = await phone.newPage();
  await again.goto(`${origin}${alicePath}`);
  await again.waitForFunction(() => /propose un duo/.test(document.querySelector('#attentionTitle').textContent));
  await until('retrait', async () => !(await displayed()).length);
  assert.equal(sent().length, 2, 'une seule notification pour cette invitation');

  // iPhone : l'icône posée sur l'écran d'accueil ouvre une page neuve, où Safari
  // n'a recopié que les cookies. Alice y est déjà, avec son invitation.
  const icon = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'fr-FR' });
  await icon.addInitScript(() => { navigator.standalone = true; });
  await icon.addCookies(await phone.cookies());
  const opened = await icon.newPage();
  await opened.goto(`${origin}${alicePath}`);
  await opened.waitForFunction(() => /propose un duo/.test(document.querySelector('#attentionTitle').textContent));
  const people = () => opened.locator('#peopleList .person-name').allTextContents();
  assert.deepEqual(await people(), ['Alice']);

  // Soirée suivante : l'adresse de l'icône est morte. Alice scanne le QR d'une
  // autre table ; l'icône retrouve sa place, restée ouverte comme rouverte.
  await staff('/api/staff/tables-clear', { confirmation: 'SUPPRIMER TOUTES LES TABLES' });
  await opened.waitForSelector('#fatalBox');
  assert.match(await opened.textContent('#fatalHint'), /reviens ici : l’application retrouvera ta place/);
  await staff('/api/staff/tables-create', { count: 2, headcount: 6 });
  const tonight = await tablePath('2');
  await again.goto(`${origin}${tonight}`);
  await again.fill('#firstName', 'Alice');
  await again.click('#joinSubmit');
  await again.waitForSelector('#peopleList .person-name');
  for (const back of [() => opened.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); }), () => opened.goto(`${origin}${alicePath}`)]) {
    await back();
    await opened.waitForURL(`${origin}${tonight}`);
    await opened.waitForSelector('#peopleList .person-name');
    assert.deepEqual(await people(), ['Alice']);
  }
});

// Demande du gérant du 25 décembre 2026 : inscrit dans Brave, il a dû rouvrir
// la page dans Safari pour poser l'icône, et s'y inscrire une seconde fois.
test('iPhone, page ouverte dans Brave : Safari, puis l’icône, retrouvent Alice et sa chanson sans deuxième inscription', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Passage de Brave à Safari en navigateur');
  const { port, staff, tablePath, stop } = await startDemo(3370);
  t.after(stop);
  await staff('/api/staff/tables-create', { count: 1, headcount: 6 });
  await staff('/api/staff/settings', { auto: false }); // sa chanson reste dans la liste
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const origin = `http://localhost:${port}`, path = await tablePath('1');
  // Navigateur neuf d'un iPhone, qui n'a pas de notifications hors de l'icône.
  const iPhone = async (options, cookies = []) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'fr-FR', hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' });
    await context.addInitScript(({ brave, icon }) => {
      navigator.standalone = !!icon;
      if (brave) navigator.brave = { isBrave: async () => true };
      if (!icon) delete window.Notification;
    }, options);
    await context.addCookies(cookies);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    return page;
  };
  const place = page => page.evaluate(() => ({ people: [...document.querySelectorAll('#peopleList .person-name')].map(node => node.textContent),
    songs: document.querySelectorAll('#peopleList [data-song-more]').length, form: document.querySelector('#joinBox').hidden === false }));
  const hers = { people: ['Alice'], songs: 1, form: false };

  const brave = await iPhone({ brave: true });
  await brave.goto(`${origin}${path}`);
  await brave.fill('#firstName', 'Alice');
  await brave.click('#joinSubmit');
  await brave.waitForSelector('#peopleList .person-name');
  await brave.evaluate(async () => {
    const [, , table, access] = location.pathname.split('/');
    const [[personId, token]] = Object.entries(JSON.parse(localStorage.getItem(`kfPeople:${table}:${access}`)));
    await fetch('/api/table/song', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ table, access, personId, token, song: { songId: 1, title: 'Shallow', artist: 'Lady Gaga' } }) });
  });
  await brave.waitForSelector('#peopleList [data-song-more]');
  await brave.click('#alertsToggle');
  await brave.waitForSelector('#appSheet[data-step="safari"]');
  const href = await brave.getAttribute('#sheetPanel a.btn.primary', 'href');
  assert.ok(href.startsWith(`x-safari-${origin}${path}?suite=`), href);

  const safari = await iPhone({});
  await safari.goto(href.replace('x-safari-', ''));
  await safari.waitForSelector('#appSheet[data-step="guide"]');
  assert.deepEqual([await place(safari), new URL(safari.url()).search], [hers, '']);
  const icon = await iPhone({ icon: true }, await safari.context().cookies());
  await icon.goto(href.replace('x-safari-', '')); // Safari a pu garder cette adresse-là pour l'icône
  await icon.waitForSelector('#peopleList [data-song-more]');
  assert.deepEqual([await place(icon), await place(brave), (await staff('/api/staff/state')).body.people.length], [hers, hers, 1]);
});
