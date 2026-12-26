'use strict';
// Nom et logo du bar (demande du gérant du 24 décembre 2026) : visibles des
// participants, gardés d'une soirée à l'autre.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createBarIdentity, LOGO_MAX } = require('../lib/bar-identity');
const { loadPlaywright, skipped } = require('./playwright-browser');

const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(40, 1)]);
const WEBP = Buffer.concat([Buffer.from('RIFF\x20\x00\x00\x00WEBPVP8 ', 'latin1'), Buffer.alloc(40, 2)]);
const url = (type, buf) => `data:image/${type};base64,${buf.toString('base64')}`;
const BAD_LOGO = { message: 'Logo illisible ou trop lourd : choisis une autre image.' };

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-bar-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const log = [];
  return { file: path.join(dir, 'data', 'bar.json'), log, open: (extra = {}) => createBarIdentity({
    file: path.join(dir, 'data', 'bar.json'), disk: fs, log: line => log.push(line), ...extra }) };
}

test('nom et logo : rien au départ, enregistrés, relus au démarrage suivant, retirés un par un', t => {
  const { open, file } = folder(t);
  const bar = open();
  assert.equal(bar.view(), null, 'rien de réglé : la page garde son allure');
  bar.save({ name: '  Le  Bar\tà Thym ' });
  assert.deepEqual(bar.view(), { name: 'Le Bar à Thym', logo: null });
  bar.save({ logo: url('png', PNG) });
  const { logo } = bar.view();
  assert.match(logo, /^\/logo\/[a-f0-9]{16}$/);
  assert.equal(bar.view().name, 'Le Bar à Thym', 'le logo seul ne touche pas au nom');
  const image = bar.logo(logo.split('/').pop());
  assert.deepEqual([image.type, image.buf.equals(PNG)], ['image/png', true]);
  assert.equal(bar.logo('0'.repeat(16)), null, 'autre adresse : rien');

  const later = open();
  assert.deepEqual(later.view(), bar.view(), 'nouveau démarrage : les mêmes');
  later.save({ logo: url('webp', WEBP) });
  assert.notEqual(later.view().logo, logo, 'nouveau logo, nouvelle adresse');
  assert.equal(later.logo(logo.split('/').pop()), null, 'l’ancien ne répond plus');
  later.save({ logo: null });
  assert.deepEqual(open().view(), { name: 'Le Bar à Thym', logo: null });
  later.save({ name: '' });
  assert.equal(open().view(), null);
  assert.ok(fs.existsSync(file));
});

test('refus : nom trop long, image d’un autre type, trop lourde ou qui ment sur son type ; rien ne change', t => {
  const { open } = folder(t);
  const bar = open();
  bar.save({ name: 'Bar', logo: url('png', PNG) });
  const before = bar.view();
  assert.throws(() => bar.save({ name: 'x'.repeat(41) }), { message: 'Le nom du bar doit tenir en 40 caractères.' });
  for (const logo of [url('svg+xml', Buffer.from('<svg onload="x()"/>')), url('gif', PNG), url('jpeg', PNG), url('png', WEBP),
    url('png', Buffer.concat([PNG, Buffer.alloc(LOGO_MAX)])), 'https://exemple.fr/logo.png', '/logo/x', '', 7]) {
    assert.throws(() => bar.save({ name: 'Autre', logo }), BAD_LOGO, String(logo).slice(0, 40));
  }
  assert.deepEqual(bar.view(), before);
  assert.deepEqual(open().view(), before, 'fichier inchangé');
});

test('disque plein : le nom et le logo d’avant restent, sur le disque et à l’écran', t => {
  const { open } = folder(t);
  open().save({ name: 'Avant' });
  const full = { ...fs, writeFileSync: () => { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); } };
  const bar = open({ disk: full });
  assert.throws(() => bar.save({ name: 'Après' }), { message: 'Nom et logo non enregistrés : écriture impossible (ENOSPC).' });
  assert.equal(bar.view().name, 'Avant');
  assert.equal(open().view().name, 'Avant');
});

