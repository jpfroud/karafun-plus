'use strict';
// Mode hébergé : réglages déposés par l'hébergeur, éteints par défaut, relus en
// marche, sans effet sur la soirée quand ils sont absents ou abîmés.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createHosted, HOSTED_FILE } = require('../lib/hosted');
const { createBarIdentity } = require('../lib/bar-identity');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

const MIN = 60000;
const OFF = { appName: null, barName: null, backLink: null, staffPhoneLink: null, message: null, serviceEndsAt: null, clientAccess: null, closeEveningLink: null, assistance: null };
const VIEW_OFF = { appName: null, backLink: null, staffPhoneLink: null, message: null, serviceEndsAt: null, clientAccess: null, closeEveningLink: null, openUntil: null, assistance: null };
const FULL = { appName: 'Mon karaoké', barName: 'Le Petit Bar', backLink: { text: 'Mon espace', url: 'https://exemple.fr/espace?bar=1' },
  staffPhoneLink: { text: 'Ouvrir sur mon téléphone', url: 'https://exemple.fr/telephone' },
  message: { level: 'alert', text: 'Entretien ce soir.', link: { text: 'Détails', url: 'https://exemple.fr/entretien' } },
  clientAccess: { open: false, until: null, link: { text: 'Ouvrir la soirée', url: 'https://exemple.fr/espace' } },
  closeEveningLink: { text: 'Fermer la soirée', url: 'https://exemple.fr/fermer' },
  assistance: null };

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-heberge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}
// Comme l'hébergeur : écrit à côté, puis renommé.
function put(dir, content) {
  fs.writeFileSync(path.join(dir, 'suivant.tmp'), typeof content === 'string' ? content : JSON.stringify(content));
  fs.renameSync(path.join(dir, 'suivant.tmp'), path.join(dir, HOSTED_FILE));
}
function reader(t) {
  const dir = folder(t), log = [], clock = { at: Date.parse('2026-12-25T22:00:00Z') };
  const hosted = createHosted({ directory: dir, disk: fs, now: () => clock.at, log: text => log.push(text) });
  const read = content => {
    if (content !== undefined) put(dir, content);
    clock.at += 1000;
    const { openUntil: _, ...view } = hosted.view();
    return { ...view, barName: hosted.barName() || null };
  };
  return { dir, log, clock, hosted, read };
}

test('éteint par défaut : sans dossier donné, aucun fichier n’est touché', () => {
  const disk = new Proxy({}, { get: (_, name) => { throw new Error(`disque lu : ${String(name)}`); } });
  for (const directory of [undefined, null, '', '  ']) {
    const hosted = createHosted({ directory, disk });
    assert.equal(hosted.enabled, false);
    assert.deepEqual([hosted.view(), hosted.barName()], [VIEW_OFF, '']);
  }
});

test('actif : chaque réglage est lu, puis suivi quand le fichier change ou disparaît', t => {
  const { dir, log, read, hosted } = reader(t);
  assert.equal(hosted.enabled, true);
  assert.deepEqual(read(), OFF, 'pas encore de fichier');
  assert.deepEqual(read(FULL), { ...FULL, serviceEndsAt: null });
  assert.deepEqual(read({ message: { text: '  Tout\n va\tbien ' } }), { ...OFF, message: { level: 'info', text: 'Tout va bien', link: null } });
  assert.deepEqual(read(`\uFEFF${JSON.stringify({ appName: 'A', futur: { x: 1 } })}`), { ...OFF, appName: 'A' }, 'clé inconnue ignorée');
  fs.rmSync(path.join(dir, HOSTED_FILE));
  assert.deepEqual(read(), OFF);
  assert.deepEqual(log, []);
});

