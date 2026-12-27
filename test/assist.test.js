'use strict';
// Mode assistance de la page du bar (X-Karaoke-Assist, mode hébergé) et lecture
// du rapport (GET /api/staff/report), sur un vrai serveur hébergé en démo.
// Des secrets reconnaissables sont posés partout où la file en garde ; chaque
// route, tirée du code, est demandée, et aucune réponse ne doit en citer un.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assist = require('../lib/assist');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const HOST = 'bar.exemple.fr', ORIGIN = `https://${HOST}`;
const CODE = '314159', NOTE = 'Zibeline à pois', CLIENT = 'c0ffee00c0ffee00c0ffee00c0ffee00';
const PHOTO = `data:image/png;base64,${Buffer.from('photo reconnaissable').toString('base64')}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Toute route écrite dans server.js : la table des gestes, et chaque chemin
// comparé ou préfixe du routeur. Une route ajoutée demain y entre seule.
const POSTS = [...new Set([...source.matchAll(/'POST (\/[^']+)'/g)].map(m => m[1]))];
const GETS = [...new Set([...source.matchAll(/'GET (\/[^']+)'/g), ...source.matchAll(/'(\/[a-z][\w./-]*)'/g)].map(m => m[1]))];

async function start(t, env = {}, args = ['--demo']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-assistance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const port = await choosePorts(3440), cwd = sandboxCopy();
  const settings = serverEnv({ KARAOKE_HOST_DIR: dir, KARAOKE_TRUSTED_PROXIES: '127.0.0.0/8', ...env });
  const child = launch([...args, '--no-open', '--port', String(port)], { env: settings, cwd });
  t.after(() => child.stop());
  for (let i = 0; ; i++) {
    if (await fetch(`http://127.0.0.1:${port}/healthz`).then(r => r.ok, () => false)) break;
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await sleep(50);
  }
  const key = fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
  // node:http : fetch n'envoie ni l'hôte ni l'origine choisis.
  const ask = (route, { method = 'GET', body, headers = {}, mode, on = port } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: on, path: route, method, agent: false, headers: { Host: HOST, ...(mode === undefined ? {} : { 'X-Karaoke-Assist': mode }),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* pas du JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject).setTimeout(15000, () => req.destroy(new Error(`${method} ${route} sans réponse`)));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const staff = (route, body) => ask(route, { method: body === undefined ? 'GET' : 'POST', body, headers: { 'X-Staff-Key': key } });
  const act = (route, body = {}, headers = {}) => ask(route, { method: 'POST', body, mode: 'act', headers: { Origin: ORIGIN, ...headers } });
  return { dir, cwd, port, key, child, ask, staff, act, state: async () => (await staff('/api/staff/state')).json };
}

