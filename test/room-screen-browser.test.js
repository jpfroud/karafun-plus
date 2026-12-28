'use strict';
// Écran de salle sur un vrai serveur en démo : accès sur les deux ports, ce qui
// sort, puis la page dans un vrai navigateur, du code au « Éteindre » du bar.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { loadPlaywright, skipped } = require('./playwright-browser');
const { startDemo } = require('./demo-server');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');

const cookieOf = r => /karaoke_ecran=[A-Za-z0-9_-]{32}/.exec(r.headers.get('set-cookie') || '')?.[0];
async function join(demo, table, name) {
  const url = new URL((await demo.staff('/api/staff/state')).body.tables.find(row => row.id === table).url);
  const [, , id, access] = url.pathname.split('/');
  const post = async (route, body) => (await fetch(demo.base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ table: id, access, ...body }) })).json();
  const person = await post('/api/table/person', { name });
  return { read: async () => (await fetch(`${demo.base}/api/state?table=${id}&access=${access}`)).json(), person, post };
}

test('l’écran a son propre accès : rien avant l’accord du bar, rien d’autre après', async t => {
  const demo = await startDemo(3600);
  t.after(() => demo.stop());
  const open = `http://127.0.0.1:${demo.port + 1}`;
  await demo.staff('/api/staff/tables-create', { count: 2, headcount: 4 });
  const link = body => demo.staff('/api/staff/room-screen', body);
  for (const base of [demo.base, open]) {
    assert.equal((await fetch(`${base}/ecran`)).status, 200);
    const refused = await fetch(`${base}/api/ecran`);
    assert.deepEqual([refused.status, Object.keys(await refused.json())], [403, ['state', 'page']]);
    assert.equal((await fetch(`${base}/api/ecran/qr.svg`)).status, 403);
    assert.equal((await fetch(`${base}/api/ecran/autre`)).status, 404);
  }
  const asked = await fetch(`${open}/api/ecran/code`, { method: 'POST' }), { code } = await asked.json(), Cookie = cookieOf(asked);
  assert.match(asked.headers.get('set-cookie'), /; HttpOnly; SameSite=Strict; Secure$/);
  const get = (path, base = open) => fetch(base + path, { headers: { Cookie } });
  assert.deepEqual(Object.keys(await (await get('/api/ecran')).json()), ['state', 'code', 'page']);
  // Le bar seul accepte, jamais par le port des clients.
  assert.equal((await fetch(`${open}/api/staff/room-screen?key=${demo.key}`, { method: 'POST', body: JSON.stringify({ action: 'link', code }) })).status, 403);
  assert.equal((await link({ action: 'link', code: 'AAAA' })).status, 400);
  assert.equal((await link({ action: 'autre' })).status, 400);
  assert.equal((await link({ action: 'link', code })).status, 200);

  const phone = await join(demo, '1', 'S01');
  const before = await phone.read();
  assert.equal(before.roomScreen, undefined, 'relié mais jamais lu : la page des chanteurs n’en dit rien');
  const { id: personId, token } = phone.person;
  assert.ok(personId && token);
  const answer = await get('/api/ecran'), text = await answer.text(), view = JSON.parse(text);
  assert.deepEqual(Object.keys(view).sort(), ['bar', 'closing', 'mode', 'next', 'over', 'page', 'qr', 'released', 'stage', 'state']);
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  for (const secret of [personId, token, demo.key]) assert.equal(text.includes(secret), false);
  assert.equal((await phone.read()).roomScreen, true);
  const { roomScreens } = (await demo.staff('/api/staff/state')).body;
  assert.deepEqual([roomScreens.linked, roomScreens.live, roomScreens.url.endsWith('/ecran')], [1, 1, true]);
  // Son témoin n'ouvre ni la page du bar, ni une table, ni la file complète.
  for (const [path, base] of [['/staff', demo.base], ['/api/staff/state', demo.base], ['/api/staff/stats', demo.base], ['/print', demo.base], ['/qr/1.svg', demo.base], ['/qr-evenement.svg', demo.base], ['/api/state?table=1', open]]) {
    assert.equal((await get(path, base)).status, 403, path);
  }
  // Le QR commun, seulement quand l'événement privé est allumé.
  assert.equal((await get('/api/ecran/qr.svg')).status, 403);
  await demo.staff('/api/staff/private-event', { enabled: true });
  await new Promise(resolve => setTimeout(resolve, 2100));
  const { qr } = await (await get('/api/ecran')).json();
  const image = await get(qr);
  assert.deepEqual([image.status, image.headers.get('content-type')], [200, 'image/svg+xml']);
  // « Éteindre » : coupé tout de suite.
  assert.equal((await link({ action: 'off' })).status, 200);
  const off = await get('/api/ecran');
  assert.deepEqual([off.status, (await off.json()).state, (await get(qr)).status], [403, 'off', 403]);
});

