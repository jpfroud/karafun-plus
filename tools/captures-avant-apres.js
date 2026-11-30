#!/usr/bin/env node
'use strict';
// Mesure de l'avant/après (plan du 8 novembre, « Mesure de l'avant/après ») :
// lance la démo d'un dossier de sources (ou d'une révision git), la remplit
// toujours de la même façon, photographie les pages à 390×844 et écrit
// `mesures.json`. Outil de développement : ni dans le kit du bar
// (livrable.json), ni dans la suite hors ligne ; son test l'est.
//
//   node tools/captures-avant-apres.js <sources> <port> <sortie>
//
// Scénario, le même avant et après : 9 personnes, 8 chanteurs à 3 tables
// (4, 2 et 3 places) et une soliste « En solo » inscrite par un QR
// individuel ; 14 titres aux tables, un duo proposé par Emma à Alice (15e
// titre, en invitation) et 2 titres pour la soliste ; téléphones d'Alice et
// Bob (après « Plus tard (1 min) »), d'Emma et de la soliste ; page du bar,
// onglet par onglet ; Accueil et Plus avec chacune des deux formes du bandeau
// X1 (envoi suspendu, lecture automatique coupée), puis dans l'ouverture
// réelle (alerte KaraFun, bandeau, retraits en attente) ; enfin « Duos
// uniquement » et le téléphone d'Alice et Bob de nouveau.
//
// Codes de sortie : 0, mesures.json écrit ; 2, arguments faux ; 3,
// environnement (Playwright, démo) ; 1, le reste. Aucun arrêt n'écrit
// mesures.json, et aucune mesure n'y vaut null.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const NAME = 'captures-avant-apres';
const USAGE = `Usage : node tools/captures-avant-apres.js <sources> <port> <sortie>
  <sources>  dossier de sources (« . » pour la branche) ou révision git (ex. 1c15d72)
  <port>     port de la démo ; elle prend aussi <port>+1 et <port>+1001 (faux KaraFun)
  <sortie>   dossier de sortie, hors du dépôt : captures, demo.log et mesures.json
Codes de sortie : 0 mesures.json écrit ; 2 arguments faux ; 3 environnement (Playwright, démo) ; 1 le reste.`;

class Stop extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const stop = (code, text) => new Stop(code, `${NAME} : ${text}`);

const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

// Arguments : { help } ou { sources, revision, port, out } ; toute erreur est un Stop de code 2.
function parseArgs(argv, { root = ROOT, git = defaultGit } = {}) {
  if (argv.includes('-h') || argv.includes('--help')) return { help: true };
  const wrong = argv.find(arg => arg.startsWith('-') && arg !== '-');
  if (wrong) throw stop(2, `option inconnue ${wrong} ; rien n'est écrit. ${USAGE.split('\n')[0]}`);
  if (argv.length !== 3) throw stop(2, `trois arguments attendus, ${argv.length} reçus ; rien n'est écrit. ${USAGE.split('\n')[0]}`);
  const [sourceArg, portArg, outArg] = argv;
  const port = Number(portArg);
  if (!/^\d+$/.test(portArg) || port < 1024 || port + 1001 > 65535) {
    throw stop(2, `port ${portArg} invalide (de 1024 à 64534 : la démo prend aussi <port>+1 et <port>+1001) ; rien n'est écrit. Choisis un autre port, puis relance.`);
  }
  const out = path.resolve(outArg);
  if (inside(root, out)) {
    throw stop(2, `le dossier de sortie ${out} est dans le dépôt ; rien n'est écrit. Choisis un dossier hors du dépôt (les captures pèsent lourd), puis relance.`);
  }
  const folder = path.resolve(sourceArg);
  if (fs.existsSync(path.join(folder, 'server.js'))) return { sources: folder, revision: null, port, out };
  const commit = git(['rev-parse', '--verify', '--quiet', `${sourceArg}^{commit}`], root);
  if (!commit) {
    throw stop(2, `${sourceArg} n'est ni un dossier de sources (server.js absent) ni une révision git ; rien n'est écrit. Donne « . » pour la branche, ou une révision comme 1c15d72, puis relance.`);
  }
  return { sources: null, revision: sourceArg, commit: commit.trim(), port, out };
}

function defaultGit(args, cwd) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (_) { return null; }
}