test('fichier abîmé : la file démarre sans nom ni logo, le bar est prévenu, un nouvel enregistrement répare', t => {
  for (const content of ['{', '{"version":9,"name":"Bar"}', `{"version":1,"name":"${'x'.repeat(60)}"}`, '{"version":1,"name":"Bar","logo":"data:image/png;base64,AAAA"}']) {
    const { open, file, log } = folder(t);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    const bar = open();
    assert.equal(bar.view(), null, content);
    assert.equal(bar.error(), 'Nom et logo illisibles : enregistre-les de nouveau.');
    assert.equal(log.length, 1);
    assert.match(log[0], /^Nom et logo du bar illisibles \(data\/bar\.json, /);
    bar.save({ name: 'Bar' });
    assert.equal(bar.error(), null);
    assert.equal(open().view().name, 'Bar');
  }
});

// Icônes de l'écran d'accueil, dessinées par la page du bar : ici, l'en-tête d'un
// PNG de la bonne taille suffit.
const icon = (size, seed = 1) => {
  const head = Buffer.from('\x89PNG\r\n\x1a\n\0\0\0\rIHDR', 'latin1'), box = Buffer.alloc(8);
  box.writeUInt32BE(size, 0); box.writeUInt32BE(size, 4);
  return url('png', Buffer.concat([head, box, Buffer.alloc(40, seed), Buffer.from('\0\0\0\0IEND\xaeB`\x82', 'latin1')]));
};
const icons = seed => ({ 180: icon(180, seed), 192: icon(192, seed), 512: icon(512, seed) });
const BAD_ICONS = { message: 'Icônes du logo illisibles.' };

test('icônes du logo : gardées avec lui, relues au démarrage, oubliées dès qu’il change', t => {
  const { open } = folder(t);
  const bar = open();
  assert.deepEqual([bar.icon(180), bar.iconMissing()], [null, false], 'sans logo, le micro');
  bar.save({ name: 'Bar', logo: url('png', PNG) });
  assert.deepEqual([bar.icon(180), bar.iconMissing()], [null, true], 'logo d’avant : à dessiner');
  const { logo } = bar.view();
  bar.saveIcons({ logo, images: icons(1) });
  const address = bar.icon(180);
  assert.match(address, /^\/bar-icon\/[a-f0-9]{16}-180\.png$/);
  assert.equal(bar.iconMissing(), false);
  assert.equal(url('png', bar.iconFile(address).buf), icon(180));
  assert.deepEqual([bar.iconFile(address.replace('-180', '-181')), bar.iconFile('/bar-icon/' + '0'.repeat(16) + '-180.png')], [null, null]);

  const later = open();
  assert.equal(later.icon(512), bar.icon(512), 'nouveau démarrage : les mêmes');
  later.save({ name: 'Autre nom' });
  assert.equal(later.icon(180), address, 'le nom ne les touche pas');
  later.saveIcons({ logo, images: icons(2) });
  assert.notEqual(later.icon(180), address, 'autre dessin, autre adresse');
  later.save({ logo: url('webp', WEBP) });
  assert.deepEqual([later.icon(180), later.iconMissing()], [null, true]);
  assert.throws(() => later.saveIcons({ logo, images: icons(1) }), { message: 'Le logo a changé entre-temps.' });
  later.save({ logo: null });
  assert.deepEqual([open().icon(180), open().iconMissing()], [null, false]);
});

test('icônes abîmées : refusées, ou ignorées au démarrage sans perdre le nom ni le logo', t => {
  const { open, file } = folder(t);
  const bar = open();
  bar.save({ name: 'Bar', logo: url('png', PNG) });
  const { logo } = bar.view();
  const cut = icon(180).slice(0, 60);
  for (const images of [undefined, {}, { ...icons(1), 180: icon(192) }, { ...icons(1), 512: undefined }, { ...icons(1), 180: url('webp', WEBP) },
    { ...icons(1), 180: cut }, { ...icons(1), 180: url('png', Buffer.concat([Buffer.from(icon(180).split(',')[1], 'base64'), Buffer.alloc(700 * 1024)])) }]) {
    assert.throws(() => bar.saveIcons({ logo, images }), BAD_ICONS);
  }
  assert.equal(bar.icon(180), null);
  bar.saveIcons({ logo, images: icons(1) });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const broken of ['x', { ...saved.icons, images: { 180: cut } }, { ...saved.icons, logo: '0'.repeat(16) }]) {
    fs.writeFileSync(file, JSON.stringify({ ...saved, icons: broken }));
    const again = open();
    assert.deepEqual([again.view(), again.error(), again.icon(180), again.iconMissing()], [{ name: 'Bar', logo }, null, null, true]);
  }
});