test('mode serveur, chez un hébergeur : témoin « Secure » partout, et « À bientôt » sans aucun nom une fois fermé', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-ecran-heberge-')), port = await choosePorts(3620);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const settings = serverEnv({ KARAOKE_HOST_DIR: dir, KARAOKE_TRUSTED_PROXIES: '127.0.0.0/8' });
  const child = launch(['--demo', '--no-open', '--port', String(port)], { env: settings, cwd: sandboxCopy() });
  t.after(() => child.stop());
  // node:http : fetch n'envoie pas l'hôte choisi.
  const ask = (on, route, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = require('node:http').request({ host: '127.0.0.1', port: on, path: route, method, agent: false,
      headers: { Host: on === port ? 'bar.exemple.fr' : 'clients.exemple.fr', 'Content-Type': 'application/json', ...headers } }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; }).on('end', () => resolve({ status: res.statusCode, text, cookie: String(res.headers['set-cookie'] || '') }));
    });
    req.on('error', reject).end(body && JSON.stringify(body));
  });
  for (let i = 0; !(await ask(port, '/healthz').then(r => r.status === 200, () => false)); i++) {
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const staff = { 'X-Staff-Key': fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim() };
  for (const on of [port, port + 1]) assert.match((await ask(on, '/api/ecran/code', { method: 'POST' })).cookie, /; Secure$/);
  const asked = await ask(port + 1, '/api/ecran/code', { method: 'POST' }), headers = { Cookie: asked.cookie.split(';')[0] };
  assert.equal((await ask(port, '/api/staff/room-screen', { method: 'POST', body: { action: 'link', code: JSON.parse(asked.text).code } })).status, 403, 'sans la clé du bar');
  assert.equal((await ask(port, '/api/staff/room-screen', { method: 'POST', headers: staff, body: { action: 'link', code: JSON.parse(asked.text).code } })).status, 200);
  const read = async () => JSON.parse((await ask(port + 1, '/api/ecran', { headers })).text);
  assert.equal((await read()).mode, 'empty');
  assert.equal((await ask(port, '/api/ecran', { headers: { ...headers, 'X-Karaoke-Assist': 'view' } })).status, 403, 'l’assistance n’y a pas accès');
  fs.writeFileSync(path.join(dir, 'hebergeur.json'), JSON.stringify({ clientAccess: { open: false } }));
  await new Promise(resolve => setTimeout(resolve, 2500));
  const closed = await read();
  assert.deepEqual([closed.mode, closed.next, closed.stage, closed.qr], ['closed', [], null, null]);
});

