'use strict';
// Soirée fermée pendant que des téléphones restent ouverts : la porte de
// l'hébergeur répond à la place de l'application. Le téléphone le dit, ne
// demande plus rien, et revient seul sur la file si la soirée rouvre.
const assert = require('node:assert/strict');
const http = require('node:http');
const { test } = require('node:test');
const { loadPlaywright, skipped } = require('./playwright-browser');
const { startDemo } = require('./demo-server');

const plain = text => text.replace(/\u00a0/g, ' ');

// La porte : elle laisse passer, répond elle-même (`answer`), fait
// demander « Je suis là » (`ask`), ou coupe le réseau (`cut`). Ses propres
// réponses tardent un peu, comme sur un vrai réseau.
const LATE_MS = 100;
async function gateFor(t, target) {
  const gate = { answer: null, cut: false, ask: false, reads: 0 };
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/state')) gate.reads++;
    if (gate.cut) { req.socket.destroy(); return; }
    if (gate.answer) {
      const [status, body] = gate.answer;
      setTimeout(() => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
      }, LATE_MS);
      return;
    }
    const { origin: _, 'accept-encoding': __, ...headers } = req.headers;
    const pass = http.request(target + req.url, { method: req.method, headers: { ...headers, host: new URL(target).host } }, answer => {
      if (!gate.ask || !req.url.startsWith('/api/state')) { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); return; }
      // C'est bientôt son tour : la question « Je suis là », sans attendre la fin d'une chanson.
      const parts = [];
      answer.on('data', part => parts.push(part)).on('end', () => {
        const state = JSON.parse(Buffer.concat(parts));
        for (const person of state.tablePeople || []) person.needConfirm = true;
        res.writeHead(answer.statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(state));
      });
    });
    pass.on('error', () => res.destroy());
    req.pipe(pass);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  gate.base = `http://127.0.0.1:${server.address().port}`;
  return gate;
}

test('soirée fermée : le téléphone le dit, ne demande plus rien, et revient seul à la réouverture', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Soirée fermée, téléphones ouverts');
  const demo = await startDemo(3580), problems = [];
  let browser;
  t.after(async () => { await browser?.close(); await demo.stop(); });
  await demo.staff('/api/staff/tables-create', { count: 2, headcount: 4 });
  const gate = await gateFor(t, demo.base);
  browser = await chromium.launch();
  const phoneSings = async (table, name, title) => {
    const page = await (await browser.newContext({ locale: 'fr-FR', viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })).newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => problems.push(error.message));
    await page.clock.install();
    await page.goto(gate.base + await demo.tablePath(table));
    await page.fill('#firstName', name);
    await page.tap('#joinSubmit');
    await page.getByRole('button', { name: `Ajouter une chanson pour ${name}` }).tap();
    await page.fill('#searchInput', title);
    await page.locator('.song-row', { hasText: title }).first().tap();
    await page.tap('#appendSong');
    return page;
  };
  await phoneSings('1', 'Nora', 'Wannabe');
  const karim = await phoneSings('2', 'Karim', 'Zombie');
  // L'horloge avance de quatre secondes en quatre secondes, et chaque lecture de
  // l'état reçoit sa réponse avant la suite. D'un seul saut, sa limite de douze
  // secondes tomberait avant la réponse : la page se dirait hors ligne à tort.
  const waiting = new Set();
  karim.on('request', request => { if (new URL(request.url()).pathname === '/api/state') waiting.add(request); });
  for (const end of ['requestfinished', 'requestfailed']) karim.on(end, request => waiting.delete(request));
  const pass = async ms => {
    for (let left = ms; left > 0; left -= 4000) {
      await karim.clock.runFor(Math.min(left, 4000));
      for (let i = 0; waiting.size; i++) { assert.ok(i < 1000, 'lecture de l’état sans réponse'); await new Promise(resolve => setTimeout(resolve, 10)); }
    }
  };
  gate.ask = true;
  await karim.waitForSelector('#attention:not([hidden])');
  assert.match(await karim.textContent('#attention'), /Karim/);

  // Rien d'autre à l'écran que la phrase, et la date si elle est connue.
  const calm = async (title, next) => {
    await karim.locator('#overTitle', { hasText: title }).waitFor();
    assert.equal(plain(await karim.locator('#overBox').innerText()).trim(), [title, next].filter(Boolean).join('\n\n'));
    for (const id of ['attention', 'sheet', 'stageBox', 'tabsNav', 'mainContent', 'conn', 'infoBar', 'nameGate']) assert.equal(await karim.isVisible(`#${id}`), false, id);
    assert.ok(await karim.evaluate(() => document.documentElement.scrollWidth <= innerWidth && !document.querySelector('header').inert && !/^\(|🔴/.test(document.title)));
  };
  const back = async () => {
    await karim.locator('#overBox').waitFor({ state: 'hidden' });
    await karim.locator('#tabsNav').waitFor();
    assert.match(await karim.locator('#peopleList').textContent(), /Karim/, 'prénom et table gardés');
  };
  const reopen = async () => { gate.answer = null; await pass(25000); await back(); };

  // 1. La fermeture, avec la date du prochain karaoké.
  gate.answer = [403, { erreur: 'pas_commence', message: 'x', finished: true, next: '2032-01-09T21:00:00+01:00' }];
  await pass(5000);
  await calm('Le karaoké est fini pour ce soir.', 'Prochain karaoké : vendredi 9 janvier, 21 h');
  // Une lecture toutes les vingt secondes, plus toutes les quatre.
  gate.reads = 0;
  await pass(60000);
  assert.ok(gate.reads >= 2 && gate.reads <= 4, `${gate.reads} lectures en une minute`);
  // Réveil de l'espace : toujours calme, puis la file.
  gate.answer = [503, { erreur: 'reveil', message: 'x' }];
  await pass(25000);
  await calm('Le karaoké est fini pour ce soir.', 'Prochain karaoké : vendredi 9 janvier, 21 h');
  await reopen();

  // 2. Téléphone verrouillé pendant la fermeture, puis rallumé : tout de suite.
  const locked = value => karim.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, value);
  await locked(true);
  gate.answer = [404, { erreur: 'karaoke_ferme', message: 'x' }];
  await locked(false);
  await calm('Le karaoké n’est pas ouvert pour le moment.');
  gate.answer = null;
  await locked(true);
  await locked(false);
  await back();

  // 3. Un geste juste après la fermeture : la même page, sans attendre le relevé.
  gate.answer = [409, { code: 'NOT_OPEN', error: 'x', finished: true, bar: { name: 'Bar', logo: null, next: '2032-01-09T21:00:00+01:00' } }];
  await karim.locator('#attention [data-attn="confirm"]').click();
  await calm('Le karaoké est fini pour ce soir.', 'Prochain karaoké : vendredi 9 janvier, 21 h');
  await reopen();

  // 4. Une démo ou une soirée unique finie se dit pareil ; une vraie coupure reste « Hors ligne ».
  gate.answer = [403, { erreur: 'demonstration_finie', message: 'x' }];
  await pass(5000);
  await calm('Le karaoké est fini pour ce soir.');
  await reopen();
  gate.cut = true;
  await pass(5000);
  await karim.locator('#conn', { hasText: 'Hors ligne' }).waitFor();
  assert.equal(await karim.isVisible('#overBox'), false);
  assert.deepEqual(problems, []);
});