test('nom de l’application : celui du bar, sinon celui de l’hébergeur', t => {
  const { open } = folder(t);
  assert.equal(open().app(), null);
  const bar = open({ appName: () => 'Le Service du Soir' });
  assert.deepEqual([bar.app(), bar.view()], [{ name: 'Le Service du Soir', icon: 'Service du Soir' }, null]);
  bar.save({ name: 'Le 12' });
  assert.deepEqual(bar.app(), { name: 'Le 12', icon: 'Le 12' });
  bar.save({ name: '' });
  assert.equal(bar.app().name, 'Le Service du Soir');
});

test('démo : en mémoire seulement', t => {
  const { open, file } = folder(t);
  const bar = open({ persistent: false });
  bar.save({ name: 'Démo', logo: url('png', PNG) });
  assert.equal(bar.view().name, 'Démo');
  assert.equal(fs.existsSync(file), false);
});

test('vrai serveur : le bar règle, chaque téléphone reçoit, le logo se garde ; un client ne règle rien', async t => {
  const { startDemo } = require('./demo-server');
  const { base, port, dir, staff, tablePath, stop } = await startDemo(3360);
  t.after(stop);
  await staff('/api/staff/tables-create', { count: 1 });
  const [, , table, access] = (await tablePath('1')).split('/');
  // Les clients passent par l'autre port, comme derrière un tunnel.
  const phones = base.replace(`:${port}`, `:${port + 1}`);
  const seen = async () => (await fetch(`${phones}/api/state?table=${table}&access=${access}`).then(r => r.json())).bar;
  assert.equal(await seen(), undefined, 'rien de réglé : rien d’envoyé');
  assert.equal((await staff('/api/staff/state')).body.bar, null);

  const saved = await staff('/api/staff/bar', { name: 'Le Bar à Thym', logo: url('png', PNG) });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const bar = await seen();
  assert.deepEqual(bar, { name: 'Le Bar à Thym', logo: bar.logo });
  assert.deepEqual([saved.body.bar, (await staff('/api/staff/state')).body.bar], [bar, bar]);
  for (const origin of [base, phones]) {
    const image = await fetch(origin + bar.logo);
    assert.deepEqual([image.status, image.headers.get('content-type'), image.headers.get('cache-control'), image.headers.get('x-content-type-options')],
      [200, 'image/png', 'public, max-age=31536000, immutable', 'nosniff']);
    assert.ok(Buffer.from(await image.arrayBuffer()).equals(PNG));
    assert.equal((await fetch(`${origin}/logo/${'0'.repeat(16)}`)).status, 404);
  }
  const refused = await staff('/api/staff/bar', { logo: 'data:image/svg+xml;base64,PHN2Zy8+' });
  assert.deepEqual([refused.status, refused.body.error], [400, BAD_LOGO.message]);
  const stranger = await fetch(`${base}/api/staff/bar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"Pirate"}' });
  assert.equal(stranger.status, 403);
  assert.deepEqual(await seen(), bar, 'refus : rien ne change');
  await staff('/api/staff/bar', { name: '', logo: null });
  assert.equal(await seen(), undefined);
  assert.equal(fs.existsSync(path.join(dir, 'data', 'bar.json')), false, 'démo : rien sur le disque');
});

// Le parcours du gérant puis du client, dans un vrai navigateur, avec les logos
// que les bars ont vraiment : noir ou blanc sur fond transparent, avec de larges
// marges, photo, SVG.
test('en navigateur : le logo choisi reste lisible et sans marges, jusqu’à la page du client et au QR imprimé', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Nom et logo du bar en navigateur');
  const { startDemo } = require('./demo-server');
  const { base, key, staff, tablePath, stop } = await startDemo(3390);
  t.after(stop);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await staff('/api/staff/tables-create', { count: 1 });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }), problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (/Content Security Policy/.test(message.text())) problems.push(message.text()); });
  await page.goto(`${base}/staff?key=${key}`);
  const svg = (body, w = 600, h = 600) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`);
  // PNG dessiné dans la page : un rectangle de 200 × 60 au milieu de 600 × 600.
  const png = (color, background = 'transparent') => page.evaluate(([fill, behind]) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 600;
    const pen = canvas.getContext('2d');
    pen.fillStyle = behind;
    pen.fillRect(0, 0, 600, 600);
    pen.fillStyle = fill;
    pen.fillRect(200, 270, 200, 60);
    return canvas.toDataURL('image/png').split(',')[1];
  }, [color, background]).then(data => Buffer.from(data, 'base64'));
  const look = selector => page.locator(selector).evaluate(async image => {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    const at = (x, y) => [...pen.getImageData(x, y, 1, 1).data];
    return { width: canvas.width, height: canvas.height, corner: at(1, 1), middle: at(canvas.width >> 1, canvas.height >> 1) };
  });
  const [WHITE, NIGHT, BLACK] = [[255, 255, 255, 255], [15, 13, 26, 255], [0, 0, 0, 255]];
  // L'image envoyée est compressée : à quelques nuances près.
  const same = (color, wanted, message) => assert.ok(color.every((value, k) => Math.abs(value - wanted[k]) <= 12), `${message} (${color})`);
  const pick = async (name, mimeType, buffer) => {
    const before = await page.evaluate(() => document.querySelector('#barPreviewMark img')?.src || null);
    await page.setInputFiles('#barLogoFile', { name, mimeType, buffer });
    await page.waitForFunction(src => (document.querySelector('#barPreviewMark img')?.src || null) !== src, before);
    return look('#barPreviewMark img');
  };
  const dark = await pick('noir.png', 'image/png', await png('#000'));
  same(dark.corner, WHITE, 'logo noir : fond clair');
  same(dark.middle, BLACK, 'logo noir : son dessin');
  assert.deepEqual([dark.width, dark.height], [214, 74], 'les marges de 200 px sont parties');
  assert.equal(await page.locator('#barLogoTones').isVisible(), true);
  await page.locator('[data-logo-tone="dark"]').click();
  same((await look('#barPreviewMark img')).corner, NIGHT, 'fond sombre à la demande');
  const light = await pick('blanc.png', 'image/png', await png('#fff'));
  same(light.corner, NIGHT, 'logo blanc : fond sombre, lisible aussi sur le papier');
  same(light.middle, WHITE, 'logo blanc : son dessin');
  const vector = await pick('logo.svg', 'image/svg+xml', svg('<path fill="#c00" d="M8 8h8v8H8z"/>', 24, 24));
  assert.ok(vector.height === 144 && vector.width <= 480, `SVG de 24 px : agrandi sans flou (${JSON.stringify(vector)})`);
  same(vector.corner, WHITE, 'rouge : fond clair');
  const framed = await pick('fond-jaune.png', 'image/png', await png('#000', '#ffe000'));
  assert.deepEqual([framed.width, framed.height], [214, 74], 'fond uni : marges retirées aussi');
  same(framed.corner, [255, 224, 0, 255], 'fond uni : gardé');
  assert.equal(await page.locator('#barLogoTones').isVisible(), false, 'rien à choisir');
  const photo = await pick('photo.png', 'image/png', await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2000; canvas.height = 1000;
    const pen = canvas.getContext('2d'), paint = pen.createLinearGradient(0, 0, 2000, 1000);
    paint.addColorStop(0, '#0af'); paint.addColorStop(1, '#fa0');
    pen.fillStyle = paint; pen.fillRect(0, 0, 2000, 1000);
    return canvas.toDataURL('image/png').split(',')[1];
  }).then(data => Buffer.from(data, 'base64')));
  assert.deepEqual([photo.width, photo.height], [288, 144], 'photo : entière, réduite');
  assert.equal(await page.locator('#barLogoTones').isVisible(), false, 'elle a déjà son fond');
  await page.setInputFiles('#barLogoFile', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('bonjour') });
  await page.waitForFunction(() => /^Image illisible/.test(document.getElementById('toast').textContent));
  await page.setInputFiles('#barLogoFile', { name: 'vide.png', mimeType: 'image/png', buffer: await png('transparent') });
  await page.waitForFunction(() => /^Cette image est vide/.test(document.getElementById('toast').textContent));

  await page.fill('#barName', 'Le Bar à Thym');
  await page.locator('#saveBar').click();
  await page.waitForFunction(() => document.querySelector('#barPreviewMark img')?.src.includes('/logo/') && document.getElementById('saveBar').disabled);

  const phone = await browser.newPage({ viewport: { width: 390, height: 664 }, locale: 'fr-FR' });
  phone.on('pageerror', error => problems.push(error.message));
  await phone.goto(base + await tablePath('1'));
  await phone.waitForFunction(() => document.querySelector('#brandMark img')?.naturalWidth === 288);
  assert.deepEqual([await phone.textContent('#barName'), await phone.title()], ['Le Bar à Thym', 'Le Bar à Thym — karaoké']);
  const paper = await browser.newPage();
  await paper.goto(`${base}/print?key=${key}`);
  await paper.waitForFunction(() => document.querySelector('.card .bar-id img')?.naturalWidth === 288);
  assert.equal(await paper.textContent('.card .bar-id'), 'Le Bar à Thym');
  assert.deepEqual(problems, []);
});