test('du code à « Éteindre », comme au bar : l’écran suit la file et les heures des téléphones', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Écran de salle en navigateur');
  const demo = await startDemo(3610);
  let browser;
  t.after(async () => { await browser?.close(); await demo.stop(); });
  await demo.staff('/api/staff/tables-create', { count: 2, headcount: 4 });
  browser = await chromium.launch();
  const errors = [];
  const open = async options => {
    const page = await (await browser.newContext({ locale: 'fr-FR', ...options })).newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    return page;
  };
  const tv = await open({ viewport: { width: 1920, height: 1080 } });
  await tv.goto(`${demo.base}/ecran`);
  const code = tv.locator('#code');
  await code.filter({ hasText: /^[A-Z]{4}$/ }).waitFor();

  const bar = await open({ viewport: { width: 1280, height: 860 } });
  await bar.goto(`${demo.base}/?key=${demo.key}`);
  await bar.locator('#roomScreen summary').click();
  await bar.locator('#roomScreenUrl', { hasText: /^[^/]+\/ecran$/ }).waitFor(); // écrite avec le premier état reçu
  await bar.fill('#roomScreenCode', (await code.textContent()).toLowerCase());
  await bar.getByRole('button', { name: 'Allumer l’écran' }).click();
  await tv.locator('#head', { hasText: 'La scène est à vous' }).waitFor();
  await bar.locator('#roomScreenState', { hasText: 'allumé' }).waitFor();

  for (const [table, name, title] of [['1', 'S01', 'Wannabe'], ['2', 'S02', 'Zombie']]) {
    const phone = await join(demo, table, name);
    const found = await (await fetch(`${demo.base}/api/search?q=${title}&key=${demo.key}`)).json();
    await phone.post('/api/table/song', { personId: phone.person.id, token: phone.person.token, song: found[0] });
    if (name === 'S01') await tv.locator('#who', { hasText: 'S01' }).waitFor();
  }
  await tv.locator('#list li', { hasText: 'S02' }).waitFor();
  assert.deepEqual([await tv.textContent('#title'), await tv.textContent('#table'), await tv.locator('#list .tag').textContent()], ['Wannabe', 'Table 1', '1re fois']);
  // Même heure que « La file » des téléphones, à la minute où l'écran l'a lue.
  const eta = (await (await join(demo, '1', 'S03')).read()).queue[0].eta;
  const near = [-60000, 0, 60000].map(gap => new Date(eta + gap).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }));
  assert.ok(near.includes(/\d\d:\d\d/.exec(await tv.locator('#list .time').first().textContent())[0]));

  // Coupure : la dernière image reste, avec un mot, puis tout reprend seul.
  const onStage = /S0[12]/, last = await tv.textContent('#who'); // la démo a pu passer au titre suivant
  await tv.route('**/api/ecran', route => route.abort());
  await tv.locator('#lost').waitFor();
  assert.match(last, onStage);
  assert.equal(await tv.textContent('#who'), last);
  // Une page du relais à la place de l'application : une coupure aussi.
  await tv.unrouteAll({ behavior: 'wait' });
  await tv.route('**/api/ecran', route => route.fulfill({ status: 403, contentType: 'text/html', body: '<h1>Fermé</h1>' }));
  await tv.waitForTimeout(6000);
  assert.equal(await tv.isVisible('#lost'), true);
  await tv.unrouteAll({ behavior: 'wait' });
  await tv.locator('#lost').waitFor({ state: 'hidden' });

  // Nouvelle version : la page se recharge, et retrouve son accès sans code.
  // Le serveur qui vient de démarrer ne dit pas encore la sienne : elle attend.
  let told = 'ancienne', reads = 0;
  await tv.evaluate(() => { window.avant = true; });
  await tv.route('**/api/ecran', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), page: told } });
    reads++;
  });
  for (const page of ['ancienne', null]) {
    told = page; reads = 0;
    while (reads < 2) await tv.waitForTimeout(200);
    assert.equal(await tv.evaluate(() => window.avant), true, `page ${page} : pas de rechargement`);
  }
  told = 'nouvelle';
  await tv.waitForFunction(() => !window.avant);
  await tv.unrouteAll({ behavior: 'wait' });
  await tv.locator('#who', { hasText: onStage }).waitFor();

  // « Ouvrir ici » : une fenêtre de cet ordinateur, sans code.
  const [here] = await Promise.all([bar.waitForEvent('popup'), bar.click('#roomScreenHere')]);
  await here.locator('#who', { hasText: onStage }).waitFor();

  bar.on('dialog', dialog => dialog.accept());
  await bar.click('#roomScreenOff');
  await tv.locator('#head', { hasText: 'Écran éteint par le bar' }).waitFor();
  assert.equal(await tv.isVisible('#code'), false, 'pas de code devant toute la salle');
  await tv.keyboard.press('Enter');
  await code.filter({ hasText: /^[A-Z]{4}$/ }).waitFor();
  assert.deepEqual(errors, [], 'aucune erreur dans les pages');
});

