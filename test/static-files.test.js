'use strict';
// Pages et fichiers servis par la file. Relevés le 24 décembre 2026 :
// - la page d'une table partait en clair, avec son style et ses textes anglais :
//   520 Ko à chaque QR scanné, souvent en données mobiles, 140 Ko compressés ;
// - seul esc() séparait un prénom hostile de la page du bar, qui tient la clé.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const { createStaticFiles, pagePolicy } = require('../lib/static-files');
const { startDemo } = require('./demo-server');
const { loadPlaywright, skipped } = require('./playwright-browser');

const PUBLIC = path.join(__dirname, '..', 'public');
const PAGES = ['client.html', 'staff.html', 'stats.html', 'print.html', 'table.html', 'deja-chantees.html'];

test('politique d’une page : ses scripts par empreinte, la même quelles que soient les fins de ligne', () => {
  const page = '<!doctype html>\n<script src="/a.js"></script>\n<script>\nlancer();\n</script>\n<script>suite()</script>';
  const sha = code => `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`;
  const policy = pagePolicy(page);
  assert.ok(policy.includes(`script-src 'self' ${sha('\nlancer();\n')} ${sha('suite()')};`), policy);
  assert.equal(pagePolicy(page.replace(/\n/g, '\r\n')), policy, 'fichier enregistré sous Windows');
  assert.notEqual(pagePolicy(page.replace('lancer', 'autre')), policy);
  assert.equal(pagePolicy(page.replace('<script>suite()</script>', '<SCRIPT defer>suite()</SCRIPT >')), policy, 'balise écrite autrement');
  assert.doesNotMatch(policy.match(/script-src[^;]*/)[0], /unsafe/, 'aucun autre script, ni eval');
});

test('pages : aucun gestionnaire dans une balise ni lien javascript:, que la politique couperait', () => {
  for (const file of PAGES) {
    const html = fs.readFileSync(path.join(PUBLIC, file), 'utf8');
    assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["'`]/, `${file} : utilise addEventListener`);
    assert.doesNotMatch(html, /javascript:|\beval\(|new Function\(/, file);
  }
});

test('fichier compressé une fois par version, le même contenu à l’arrivée', () => {
  const prepare = createStaticFiles();
  for (const file of [...PAGES, 'app.css', 'client-i18n.js', 'alerts.js', 'bar-logo.js']) {
    const raw = fs.readFileSync(path.join(PUBLIC, file));
    const first = prepare(file, raw);
    assert.ok(zlib.gunzipSync(first.gzip).equals(raw), file);
    assert.ok(first.gzip.length * 2 < raw.length, `${file} : ${first.gzip.length} sur ${raw.length}`);
    assert.equal(first.policy !== null, file.endsWith('.html'), file);
    assert.ok(prepare(file, Buffer.from(raw)) === first, `${file} : pas recompressé`);
  }
  const changed = prepare('app.css', Buffer.from('body { color: red; }'));
  assert.equal(zlib.gunzipSync(changed.gzip).toString(), 'body { color: red; }', 'fichier modifié : la nouvelle version');
});

// Page posée sur l'écran d'accueil : la seule que l'iPhone laisse notifier, et
// seulement avec cet affichage. Sans adresse de départ : chacun garde la sienne.
test('écran d’accueil : la page y devient une application, avec ses icônes', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'client.html'), 'utf8');
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.webmanifest'), 'utf8'));
  assert.deepEqual([manifest.display, manifest.scope, 'start_url' in manifest], ['standalone', '/t/', false]);
  const apple = html.match(/<link rel="apple-touch-icon" href="([^"]+)">/)[1];
  for (const { src, sizes } of [...manifest.icons, { src: apple, sizes: '180x180' }]) {
    const image = fs.readFileSync(path.join(PUBLIC, src));
    assert.equal(image.toString('latin1', 1, 4), 'PNG', src);
    assert.equal(`${image.readUInt32BE(16)}x${image.readUInt32BE(20)}`, sizes, src);
  }
});

const download = (port, url, headers = {}) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: url, headers }, res => {
  const chunks = [];
  res.on('data', chunk => chunks.push(chunk)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
}).on('error', reject));

test('vrai serveur : pages et fichiers compressés pour qui l’accepte, en clair sinon ; pages avec leur politique', async t => {
  const { port, key, staff, tablePath, stop } = await startDemo(3330);
  t.after(stop);
  await staff('/api/staff/tables-create', { count: 1 });
  const table = await tablePath('1');
  for (const [url, file] of [[table, 'client.html'], [`/staff?key=${key}`, 'staff.html'], [`/stats?key=${key}`, 'stats.html'],
    [`/print?key=${key}`, 'print.html'], ...['app.css', 'client-i18n.js', 'alerts.js', 'bar-logo.js', 'sw.js', 'manifest.webmanifest',
      'icon-180.png', 'icon-192.png', 'icon-512.png', 'badge.png'].map(name => [`/${name}`, name])]) {
    const raw = fs.readFileSync(path.join(PUBLIC, file));
    const zipped = await download(port, url, { 'accept-encoding': 'gzip, deflate' });
    assert.deepEqual([zipped.status, zipped.headers['content-encoding'], zipped.headers.vary, zipped.headers['cache-control']],
      [200, 'gzip', 'Accept-Encoding', file.endsWith('.png') ? 'public, max-age=86400' : 'no-store'], file);
    assert.ok(zlib.gunzipSync(zipped.body).equals(raw), `${file} : même contenu`);
    const plain = await download(port, url);
    assert.deepEqual([plain.status, plain.headers['content-encoding'], plain.body.equals(raw)], [200, undefined, true], file);
    for (const answer of [zipped, plain]) {
      assert.equal(answer.headers['content-security-policy'], file.endsWith('.html') ? pagePolicy(raw.toString('utf8'))
        : "frame-ancestors 'none'; base-uri 'none'; object-src 'none'", file);
    }
  }

  const chromium = loadPlaywright();
  if (!chromium) return skipped('Politique des pages en navigateur');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.addInitScript(() => {
    window.refused = [];
    document.addEventListener('securitypolicyviolation', event => window.refused.push(`${event.effectiveDirective} ${event.blockedURI}`));
  });
  const ready = { [table]: '#firstName', [`/staff?key=${key}`]: '[data-table-qr="1"]', [`/stats?key=${key}`]: '#kpis > *', [`/print?key=${key}`]: '.card img' };
  for (const [url, selector] of Object.entries(ready)) {
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}${url}`);
    await page.waitForSelector(selector, { state: 'attached' });
    await page.waitForLoadState('networkidle').catch(() => { /* la page relit son état sans fin */ });
    const label = url.replace(/key=.*/, 'key=…');
    assert.deepEqual([await page.evaluate(() => window.refused), errors], [[], []], `${label} : rien de la page n’est bloqué`);
    // Un texte hostile écrit tel quel dans la page : rien ne s'exécute.
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<img src="/absente" onerror="window.pirate = 1">');
      const script = document.createElement('script');
      script.textContent = 'window.pirate = 2';
      document.body.append(script);
    });
    await page.waitForFunction(() => window.refused.length >= 2);
    assert.equal(await page.evaluate(() => window.pirate), undefined, `${label} : script injecté bloqué`);
    await page.close();
  }
});
