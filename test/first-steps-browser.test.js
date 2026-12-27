'use strict';
// Guide « Premiers pas » et aide « Voir où » dans un vrai navigateur, sur un vrai
// serveur : en démonstration (faux KaraFun), puis sur une installation neuve.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

// Fin d'un essai : du dernier ouvert au premier. `t.after` va dans l'autre
// sens : le serveur s'arrêterait sous une page qui l'interroge encore.
const ends = new WeakMap();
function atEnd(t, stop) {
  if (!ends.has(t)) {
    ends.set(t, []);
    t.after(async () => {
      const errors = [];
      for (const end of ends.get(t).reverse()) try { await end(); } catch (error) { errors.push(error); }
      if (errors.length) throw errors[0];
    });
  }
  ends.get(t).push(stop);
}
async function start(t, { demo = true, env = {}, cwd = sandboxCopy(), port = null } = {}) {
  port ||= await choosePorts(3460);
  const settings = serverEnv(env);
  const child = launch([...(demo ? ['--demo'] : []), '--no-open', '--port', String(port)], { env: settings, cwd });
  atEnd(t, () => child.stop());
  const base = `http://127.0.0.1:${port}`, phones = `http://127.0.0.1:${port + 1}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/healthz`).then(r => r.ok, () => false)) break;
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  // Mode PC : la clé change à chaque démarrage, le PC la donne à sa boucle locale.
  const key = settings.KARAOKE_STAFF_KEY_FILE ? fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim()
    : new URL((await fetch(`${base}/`, { redirect: 'manual' })).headers.get('location'), base).searchParams.get('key');
  const call = async (route, body, headers = { 'x-staff-key': key }) => {
    const r = await fetch(base + route, { headers: { ...headers, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const state = async () => (await call('/api/staff/state')).body;
  // /healthz répond avant que le faux KaraFun soit relié.
  if (demo) for (let i = 0; !(await state()).karafun.ready; i++) {
    assert.ok(i < 200 && child.exitCode === null, `faux KaraFun relié\n${child.stdoutText}${child.stderrText}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return { base, phones, key, call, state, port, stop: () => child.stop() };
}
// Le rappel de début de soirée n'existe pas en démonstration : la page le reçoit comme dans un vrai bar.
const withReminder = page => page.route('**/api/staff/state*', async route => {
  const response = await route.fetch();
  return route.fulfill({ response, json: { ...await response.json(), startReminder: 1 } });
});
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';
async function open(t, viewport = { width: 1280, height: 860 }, more = {}) {
  const browser = await loadPlaywright().launch();
  atEnd(t, () => browser.close());
  const page = await browser.newPage({ viewport, ...more }), problems = [];
  // Une interception encore en route finit en silence.
  atEnd(t, () => page.unrouteAll({ behavior: 'ignoreErrors' }));
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => problems.push(error.message));
  return { page, problems };
}
const title = (page, text) => page.locator('#fsTitle', { hasText: text }).waitFor();
const plain = text => text.replace(/\u00a0/g, ' ');
const press = (page, name) => page.locator('#firstSteps').getByRole('button', { name, exact: true }).click();
const fits = page => page.evaluate(() => { const d = document.getElementById('firstSteps'); return d.scrollWidth <= d.clientWidth && document.documentElement.scrollWidth <= innerWidth; });

test('interface de l’hébergeur : réservée au bar, sans code, prénom ni titre', async t => {
  const { call } = await start(t);
  assert.equal((await call('/api/staff/first-steps', undefined, {})).status, 403);
  assert.deepEqual((await call('/api/staff/first-steps')).body, { done: true, step: 'where', karafun: 'connected' });
  assert.equal((await call('/api/staff/first-steps', { action: 'step', step: 'lune' })).status, 400);
  assert.equal((await call('/api/staff/first-steps', { action: 'step', step: 'try' })).status, 200);
  assert.deepEqual((await call('/api/staff/first-steps')).body, { done: true, step: 'try', karafun: 'connected' });
});

for (const width of [1280, 320]) test(`le guide en entier, en largeur ${width}`, async t => {
  if (!loadPlaywright()) return skipped('Premiers pas en navigateur');
  const { base, phones, key, state, call } = await start(t);
  // La démonstration coche « Lecture automatique » : un vrai bar neuf, non.
  await call('/api/staff/settings', { autoPlay: false });
  const { page, problems } = await open(t, { width, height: 740 });
  const asked = [];
  page.on('request', request => asked.push(new URL(request.url()).pathname));
  await page.goto(`${base}/staff?key=${key}`);
  await page.waitForFunction(() => document.getElementById('kfPill').textContent !== '…');
  assert.equal(await page.locator('#firstSteps').isVisible(), false, 'bar installé : rien ne s’ouvre seul');
  assert.equal(asked.includes('/first-steps.js'), false, 'le guide n’est chargé que quand il s’ouvre');
  await page.goto('about:blank');
  await page.goto(`${base}/staff?key=${key}#premiers-pas`);

  await title(page, 'Où est KaraFun ?');
  assert.equal(await page.locator('#firstSteps').getByRole('button', { name: 'Continuer' }).isDisabled(), true);
  await page.locator('#fs-place-here').check();
  await page.locator('#fs-app-stage').check();
  assert.ok(await fits(page));
  await press(page, 'Continuer');

  await title(page, 'Allumer la Télécommande');
  await page.getByText('✓ KaraFun est relié.').first().waitFor();
  await press(page, 'Continuer');

  await title(page, 'Vérifier que « Démarrer en pause » est coché');
  assert.ok(await fits(page));
  assert.deepEqual(await page.locator('#firstSteps .fs-picture img').evaluateAll(all => all.map(img => [img.complete && img.naturalWidth > 0, !!img.alt])), [[true, true]]);
  assert.equal(await page.locator('.fs-mark').count(), 2);
  // Qui coche quoi : KaraFun montre deux réglages, le bar confirme les deux autres.
  const ticks = () => page.locator('.fs-ticks li').evaluateAll(all => all.map(li => [li.querySelector('.fs-state').textContent, li.classList.contains('done')]));
  const count = text => page.locator('.fs-count', { hasText: text }).waitFor();
  await count('Réglage 3 sur 4');
  assert.deepEqual(await ticks(), [['vu dans KaraFun', true], ['vu dans KaraFun', true], ['à confirmer', false], ['ensuite', false]]);
  assert.equal(plain(await page.locator('.fs-ask').textContent()), 'KaraFun ne nous dit pas si c’est coché : à confirmer ici.');
  // Phrase et bouton visibles sans défiler, et rien ne prend le curseur.
  const yes = page.locator('.fs-foot .btn.primary');
  const inView = target => target.evaluate(node => { const { top, bottom } = node.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; });
  assert.deepEqual([await inView(page.locator('.fs-ask')), await inView(yes)], [true, true]);
  // De retour de KaraFun : le bouton s'éclaire, sans curseur ni défilement.
  const lit = () => page.locator('#firstSteps').evaluate(d => [d.classList.contains('fs-back'), d.scrollTop, document.activeElement.id]);
  assert.deepEqual(await lit(), [false, 0, 'fsTitle']);
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
  assert.deepEqual(await lit(), [true, 0, 'fsTitle']);
  assert.notEqual(await yes.evaluate(b => getComputedStyle(b).animationName), 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual(await yes.evaluate(b => [getComputedStyle(b).animationName, getComputedStyle(b).boxShadow !== 'none']), ['none', true], 'mouvement réduit : le halo seul');
  await page.emulateMedia({ reducedMotion: null });
  // À quoi sert le geste : lu avant l'image, sans défiler.
  assert.ok(await page.getByText('Une chanson attend alors que le chanteur soit prêt.').evaluate(p => p.getBoundingClientRect().bottom < document.querySelector('.fs-foot').getBoundingClientRect().top));
  await press(page, 'Oui, c’est coché');
  await title(page, 'Vérifier que « Afficher le QR Code sur l’écran » est décoché');
  await count('Réglage 4 sur 4');
  assert.equal(plain(await page.locator('.fs-just').textContent()), '✓ « Démarrer en pause » coché : confirmé ici');
  assert.deepEqual((await ticks()).slice(2), [['confirmé ici', true], ['à confirmer', false]]);
  assert.equal((await lit())[0], false, 'nouvel écran : plus de halo');
  assert.ok(await inView(yes));
  await press(page, 'Oui, c’est décoché');
  await title(page, 'Régler KaraFun');
  assert.deepEqual((await ticks()).map(row => row[0]), ['vu dans KaraFun', 'vu dans KaraFun', 'confirmé ici', 'confirmé ici']);
  assert.equal((await state()).startReminder, null, 'rappel de début de soirée déjà fait');
  await press(page, 'Continuer');

  await title(page, 'Essayer avec un téléphone');
  const url = new URL((await state()).firstSteps.trial.url);
  assert.equal(await page.locator('.fs-qr').evaluate(img => img.decode().then(() => img.naturalWidth > 0)), true);
  assert.ok(await fits(page));
  const [, , table, access] = url.pathname.split('/').map(decodeURIComponent);
  const phone = async (route, body) => {
    const r = await fetch(phones + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  // Le faux KaraFun lance le titre dès qu'il arrive ; le vrai, réglé « Démarrer
  // en pause », attend « Lecture » : la page voit donc la chanson lancée ensuite.
  const played = [];
  await page.route('**/api/staff/kf*', route => { played.push(route.request().postDataJSON()); return route.continue(); });
  await page.route('**/api/staff/state*', async route => {
    const response = await route.fetch(), json = await response.json();
    if (json.firstSteps.trial && played.length < 2) json.firstSteps.trial.started = false;
    return route.fulfill({ response, json });
  });
  const person = await phone('/api/table/person', { table, access, name: 'S01' });
  await page.locator('.fs-ticks li.done', { hasText: 'Téléphone arrivé' }).waitFor();
  await phone('/api/table/song', { table, access, personId: person.id, token: person.token, song: { songId: 2001, title: 'Essai', artist: 'Démo' } });
  await press(page, '▶ Lecture');
  await page.locator('.fs-note.bad', { hasText: 'KaraFun Stage n’a pas lancé la chanson' }).waitFor();
  await press(page, '▶ Lecture');
  await page.getByText('✓ Ça chante !').first().waitFor(); // seulement après le second envoi
  assert.deepEqual(played, [{ action: 'play' }, { action: 'play' }]);
  await press(page, 'Continuer');

  // Lancer la soirée : le choix règle vraiment l'application, avec son délai.
  await title(page, 'Lancer la soirée');
  assert.deepEqual([(await state()).settings.autoPlay, await page.locator('[name=fs-launch]:checked').count()], [false, 0], 'rien de réglé sans un geste');
  assert.deepEqual(await page.locator('.fs-foot .btn').allTextContents(), ['Plus tard']);
  await call('/api/staff/settings', { playDelaySec: 12 });
  await page.getByText('12 secondes après chaque chanson, la suivante part').waitFor();
  const chain = async (value, wanted) => {
    await page.locator(`#fs-launch-${value}`).check();
    await page.locator('.fs-foot .btn.primary', { hasText: 'Continuer' }).waitFor();
    await page.waitForFunction(id => document.querySelector('[name=fs-launch]:checked')?.id === id, `fs-launch-${value}`);
    assert.equal((await state()).settings.autoPlay, wanted);
  };
  await chain('auto', true);
  await chain('hand', false);
  assert.ok(await fits(page));
  await press(page, 'Continuer');

  // La page du bar sur un téléphone : son QR privé, puis l'étape se coche seule.
  await title(page, 'La page du bar sur un téléphone');
  assert.equal(await page.locator('.fs-qr').evaluate(img => img.decode().then(() => img.getAttribute('src').startsWith('/qr/staff.svg?key='))), true);
  await page.getByText('À ne pas montrer aux clients').waitFor();
  assert.deepEqual(await page.locator('.fs-foot .btn').allTextContents(), ['Plus tard']);
  assert.ok(await fits(page));
  const barPhone = await page.context().browser().newContext({ viewport: { width: 390, height: 740 }, userAgent: ANDROID, hasTouch: true });
  const inHand = await barPhone.newPage();
  await inHand.goto(`${base}/staff?key=${key}#telephone`);
  await title(inHand, 'La page du bar sur un téléphone');
  await page.locator('.fs-note.ok', { hasText: 'est ouverte sur un téléphone' }).waitFor();
  assert.equal(await page.locator('.fs-qr').count(), 0);
  await barPhone.close();
  await press(page, 'Continuer');

  await title(page, 'Accueillir les clients');
  const after = await state();
  assert.deepEqual([after.tables.some(x => x.id === table), after.queue.length], [false, 0], 'table d’essai et chanson parties');
  assert.deepEqual(after.stageHistory, [], '« Derniers passages » : rien de l’essai');
  // Retour refait une table d'essai du même nom : aucune coche de la précédente.
  await press(page, 'Retour');
  await title(page, 'La page du bar sur un téléphone');
  await press(page, 'Retour');
  await title(page, 'Lancer la soirée');
  await press(page, 'Retour');
  await title(page, 'Essayer avec un téléphone');
  await page.locator('.fs-qr').waitFor();
  assert.equal(await page.locator('.fs-ticks li.done').count(), 0);
  await press(page, 'Plus tard');
  await title(page, 'Lancer la soirée');
  await press(page, 'Continuer');
  await title(page, 'La page du bar sur un téléphone');
  await press(page, 'Continuer');
  await title(page, 'Accueillir les clients');
  await page.locator('#fs-welcome-tables').check();
  await page.locator('#fsCount').fill('3');
  await page.locator('#fsSeats').fill('5');
  await press(page, 'Créer pour ce soir seulement');
  await page.getByText('✓ 3 tables prêtes pour ce soir.').first().waitFor();
  assert.deepEqual((await state()).tables.filter(x => x.id !== 'Comptoir').map(x => x.headcount), [5, 5, 5], 'des places, sinon aucun chanteur ne s’inscrit');
  // Des QR imprimés une seule fois : aucune table de plus pour ce soir.
  const opened = (await state()).tables.length;
  await press(page, 'Préparer les QR');
  await page.getByText('✓ 3 tables prêtes.').first().waitFor();
  const prepared = await state();
  assert.deepEqual([prepared.lastingQr, prepared.tables.length], [{ count: 3, places: 5, error: null }, opened]);
  await page.locator('.fs-panel').getByRole('link', { name: 'Imprimer les QR' }).waitFor();
  assert.equal(await page.locator('#fsTables').count(), 0, 'la liste se change sur la page d’impression, qui prévient avant de tuer un QR déjà collé');
  // Des tables et des personnes seules, le même soir.
  await page.locator('#fs-welcome-solo').check();
  await page.locator('.fs-panel', { hasText: 'QR individuel' }).waitFor();
  assert.deepEqual([await page.locator('#fs-welcome-tables').isChecked(), await page.locator('#firstSteps').getByRole('button', { name: 'Continuer' }).count()], [true, 1]);
  // Tout décoché : rien ne se recoche seul, même les tables déjà créées.
  for (const key of ['solo', 'tables']) await page.locator(`#fs-welcome-${key}`).uncheck();
  assert.equal(await page.locator('#firstSteps input[name="fs-welcome"]:checked').count(), 0);
  for (const key of ['tables', 'solo']) await page.locator(`#fs-welcome-${key}`).check();
  await press(page, 'Montrer un QR maintenant');
  await page.locator('.fs-qr').waitFor();
  await page.locator('#fs-welcome-party').check();
  await press(page, 'Préparer le QR');
  await page.locator('.fs-qr[src^="/qr-evenement"]').waitFor();
  assert.ok(await fits(page));
  await press(page, 'Continuer');
  await title(page, 'C’est prêt');
  // La fiche à imprimer : ici et dans « Plus », celle du KaraFun choisi d'abord.
  const picked = (await state()).firstSteps.app, sheets = ['/fiche-karafun.pdf', '/fiche-karafun-stage.pdf'];
  if (picked === 'stage') sheets.reverse();
  assert.equal(await page.locator('#firstSteps a[href$=".pdf"]').getAttribute('href'), sheets[0]);
  assert.deepEqual(await page.locator('#settingsSheets a').evaluateAll(all => all.map(a => a.getAttribute('href'))), sheets);
  for (const sheet of sheets) {
    const reply = await fetch(new URL(sheet, page.url()));
    assert.deepEqual([reply.status, reply.headers.get('content-type'), Buffer.from(await reply.arrayBuffer()).subarray(0, 5).toString()], [200, 'application/pdf', '%PDF-'], sheet);
  }
  await press(page, 'Terminer');
  await page.locator('#firstSteps').waitFor({ state: 'hidden' });
  // L'essai n'a rien laissé dans la soirée : ni « déjà chanté », ni statistiques.
  const { stats, names } = (await call('/api/staff/stats')).body;
  assert.deepEqual([stats.timeline.stages.filter(x => x.title === 'Essai').length, JSON.stringify([stats, names]).includes(person.id)], [0, false]);
  assert.ok(!JSON.stringify((await call('/api/staff/stats/export?names=1')).body).includes('"name":"S01"'));
  await call('/api/staff/settings', { auto: false });
  const [, , table1, access1] = new URL((await state()).tables.find(x => x.id === '1').url).pathname.split('/').map(decodeURIComponent);
  const guest = await phone('/api/table/person', { table: table1, access: access1, name: 'S02' });
  await phone('/api/table/song', { table: table1, access: access1, personId: guest.id, token: guest.token, song: { songId: 2001, title: 'Essai', artist: 'Démo' } });
  assert.deepEqual((await state()).queue.map(line => [line.title, line.repeat]), [['Essai', undefined]]);
  assert.deepEqual(problems, []);
});

test('réglages selon ce que KaraFun dit : faux, muet, puis liaison coupée', async t => {
  if (!loadPlaywright()) return skipped('Réglages de KaraFun en navigateur');
  const { base, key, call } = await start(t);
  const { page, problems } = await open(t, { width: 360, height: 740 });
  const world = { ready: true, askOptions: false, singerRotation: false };
  await page.route('**/api/staff/state*', async route => {
    const response = await route.fetch(), json = await response.json();
    json.kf = { ...json.kf, ready: world.ready, preferences: { askOptions: world.askOptions, singerRotation: world.singerRotation } };
    return route.fulfill({ response, json });
  });
  await call('/api/staff/first-steps', { action: 'where', place: 'here', app: 'stage' });
  await call('/api/staff/first-steps', { action: 'step', step: 'settings' });
  await page.goto(`${base}/staff?key=${key}#premiers-pas`);
  const ask = text => page.locator('.fs-ask', { hasText: text }).waitFor(), labels = () => page.locator('.fs-foot .btn').allTextContents();
  // Faux : KaraFun le dira lui-même, il n'y a rien à confirmer.
  await title(page, 'Vérifier que « Demander les options » est coché');
  await ask('Cet écran avance tout seul');
  assert.deepEqual(await labels(), ['Plus tard']);
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
  assert.equal(await page.locator('#firstSteps').evaluate(d => d.classList.contains('fs-back')), false, 'rien à toucher : rien ne s’éclaire');
  // Muet : le même réglage redevient une confirmation.
  world.askOptions = null;
  await ask('KaraFun ne nous dit pas si c’est coché');
  assert.deepEqual(await labels(), ['Oui, c’est coché', 'Plus tard']);
  world.askOptions = true; world.singerRotation = null;
  await title(page, 'Couper la rotation des chanteurs');
  assert.match(plain(await page.locator('.fs-just').textContent()), /« Demander les options » coché : vu dans KaraFun$/);
  await ask('KaraFun ne nous dit pas si elle est coupée');
  await press(page, 'Oui, elle est coupée');
  await title(page, 'Vérifier que « Démarrer en pause » est coché');
  // Liaison coupée un instant : ce que KaraFun a déjà dit reste vu, l'écran ne recule pas.
  world.ready = false; world.askOptions = null;
  await page.locator('.fs-note.bad', { hasText: 'KaraFun n’est plus relié' }).waitFor();
  await title(page, 'Vérifier que « Démarrer en pause » est coché');
  await press(page, 'Plus tard');
  await title(page, 'Vérifier que « Afficher le QR Code sur l’écran » est décoché');
  assert.deepEqual(await page.locator('.fs-state').allTextContents(), ['vu dans KaraFun', 'confirmé ici', 'plus tard', 'à confirmer']);
  assert.ok(await fits(page));
  assert.deepEqual(problems, []);
});

test('installation neuve : s’ouvre seul, reprend ailleurs, se ferme avec Retour, puis se tait', async t => {
  if (!loadPlaywright()) return skipped('Premiers pas sur une installation neuve');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-heberge-'));
  atEnd(t, () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const put = (open, { url = 'https://exemple.fr/espace', ...more } = {}) => fs.writeFileSync(path.join(dir, 'hebergeur.json'), JSON.stringify({ ...more, clientAccess: { open, link: { text: 'Ouvrir la soirée', url } } }));
  put(false);
  const { base, key, call, state } = await start(t, { demo: false, env: { KARAOKE_HOST_DIR: dir } });
  const { page, problems } = await open(t, { width: 375, height: 740 });
  // Soirée unique : rien ne s'ouvre seul, « Plus » l'ouvre encore.
  await page.route('**/api/staff/state*', async route => {
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...await response.json(), oneNight: true } });
  });
  await page.goto(`${base}/staff?key=${key}#plus`);
  await page.waitForFunction(() => document.getElementById('kfPill').textContent !== '…');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#firstSteps').isVisible(), false);
  await page.locator('#guideBtn').click();
  await title(page, 'Où est KaraFun ?');
  await page.unrouteAll({ behavior: 'wait' });
  await page.goto('about:blank');
  await page.goto(`${base}/staff?key=${key}`);
  await title(page, 'Où est KaraFun ?');
  assert.deepEqual((await call('/api/staff/first-steps')).body, { done: false, step: 'where', karafun: 'never' });
  await page.locator('#fs-place-other').check();
  await page.locator('#fs-app-karafun').check();
  await press(page, 'Continuer');
  await title(page, 'Allumer la Télécommande');
  // Aucun champ ne prend le curseur, et rien ne part sans code.
  assert.equal(await page.evaluate(() => document.activeElement.id), 'fsTitle');
  await press(page, 'Relier KaraFun');
  await page.locator('.fs-note.bad', { hasText: 'Recopier d’abord les chiffres' }).waitFor();
  // Au téléphone, la raison d'un refus tient à l'écran avec le champ, sans que le curseur y aille.
  await page.setViewportSize({ width: 390, height: 640 });
  await page.reload();
  await title(page, 'Allumer la Télécommande');
  await press(page, 'Relier KaraFun');
  await page.locator('.fs-note.bad', { hasText: 'Recopier d’abord les chiffres' }).waitFor();
  assert.deepEqual(await page.evaluate(() => [...['.fs-note.bad', '#fsCode'].map(one => { const { top, bottom } = document.querySelector(`#firstSteps ${one}`).getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; }), document.activeElement.id === 'fsCode']), [true, true, false]);
  await page.locator('#fsCode').fill('12 34');
  await page.waitForTimeout(2500);
  assert.equal(await page.inputValue('#fsCode'), '12 34', 'la saisie survit aux relectures');
  assert.equal(await page.locator('#firstSteps').evaluate(d => { d.scrollTop = 0; return d.scrollTop; }), 0);
  await page.waitForTimeout(2500);
  assert.equal(await page.locator('#firstSteps').evaluate(d => d.scrollTop), 0, 'le même message ne ramène pas la page');
  assert.ok(await fits(page));

  await page.reload();
  await title(page, 'Allumer la Télécommande');
  await page.goBack();
  await page.locator('#firstSteps').waitFor({ state: 'hidden' });

  await call('/api/staff/first-steps', { action: 'step', step: 'try' });
  await page.reload();
  await page.locator('.fs-note', { hasText: 'Accès du téléphone en cours d’ouverture' }).waitFor();
  assert.equal(await page.locator('.fs-qr').count(), 0);
  await page.locator('#firstSteps').getByRole('link', { name: 'Ouvrir la soirée' }).waitFor({ timeout: 25000 });
  put(true);
  await page.locator('.fs-qr').waitFor();

  await press(page, 'Passer le guide');
  await page.locator('#firstSteps').waitFor({ state: 'hidden' });
  assert.deepEqual([(await call('/api/staff/first-steps')).body, (await state()).tables.some(x => x.id === 'Essai')], [{ done: true, step: 'ready', karafun: 'never' }, false]);
  // La fermeture recule d'une étape : finie, avant de recharger.
  await page.waitForFunction(() => !history.state?.dialog);
  await page.reload();
  await page.waitForFunction(() => document.getElementById('kfPill').textContent !== '…');
  assert.equal(await page.locator('#firstSteps').isVisible(), false);

  // Dernier écran, chez un hébergeur qui ouvre soirée par soirée : son lien
  // d'abord, même pendant un essai ; soirée ouverte, il n'y a plus qu'à finir.
  const evening = page.locator('#eveningLine');
  assert.equal(await evening.textContent(), 'Soirée pas encore ouverte. Ouvrir la soirée');
  await page.goto('about:blank');
  await page.goto(`${base}/staff?key=${key}#premiers-pas`);
  await title(page, 'Où est KaraFun ?');
  await call('/api/staff/first-steps', { action: 'step', step: 'ready' });
  await title(page, 'C’est prêt');
  await page.locator('.fs-note', { hasText: 'à faire quand les clients arrivent' }).waitFor();
  assert.deepEqual(await page.locator('#firstSteps .fs-foot .btn').evaluateAll(all => all.map(b => [b.textContent, b.classList.contains('primary')])), [['Ouvrir la soirée', false], ['Terminer', false]], 'aucun ne pousse à ouvrir trop tôt');
  put(true, { serviceEndsAt: new Date(Date.now() + 5 * 3600000).toISOString() });
  await page.locator('#firstSteps .btn.primary', { hasText: 'Terminer' }).waitFor();
  assert.match(await evening.textContent(), /^Soirée ouverte jusqu’à (demain )?\d\d:\d\d\.$/);
  // Heure du navigateur figée à 15 h : le jour se dit dès que ce n'est plus aujourd'hui.
  const three = new Date(new Date().setHours(15, 0, 0, 0)), after = days => new Date(three.getFullYear(), three.getMonth(), three.getDate() + days, 16, 3);
  await page.clock.setFixedTime(three);
  for (const [days, shown] of [[1, 'demain 16:03'], [2, `${after(2).toLocaleDateString('fr-FR', { weekday: 'long' })} 16:03`]]) {
    put(true, { serviceEndsAt: after(days).toISOString() });
    await page.locator('#eveningLine', { hasText: `Soirée ouverte jusqu’à ${shown}.` }).waitFor();
  }
  put(true, { url: `http://localhost:${new URL(base).port}/print` });
  await press(page, 'Ouvrir la soirée');
  await page.waitForURL(/localhost:\d+\/print$/);
  assert.equal((await call('/api/staff/first-steps')).body.done, true);
  assert.deepEqual(problems, []);
});

const PC = { KARAOKE_MODE: undefined, KARAOKE_PUBLIC_URL: undefined, KARAOKE_STAFF_URL: undefined, KARAOKE_STAFF_KEY_FILE: undefined };
test('icône du téléphone, mode PC : posée en deux gestes, elle ouvre encore la page du bar après un redémarrage, jusqu’à « Les oublier »', async t => {
  if (!loadPlaywright()) return skipped('Icône de la page du bar en navigateur');
  const cwd = sandboxCopy(), first = await start(t, { demo: false, env: PC, cwd });
  await first.call('/api/staff/first-steps', { action: 'finish' });
  const { page, problems } = await open(t, { width: 390, height: 740 }, { userAgent: IPHONE, hasTouch: true });
  await page.goto(`${first.base}/staff?key=${first.key}#telephone`);
  await title(page, 'La page du bar sur un téléphone');
  assert.equal(await page.locator('.fs-qr').count(), 0, 'déjà sur un téléphone : pas de QR');
  assert.equal((await first.state()).staffPhones, 0, 'rien n’est gardé sans le demander');
  await press(page, 'Mettre l’icône');
  await page.locator('.fs-steps', { hasText: 'Sur l’écran d’accueil' }).waitFor();
  assert.ok(await fits(page));
  const kept = () => new URL(page.url()).searchParams.get('key');
  const phoneKey = kept();
  assert.notEqual(phoneKey, first.key);
  assert.equal((await first.state()).staffPhones, 1);
  assert.equal(fs.readFileSync(path.join(cwd, 'data', 'staff-phones.json'), 'utf8').includes(phoneKey), false, 'seule son empreinte est gardée');
  // Fermée, la fenêtre recule d'une étape : l'adresse, donc l'icône, garde la clé.
  await page.locator('.fs-foot .btn').click();
  await page.locator('#firstSteps').waitFor({ state: 'hidden' });
  await page.waitForFunction(wanted => !history.state?.dialog && new URL(location.href).searchParams.get('key') === wanted, phoneKey);
  // L'icône redemandée sur la même page : toujours la même clé.
  await page.evaluate(() => document.getElementById('phoneBtn').click());
  await press(page, 'Mettre l’icône');
  await page.locator('.fs-steps', { hasText: 'Sur l’écran d’accueil' }).waitFor();
  assert.deepEqual([kept(), (await first.state()).staffPhones], [phoneKey, 1]);
  await page.goto('about:blank');
  await page.goto(`${first.base}/staff?key=${first.key}#telephone`);
  await page.waitForFunction(() => document.getElementById('kfPill').textContent !== '…');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('#firstSteps').isVisible(), false, 'proposée une seule fois');
  await first.stop();

  const second = await start(t, { demo: false, env: PC, cwd, port: first.port });
  assert.notEqual(second.key, first.key);
  const status = async key => (await second.call('/api/staff/state', undefined, { 'x-staff-key': key })).status;
  assert.deepEqual([await status(first.key), await status(phoneKey), await status('x'.repeat(32))], [403, 200, 403]);
  assert.equal((await fetch(`${second.phones}/staff?key=${phoneKey}`)).status, 403, 'jamais sur le port des clients');
  await page.goto(`${second.base}/staff?key=${phoneKey}#plus`);
  await page.locator('#phoneBtn').click();
  await title(page, 'La page du bar sur un téléphone');
  await press(page, 'Mettre l’icône');
  await page.locator('.fs-steps', { hasText: 'Sur l’écran d’accueil' }).waitFor();
  assert.deepEqual([kept(), (await second.state()).staffPhones], [phoneKey, 1], 'le même téléphone garde sa clé');
  await page.locator('.fs-foot .btn').click();
  // La fermeture recule d’une étape, un peu après : finie, avant de quitter la page.
  await page.waitForFunction(() => !history.state?.dialog);
  assert.equal((await second.call('/api/staff/phone-forget', {})).status, 200);
  assert.deepEqual([await status(phoneKey), (await second.state()).staffPhones], [403, 0]);
  assert.equal((await second.call('/api/staff/phone-keep', {})).status, 409, 'oublié jusqu’au redémarrage, même avec la clé du jour');
  // Le QR d'un nouveau démarrage, scanné par le même téléphone : l'icône est proposée de nouveau.
  await page.goto('about:blank');
  await page.goto(`${second.base}/staff?key=${second.key}#telephone`);
  await title(page, 'La page du bar sur un téléphone');
  assert.deepEqual(problems, []);
});

test('téléphone chez un hébergeur : son lien, sinon son espace, sinon le QR ; Android et navigateurs sans icône', async t => {
  if (!loadPlaywright()) return skipped('Page du bar sur un téléphone, mode hébergé');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-heberge-'));
  atEnd(t, () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const put = settings => fs.writeFileSync(path.join(dir, 'hebergeur.json'), JSON.stringify(settings));
  const backLink = { text: 'Mon espace', url: 'https://exemple.fr/espace' };
  put({ backLink, staffPhoneLink: { text: 'Ouvrir sur mon téléphone', url: 'https://exemple.fr/telephone' } });
  const { base, key, call } = await start(t, { demo: false, env: { KARAOKE_HOST_DIR: dir } });
  await call('/api/staff/first-steps', { action: 'step', step: 'phone' });
  const { page, problems } = await open(t);
  await page.goto(`${base}/staff?key=${key}#premiers-pas`);
  assert.equal(await page.locator('#firstSteps').getByRole('link', { name: 'Ouvrir sur mon téléphone' }).getAttribute('href'), 'https://exemple.fr/telephone');
  assert.equal(await page.locator('.fs-qr').count(), 0);
  put({ backLink });
  await page.locator('.fs-address', { hasText: 'https://exemple.fr/espace' }).waitFor();
  assert.equal(await page.locator('.fs-qr').count(), 0);
  put({});
  await page.locator('.fs-qr').waitFor();

  for (const [userAgent, text] of [[ANDROID, 'Ajouter à l’écran d’accueil'], [`${ANDROID} Instagram 400`, 'dans Chrome'], [`${IPHONE} DuckDuckGo/7`, 'Continuer dans Safari']]) {
    const phone = await open(t, { width: 320, height: 640 }, { userAgent, hasTouch: true });
    await phone.page.goto(`${base}/staff?key=${key}`);
    await title(phone.page, 'La page du bar sur un téléphone');
    await press(phone.page, 'Mettre l’icône');
    await phone.page.locator('#firstSteps').getByText(text).first().waitFor();
    assert.ok(await fits(phone.page));
    const link = phone.page.locator('a[href^="x-safari-"]');
    if (await link.count()) assert.equal(await link.getAttribute('href'), `x-safari-${base}/staff?key=${key}#telephone`);
    assert.deepEqual(phone.problems, []);
  }
  assert.equal((await call('/api/staff/state')).body.staffPhones, null, 'la clé du serveur ne change pas');
  assert.deepEqual(problems, []);
});

test('KaraFun sur Mac : deviné, ses textes et ses images, puis Windows d’un geste', async t => {
  if (!loadPlaywright()) return skipped('KaraFun sur Mac en navigateur');
  const { base, key, call, state } = await start(t);
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Safari/605.1.15';
  const { page, problems } = await open(t, { width: 1280, height: 860 }, { userAgent: MAC });
  await withReminder(page);
  const steps = async () => (await page.locator('#firstSteps .fs-steps li').allTextContents()).map(plain);
  const images = () => page.locator('#firstSteps .fs-picture img').evaluateAll(all => Promise.all(all.map(async img => { await img.decode(); return [img.getAttribute('src').slice(7), img.naturalWidth === img.width || img.naturalWidth === Number(img.getAttribute('width'))]; })));
  const see = keys => page.evaluate(list => { const button = document.querySelector('[data-see]'); button.dataset.see = list; button.click(); }, keys);
  await page.goto(`${base}/staff?key=${key}#premiers-pas`);
  await title(page, 'Où est KaraFun ?');
  assert.equal(await page.locator('[data-fs="system"][aria-pressed="true"]').textContent(), 'Mac');
  await page.locator('#fs-place-here').check();
  await page.locator('#fs-app-karafun').check();
  await press(page, 'Continuer');
  await title(page, 'Allumer la Télécommande');
  assert.equal((await state()).firstSteps.system, 'mac');
  await press(page, 'Continuer');
  await title(page, 'Vérifier que « Démarrer en pause » est coché');
  assert.deepEqual(await steps(), ['Ouvrir le menu « Lecture », tout en haut de l’écran du Mac.', 'Regarder l’avant-dernière ligne, « Démarrer en pause ». Déjà cochée : ne rien toucher. Sinon, la cocher.']);
  assert.deepEqual(await images(), [['mac-lecture.webp', true]]);
  // Stage sur Mac : les menus en texte seulement.
  await call('/api/staff/first-steps', { action: 'app', app: 'stage' });
  await page.waitForFunction(() => !document.querySelector('#firstSteps .fs-picture'));
  await press(page, 'C’est un PC Windows');
  await page.locator('#firstSteps img[src*="stage-pause"]').waitFor();
  assert.deepEqual([(await state()).firstSteps.system, (await steps())[0]], ['windows', 'Ouvrir le menu « Lecture », en haut de KaraFun.']);
  await page.keyboard.press('Escape');
  await page.locator('#firstSteps').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !history.state?.dialog);

  await call('/api/staff/first-steps', { action: 'app', app: 'karafun' });
  await call('/api/staff/first-steps', { action: 'system', system: 'mac' });
  await page.waitForFunction(() => document.querySelector('[data-see]'));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[data-see]'));
  await see('remote,options,qr');
  await title(page, 'Où régler KaraFun');
  assert.deepEqual(await images(), ['mac-telecommande', 'mac-code', 'mac-lecture', 'mac-telecommande', 'mac-qr-ecran'].map(name => [`${name}.webp`, true]));
  assert.ok((await steps()).includes('Cocher « Télécommande », si ce n’est pas déjà fait.'));
  assert.doesNotMatch((await steps()).join(' '), /« On »|« Options »/, 'mots de Windows');
  assert.equal(await page.getByText('Image prise sous Windows').count(), 0);
  await page.locator('#firstSteps').getByRole('button', { name: 'KaraFun Stage' }).click();
  assert.deepEqual((await images()).map(image => image[0]), ['stage-telecommande.webp', 'stage-code.webp', 'stage-telecommande.webp', 'stage-qr-ecran.webp']);
  assert.equal(await page.getByText('Image prise sous Windows').count(), 2);
  await page.locator('#firstSteps').getByRole('button', { name: 'Windows', exact: true }).click();
  assert.equal(await page.locator('#firstSteps img[src*="stage-options"]').count(), 1);
  assert.equal(await page.getByText('Image prise sous Windows').count(), 0);
  assert.ok(await fits(page));
  assert.deepEqual(problems, []);
});

test('« Voir où » : le rappel de début de soirée ouvre les bonnes images', async t => {
  if (!loadPlaywright()) return skipped('Voir où en navigateur');
  const { base, key } = await start(t);
  const { page, problems } = await open(t, { width: 320, height: 640 });
  await withReminder(page);
  await page.goto(`${base}/staff?key=${key}`);
  await page.locator('[data-alert="start"]').getByRole('button', { name: 'Voir où' }).click();
  await title(page, 'Où régler KaraFun');
  assert.deepEqual(await page.locator('.fs-help h3').allTextContents(), ['Vérifier que «\u00a0Démarrer en pause\u00a0» est coché', 'Vérifier que «\u00a0Afficher le QR Code sur l’écran\u00a0» est décoché']);
  assert.deepEqual((await page.locator('.fs-help .fs-ask').allTextContents()).map(plain), ['KaraFun ne nous dit pas si c’est coché : c’est à vérifier à l’œil.', 'KaraFun ne nous dit pas si c’est décoché : c’est à vérifier à l’œil.']);
  await page.locator('#firstSteps').getByRole('button', { name: 'KaraFun Stage' }).click();
  assert.ok((await page.locator('.fs-picture img').first().getAttribute('src')).includes('stage-pause'));
  assert.ok(await fits(page));
  await page.keyboard.press('Escape');
  await page.locator('#firstSteps').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !history.state?.dialog);
  // Les autres « Voir où » de la page (code absent, administrateur, invités) : aucun trou dans les phrases.
  await page.evaluate(() => { const see = document.querySelector('[data-see]'); see.dataset.see = 'remote,admin,guests'; see.click(); });
  await title(page, 'Où régler KaraFun');
  assert.equal(await page.locator('.fs-help').count(), 3);
  assert.doesNotMatch(await page.locator('#firstSteps').textContent(), /undefined/);
  assert.deepEqual(problems, []);
});