test('écran laissé seul : des codes qui expirent ne font pas croire à un refus des cookies ; un QR perdu est redemandé', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Écran de salle laissé seul, en navigateur');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage(), pub = path.join(__dirname, '..', 'public');
  let answer = { state: 'none' }, asks = 0, reread = 0, images = 0, keep = true;
  await page.clock.install();
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url());
    const json = body => route.fulfill({ status: 200, json: { page: 'p', ...body } });
    if (pathname === '/ecran') return route.fulfill({ path: path.join(pub, 'ecran.html') });
    if (pathname === '/ecran.js') return route.fulfill({ path: path.join(pub, 'ecran.js') });
    if (pathname === '/api/ecran/code') { asks++; if (keep) answer = { state: 'code', code: 'KRTZ' }; return json({ state: 'code', code: 'KRTZ' }); }
    if (pathname === '/api/ecran') { if (answer.code) reread = asks; return json(answer); }
    if (pathname.endsWith('qr.svg')) images++;
    return route.abort();
  });
  const tick = async until => { for (let i = 0; !await until(); i++) { assert.ok(i < 100); await page.clock.runFor(4000); await new Promise(resolve => setTimeout(resolve, 20)); } };
  await page.goto('http://ecran.test/ecran');
  const quiet = async () => assert.equal(await page.getByText('Autorisez les cookies').isVisible(), false);
  for (let i = 1; i <= 6; i++) {
    await tick(async () => { await quiet(); return reread === i && page.isVisible('#code'); });
    answer = { state: 'none' }; // expiré : la page en demande un autre
    await tick(async () => { await quiet(); return asks > i; });
  }
  assert.equal(await page.textContent('#code'), 'KRTZ');
  // Témoin jamais renvoyé : là, l'écran le dit.
  keep = false;
  answer = { state: 'none' };
  await tick(() => page.getByText('Autorisez les cookies').isVisible());
  answer = { state: 'on', mode: 'empty', bar: null, next: [], qr: '/api/ecran/qr.svg?v=1' };
  await tick(() => images >= 2);
});