test('valeur abîmée : elle seule est écartée, et le journal le dit une fois', t => {
  const bad = {
    appName: [7, '', ' \n ', {}, []],
    barName: [false, '', ['x']],
    backLink: ['https://exemple.fr', { text: 'x' }, { url: 'https://exemple.fr' }, ...['http://exemple.fr', 'javascript:alert(1)', ' https://exemple.fr',
      '//exemple.fr', 'data:text/html,x', 'https://', 'https://moi:secret@exemple.fr', 'http://localhost.exemple.fr/', 'http://localhost:80@exemple.fr/', 'http://127.0.0.1/', `https://exemple.fr/${'x'.repeat(500)}`, 5].map(url => ({ text: 'x', url }))],
    staffPhoneLink: ['https://exemple.fr', { text: 'x' }, { text: 'x', url: 'http://exemple.fr' }, { text: 'x', url: 'javascript:alert(1)' }],
    message: ['texte', [], {}, { text: 3 }, { level: 'info' }],
    clientAccess: [true, 'oui', [], {}, { open: 'false' }, { open: null }, { open: 0 }],
    closeEveningLink: [{ text: 'x' }, { text: 'x', url: 'javascript:alert(1)' }],
    serviceEndsAt: [0, 'demain', '2026-12-26', '2026-12-26T02:00:00', '2026-13-40T02:00:00Z', {}],
  };
  for (const [key, values] of Object.entries(bad)) for (const value of values) {
    const { log, read } = reader(t);
    const good = { ...FULL, serviceEndsAt: '2026-12-25T22:30:00Z' };
    const expected = { ...FULL, serviceEndsAt: Date.parse(good.serviceEndsAt), [key]: null };
    assert.deepEqual(read({ ...good, [key]: value }), expected, `${key} : ${JSON.stringify(value).slice(0, 60)}`);
    read(); read();
    assert.equal(log.length, 1, 'une ligne, pas une par lecture');
    assert.ok(log[0].startsWith(`Réglages de l’hébergeur (hebergeur.json) : écarté : ${key} (`), log[0]);
  }
  const { read, log } = reader(t);
  assert.deepEqual(read({ message: { level: 'rouge', text: 'Bonjour', link: { text: 'x', url: 'http://exemple.fr' } } }).message,
    { level: 'info', text: 'Bonjour', link: null }, 'le texte reste, sans son lien');
  assert.match(log[0], /message\.level .*message\.link /);
});

test('accès des clients : ouvert, fermé, et une partie abîmée écartée seule', t => {
  const { read, log } = reader(t);
  assert.equal(read({ backLink: { text: 'x', url: 'http://localhost:4000/espace' } }).backLink.url, 'http://localhost:4000/espace', 'essais de l’hébergeur sur son poste');
  const until = '2026-12-26T01:30:00+01:00';
  assert.deepEqual(read({ clientAccess: { open: true, until } }).clientAccess, { open: true, until: Date.parse(until), link: null });
  assert.deepEqual(read({ clientAccess: { open: false, until: 'tard', link: { text: 'x', url: 'http://exemple.fr' } } }).clientAccess,
    { open: false, until: null, link: null });
  assert.match(log[0], /clientAccess\.until .*clientAccess\.link /);
});

test('soirée chez l’hébergeur : ouverte avec une fin de service à venir, jamais pour un essai du téléphone', t => {
  const { read, hosted, clock } = reader(t), end = '2026-12-26T01:30:00Z';
  const access = content => { read(content); return hosted.access(); };
  assert.deepEqual(hosted.access(), { open: null, evening: false }, 'pas encore de fichier');
  assert.deepEqual(access({ clientAccess: { open: true }, serviceEndsAt: end }), { open: true, evening: true });
  assert.deepEqual(access({ clientAccess: { open: true } }), { open: true, evening: false });
  assert.deepEqual(access({ clientAccess: { open: false }, serviceEndsAt: end }), { open: false, evening: false });
  assert.deepEqual(access({ clientAccess: 'fermé', serviceEndsAt: end }), { open: null, evening: false }, 'valeur abîmée : il n’en dit rien');
  clock.at = Date.parse(end);
  assert.deepEqual(access({ clientAccess: { open: true }, serviceEndsAt: end }), { open: true, evening: false }, 'heure passée');
});

test('soirée unique : seul un vrai true compte', t => {
  const { read, hosted, log } = reader(t);
  for (const [value, shown] of [[true, true], [false, false], [null, false], ['true', false], [1, false]]) {
    read({ oneNight: value });
    assert.equal(hosted.oneNight(), shown, String(value));
  }
  assert.deepEqual(log, ['Réglages de l’hébergeur (hebergeur.json) : écarté : oneNight (true ou false attendu).']);
});

test('textes trop longs : coupés, sans casser un emoji', t => {
  const { read } = reader(t);
  const seen = read({ appName: 'a'.repeat(41), barName: `${'b'.repeat(38)}🎤🎤`, backLink: { text: 'c'.repeat(90), url: 'https://exemple.fr' }, message: { text: 'd'.repeat(5000) } });
  assert.equal(seen.appName, `${'a'.repeat(39)}…`);
  assert.equal(seen.barName, `${'b'.repeat(38)}…`);
  assert.equal(seen.backLink.text.length, 40);
  assert.equal(seen.message.text.length, 300);
  assert.equal(read({ appName: 'a'.repeat(40) }).appName, 'a'.repeat(40));
});

