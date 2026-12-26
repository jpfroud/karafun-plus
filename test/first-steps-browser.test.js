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
async function start(t, { demo = true, env = {} } = {}) {
  const port = await choosePorts(3460), settings = serverEnv(env);
  const child = launch([...(demo ? ['--demo'] : []), '--no-open', '--port', String(port)], { env: settings, cwd: sandboxCopy() });
  atEnd(t, () => child.stop());
  const base = `http://127.0.0.1:${port}`, phones = `http://127.0.0.1:${port + 1}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/healthz`).then(r => r.ok, () => false)) break;
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const key = fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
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
  return { base, phones, key, call, state };
}
async function open(t, viewport = { width: 1280, height: 860 }) {
  const browser = await loadPlaywright().launch();
  atEnd(t, () => browser.close());
  const page = await browser.newPage({ viewport }), problems = [];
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
  const { base, phones, key, state } = await start(t);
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
  assert.equal(plain(await page.locator('.fs-ask').textContent()), 'KaraFun ne nous dit pas si c’est coché : c’est vous qui le confirmez.');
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
  assert.deepEqual(played, [{ action: 'play' }, { action: 'play' }]);
  await page.getByText('✓ Ça chante !').first().waitFor();
  await press(page, 'Continuer');

  await title(page, 'Accueillir les clients');
  assert.match(plain(await page.locator('.fs-life').textContent()), /^Ces QR sont bons jusqu’à (ce|demain) matin, 8 h\. Ensuite, il en faut de nouveaux\.$/);
  const after = await state();
  assert.deepEqual([after.tables.some(x => x.id === table), after.queue.length], [false, 0], 'table d’essai et chanson parties');
  // Retour refait une table d'essai du même nom : aucune coche de la précédente.
  await press(page, 'Retour');
  await page.locator('.fs-qr').waitFor();
  assert.equal(await page.locator('.fs-ticks li.done').count(), 0);
  await press(page, 'Plus tard');
  await title(page, 'Accueillir les clients');
  await page.locator('#fs-welcome-tables').check();
  await page.locator('#fsCount').fill('3');
  await page.locator('#fsSeats').fill('5');
  await page.locator('#fsTables button').click();
  await page.getByText('✓ 3 tables prêtes.').first().waitFor();
  assert.deepEqual((await state()).tables.filter(x => x.id !== 'Comptoir').map(x => x.headcount), [5, 5, 5], 'des places, sinon aucun chanteur ne s’inscrit');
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
  await press(page, 'Terminer');
  await page.locator('#firstSteps').waitFor({ state: 'hidden' });
  assert.deepEqual(problems, []);
});

test('réglages selon ce que KaraFun dit : faux, muet, puis liaison coupée ; durée des QR', async t => {
  if (!loadPlaywright()) return skipped('Réglages de KaraFun en navigateur');
  const { base, key, call } = await start(t);
  const { page, problems } = await open(t, { width: 360, height: 740 });
  const world = { ready: true, askOptions: false, singerRotation: false };
  let more = {};
  await page.route('**/api/staff/state*', async route => {
    const response = await route.fetch(), json = await response.json();
    json.kf = { ...json.kf, ready: world.ready, preferences: { askOptions: world.askOptions, singerRotation: world.singerRotation } };
    return route.fulfill({ response, json: { ...json, ...more } });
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

  await call('/api/staff/first-steps', { action: 'step', step: 'welcome' });
  const life = page.locator('.fs-life');
  await title(page, 'Accueillir les clients');
  more = { autoNewEvening: false };
  await life.filter({ hasText: 'Supprimer toutes les tables' }).waitFor();
  more = { oneNight: true };
  await life.filter({ hasText: 'pour cette soirée seulement' }).waitFor();
  // La page à imprimer dit la même chose.
  for (const [extra, text] of [[{}, /sont bons jusqu’à (ce|demain) matin, 8 h/], [{ autoNewEvening: false }, /Supprimer toutes les tables/], [{ oneNight: true }, /pour cette soirée seulement/]]) {
    more = extra;
    await page.goto(`${base}/print?key=${key}`);
    await page.locator('#life', { hasText: text }).waitFor();
  }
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
  await page.locator('#fsCode').fill('12 34');
  await page.waitForTimeout(2500);
  assert.equal(await page.inputValue('#fsCode'), '12 34', 'la saisie survit aux relectures');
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
  await page.locator('.fs-note', { hasText: 'à faire quand vos clients arrivent' }).waitFor();
  assert.deepEqual(await page.locator('#firstSteps .fs-foot .btn').evaluateAll(all => all.map(b => [b.textContent, b.classList.contains('primary')])), [['Ouvrir la soirée', false], ['Terminer', false]], 'aucun ne pousse à ouvrir trop tôt');
  put(true, { serviceEndsAt: new Date(Date.now() + 5 * 3600000).toISOString() });
  await page.locator('#firstSteps .btn.primary', { hasText: 'Terminer' }).waitFor();
  assert.match(await evening.textContent(), /^Soirée ouverte jusqu’à \d/);
  put(true, { url: `http://localhost:${new URL(base).port}/print` });
  await press(page, 'Ouvrir la soirée');
  await page.waitForURL(/localhost:\d+\/print$/);
  assert.equal((await call('/api/staff/first-steps')).body.done, true);
  assert.deepEqual(problems, []);
});

test('« Voir où » : le rappel de début de soirée ouvre les bonnes images', async t => {
  if (!loadPlaywright()) return skipped('Voir où en navigateur');
  const { base, key } = await start(t);
  const { page, problems } = await open(t, { width: 320, height: 640 });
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
  assert.deepEqual(problems, []);
});