// Copie d'une révision dans <sortie>/sources-<révision> ; une copie laissée
// par un arrêt brutal est retirée d'abord. Ses dépendances : le node_modules
// du dépôt quand les deux package-lock.json sont identiques, sinon les
// siennes, installées par npm ci (1c15d72 a encore socket.io, que le pont
// KaraFun par KCS de 51e1768 a retiré).
function checkout(revision, out) {
  const dir = path.join(out, `sources-${revision.replace(/[^\w.-]/g, '_')}`);
  const git = args => execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
  git(['worktree', 'prune']);
  if (fs.existsSync(dir)) {
    try { git(['worktree', 'remove', '--force', dir]); } catch (_) { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  git(['worktree', 'add', '--detach', dir, revision]);
  const copy = { dir, remove() { try { git(['worktree', 'remove', '--force', dir]); } catch (_) { /* déjà retirée */ } } };
  const lock = where => { try { return fs.readFileSync(path.join(where, 'package-lock.json'), 'utf8'); } catch (_) { return null; } };
  const modules = path.join(ROOT, 'node_modules');
  if (lock(ROOT) != null && lock(ROOT) === lock(dir) && fs.existsSync(modules)) {
    fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'junction');
    return copy;
  }
  try {
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (_) {
    copy.remove();
    throw stop(3, `dépendances de ${revision} non installées (npm ci dans sa copie) ; rien n'est écrit. Vérifie l'accès au registre npm, puis relance la même commande.`);
  }
  return copy;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run({ sources, revision, port, out }) {
  const { loadPlaywright } = require('../test/playwright-browser');
  const chromium = loadPlaywright();
  if (!chromium) {
    throw stop(3, 'Playwright ou Chromium absent (cherchés comme dans test/playwright-browser.js) ; rien n\'est écrit. Installe-les comme la CI : npm install --global playwright@1.56.1, puis playwright install --with-deps chromium ; puis relance la même commande.');
  }
  fs.mkdirSync(out, { recursive: true });
  fs.rmSync(path.join(out, 'mesures.json'), { force: true });
  const copy = revision ? checkout(revision, out) : null;
  const src = copy ? copy.dir : sources;
  const label = revision || src;
  const { staffRoute } = require('../test/staff-auth');
  const BASE = `http://127.0.0.1:${port}`;
  const log = fs.openSync(path.join(out, 'demo.log'), 'w');
  const server = spawn(process.execPath, ['server.js', '--demo', '--song-seconds', '120', '--port', String(port), '--no-open'],
    { cwd: src, stdio: ['ignore', log, log] });
  let browser = null;
  try {
    // `jar` : cookies d'un téléphone (place « En solo » liée à son appareil).
    const call = async (route, body, jar = null) => {
      const headers = { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(jar?.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) };
      const response = await fetch(BASE + await staffRoute(BASE, route), body === undefined ? { headers } : {
        method: 'POST', headers, body: JSON.stringify(body) });
      if (jar) for (const line of response.headers.getSetCookie?.() || []) { const [pair] = line.split(';'); const at = pair.indexOf('='); jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim()); }
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`${route} : ${json.error || response.status}`);
      return json;
    };
    // La démo répond dans les 30 s, faux KaraFun connecté.
    const started = Date.now();
    let ready = false;
    while (Date.now() - started < 30000 && server.exitCode == null) {
      try { if ((await call('/api/staff/state')).kf?.ready) { ready = true; break; } } catch (_) { /* pas encore */ }
      await sleep(200);
    }
    if (!ready) {
      throw stop(3, `la démo de ${label} ne répond pas après 30 s (ports ${port}, ${port + 1} et ${port + 1001}) ; rien n'est écrit. Sa sortie : ${path.join(out, 'demo.log')}. Un port pris ? Relance avec un autre port.`);
    }
    try { browser = await chromium.launch(); }
    catch (_) {
      throw stop(3, 'Playwright ou Chromium absent (cherchés comme dans test/playwright-browser.js) ; rien n\'est écrit. Installe-les comme la CI : npm install --global playwright@1.56.1, puis playwright install --with-deps chromium ; puis relance la même commande.');
    }
    const measures = await scenario({ call, browser, BASE, staffRoute, src, label, out });
    fs.writeFileSync(path.join(out, 'mesures.json'), `${JSON.stringify(measures, null, 1)}\n`);
    return measures;
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill();
    await new Promise(resolve => { if (server.exitCode != null) resolve(); else server.once('exit', resolve); setTimeout(resolve, 3000); });
    fs.closeSync(log);
    if (copy) copy.remove();
  }
}

async function scenario({ call, browser, BASE, staffRoute, src, label, out }) {
  // Remplissage, toujours le même.
  const songs = [...await call('/api/search?q=an'), ...await call('/api/search?q=on')];
  for (const [id, headcount] of [['1', 4], ['2', 2], ['3', 3]]) await call('/api/staff/table', { id, headcount });
  const state = await call('/api/staff/state');
  const accessOf = id => new URL(state.tables.find(table => table.id === id).url).pathname.split('/').pop();
  const P = {};
  for (const [table, name] of [['1', 'Alice'], ['1', 'Bob'], ['2', 'Emma'], ['3', 'Gaëlle'], ['2', 'Farid'], ['3', 'Hugo'], ['1', 'Chloé'], ['3', 'Inès']]) {
    P[name] = { ...await call('/api/join', { table, access: accessOf(table), name }), table, access: accessOf(table) };
  }
  let k = 0;
  const add = name => call('/api/table/song', { table: P[name].table, access: P[name].access, personId: P[name].id, token: P[name].token, song: songs[k++ % songs.length], mode: 'append' }, P[name].jar);
  for (const name of ['Alice', 'Emma', 'Gaëlle', 'Bob', 'Farid', 'Hugo', 'Chloé', 'Inès', 'Alice', 'Emma', 'Hugo', 'Alice', 'Bob', 'Inès']) await add(name);
  await call('/api/table/duet', { table: '2', access: accessOf('2'), personId: P.Emma.id, token: P.Emma.token, partnerId: P.Alice.id, song: songs[k++ % songs.length] });
  // La soliste : QR individuel, prénom, deux titres.
  const solo = state.tables.find(table => table.individual);
  const invitation = await call('/api/staff/solo-invite', { tableId: solo.id });
  const soloUrl = new URL(invitation.url);
  const soloAccess = soloUrl.pathname.split('/').pop();
  const jar = new Map();
  P.Zoé = { ...await call('/api/join', { table: solo.id, access: soloAccess, name: 'Zoé', invitation: soloUrl.searchParams.get('invitation') }, jar), table: solo.id, access: soloAccess, jar };
  for (let i = 0; i < 2; i++) await add('Zoé');
  await sleep(3000);
  const tableUrl = name => `${BASE}/t/${encodeURIComponent(P[name].table)}/${P[name].access}`;

  const measures = { sources: label, ecran: '390x844', pages: {}, releves: {} };
  const shoot = async (page, name) => {
    await sleep(500);
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    await page.screenshot({ path: path.join(out, `${name}-page.png`), fullPage: true });
    measures.pages[name] = await page.evaluate(() => ({
      hauteur: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
      mots: document.body.innerText.split(/\s+/).filter(Boolean).length }));
  };
  // Bas, haut ou hauteur d'un élément relevé : il doit exister (sinon arrêt, code 1).
  const box = async (page, selector, where) => {
    const rect = await page.evaluate(selector => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { haut: Math.round(r.top), bas: Math.round(r.bottom), hauteur: Math.round(r.height) };
    }, selector);
    if (!rect) throw stop(1, `${selector} introuvable sur ${where} (${label}) ; rien n'est écrit. Ce relevé doit rester (« Mesure de l'avant/après ») : corrige la page ou le scénario, puis relance.`);
    return rect;
  };
  const phone = async names => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'fr-FR' });
    const { table, access } = P[names[0]];
    const tokens = Object.fromEntries(names.map(name => [P[name].id, P[name].token]));
    // Son et vibration déjà réglés : pas de fenêtre de bienvenue.
    await context.addInitScript(([tokensKey, tokens, alertsKey]) => {
      try { localStorage.setItem(tokensKey, tokens); localStorage.setItem(alertsKey, '1'); } catch (_) { /* privé */ }
    }, [`kfPeople:${table}:${access}`, JSON.stringify(tokens), `kfAlerts:${table}:${access}`]);
    const cookies = [...(P[names[0]].jar || [])].map(([name, value]) => ({ name, value, url: BASE }));
    if (cookies.length) await context.addCookies(cookies);
    const page = await context.newPage();
    await page.goto(tableUrl(names[0]));
    await page.waitForTimeout(2500);
    return { context, page };
  };
  const later = async page => {
    for (let i = 0; i < 3; i++) {
      const button = page.locator('#attention:not([hidden]) [data-attn="later"]');
      if (!(await button.count())) break;
      await button.first().tap();
      await sleep(400);
    }
  };
  const tableTab = async (page, where, suffix = '') => {
    await page.evaluate(() => scrollTo(0, 0));
    await shoot(page, where);
    measures.releves[`${where}${suffix}`] = {
      ...(await page.locator('[data-add-song]').count() ? { plusChanson: (await box(page, '[data-add-song]', where)).bas } : {}),
      plusDuo: (await box(page, '[data-duet-song]', where)).bas,
      scene: (await box(page, '.stagebox', where)).hauteur,
      chanteurScene: (await box(page, '#stageWho', where)).hauteur,
    };
  };

  // Alice et Bob (table 1), après « Plus tard (1 min) » sur l'invitation d'Emma.
  const alice = await phone(['Alice', 'Bob']);
  await shoot(alice.page, 'participant-0-invitation');
  await later(alice.page);
  await tableTab(alice.page, 'participant-1-ma-table');
  await alice.page.locator('#nav-queue').tap();
  await alice.page.evaluate(() => scrollTo(0, 0));
  await shoot(alice.page, 'participant-2-la-file');
  await alice.page.locator('#nav-catalog').tap();
  await alice.page.waitForTimeout(1500);
  await alice.page.evaluate(() => scrollTo(0, 0));
  await shoot(alice.page, 'participant-3-catalogue');
  await alice.context.close();
  // Emma (table 2), qui a invité.
  const emma = await phone(['Emma']);
  await later(emma.page);
  await emma.page.evaluate(() => scrollTo(0, 0));
  await shoot(emma.page, 'participant-4-invitante');
  await emma.context.close();
  // La soliste.
  const zoe = await phone(['Zoé']);
  await later(zoe.page);
  await zoe.page.evaluate(() => scrollTo(0, 0));
  await shoot(zoe.page, 'participant-5-soliste');
  measures.releves['participant-5-soliste'] = { choisirUneChanson: (await box(zoe.page, '[data-quick-song]', 'participant-5-soliste')).bas };
  await zoe.context.close();

  // Page du bar : sans bandeau, puis avec chaque forme du bandeau X1, puis dans l'ouverture réelle.
  const staffSource = fs.readFileSync(path.join(src, 'public', 'staff.html'), 'utf8');
  const knowsX1 = /S\.autoClose/.test(staffSource);
  const now = Date.now();
  const banner = kind => ({ kind, at: now - 60000, closedAt: now - 3600000, eveningId: '2026-11-06_2100_ab12', openedAt: now - 12 * 3600000,
    titles: 37, singers: 18, autoStopped: true, privateEvent: false });
  const previous = ['Léa', 'Max', 'Nina', 'Oscar'].map((name, i) => ({ id: `prev${i}`, name, tableId: '1', table: 'Table 1', titles: i % 2, inKaraFun: 0 }));
  const shapes = {
    sans: null,
    'remise-a-zero': json => ({ ...json, autoClose: banner('reset'), previousEvening: [], settings: { ...json.settings, auto: false, autoPlay: false } }),
    decoupage: json => ({ ...json, autoClose: banner('split'), previousEvening: previous, settings: { ...json.settings, auto: false, autoPlay: false } }),
    'ouverture-reelle': json => ({ ...json, autoClose: banner('reset'), previousEvening: [], removalPending: 3,
      settings: { ...json.settings, auto: false, autoPlay: false }, kf: { ...json.kf, ready: false, connected: false, connection: undefined } }),
  };
  const staffContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'fr-FR' });
  const staff = await staffContext.newPage();
  let shape = null;
  await staff.route('**/api/staff/state**', async route => {
    if (!shape) return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: shape(await response.json()) });
  });
  await staff.goto(BASE + await staffRoute(BASE, '/staff'));
  await staff.waitForTimeout(2500);
  const tab = async name => {
    await staff.locator(`[data-tab-btn="${name}"]`).first().tap();
    await staff.waitForTimeout(700);
    await staff.evaluate(() => scrollTo(0, 0));
  };
  const firstRow = async where => {
    const row = await staff.evaluate(() => {
      const cards = [...document.querySelectorAll('#tBody .table-card')].map(card => card.getBoundingClientRect()).filter(r => r.height);
      if (!cards.length) return null;
      const top = cards[0].top, line = cards.filter(r => Math.abs(r.top - top) < 2);
      return { haut: Math.round(top), bas: Math.round(Math.max(...line.map(r => r.bottom))) };
    });
    if (!row) throw stop(1, `#tBody .table-card introuvable sur ${where} (${label}) ; rien n'est écrit. Ce relevé doit rester (« Mesure de l'avant/après ») : corrige la page ou le scénario, puis relance.`);
    return row;
  };
  for (const name of ['scene', 'file', 'accueil', 'reperes', 'plus']) {
    await tab(name);
    await shoot(staff, `bar-${name}`);
  }
  await tab('file');
  measures.releves['bar-file'] = { premiereLigne: (await box(staff, '#qBody .queue-item', 'bar-file')).haut };
  for (const [kind, reshape] of Object.entries(shapes)) {
    shape = reshape;
    await staff.reload();
    await staff.waitForTimeout(2500);
    const suffix = kind === 'sans' ? '' : `-${kind}`;
    const bandeau = async where => {
      if (kind === 'sans') return {};
      const x1 = await staff.evaluate(() => {
        const node = document.querySelector('#staffAlerts [data-alert="x1"]');
        return node ? Math.round(node.getBoundingClientRect().height) : null;
      });
      if (knowsX1 && !x1) {
        throw stop(1, `bandeau X1 « ${kind === 'decoupage' ? 'découpage' : 'remise à zéro'} » de hauteur nulle sur la branche ; rien n'est écrit. L'état ajouté à /api/staff/state n'a pas pris : compare-le à settings.autoClose (A2), puis relance.`);
      }
      const band = (await box(staff, '#staffAlerts', where)).hauteur;
      return { bandeauX1: x1 || 'absent', ...(kind === 'ouverture-reelle' ? { bande: band } : {}) };
    };
    await tab('accueil');
    await shoot(staff, `bar-accueil${suffix}`);
    measures.releves[`bar-accueil${suffix}`] = { ...await bandeau(`bar-accueil${suffix}`),
      qrIndividuel: (await box(staff, '#issueSoloInvitation', `bar-accueil${suffix}`)).bas,
      nouvelleTable: (await box(staff, '.new-table', `bar-accueil${suffix}`)).bas,
      premiereRangee: await firstRow(`bar-accueil${suffix}`) };
    await tab('plus');
    await shoot(staff, `bar-plus${suffix}`);
    measures.releves[`bar-plus${suffix}`] = { ...await bandeau(`bar-plus${suffix}`),
      battle: (await box(staff, '.battle-panel', `bar-plus${suffix}`)).haut,
      battleStatus: (await box(staff, '#battleStatus', `bar-plus${suffix}`)).bas,
      fermeture: (await box(staff, '#closingTime', `bar-plus${suffix}`)).bas };
  }
  await staffContext.close();

  // « Duos uniquement », puis le téléphone d'Alice et Bob de nouveau.
  await call('/api/staff/settings', { duoOnly: true });
  await sleep(1000);
  const again = await phone(['Alice', 'Bob']);
  await later(again.page);
  await tableTab(again.page, 'participant-6-ma-table-duos-uniquement');
  await again.context.close();
  return measures;
}

// Pile d'une erreur imprévue, adresse de la page du bar masquée (?key=…).
const masked = text => String(text).replace(/key=[^&\s"')]+/g, 'key=***');

async function main(argv = process.argv.slice(2)) {
  let options;
  try { options = parseArgs(argv); }
  catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(error.message);
    return error.code;
  }
  if (options.help) { console.log(USAGE); return 0; }
  try {
    const measures = await run(options);
    console.log(`${NAME} : ${Object.keys(measures.pages).length} pages mesurées ; ${path.join(options.out, 'mesures.json')}`);
    return 0;
  } catch (error) {
    if (error instanceof Stop) { console.error(error.message); return error.code; }
    console.error(`${NAME} : erreur imprévue ; rien n'est écrit.\n${masked(error.stack || error)}`);
    return 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = { parseArgs, main, USAGE, Stop };