test('fichier abîmé : les derniers réglages lus restent, puis le fichier réparé est repris', t => {
  const { log, read, dir } = reader(t);
  read({ appName: 'Avant' });
  for (const content of ['{', '', '[]', 'null', JSON.stringify({ appName: 'x', plein: 'x'.repeat(17000) })]) {
    assert.equal(read(content).appName, 'Avant', content.slice(0, 20));
  }
  assert.equal(log.length, 3, 'JSON illisible, objet attendu, trop gros');
  assert.equal(read({ appName: 'Après' }).appName, 'Après');
  fs.rmSync(path.join(dir, HOSTED_FILE));
  fs.mkdirSync(path.join(dir, HOSTED_FILE));
  assert.equal(read().appName, 'Après', 'un dossier à la place du fichier');
  const fresh = createHosted({ directory: dir, disk: fs });
  assert.deepEqual(fresh.view(), VIEW_OFF, 'abîmé dès le démarrage : rien');
});

test('fin de service : annoncée une heure avant, retirée douze heures après', t => {
  const { clock, read, hosted } = reader(t);
  const end = clock.at + 61 * MIN;
  assert.equal(read({ serviceEndsAt: new Date(end).toISOString() }).serviceEndsAt, null, 'trop tôt');
  assert.equal(hosted.view().openUntil, end, 'soirée ouverte : son heure de fin, dès le début');
  for (const [at, shown, openUntil] of [[end - 60 * MIN, end, end], [end - MIN, end, end], [end, end, null], [end + 12 * 60 * MIN, end, null], [end + 12 * 60 * MIN + 1, null, null]]) {
    clock.at = at;
    assert.deepEqual([hosted.view().serviceEndsAt, hosted.view().openUntil], [shown, openUntil]);
  }
});

test('nom du bar proposé : montré jusqu’au premier enregistrement du bar, qui l’emporte toujours', t => {
  const file = path.join(folder(t), 'bar.json');
  let proposed = 'Proposé';
  const open = () => createBarIdentity({ file, disk: fs, initialName: () => proposed });
  const bar = open();
  assert.deepEqual(bar.view(), { name: 'Proposé', logo: null });
  proposed = 'Renommé';
  assert.equal(bar.view().name, 'Renommé');
  assert.equal(fs.existsSync(file), false, 'rien n’est écrit pour le bar');
  bar.save({ logo: null });
  proposed = 'Encore un autre';
  assert.deepEqual([bar.view().name, open().view().name], ['Renommé', 'Renommé'], 'enregistré avec le nom affiché');
  bar.save({ name: '' });
  assert.deepEqual([bar.view(), open().view()], [null, null], 'nom retiré par le bar : il ne revient pas');
  fs.writeFileSync(file, '{');
  assert.deepEqual([open().view(), !!open().error()], [null, true], 'fichier du bar abîmé : comme avant');
});