// Une soirée pleine de secrets ; rend ceux qu'aucune réponse ne doit citer.
async function fill(app) {
  const { staff, ask, port, key, state } = app;
  for (const id of ['7', '8']) assert.equal((await staff('/api/staff/table', { id, headcount: 4 })).status, 200);
  await staff('/api/staff/table/rename', { tableId: '7', name: 'Tablée visible' });
  const tables = (await state()).tables, seven = tables.find(row => row.id === '7');
  const [, , table, access] = new URL(seven.url).pathname.split('/');
  const joined = await ask('/api/join', { method: 'POST', on: port + 1, body: { table, access, name: 'Prénom visible' }, headers: { Host: 'clients.exemple.fr' } });
  assert.equal(joined.status, 200, joined.text);
  const second = await ask('/api/join', { method: 'POST', on: port + 1, body: { table, access, name: 'Autre prénom', photo: PHOTO }, headers: { Host: 'clients.exemple.fr' } });
  for (const [who, title] of [[joined.json, 'Un titre'], [joined.json, 'Un autre titre'], [second.json, 'Titre du second']]) {
    const sent = await ask('/api/table/song', { method: 'POST', on: port + 1, headers: { Host: 'clients.exemple.fr' }, body: { table, access, personId: who.person?.id || who.personId || who.id,
      token: who.token || who.person?.token, song: { songId: 1000 + title.length, title, artist: 'Artiste', duration: 200 } } });
    assert.equal(sent.status, 200, sent.text);
  }
  const person = (await state()).people.find(p => p.name === 'Prénom visible');
  const noted = await staff('/api/staff/person/identify', { personId: person.id, note: NOTE });
  assert.equal(noted.status, 200, noted.text);
  assert.equal((await staff('/api/staff/spotify', { action: 'client', clientId: CLIENT })).status, 200);
  const invited = await staff('/api/staff/solo-invite', {});
  assert.equal(invited.status, 200, invited.text);
  await staff('/api/staff/private-event', { active: true });
  await staff('/api/staff/bar', { name: 'Le Petit Bar' });
  const full = await state(), text = JSON.stringify(full);
  for (const known of [NOTE, CLIENT]) assert.ok(text.includes(known), `secret posé : ${known}`);
  // Chaque adresse de table, d'invitation ou d'événement : son dernier morceau est le secret.
  const links = [...text.matchAll(/https:\/\/clients\.exemple\.fr\/[^"\s]+/g)].flatMap(([url]) => new URL(url).pathname.split('/').filter(part => part.length >= 12));
  assert.ok(/^\d{4,}$/.test(full.code) && full.kf.username, 'code et compte de la télécommande');
  assert.ok(links.length >= 2, 'adresses de tables dans l’état du bar');
  return { person, secrets: [...new Set([key, NOTE, CLIENT, access, joined.json.token, second.json.token, full.kf?.username, full.code, ...links].filter(Boolean))] };
}
// Un code n'est fait que de chiffres : cherché entier, pas dans une heure.
const cites = (text, secret) => /^\d+$/.test(secret) ? new RegExp(`(?<!\\d)${secret}(?!\\d)`).test(text) : text.includes(secret);
const quiet = (answer, secrets, where) => {
  const all = answer.text + JSON.stringify(answer.headers);
  for (const secret of secrets) assert.ok(!cites(all, secret), `${where} cite un secret (${secret.slice(0, 4)}…)`);
};

test('chaque route : regarder n’ouvre que sa liste, agir que la sienne, et aucune réponse ne cite un secret', async t => {
  const app = await start(t), { ask, act, key } = app, { person, secrets } = await fill(app);
  assert.ok(POSTS.length > 80 && GETS.length > 40, `routes tirées du code : ${POSTS.length} et ${GETS.length}`);
  assert.ok(['/print', '/stats', '/api/staff/report', '/api/staff/stats/export', '/spotify/callback', '/qr/staff.svg', '/internal/shutdown', '/readyz'].every(route => GETS.includes(route)));
  const open = new Set(['/staff', '/api/staff/state', ...assist.FILES]);
  const keyed = { 'X-Staff-Key': key, 'X-Karaoke-Staff-Entry': '1' };
  for (const mode of ['view', 'act']) {
    const refusal = mode === 'view' ? 'ASSIST_VIEW' : 'ASSIST_REFUSED';
    for (const route of [...GETS, '/api/route-de-demain', '/t/7/secret', `/api/staff/photo/${person.id}`]) for (const suffix of ['', `?key=${encodeURIComponent(key)}`]) for (const method of ['GET', 'HEAD']) {
      if (method === 'HEAD' && suffix) continue;
      const answer = await ask(route + suffix, { mode, method, headers: keyed }), where = `${mode} ${method} ${route}`;
      quiet(answer, secrets, where);
      if (route === '/staff' && suffix) assert.deepEqual([answer.status, answer.headers.location], [303, '/staff'], where);
      else if (open.has(route)) assert.equal(answer.status, 200, where);
      else if (route.startsWith('/logo/') || route.startsWith('/bar-icon/')) assert.equal(answer.status, 404, where);
      else {
        assert.equal(answer.status, 403, where);
        if (method === 'GET') assert.equal(answer.json.code, refusal, where);
      }
    }
    const home = await ask('/', { mode, headers: keyed });
    assert.deepEqual([home.status, home.headers.location], [303, '/staff']);
    for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) assert.equal((await ask('/api/staff/state', { mode, method })).status, 403, method);
  }
  for (const route of [...POSTS, '/internal/shutdown', '/api/staff/route-de-demain']) {
    const seen = await ask(route, { method: 'POST', mode: 'view', body: {}, headers: keyed });
    assert.deepEqual([seen.status, seen.json], [403, { error: 'Vous regardez seulement.', code: 'ASSIST_VIEW' }], route);
    const allowed = assist.GESTURES.includes(route.replace('/api/staff/', ''));
    if (allowed) continue;
    const refused = await act(route, { key }, keyed);
    assert.deepEqual([refused.status, refused.json], [403, { ok: false, message: 'Le bar fait ce geste lui-même.', code: 'ASSIST_REFUSED' }], route);
  }
  assert.ok((await app.state()).people.some(p => p.id === person.id), 'rien n’a été effacé');
});

test('agir : chaque geste de la liste, corps refait, réponse réduite, journal sans contenu', async t => {
  const app = await start(t), { act, state, staff } = app, { person, secrets } = await fill(app);
  const good = async (route, body) => {
    const answer = await act(`/api/staff/${route}`, body);
    assert.deepEqual([answer.status, answer.json], [200, { ok: true }], `${route} : ${answer.text}`);
  };
  await good('settings', { pushDelaySec: 33, auto: false });
  await good('settings', { duoOnly: true });
  await good('settings', { duoOnly: false });
  await good('closing', { time: '03:30' });
  await good('closing', { extendMin: 15 });
  await good('closing', { clear: true });
  await good('table/rename', { tableId: '7', name: 'Renommée ici' });
  await good('table', { id: '7', headcount: 6 });
  await good('remove', { personId: person.id });
  const seen = await state();
  assert.deepEqual([seen.settings.pushDelaySec, seen.tables.find(row => row.id === '7').name, seen.tables.find(row => row.id === '7').headcount], [33, 'Renommée ici', 6]);
  // Hors de la liste, ou corps qui déborde : refusé sans rien exécuter.
  const refused = [['settings', { baseUrl: 'https://autre.exemple.fr' }], ['settings', { pushDelaySec: 10, inconnu: 1 }], ['settings', {}], ['settings', { autoResume: false }], ['settings', { autoNewEvening: true }],
    ['settings', { pushDelaySec: { $: 1 } }], ['kf', {}], ['kf', { action: 'toString' }], ['kf', { action: 'play', code: '123456' }], ['closing', { time: '03:30', x: 1 }], ['table', { id: '99', headcount: 4 }], ['table', { id: '7', headcount: 4, rotate: true }],
    ['table/rename', { tableId: '99', name: 'x' }], ['move', [1]], ...['connect', 'reconnect', 'disconnect', 'new-name', 'dismiss-notice', 'test-add'].map(action => ['kf', { action }])];
  for (const [route, body] of refused) {
    const answer = await act(`/api/staff/${route}`, body);
    assert.deepEqual([answer.status, answer.json?.code], [403, 'ASSIST_REFUSED'], `${route} ${JSON.stringify(body)}`);
  }
  assert.equal((await state()).settings.pushDelaySec, 33);
  // Chaque réglage de la liste existe encore : un nom faux serait montré vide.
  assert.deepEqual(assist.SETTINGS.filter(key => !Object.hasOwn(seen.settings, key)), []);
  // Tous les gestes, avec des valeurs qui échouent : une phrase, un code, rien d'autre.
  const bodies = { settings: { pushDelaySec: 9999 }, closing: { time: NOTE }, table: { id: '7', headcount: 999 }, 'table/rename': { tableId: '7', name: '' } };
  for (const gesture of assist.GESTURES) for (const body of [bodies[gesture], { personId: 'absente', entryId: 'absente', settings: { pitch: 1 }, items: [], queueIds: [], id: '7' }, {}, ...(gesture === 'kf' ? assist.KF_ACTIONS.map(action => ({ action })) : [])].filter(Boolean)) {
    const answer = await act(`/api/staff/${gesture}`, body);
    quiet(answer, secrets, gesture);
    const keys = Object.keys(answer.json);
    if (answer.json.ok) assert.deepEqual(keys, ['ok'], gesture);
    else { assert.deepEqual(keys, ['ok', 'message', 'code'], gesture); assert.ok(answer.json.message, gesture); }
  }
  const wrong = await act('/api/staff/settings', { pushDelaySec: 9999 });
  assert.deepEqual([wrong.status, wrong.json.ok, wrong.json.code], [400, false, null]);
  await good('table/rename', { tableId: '7', name: 'Nom à ne pas noter' });
  const events = (await staff('/api/staff/stats/export')).json.events.filter(event => event.ev === 'staff.assist');
  assert.ok(events.length > 20 && events.some(event => event.action === 'kf:play') && events.some(event => event.done === false));
  for (const event of events) assert.deepEqual([event.by, Object.keys(event).filter(name => !['v', 'seq', 't', 'ev', 'by', 'action', 'done'].includes(name))], ['assistance', []]);
});

test('agir seulement depuis la page elle-même, jamais depuis un autre site', async t => {
  const { ask, state } = await start(t), before = (await state()).settings.pushDelaySec;
  const from = headers => ask('/api/staff/settings', { method: 'POST', mode: 'act', body: { pushDelaySec: before + 1 }, headers });
  for (const headers of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site', Origin: ORIGIN }, { 'Sec-Fetch-Site': 'none' }, { Origin: 'https://pirate.exemple.fr' }, { Origin: 'null' }]) {
    assert.equal((await from(headers)).status, 403, JSON.stringify(headers));
  }
  assert.equal((await state()).settings.pushDelaySec, before);
  for (const headers of [{ 'Sec-Fetch-Site': 'same-origin', Origin: ORIGIN }, { Origin: ORIGIN }, {}]) assert.equal((await from(headers)).status, 200, JSON.stringify(headers));
});

test('état : construit champ par champ, sans rien de secret, et encore utilisable', async t => {
  const app = await start(t), { ask } = app, { secrets } = await fill(app);
  const state = (await ask('/api/staff/state', { mode: 'view' })).json, full = await app.state();
  assert.equal(state.assist, 'view');
  assert.equal((await ask('/api/staff/state', { mode: 'act' })).json.assist, 'act');
  assert.deepEqual([state.tables.find(row => row.id === '7').name, state.people[0].name], ['Tablée visible', 'Prénom visible'], 'noms et prénoms restent');
  assert.ok(state.settings.pushDelaySec !== undefined && state.queue && state.closing !== undefined);
  for (const field of ['code', 'staffKey', 'log', 'spotify', 'firstSteps', 'soloInvitations', 'privateEvent', 'previousEvening', 'phoneRequests', 'phoneShares', 'ips', 'port', 'phoneBase', 'update', 'launchReminder', 'startReminder'])
    assert.equal(Object.hasOwn(state, field), false, field);
  assert.deepEqual(Object.keys(state.kf).filter(name => !['connected', 'ready', 'settingsIssues', 'queueRefusal', 'connection'].includes(name)), []);
  assert.deepEqual(Object.keys(state.hosted), ['appName']);
  const text = JSON.stringify(state);
  for (const word of ['privateNote', 'photo', 'qrUrl', '"url"', 'access', 'token', 'username', 'viaEvent', 'phoneMates', 'baseUrl', ...secrets]) assert.ok(!cites(text, word), word.slice(0, 12));
  assert.ok(JSON.stringify(full).includes('privateNote'), 'l’état du bar, lui, ne change pas');
  assert.equal(Object.hasOwn(full, 'assist'), false);
});

test('hors des conditions, l’en-tête n’existe pas ; une valeur inconnue est refusée', async t => {
  const app = await start(t), { ask, port, key } = app;
  for (const mode of ['', 'VIEW', 'admin', 'view, act', ['view', 'view']]) for (const route of ['/staff', '/api/staff/state', '/healthz']) {
    const answer = await ask(route, { mode, headers: { 'X-Staff-Key': key } });
    assert.deepEqual([answer.status, answer.json.code], [403, 'ASSIST_MODE'], `${JSON.stringify(mode)} ${route}`);
  }
  const ignored = [{ on: port + 1 }, { on: port + 1, headers: { Host: 'clients.exemple.fr' } }, { headers: { Host: `127.0.0.1:${port}` } }, { headers: { Host: 'autre.exemple.fr' } }];
  for (const options of ignored) {
    const answer = await ask('/api/staff/state', { ...options, mode: 'act' });
    assert.ok([403, 404, 421].includes(answer.status) && !/ASSIST/.test(answer.text), JSON.stringify(options) + answer.text.slice(0, 80));
  }
  const local = await ask('/api/staff/state', { mode: 'view', headers: { Host: `127.0.0.1:${port}`, 'X-Staff-Key': key } });
  assert.deepEqual([local.status, Object.hasOwn(local.json, 'assist'), !!local.json.staffKey || !!local.json.tables], [200, false, true]);
});

test('relais inconnu, puis application non hébergée : ni en-tête, ni rapport', async t => {
  const far = await start(t, { KARAOKE_TRUSTED_PROXIES: '10.9.8.0/24' });
  assert.equal((await far.ask('/api/staff/state', { mode: 'act' })).json.code, undefined, 'relais hors de la liste');
  const alone = await start(t, { KARAOKE_HOST_DIR: undefined });
  const state = await alone.ask('/api/staff/state', { mode: 'view', headers: { 'X-Staff-Key': alone.key } });
  assert.deepEqual([state.status, Object.hasOwn(state.json, 'assist'), Object.hasOwn(state.json, 'hosted')], [200, false, false]);
  assert.equal((await alone.ask('/api/staff/state', { mode: 'view' })).json.error, 'Réservé au bar');
  assert.equal((await alone.staff('/api/staff/report')).status, 404);
  assert.equal(fs.existsSync(path.join(alone.cwd, 'data', 'suivi.json')), false);
});

test('rapport : clés du contrat, réglages complets, aucun nom ni secret, aucune trace', async t => {
  const app = await start(t), { secrets } = await fill(app);
  assert.equal((await app.ask('/api/staff/report')).status, 403);
  const { status, json: report, text } = await app.staff('/api/staff/report');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(report), ['format', 'sentAt', 'startedAt', 'version', 'mode', 'karafun', 'persistence', 'activity', 'evening', 'past', 'update', 'order',
    'options', 'tonight', 'karafunTells', 'firstSteps', 'alerts', 'errors', 'bugs', 'assist', 'songAllowance', 'karafunPages']);
  assert.equal(report.songAllowance, null, 'aucune limite lue');
  assert.deepEqual([report.karafunPages.used, report.karafunPages.wants, report.karafunPages.refusedUntil], [0, null, null]);
  assert.deepEqual([report.format, report.mode, report.order, report.assist, report.update], [1, 'server', null, 1, { possible: false, phase: 'idle', offers: [] }]);
  assert.deepEqual(Object.keys(report.evening), ['id', 'startedAt', 'closingAt', 'tables', 'present', 'waiting', 'sung']);
  assert.deepEqual([report.evening.tables, report.evening.present], [1, 2]);
  for (const word of [...secrets, 'Prénom visible', 'Autre prénom', 'titre', 'Artiste', 'Tablée', 'Petit Bar', 'exemple.fr']) assert.ok(!cites(text, word), word.slice(0, 12));
  const lastAt = report.activity.lastAt;
  await sleep(20);
  await app.staff('/api/staff/state');
  await app.act('/api/staff/closing', { time: '03:15' });
  const later = (await app.staff('/api/staff/report')).json;
  assert.equal(later.activity.lastAt, lastAt, 'ni une page qui se relit, ni l’assistance ne comptent');
  assert.equal(later.evening.id, report.evening.id);
  await app.staff('/api/staff/closing', { clear: true });
  assert.ok(Date.parse((await app.staff('/api/staff/report')).json.activity.lastAt) > Date.parse(lastAt), 'un geste du bar, oui');
});

// ------------------------------------------------------- lib/assist.js seul
test('phrases : le code de la télécommande, un compte ou une panne du système ne passent jamais', () => {
  const guard = { code: CODE, secrets: ['BarFile_7', NOTE] };
  const said = text => assist.answerOf({ ok: false, message: text }, guard).message;
  for (const text of [`Le code ${CODE} est refusé`, 'Code 314 159', 'Code 314-159.', 'barfile_7 n’est pas administrateur', `Note : ${NOTE}`]) assert.match(said(text), /^KaraFun ou l’application a refusé/);
  assert.equal(said('Table 12 : 314 places'), 'Table 12 : 314 places');
  const disk = Object.assign(new Error('ENOENT: /data/secret'), { errno: -2, code: 'ENOENT', syscall: 'open', path: '/data/secret' });
  assert.deepEqual([assist.answerError(disk, guard).code, /secret/.test(assist.answerError(disk, guard).message)], [null, false]);
  assert.deepEqual(assist.answerError(Object.assign(new Error('Trop tôt'), { code: 'TOO_SOON' }), guard), { ok: false, message: 'Trop tôt', code: 'TOO_SOON' });
});

test('état : un champ ou un objet ajouté demain n’y entre pas, à aucune profondeur', () => {
  const state = { demain: 1, code: CODE, kf: { ready: true, code: CODE, connection: { phase: 'ready', label: `compte ${CODE}`, alert: CODE } },
    stage: { name: 'A', viaEvent: 1, song: { title: 'T', secret: CODE, img: '/api/staff/photo/1' } }, queue: [{ name: { piege: CODE }, title: 'T', demain: CODE }], tables: [{ id: '1', url: CODE }],
    people: [{ id: 'p', name: 'A', privateNote: CODE }], persistenceError: `EACCES /data/${CODE}`, settings: { pushDelaySec: 3, baseUrl: CODE, demain: CODE } };
  const seen = assist.stateFor(state, 'view');
  const ready = { ...state, launchReminder: { at: 1, name: 'A', title: 'T', held: false, demain: CODE } };
  assert.equal(Object.hasOwn(assist.stateFor(ready, 'view'), 'launchReminder'), false);
  assert.deepEqual(assist.stateFor(ready, 'act').launchReminder, { name: 'A', title: 'T', held: false });
  assert.ok(!JSON.stringify(seen).includes(CODE) && !JSON.stringify(seen).includes('demain'));
  assert.deepEqual([seen.settings, seen.queue, seen.stage, seen.persistenceError], [{ pushDelaySec: 3 }, [{ title: 'T' }], { name: 'A', song: { title: 'T', img: null } }, 'écriture refusée']);
});

test('fichiers permis : exactement ceux que la page du bar charge', () => {
  const page = fs.readFileSync(path.join(root, 'public', 'staff.html'), 'utf8').replace(/<script>[\s\S]*<\/script>/, '');
  const used = [...page.matchAll(/<(?:link|script|img)\b[^>]*?\b(?:href|src)="(\/[^"]+)"/g)].map(m => m[1]);
  assert.deepEqual([...new Set(used)].sort(), [...assist.FILES].sort());
});

test('en navigateur : la page le dit, cache ce qui est refusé et n’envoie rien seule', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Mode assistance en navigateur');
  const app = await start(t);
  await fill(app);
  // Logo sans ses icônes : la page du bar les dessinerait, celle-ci n'envoie rien.
  assert.equal((await app.staff('/api/staff/bar', { logo: `data:image/png;base64,${fs.readFileSync(path.join(root, 'public', 'icon-180.png')).toString('base64')}` })).status, 200);
  assert.equal((await app.state()).barIconMissing, true);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shown = page => page.evaluate(() => [...document.querySelectorAll('button, a.btn')].filter(node => node.checkVisibility({ visibilityProperty: true })).map(node => node.id || node.textContent.trim().slice(0, 30)));
  for (const mode of ['view', 'act']) for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 900 }]) {
    const context = await browser.newContext({ viewport }), page = await context.newPage(), problems = [], calls = [];
    let launchReminder = null;
    page.on('pageerror', error => problems.push(error.message));
    page.on('console', line => { if (line.type() === 'error') problems.push(line.text()); });
    // Le relais de l'hébergeur : l'hôte du bar et l'en-tête, ajoutés à chaque requête.
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      const answer = await app.ask(url.pathname + url.search, { method: request.method(), mode, headers: { Origin: ORIGIN }, ...(request.postData() ? { body: JSON.parse(request.postData()) } : {}) });
      calls.push([request.method(), url.pathname, answer.status]);
      delete answer.headers['content-encoding'];
      if (url.pathname === '/api/staff/state' && launchReminder) answer.text = JSON.stringify({ ...JSON.parse(answer.text), launchReminder });
      await route.fulfill({ status: answer.status, headers: answer.headers, body: answer.text });
    });
    await page.goto(`${ORIGIN}/staff`);
    await page.waitForFunction(() => document.getElementById('kfPill').textContent !== '…', null, { timeout: 5000 }).catch(error => problems.push(error.message));
    assert.deepEqual(problems, []);
    assert.equal(await page.textContent('#assistLine'), mode === 'view' ? 'Vous regardez' : 'Vous agissez à la place du bar');
    for (const tab of ['scene', 'file', 'accueil', 'reperes', 'plus']) {
      const button = page.locator(`[data-tab-btn="${tab}"]`);
      if (await button.isVisible()) await button.click();
      await page.evaluate(() => document.querySelectorAll('main details').forEach(node => { node.open = true; }));
      const buttons = await shown(page);
      if (process.env.ASSIST_CAPTURES) console.log(mode, viewport.width, tab, JSON.stringify(buttons));
      for (const id of ['connectBtn', 'reconnectBtn', 'disconnectBtn', 'closeEvening', 'clearTables', 'clearQueue', 'resetSettings', 'guideBtn', 'phoneBtn', 'printLink', 'statsLink', 'createTable', 'serverUpdateButton', 'privateEventRotate', 'clearStageHistory', 'Repère', 'Marquer parti', 'QR de reprise', 'Voir où', 'Transférer']) assert.ok(!buttons.includes(id), `${mode} ${tab} ${id}`);
      if (mode === 'view') for (const id of ['playBtn', 'skipBtn', 'optimizeQueue', 'recalculateQueue', 'closingClear', 'selectMode']) assert.ok(!buttons.includes(id), `${tab} ${id}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${mode} ${tab} : rien ne dépasse à ${viewport.width} px`);
      assert.equal(await page.locator('#assistLine').isVisible(), true);
      if (process.env.ASSIST_CAPTURES) await page.screenshot({ path: path.join(process.env.ASSIST_CAPTURES, `${mode}-${viewport.width}-${tab}.png`), fullPage: true });
    }
    if (viewport.width < 600) await page.locator('[data-tab-btn="accueil"]').click();
    assert.match(await page.locator('#tBody').innerText(), /Tablée visible\s+2 actifs/);
    await page.locator('[data-table-more="7"]').click();
    assert.equal(await page.locator('#tableSheetTitle').isVisible(), true);
    if (process.env.ASSIST_CAPTURES) console.log(mode, viewport.width, 'fiche', JSON.stringify(await shown(page)));
    await page.locator('#tableSheetClose').click();
    await page.waitForTimeout(2300);
    assert.doesNotMatch(await page.textContent('#kfPill'), /injoignable|arrêté|manquante/, 'page rendue sans erreur');
    assert.deepEqual(problems, []);
    assert.deepEqual(calls.filter(([method, , status]) => method !== 'GET' || status >= 400), [], `${mode} : aucun geste seul, rien de refusé`);
    assert.deepEqual(await page.evaluate(() => [sessionStorage.length, location.search]), [0, '']);
    if (mode === 'act') {
      launchReminder = { name: 'Prénom visible', title: 'Un titre', held: false };
      const ready = page.locator('.launch-alert');
      await ready.waitFor();
      assert.deepEqual([await ready.locator('[data-launch-play]').isVisible(), await ready.locator('.switch').isVisible(), await ready.locator('[data-launch-close]').isVisible()], [true, true, false]);
      await ready.locator('[data-launch-play]').click();
      await page.waitForFunction(() => !document.querySelector('[data-launch-play]').disabled);
      assert.deepEqual(calls.filter(([method]) => method !== 'GET').map(([method, route]) => [method, route]), [['POST', '/api/staff/kf']]);
    }
    await context.close();
  }
  // Chez le bar : le bandeau, sans croix, tant que l'heure n'est pas passée.
  const page = await browser.newPage(), band = page.locator('[data-alert="assistance"]');
  const put = assistance => fs.writeFileSync(path.join(app.dir, 'hebergeur.json'), JSON.stringify({ assistance }));
  put({ mode: 'view', until: new Date(Date.now() + 600000).toISOString(), link: { text: 'Arrêter', url: 'https://exemple.fr/espace' } });
  await page.goto(`http://127.0.0.1:${app.port}/staff?key=${app.key}`);
  await band.waitFor();
  assert.equal(await band.locator('span').first().textContent(), 'Quelqu’un vous aide en ce moment : il regarde votre page.');
  assert.deepEqual([await band.locator('.alert-close').count(), await band.locator('a').getAttribute('href')], [0, 'https://exemple.fr/espace']);
  // Promesse faite au bar : le bandeau et « Arrêter » restent visibles et cliquables, page défilée ou fenêtre ouverte par-dessus.
  const reachable = async what => assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-alert="assistance"]')].map(node => {
    const stop = node.querySelector('a').getBoundingClientRect(), line = node.getBoundingClientRect();
    return [line.top >= 0 && line.bottom <= innerHeight && line.left >= 0 && line.right <= innerWidth,
      document.elementFromPoint(stop.left + stop.width / 2, stop.top + stop.height / 2) === node.querySelector('a')];
  })), [[true, true]], what);
  for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 667 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => scrollTo(0, 0));
    await reachable(`page, ${viewport.width}`);
    await page.evaluate(() => scrollTo(0, 400));
    await reachable(`page défilée, ${viewport.width}`);
    await page.evaluate(() => document.getElementById('guideBtn').click());
    await page.locator('#fsTitle').waitFor();
    await reachable(`guide, ${viewport.width}`);
    await page.locator('#fs-place-here').check(); // le guide refait tout son contenu
    await page.waitForTimeout(100);
    await page.evaluate(() => { document.getElementById('firstSteps').scrollTop = 200; });
    const top = await page.evaluate(() => document.getElementById('firstSteps').scrollTop);
    await page.waitForTimeout(2300); // un relevé de la page
    await reachable(`guide défilé, ${viewport.width}`);
    assert.equal(await page.evaluate(() => document.getElementById('firstSteps').scrollTop), top, 'le guide ne défile pas tout seul');
    await page.keyboard.press('Escape');
    // Toutes les autres fenêtres de la page, telles que le navigateur les ouvre.
    for (const id of await page.evaluate(() => [...document.querySelectorAll('dialog')].map(dialog => dialog.id))) {
      await page.evaluate(id => document.getElementById(id).showModal(), id);
      await reachable(`${id}, ${viewport.width}`);
      await page.evaluate(id => document.getElementById(id).close(), id);
      await reachable(`${id} fermée, ${viewport.width}`);
    }
  }
  put({ mode: 'act', until: new Date(Date.now() + 600000).toISOString() });
  await page.waitForFunction(() => /il peut agir à votre place/.test(document.querySelector('[data-alert="assistance"]')?.textContent));
  put({ mode: 'act', until: new Date(Date.now() - 1000).toISOString() });
  await band.waitFor({ state: 'detached' });
});