// L'écran d'accueil : l'iPhone lit la page telle que le serveur l'envoie, Android
// le manifeste. Le logo posé par l'API est celui d'un bar d'avant ces icônes :
// ouvrir la page du bar suffit à les dessiner.
test('écran d’accueil : l’icône prend le logo déjà enregistré, entier et sur fond plein, sinon le micro', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Icône de l’écran d’accueil en navigateur');
  const { startDemo } = require('./demo-server');
  const { base, key, staff, tablePath, stop } = await startDemo(3420);
  t.after(stop);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await staff('/api/staff/tables-create', { count: 1 });
  const table = await tablePath('1');
  const appleOf = async address => /<link rel="apple-touch-icon" href="([^"]+)">/.exec(await (await fetch(base + address)).text())[1];
  const manifest = async () => (await (await fetch(`${base}/manifest.webmanifest`)).json()).icons;
  const plain = await manifest();
  assert.equal(await appleOf(table), '/icon-180.png');

  const tool = await browser.newPage();
  await tool.goto(`${base}/icon-192.png`);
  // Logos déjà enregistrés : dessinés à leur taille d'en-tête, fond compris.
  const draw = (width, height, background, color) => tool.evaluate(([w, h, behind, fill]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const pen = canvas.getContext('2d');
    pen.fillStyle = behind; pen.fillRect(0, 0, w, h);
    pen.fillStyle = fill; pen.fillRect(12, 12, w - 24, h - 24);
    return canvas.toDataURL('image/webp', 0.92);
  }, [width, height, background, color]);
  // Cadre du logo dans l'icône, sa couleur au centre et la plus petite opacité.
  const measure = address => tool.evaluate(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    const { data } = pen.getImageData(0, 0, canvas.width, canvas.height), size = canvas.width;
    let left = size, right = -1, top = size, bottom = -1, alpha = 255, reach = 0;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      alpha = Math.min(alpha, data[i + 3]);
      if (Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) < 120) continue;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      reach = Math.max(reach, Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / size);
    }
    const middle = (canvas.height / 2 * size + size / 2) * 4;
    return { size: [size, canvas.height], alpha, reach, corner: [...data.slice(0, 3)], middle: [...data.slice(middle, middle + 3)],
      box: [left, top, size - 1 - right, size - 1 - bottom].map(px => px / size) };
  }, base + address);
  const near = (color, wanted, message) => assert.ok(color.every((value, k) => Math.abs(value - wanted[k]) <= 12), `${message} (${color})`);

  let before = '/icon-180.png';
  // Page ouverte avant un changement de logo, puis posée : l'icône de maintenant.
  const late = async address => { const answer = await fetch(base + address); return [answer.status, answer.headers.get('content-type'), new URL(answer.url).pathname]; };
  for (const [what, width, height, background, behind, color, ink] of [
    ['large', 480, 100, '#ffffff', [255, 255, 255], '#c00020', [192, 0, 32]],
    ['haut', 60, 144, '#0f0d1a', [15, 13, 26], '#ffe000', [255, 224, 0]],
    ['carré', 144, 144, '#ffffff', [255, 255, 255], '#101010', [16, 16, 16]]]) {
    await staff('/api/staff/bar', { name: 'Le Bar à Thym', logo: await draw(width, height, background, color) });
    assert.equal(await appleOf(table), '/icon-180.png', `${what} : le micro tant que rien n’est dessiné`);
    assert.deepEqual(await manifest(), plain);
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const sent = page.waitForResponse(answer => answer.url().includes('/api/staff/bar/icons'));
    await page.goto(`${base}/staff?key=${key}`);
    assert.equal((await sent).status(), 200, what);
    const apple = await appleOf(table);
    assert.match(apple, /^\/bar-icon\/[a-f0-9]{16}-180\.png$/);
    assert.notEqual(apple, before, 'nouveau logo, nouvelle adresse');
    if (before !== '/icon-180.png') assert.deepEqual(await late(before), [200, 'image/png', apple]);
    before = apple;
    assert.equal(await appleOf(`/staff?key=${key}`), apple, 'la page du bar aussi');
    const icons = await manifest();
    assert.deepEqual(icons.map(({ sizes, type, purpose }) => ({ sizes, type, purpose })), plain.map(({ sizes, type, purpose }) => ({ sizes, type, purpose })));
    for (const [src, size, safe] of [[apple, 180, 0.6], [icons[0].src, 192, 0.4], [icons[1].src, 512, 0.4]]) {
      const answer = await fetch(base + src), image = Buffer.from(await answer.arrayBuffer());
      assert.deepEqual([answer.status, answer.headers.get('content-type'), answer.headers.get('cache-control'), image.toString('latin1', 1, 4)],
        [200, 'image/png', 'public, max-age=31536000, immutable', 'PNG'], src);
      const seen = await measure(src), label = `${what} en ${size} : ${JSON.stringify(seen)}`;
      assert.deepEqual([seen.size, seen.alpha], [[size, size], 255], label);
      near(seen.corner, behind, label);
      near(seen.middle, ink, label);
      const [left, top, right, bottom] = seen.box;
      assert.ok(Math.abs(left - right) < 0.02 && Math.abs(top - bottom) < 0.02, `centré, ${label}`);
      assert.ok(Math.min(left, top) > 0.05 && Math.min(left, top) < 0.24, `ni rogné ni perdu, ${label}`);
      assert.ok(seen.reach <= safe + 0.005, `dans la zone sûre, ${label}`);
      const ratio = (1 - left - right) / (1 - top - bottom);
      assert.ok(Math.abs(ratio / ((width - 24) / (height - 24)) - 1) < 0.08, `pas déformé, ${label}`);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }

  await staff('/api/staff/bar', { logo: null });
  assert.deepEqual([await appleOf(table), await manifest(), await late(before)], ['/icon-180.png', plain, [200, 'image/png', '/icon-180.png']]);

  // Un client n'y touche pas ; un logo illisible garde le micro.
  const stranger = await fetch(`${base}/api/staff/bar/icons`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(stranger.status, 403);
  await staff('/api/staff/bar', { logo: url('png', PNG) });
  const page = await browser.newPage(), errors = [], posts = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.method() === 'POST') posts.push(new URL(request.url()).pathname); });
  const asked = page.waitForResponse(answer => answer.url().includes('/logo/') && answer.request().resourceType() === 'fetch');
  await page.goto(`${base}/staff?key=${key}`);
  await asked;
  await page.waitForTimeout(300);
  assert.deepEqual([await appleOf(table), errors, posts.filter(route => route.includes('icons'))], ['/icon-180.png', [], []]);
});