// Vrai serveur, en démonstration.
async function start(t, env = {}) {
  const port = await choosePorts(3420), cwd = sandboxCopy(), settings = serverEnv(env);
  const child = launch(['--demo', '--no-open', '--port', String(port)], { env: settings, cwd });
  t.after(() => child.stop());
  const base = `http://127.0.0.1:${port}`, phones = `http://127.0.0.1:${port + 1}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/healthz`).then(r => r.ok, () => false)) break;
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const key = fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
  const staff = async (route, body) => {
    const r = await fetch(base + route, { headers: { 'x-staff-key': key, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  return { base, phones, key, staff, state: async () => (await staff('/api/staff/state')).body };
}
const eventually = async (read, wanted) => {
  for (let i = 0; i < 60; i++) { if (wanted(await read())) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.fail('réglage jamais arrivé');
};

test('vrai serveur sans la variable : aucun champ de plus, la mise à jour répond comme avant', async t => {
  const maintenance = folder(t);
  const { state, staff } = await start(t, { KARAOKE_UPDATE_DIR: maintenance });
  const seen = await state();
  assert.deepEqual([Object.hasOwn(seen, 'hosted'), seen.bar, seen.update.enabled], [false, null, true]);
  assert.equal((await staff('/api/staff/update', { version: 'v99.0.0' })).status, 400);
});

test('vrai serveur hébergé : le bar reçoit tout, le client seulement le nom du bar, la file reste', async t => {
  const dir = folder(t), maintenance = folder(t);
  put(dir, { ...FULL, serviceEndsAt: new Date(Date.now() + 30 * MIN).toISOString() });
  const { state, staff, phones } = await start(t, { KARAOKE_HOST_DIR: dir, KARAOKE_UPDATE_DIR: maintenance });
  await staff('/api/staff/table', { id: '1', headcount: 2 });
  const seen = await state();
  assert.deepEqual([seen.hosted.appName, seen.hosted.backLink, seen.hosted.message], [FULL.appName, FULL.backLink, FULL.message]);
  assert.ok(seen.hosted.serviceEndsAt > seen.now);
  assert.equal(seen.update.enabled, false, 'carte « Mise à jour » cachée');
  const refused = await staff('/api/staff/update', {});
  assert.deepEqual([refused.status, refused.body.error], [409, 'Les mises à jour se font toutes seules ici.']);
  assert.deepEqual(fs.readdirSync(maintenance), []);

  const [, , table, access] = new URL(seen.tables[0].url).pathname.split('/');
  const joined = await fetch(`${phones}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ table, access, name: 'S01' }) });
  assert.equal(joined.status, 200, await joined.text());
  const client = async () => fetch(`${phones}/api/state?table=${table}&access=${access}`).then(r => r.json());
  const phone = await client();
  assert.deepEqual(phone.bar, { name: 'Le Petit Bar', logo: null });
  const text = JSON.stringify(phone);
  for (const secret of ['hosted', FULL.message.text, FULL.backLink.url, 'serviceEndsAt']) assert.ok(!text.includes(secret), secret);

  // L'écran d'accueil du client : le nom du bar, sinon celui de l'application.
  const icon = async () => [(await fetch(`${phones}/manifest.webmanifest`).then(r => r.json())).name,
    /apple-mobile-web-app-title" content="([^"]*)"/.exec(await fetch(`${phones}/t/${table}/${access}`).then(r => r.text()))[1]];
  assert.deepEqual(await icon(), ['Le Petit Bar', 'Le Petit Bar']);
  put(dir, { ...FULL, barName: undefined });
  await eventually(state, s => s.bar === null);
  assert.deepEqual(await icon(), [FULL.appName, FULL.appName]);
  put(dir, FULL);
  await eventually(state, s => s.bar?.name === 'Le Petit Bar');

  assert.equal(Object.hasOwn(seen, 'oneNight'), false);
  const { bootId, people } = await state();
  put(dir, { message: { text: 'Autre message' }, oneNight: true });
  await eventually(state, s => s.oneNight === true);
  await eventually(state, s => s.hosted.message?.text === 'Autre message' && s.hosted.appName === null);
  fs.rmSync(path.join(dir, HOSTED_FILE));
  await eventually(state, s => s.hosted.message === null);
  const later = await state();
  assert.deepEqual([later.bootId, later.people.map(p => p.id)], [bootId, people.map(p => p.id)], 'ni redémarrage, ni perte');
});

test('mode PC : la variable refuse le démarrage, comme les autres du mode serveur', async t => {
  const child = launch(['--demo', '--no-open'], { cwd: sandboxCopy(), env: serverEnv({ KARAOKE_MODE: undefined, KARAOKE_PUBLIC_URL: undefined,
    KARAOKE_STAFF_URL: undefined, KARAOKE_STAFF_KEY_FILE: undefined, KARAOKE_HOST_DIR: 'x' }) });
  t.after(() => child.stop());
  assert.equal((await child.exited).code, 1);
  assert.match(child.stderrText, /^Impossible de démarrer : KARAOKE_HOST_DIR est fixée sans le mode serveur/);
});

test('en navigateur : nom, lien, message et fin de service, sans HTML exécuté, sur ordinateur et téléphone', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Mode hébergé en navigateur');
  const dir = folder(t), evil = '<img src=x onerror="window.pirate=1">Fermé <b>mardi</b>';
  put(dir, { ...FULL, message: { ...FULL.message, text: evil } });
  const { base, key } = await start(t, { KARAOKE_HOST_DIR: dir });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } }), problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${base}/staff?key=${key}`);
  const host = page.locator('[data-alert="host"]'), service = page.locator('[data-alert="service"]');
  await host.waitFor();
  assert.equal(await host.locator('span').first().textContent(), evil, 'le texte, tel quel');
  assert.equal(await page.evaluate(() => window.pirate), undefined);
  assert.equal(await host.locator('.alert-close').count(), 0, 'une alerte ne se ferme pas');
  const more = host.locator('a');
  assert.deepEqual([await more.getAttribute('href'), await more.getAttribute('target'), await more.getAttribute('rel')],
    [FULL.message.link.url, '_blank', 'noopener noreferrer']);
  assert.deepEqual([await page.textContent('#appName'), await page.title()], ['Mon karaoké', 'Mon karaoké — page du bar']);
  assert.deepEqual([await page.textContent('#hostLink'), await page.getAttribute('#hostLink', 'href')], ['Mon espace', FULL.backLink.url]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'rien ne dépasse à 375 px');
  assert.equal(await page.locator('#serverUpdatePanel').getAttribute('hidden'), '');
  const topbar = () => page.evaluate(() => [document.querySelector('.staff-topbar').offsetHeight, document.documentElement.scrollWidth]);
  put(dir, { ...FULL, appName: 'Karaoké '.repeat(5), backLink: { ...FULL.backLink, text: 'Mon espace '.repeat(4) } });
  await page.waitForFunction(() => document.getElementById('appName').textContent.length === 39);
  const [height, width] = await topbar();
  assert.ok(height <= 104 && width === 375, `barre collante du téléphone : ${height} px, page de ${width} px`);
  assert.equal(await page.inputValue('#barName'), 'Le Petit Bar');

  const at = left => new Date(Date.now() + left).toISOString();
  put(dir, { serviceEndsAt: at(40 * MIN) });
  await page.waitForFunction(() => /^Fin à \d\d:\d\d\. La file est gardée\.$/.test(document.querySelector('[data-alert="service"] span')?.textContent));
  assert.deepEqual([await page.textContent('#appName'), await page.locator('#hostLink').isVisible()], ['File karaoké', false]);
  await service.locator('.alert-close').click();
  await service.waitFor({ state: 'detached' });
  put(dir, { message: { text: 'Une information' }, serviceEndsAt: at(40 * MIN) });
  await host.locator('.alert-close').click();
  await host.waitFor({ state: 'detached' });
  await page.reload();
  await page.waitForFunction(() => document.getElementById('kfPill').textContent !== '…');
  assert.deepEqual([await host.count(), await service.count()], [0, 0], 'fermés, ils le restent');
  // Heure déjà écrite sous le titre : pas une seconde fois avant le dernier quart d'heure.
  put(dir, { clientAccess: { open: true }, serviceEndsAt: at(40 * MIN) });
  await page.locator('#eveningLine', { hasText: 'Soirée ouverte jusqu’à' }).waitFor();
  assert.equal(await service.count(), 0);
  put(dir, { clientAccess: { open: true }, serviceEndsAt: at(10 * MIN) });
  await service.waitFor();
  assert.match(await service.locator('span').first().textContent(), /^Fin dans moins de 15 minutes, à \d\d:\d\d\. La file est gardée\.$/);
  // L'hébergeur prévient lui-même : son message seul, avant l'heure comme après.
  for (const left of [40 * MIN, 10 * MIN, -MIN]) {
    const text = `Ton accès finit bientôt (${left}).`;
    put(dir, { message: { text }, serviceEndsAt: at(left) });
    await page.waitForFunction(wanted => document.querySelector('[data-alert="host"] span')?.textContent === wanted, text);
    assert.equal(await service.count(), 0, text);
  }
  put(dir, { serviceEndsAt: at(-MIN) });
  await host.waitFor({ state: 'detached' });
  await page.waitForFunction(() => /est passée \(\d\d:\d\d\)/.test(document.querySelector('[data-alert="service"] span')?.textContent));
  assert.deepEqual(problems, []);
});

test('aucun texte de la page du bar ne parle d’« hébergeur »', () => {
  const bare = text => text.replace(/<!--[\s\S]*?-->|^\s*\/\/.*$/gm, '');
  for (const file of ['staff.html', 'first-steps.js', 'print.html', 'stats.html']) {
    assert.ok(!/hébergeur/i.test(bare(fs.readFileSync(path.join(__dirname, '../public', file), 'utf8'))), file);
  }
});