test('bar endormi chez l’hébergeur (409 NOT_OPEN) : « À bientôt », jamais « Connexion perdue », puis reprise seule', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Écran de salle d’un bar endormi, en navigateur');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const pub = path.join(__dirname, '..', 'public');
  const asleep = { status: 409, json: { code: 'NOT_OPEN', error: 'Le karaoké n’a pas encore commencé.', bar: { name: 'Bar d’essai', logo: null, next: '2099-01-09T21:00:00+01:00' } } };
  const singing = { status: 200, json: { state: 'on', page: 'p', mode: 'stage', bar: null, next: [], qr: null, over: false, stage: { who: 'S01', table: 'Table 1', title: 'Wannabe' } } };
  // `codeToo` : l'hébergeur répond aussi à la demande de code, ou seulement à la lecture.
  for (const codeToo of [true, false]) {
    const dated = codeToo; // un relais plus ancien ne sert pas le fichier des dates : l'écran s'en passe
    const page = await browser.newPage();
    let open = false, reads = 0;
    await page.clock.install();
    await page.route('**/*', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/ecran') return route.fulfill({ path: path.join(pub, 'ecran.html') });
      if (pathname === '/ecran.js') return route.fulfill({ path: path.join(pub, 'ecran.js') });
      if (pathname === '/next-evening.js' && dated) return route.fulfill({ path: path.join(pub, 'next-evening.js') });
      if (pathname === '/api/ecran/code' && !open && !codeToo) return route.fulfill({ status: 404, json: { error: 'Introuvable' } });
      if (pathname.startsWith('/api/ecran')) { reads++; return route.fulfill(open ? singing : asleep); }
      return route.abort();
    });
    const run = async (ms, step = 1000) => { for (let done = 0; done < ms; done += step) { await page.clock.runFor(step); await new Promise(resolve => setTimeout(resolve, 10)); } };
    const quiet = async when => {
      assert.deepEqual([await page.textContent('#head'), await page.textContent('#text'), await page.isVisible('#message'), await page.isVisible('#lost'), await page.isVisible('#room')],
        ['À bientôt !', 'Bar d’essai', true, false, false], when);
      assert.equal((await page.textContent('#soon')).replace(/\u00a0/g, ' '), dated ? 'Prochain karaoké : vendredi 9 janvier, 21 h' : '', when);
    };
    await page.goto('http://ecran.test/ecran');
    await run(8000);
    await quiet('écran allumé avant l’ouverture');
    open = true;
    await run(31000);
    assert.deepEqual([await page.textContent('#who'), await page.isVisible('#room')], ['S01', true], 'reprise seule');
    open = false;
    await run(8000);
    await quiet('fermé en pleine chanson : plus aucun nom');
    const before = reads;
    await run(15 * 60000, 5000);
    await quiet('un quart d’heure plus tard');
    assert.ok(reads - before >= 25 && reads - before <= 50, `lectures en un quart d’heure : ${reads - before}`);
    await page.close();
  }
});

test('« Hugo », « Gaby », « Ça » : chaque ligne garde la place des jambages, même en Noto Sans, sans pousser les autres', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Jambages de l’écran de salle, en navigateur');
  const browser = await chromium.launch(), pub = path.join(__dirname, '..', 'public');
  t.after(() => browser.close());
  const next = ['Gaby', 'Jérôme', 'Peggy & Jean-Philippe-Grégory de la Fougeraye-Ploumagoar'].map(who => ({ who, table: 'Au fond, près du bar', time: '22:10', first: true }));
  const state = { state: 'on', page: 'p', mode: 'stage', bar: { name: 'Le Pingouin', logo: null }, next, qr: null, over: false, closing: null, stage: { who: 'Hugo', table: 'Grange', title: 'Ça plane pour moi, garçon' } };
  for (const [width, height] of [[1920, 1080], [1280, 720], [800, 1280]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route('**/*', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/ecran') return route.fulfill({ path: path.join(pub, 'ecran.html') });
      if (pathname === '/ecran.js') return route.fulfill({ path: path.join(pub, 'ecran.js') });
      return pathname.startsWith('/api/ecran') ? route.fulfill({ json: state }) : route.abort();
    });
    await page.goto('http://ecran.test/ecran');
    await page.waitForSelector('#list li:nth-child(3)');
    const { short, sizes, gaps } = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('#room .one')].filter(node => node.textContent && node.getClientRects().length);
      const em = node => parseFloat(getComputedStyle(node).fontSize);
      return { sizes: nodes.length,
        // Du haut des accents au bas des jambages, Noto Sans prend 1,362 fois sa taille.
        short: nodes.filter(node => node.clientHeight + 1 < em(node) * (/ two/.test(node.className) ? 1.05 + 1.28 : 1.362)).map(node => node.textContent),
        // La marge ajoutée est rendue : la ligne du prénom reste à la hauteur de son texte.
        gaps: [...document.querySelectorAll('#list .top')].filter(top => !top.querySelector('.two') && !document.body.className).map(top => top.offsetHeight - em(top.querySelector('.who')) * 1.15) };
    });
    assert.ok(sizes >= 9, `${width} : ${sizes} lignes`);
    assert.deepEqual(short, [], `${width} × ${height} : lignes trop basses`);
    assert.ok(gaps.every(gap => Math.abs(gap) <= 2), `${width} : ${gaps}`);
    await page.close();
  }
});
