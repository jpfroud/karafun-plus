'use strict';
// Suivi à distance (lib/remote-watch.js), contre un faux service local : ce qui
// part et ce qui ne part jamais, un service lent, muet ou malveillant, l'arrêt,
// et l'installation demandée, une seule fois et au vrai calme.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { test, before } = require('node:test');
const { createRemoteWatch, parseCode, SUIVI_SINCE, CALM_MS } = require('../lib/remote-watch');
const { createReport } = require('../lib/report');
const { createServerUpdate, compareVersions } = require('../server-update');
const { FULL_RESTORE_SINCE } = require('../night-state');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch, apresHuitHeures } = require('./server-mode-startup.test');

const HOUR = 3600 * 1000, DAY = 24 * HOUR, CODE = 'K7MX-P2QH-9RTD', PLAIN = 'K7MXP2QH9RTD', HOST = 'suivi.exemple.fr', TYPED = `${HOST}/${CODE}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, ms = 15000) {
  for (const end = Date.now() + ms; ;) {
    const found = await check();
    if (found) return found;
    assert.ok(Date.now() < end, `jamais vu : ${what}`);
    await sleep(15);
  }
}
const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(body === null ? '' : JSON.stringify(body)); };

// Faux service : garde ce qu'il reçoit ; `answers.liaison` et `answers.rapport`
// (fonctions) remplacent la bonne réponse.
async function service(t) {
  const calls = [], answers = { order: null };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const call = { method: req.method, path: req.url, auth: req.headers.authorization || null, headers: req.headers, text, body: text ? JSON.parse(text) : null };
      calls.push(call);
      const special = answers[req.method === 'DELETE' ? 'coupure' : req.url.split('/').pop()];
      if (special) return special(req, res, call);
      if (req.method === 'DELETE') return json(res, 204, null);
      return json(res, 200, { nextInS: 60, ...(req.url.endsWith('/rapport') ? { order: answers.order } : {}) });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const of = name => calls.filter(call => call.method === 'POST' && call.path.endsWith(`/${name}`));
  return { calls, answers, base: `http://127.0.0.1:${server.address().port}`, reports: () => of('rapport'), links: () => of('liaison'), goodbyes: () => calls.filter(call => call.method === 'DELETE') };
}
const folder = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-suivi-distance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
};

// Le module seul, avec un vrai data/suivi.json, un vrai dossier de l'agent, une
// horloge et des minuteries que l'essai fait avancer.
async function bench(t, { version = 'v4.3.0', updates = true, base = null } = {}) {
  const dir = folder(t), file = path.join(dir, 'suivi.json'), agent = path.join(dir, 'agent'), log = [], clock = { at: Date.now() }, launched = [];
  fs.mkdirSync(agent);
  const fake = await service(t), b = { fake, file, agent, log, clock, launched, why: null, crash: null, version, facts: { evening: null }, base: base || fake.base, disk: fs };
  const catalogue = (versions, at = clock.at) => fs.writeFileSync(path.join(agent, 'versions.json'), JSON.stringify({ checkedAt: new Date(at).toISOString(), versions: versions.map(v => ({ version: v })) }));
  b.catalogue = catalogue;
  b.status = (id, phase) => fs.writeFileSync(path.join(agent, 'status.json'), JSON.stringify({ requestId: id, phase }));
  b.request = () => { try { return JSON.parse(fs.readFileSync(path.join(agent, 'request.json'), 'utf8')); } catch (_) { return null; } };
  b.saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).remote;
  catalogue(['v4.4.0', 'v4.3.1', 'v4.2.0']);
  b.open = () => {
    b.watch?.stop();
    b.timers = [];
    const report = b.report = createReport({ file, disk: b.disk, now: () => clock.at, log: line => log.push(line) });
    const update = b.update = createServerUpdate({ directory: updates ? agent : null, version: b.version, now: () => clock.at });
    b.watch = createRemoteWatch({ kept: report.remote, version: b.version, report: () => ({ ...b.facts, version: b.version, order: b.watch.order() }), update, blocked: () => b.why,
      launch: ({ version: wanted, id }) => {
        if (b.crash) { const crash = b.crash; b.crash = null; throw crash; }
        launched.push({ version: wanted, id });
        update.request(null, { version: wanted, id });
      },
      log: line => log.push(line), baseOf: () => b.base, now: () => clock.at, random: () => 0.5,
      setTimer: (fn, ms) => { const timer = { fn, ms }; b.timers.push(timer); return timer; }, clearTimer: timer => { b.timers = b.timers.filter(row => row !== timer); } });
    b.watch.start();
    return b.watch;
  };
  // Fait sonner la minuterie de l'envoi, et attend la réponse traitée.
  b.next = async () => {
    const timer = b.timers.shift();
    assert.ok(timer, 'un envoi est prévu');
    clock.at += timer.ms;
    timer.fn();
    await until(() => b.timers.length || !b.watch.view().linked, 'envoi suivant');
    return timer.ms / 1000;
  };
  b.wait = () => b.timers[0] && b.timers[0].ms / 1000;
  b.link = async () => { b.watch.link(TYPED); await until(() => !b.watch.view().linking, 'liaison'); };
  b.order = (more = {}) => fake.answers.order = { id: crypto.randomUUID(), version: 'v4.4.0', expiresAt: new Date(clock.at + 7 * DAY).toISOString(), ...more };
  t.after(() => b.watch?.stop());
  b.open();
  return b;
}

// ----------------------------------------------------------------- le code
test('10. code et hôte : une seule forme, et les hôtes interdits n’appellent personne', async t => {
  for (const text of [TYPED, `  https://${HOST}/${CODE}  `, `${HOST.toUpperCase()}/${CODE.toLowerCase()}`, `${HOST}/${PLAIN}`]) assert.deepEqual(parseCode(text), { host: HOST, code: PLAIN }, text);
  const b = await bench(t);
  const refused = ['127.0.0.1', '[::1]', '10.1', '0x7f.0x1', '1.2.3.0x4', 'localhost', 'bar', 'nas.local', 'x.internal', 'x.localhost', `${HOST}:8443`, `moi@${HOST}`, `moi:mot@${HOST}`, `${HOST}/autre`,
    '-a.fr', 'a..fr', `${HOST}.`, `${'a'.repeat(64)}.fr`, `${'a.'.repeat(126)}fr`].map(host => `${host}/${CODE}`);
  for (const text of [...refused, `http://${HOST}/${CODE}`, HOST, CODE, `${HOST}/K7MX-P2QH`, `${HOST}/K7MX-P2QH-9RT0`, `${HOST}/${CODE}?a=1`, '', null, {}, 'a'.repeat(5000)]) {
    assert.throws(() => b.watch.link(text), /pas la bonne forme/, String(text).slice(0, 40));
  }
  await sleep(30);
  assert.equal(b.fake.calls.length, 0);
  assert.equal(fs.existsSync(b.file), false, 'rien n’est gardé');
});

test('relier : le jeton est sur le disque avant l’appel, le premier rapport part aussitôt', async t => {
  const b = await bench(t);
  assert.deepEqual([b.timers.length, b.watch.view().linked], [0, false], 'éteint par défaut');
  b.fake.answers.liaison = (req, res, { body }) => { b.kept = b.saved().pending; assert.equal(body.jeton, b.kept.token); json(res, 200, { nextInS: 60 }); };
  await b.link();
  const [{ body, path: route }] = b.fake.links();
  assert.deepEqual([route, Object.keys(body), body.code, body.version], ['/api/suivi/v1/liaison', ['code', 'jeton', 'version'], PLAIN, 'v4.3.0']);
  assert.match(body.jeton, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(b.wait(), 0);
  await b.next();
  const [report] = b.fake.reports();
  assert.deepEqual([report.auth, report.path, b.wait()], [`Bearer ${body.jeton}`, '/api/suivi/v1/rapport', 60]);
  assert.equal(b.watch.lastSent(), report.text, '« Voir ce qui part » : mot pour mot');
  assert.throws(() => b.watch.link(TYPED), /déjà en place/);
  b.open();
  assert.deepEqual([b.watch.view().linked, b.watch.view().host, b.wait()], [true, HOST, 10], 'repris après un redémarrage');
  if (process.platform !== 'win32') assert.equal(fs.statSync(b.file).mode & 0o777, 0o600);
});

test('relier : chaque refus a sa phrase ; 11. une réponse perdue se réessaie avec le même jeton', async t => {
  const b = await bench(t), say = async answer => { b.fake.answers.liaison = answer; await b.link(); return b.watch.view().problem; };
  assert.match(await say((req, res) => json(res, 404, { code: 'code_inconnu' })), /plus valable/);
  assert.equal(b.saved().pending, null);
  assert.match(await say((req, res) => json(res, 400, { code: 'corps_invalide' })), /bonne forme/);
  assert.equal(b.saved().pending, null);
  const before = b.fake.links().length;
  assert.match(await say(req => req.socket.destroy()), /ne répond pas/);
  assert.equal(b.timers.length, 0, 'aucun rapport, aucun essai automatique');
  assert.equal(b.watch.view().waiting, HOST);
  b.open(); // l'application redémarre entre les deux
  assert.match(await say((req, res) => json(res, 404, 'page introuvable')), /ne répond pas/, 'un 404 sans le bon code ne prouve rien');
  assert.match(await say((req, res) => json(res, 429, { code: 'trop_de_demandes' })), /dans une heure/);
  assert.equal(await say(null), null);
  const tokens = b.fake.links().slice(before).map(call => call.body.jeton);
  assert.deepEqual([tokens.length, new Set(tokens).size, b.watch.view().linked], [4, 1, true]);
  // « Annuler » après un essai sans réponse : oublié ici, et dit au service.
  const c = await bench(t);
  c.fake.answers.liaison = req => req.socket.destroy();
  await c.link();
  c.watch.unlink();
  assert.equal(c.saved().pending, null);
  await until(() => c.fake.goodbyes().length === 1, 'coupure dite');
});

// ----------------------------------------------------------------- pannes
// Certificat signé par lui-même, fait ici : aucune clé dans le dépôt.
function selfSigned() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = (tag, ...parts) => {
    const body = Buffer.concat(parts), n = body.length;
    return Buffer.concat([Buffer.from([tag, ...(n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255])]), body]);
  };
  const algorithm = der(0x30, Buffer.from('06082a8648ce3d040302', 'hex'));
  const name = der(0x30, der(0x31, der(0x30, Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('localhost')))));
  const day = at => der(0x17, Buffer.from(`${new Date(at).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
  const body = der(0x30, der(0xa0, Buffer.from('020102', 'hex')), Buffer.from('020101', 'hex'), algorithm, name, der(0x30, day(Date.now() - DAY), day(Date.now() + DAY)), name, publicKey.export({ type: 'spki', format: 'der' }));
  const cert = der(0x30, body, algorithm, der(0x03, Buffer.from([0]), crypto.sign('sha256', body, privateKey)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n` };
}

test('5. service cassé : page, redirection, 10 Mo, coupure ; les essais s’espacent, une seule ligne au journal', async t => {
  const b = await bench(t);
  await b.link();
  await b.next();
  const broken = [(req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>'); }, (req, res) => json(res, 302, null, { Location: '/api/suivi/v1/ailleurs' }),
    (req, res) => { res.writeHead(200); res.write(Buffer.alloc(10 * 1024 * 1024, 32)); res.end('{}'); }, req => req.socket.destroy(), (req, res) => json(res, 503, {}),
    (req, res) => json(res, 200, ['liste']), (req, res) => { res.writeHead(200, { 'Content-Length': 500 }); res.write('{'); setTimeout(() => res.destroy(), 10); }];
  const waits = [];
  for (const answer of broken) { b.fake.answers.rapport = answer; await b.next(); waits.push(b.wait()); }
  assert.deepEqual(waits, [60, 120, 240, 480, 900, 900, 900]);
  assert.ok(!b.fake.calls.some(call => call.path.includes('ailleurs')), 'aucune redirection suivie');
  assert.deepEqual([b.watch.view().linked, b.watch.view().failing], [true, true]);
  assert.equal(b.log.filter(line => /ne répond pas/.test(line)).length, 1);
  b.fake.answers.rapport = (req, res) => json(res, 429, {}, { 'Retry-After': '1800' });
  await b.next();
  assert.equal(b.wait(), 1800);
  b.fake.answers.rapport = (req, res) => json(res, 503, {}, { 'Retry-After': '999999' });
  await b.next();
  assert.equal(b.wait(), 3600);
  const sent = b.fake.reports().length;
  b.fake.answers.rapport = null;
  await b.next();
  assert.deepEqual([b.fake.reports().length - sent, b.wait(), b.watch.view().failing], [1, 60, false], 'un seul rapport au retour, aucun rattrapage');
  assert.equal(b.log.filter(line => /répond de nouveau/.test(line)).length, 1);
  for (const [nextInS, wait] of [[1, 30], [1e9, 3600], ['vite', 60], [null, 60], [600, 600]]) {
    b.fake.answers.rapport = (req, res) => json(res, 200, { nextInS });
    await b.next();
    assert.equal(b.wait(), wait, String(nextInS));
  }
});

test('5. certificat faux : refusé, même quand l’environnement dit de tout accepter', async t => {
  const reached = [], server = https.createServer(selfSigned(), (req, res) => { reached.push(req.url); json(res, 200, {}); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const old = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  t.after(() => { if (old === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = old; });
  const b = await bench(t, { base: `https://localhost:${server.address().port}` });
  await b.link();
  assert.match(b.watch.view().problem, /ne répond pas/);
  assert.deepEqual(reached, []);
});

test('5. service muet : dix secondes au plus, jamais deux envois à la fois', async t => {
  const b = await bench(t);
  await b.link();
  b.fake.answers.rapport = (req, res) => { res.writeHead(200); const drip = setInterval(() => res.write(' '), 500); res.on('close', () => clearInterval(drip)); };
  const [timer] = b.timers.splice(0), started = Date.now();
  timer.fn(); timer.fn();
  await until(() => b.timers.length, 'abandon', 14000);
  assert.ok(Date.now() - started < 12500 && Date.now() - started > 9000, `${Date.now() - started} ms`);
  assert.deepEqual([b.fake.reports().length, b.wait()], [1, 60]);
});

test('6. seul le 410 convenu coupe ; un jeton inconnu se réessaie toutes les heures', async t => {
  const b = await bench(t);
  await b.link();
  const say = async (status, body) => { b.fake.answers.rapport = (req, res) => json(res, status, body); await b.next(); return [b.watch.view().linked, b.wait()]; };
  assert.deepEqual(await say(401, { code: 'jeton_inconnu' }), [true, 3600]);
  assert.equal(b.watch.view().refused, true);
  assert.deepEqual(await say(404, 'introuvable'), [true, 60]);
  assert.deepEqual(await say(410, { code: 'autre' }), [true, 120]);
  assert.deepEqual(await say(410, 'liaison_coupee'), [true, 240]);
  assert.deepEqual(await say(400, {}), [true, 3600]);
  assert.deepEqual(await say(413, {}), [true, 3600]);
  assert.deepEqual(await say(410, { code: 'liaison_coupee' }), [false, undefined]);
  assert.deepEqual([b.saved().token, b.watch.view().endedByService], [null, true]);
  b.open();
  assert.deepEqual([b.timers.length, b.watch.view().endedByService], [0, true]);
});

test('9. « Arrêter le suivi » : tout de suite, même sans réseau, même pendant un envoi', async t => {
  const b = await bench(t);
  await b.link();
  const token = b.saved().token;
  let held = null;
  b.fake.answers.rapport = (req, res) => { held = res; };
  b.fake.answers.coupure = req => req.socket.destroy();
  b.timers.shift().fn();
  await until(() => held, 'envoi en cours');
  assert.deepEqual(b.watch.unlink(), { saved: true });
  assert.deepEqual([b.watch.view().linked, b.timers.length, b.watch.lastSent()], [false, 0, null]);
  assert.ok(!fs.readFileSync(b.file, 'utf8').includes(token), 'jeton effacé du disque');
  try { json(held, 200, { nextInS: 30, order: b.order() }); } catch (_) { /* déjà coupé */ }
  for (const seconds of [120, 480]) { await until(() => b.timers.length, 'nouvel essai'); assert.equal(b.wait(), seconds); b.timers.shift().fn(); }
  await until(() => b.fake.goodbyes().length === 3, 'trois essais');
  await sleep(50);
  assert.deepEqual([b.timers.length, b.fake.reports().length, b.launched.length], [0, 1, 0]);
  assert.ok(b.fake.goodbyes().every(call => call.auth === `Bearer ${token}`));
  // Disque plein : arrêté quand même, et le bar le sait.
  const c = await bench(t);
  await c.link();
  c.disk = { ...fs, writeFileSync() { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); } };
  c.open();
  assert.deepEqual([c.watch.unlink(), c.watch.view().linked, c.timers.length], [{ saved: false }, false, 0]);
  assert.throws(() => c.watch.link(TYPED), /enregistré/);
});

test('1. fichier abîmé ou trafiqué : suivi éteint, aucune requête', async t => {
  const b = await bench(t);
  const good = { host: HOST, token: 'a'.repeat(43) };
  for (const remote of [null, 'x', [], { ...good, host: '127.0.0.1' }, { ...good, host: `${HOST}:1` }, { ...good, token: 'court' }, { ...good, token: 7 }, { token: good.token }, { pending: { host: HOST, code: PLAIN, token: good.token } }]) {
    fs.writeFileSync(b.file, JSON.stringify({ version: 1, remote }));
    b.open();
    assert.deepEqual([b.watch.view().linked, b.timers.length], [false, 0], JSON.stringify(remote));
  }
  for (const text of ['{', '', '[]', '{"version":2}']) { fs.writeFileSync(b.file, text); b.open(); assert.equal(b.watch.view().linked, false); }
  fs.writeFileSync(b.file, JSON.stringify({ version: 1, remote: good }));
  assert.equal(b.open().view().linked, true);
});

test('taille : au-delà de 16 Ko, les soirées passées puis les pannes restent ici', async t => {
  const b = await bench(t), big = 'x'.repeat(9000);
  await b.link();
  const keys = async facts => { b.facts = facts; await b.next(); return Object.keys(b.fake.reports().at(-1).body).filter(key => key !== 'version' && key !== 'order'); };
  assert.deepEqual(await keys({ format: 1, past: big, errors: 'x' }), ['format', 'past', 'errors']);
  assert.deepEqual(await keys({ format: 1, past: big, errors: big }), ['format', 'errors']);
  assert.deepEqual(await keys({ format: 1, past: big, errors: big + big }), ['format']);
  const sent = b.fake.reports().length;
  b.facts = { format: big + big };
  await b.next();
  assert.deepEqual([b.fake.reports().length, b.wait()], [sent, 60]);
});

// ----------------------------------------------------------------- l'ordre
const last = b => { const { state, reason } = b.fake.reports().at(-1).body.order || {}; return [state, reason]; };
const now = b => { const { state, reason } = b.watch.order() || {}; return [state, reason]; };

test('7. ordre : attend le calme, part une seule fois avec l’identifiant du service, et dit où il en est', async t => {
  const b = await bench(t);
  await b.link();
  b.why = 'activity';
  const { id } = b.order();
  await b.next();
  assert.deepEqual([now(b), b.wait()], [['waiting', 'activity'], 30], 'le service l’apprend vite, jamais à moins de 30 s');
  for (const why of ['busy', 'unsaved', 'activity']) { b.why = why; await b.next(); assert.deepEqual(now(b), ['waiting', why]); }
  assert.deepEqual([b.launched, b.request()], [[], null]);
  b.why = null;
  await b.next();
  assert.deepEqual([b.launched, b.request().id, now(b), b.saved().order.state], [[{ version: 'v4.4.0', id }], id, ['running', null], 'running']);
  b.status(id, 'downloading');
  b.order(); // un autre ordre attend son tour
  await b.next();
  assert.deepEqual([last(b), b.launched.length], [['running', null], 1]);
  b.fake.answers.order.id = id;
  b.version = 'v4.4.0'; // la nouvelle version démarre
  b.open();
  await b.next();
  assert.deepEqual(last(b), ['running', null], 'pas fini tant que l’agent vérifie');
  b.status(id, 'succeeded');
  await b.next();
  assert.deepEqual([last(b), b.launched.length], [['done', null], 1]);
  b.fake.answers.order = null;
  await b.next();
  assert.deepEqual(last(b), ['done', null], 'redit tant qu’aucun autre n’arrive');
});

test('7. coupure entre l’identifiant écrit et la demande : relancé avec le même identifiant, une fois', async t => {
  const b = await bench(t), { id } = b.order();
  await b.link();
  const { launched } = b;
  b.crash = new Error('coupure');
  const open = b.watch.order;
  await b.next();
  assert.deepEqual([launched.length, now(b)], [0, ['waiting', 'busy']], 'échec sans coupure : attend');
  assert.equal(typeof open, 'function');
  // Coupure franche : le disque dit « en cours », rien n'est chez l'agent ; un
  // fichier à moitié écrit porte déjà cet identifiant.
  const saved = JSON.parse(fs.readFileSync(b.file, 'utf8'));
  saved.remote.order = { ...saved.remote.order, state: 'running', reason: null };
  fs.writeFileSync(b.file, JSON.stringify(saved));
  for (const name of ['request', 'target']) fs.writeFileSync(path.join(b.agent, `.${name}-${id}.tmp`), '{');
  b.open();
  assert.deepEqual(now(b), ['waiting', 'busy']);
  b.why = 'activity';
  await b.next();
  assert.equal(launched.length, 0, 'conditions revérifiées');
  b.why = null;
  await b.next();
  assert.deepEqual([launched, b.request().id], [[{ version: 'v4.4.0', id }], id]);
  // Coupure juste après la demande : suivie, jamais relancée.
  b.open();
  await b.next();
  assert.deepEqual([launched.length, now(b)], [1, ['running', null]]);
});

test('8. échec ou retour arrière : dit, et cet identifiant ne repart jamais', async t => {
  for (const [phase, reason] of [['rolled-back', 'rolled-back'], ['failed', 'install-failed'], ['succeeded', 'install-failed']]) {
    const b = await bench(t), first = b.order();
    await b.link();
    await b.next();
    b.status(first.id, phase);
    await b.next();
    assert.deepEqual([last(b), b.launched.length], [['failed', reason], 1], phase);
    b.fake.answers.order = { ...first, id: crypto.randomUUID(), version: 'v4.9.0' };
    await b.next();
    b.fake.answers.order = first;
    await b.next(); await b.next();
    assert.deepEqual([last(b), b.launched.length], [['failed', reason], 1], 'revenu après un autre');
    const again = b.order();
    await b.next();
    assert.deepEqual(b.launched.at(-1), { version: 'v4.4.0', id: again.id }, 'un nouvel identifiant réessaie');
  }
});

test('8. ordres refusés, déjà faits ou retirés : rien n’est lancé', async t => {
  const b = await bench(t);
  await b.link();
  const say = async more => { b.order(more); await b.next(); return now(b); };
  assert.deepEqual(await say({ version: 'v4.3.0' }), ['done', null], 'déjà en service');
  assert.deepEqual(await say({ version: 'v4.9.0' }), ['refused', 'not-offered']);
  assert.deepEqual(await say({ version: 'v4.2.0' }), ['refused', 'too-old']);
  assert.deepEqual(await say({ expiresAt: new Date(b.clock.at - 1000).toISOString() }), ['refused', 'expired']);
  for (const more of [{ version: 'latest' }, { version: '../v4.4.0' }, { version: 7 }, { version: null }, { expiresAt: 'demain' }, { expiresAt: undefined }, { expiresAt: new Date(b.clock.at + 32 * DAY).toISOString() },
    { id: '3f0c6c1e-7f0e-1e59-9a35-0b9d1a4b2c11' }]) assert.deepEqual(await say(more), ['refused', 'invalid'], JSON.stringify(more));
  const before = b.watch.order().id;
  for (const raw of [{ id: '../../x' }, 'v4.4.0', [], 7, { id: { toString: null } }]) { b.fake.answers.order = raw; await b.next(); assert.equal(b.watch.order().id, before, 'sans identifiant : ignoré'); }
  b.why = 'activity';
  assert.deepEqual(await say(), ['waiting', 'activity']);
  b.fake.answers.order = null;
  b.why = null;
  await b.next();
  assert.deepEqual([b.watch.order(), b.request()], [null, null], 'retiré avant de partir');
  // Un ordre qui attend trop longtemps.
  b.why = 'activity';
  await say({ expiresAt: new Date(b.clock.at + HOUR).toISOString() });
  b.clock.at += 2 * HOUR; b.catalogue(['v4.4.0']);
  b.why = null;
  await b.next();
  assert.deepEqual(now(b), ['refused', 'expired']);
  // Liste de l'agent trop vieille, puis mise à jour pas installée.
  b.catalogue(['v4.4.0'], b.clock.at - 4 * HOUR);
  assert.deepEqual(await say(), ['refused', 'updates-off']);
  assert.deepEqual([b.launched, b.request()], [[], null]);
  const c = await bench(t, { updates: false });
  await c.link(); c.order(); await c.next();
  assert.deepEqual(now(c), ['refused', 'updates-off']);
  assert.ok(compareVersions(SUIVI_SINCE, FULL_RESTORE_SINCE) >= 0, 'jamais une version qui perdrait la soirée');
});

// --------------------------------------------------- vrai serveur, hors démo
before(async () => { await apresHuitHeures(); });
const WORD = 'Zibeline', KARAFUN = '918273';
// Copie de l'application dont seul l'appel sortant mène au faux service : aucune
// option ni variable ne le permet.
function copyFor(base) {
  const cwd = sandboxCopy(), file = path.join(cwd, 'lib', 'remote-watch.js');
  fs.renameSync(file, path.join(cwd, 'lib', 'remote-watch-vrai.js'));
  fs.writeFileSync(file, `const vrai = require('./remote-watch-vrai');\nmodule.exports = { ...vrai, createRemoteWatch: options => vrai.createRemoteWatch({ ...options, baseOf: () => ${JSON.stringify(base)} }) };\n`);
  fs.mkdirSync(path.join(cwd, 'data'), { recursive: true });
  return cwd;
}
async function boot(t, { cwd, env = {}, args = [], port = null }) {
  port ??= await choosePorts(3480);
  const settings = serverEnv(env), child = launch([...args, '--no-open', '--port', String(port)], { env: settings, cwd });
  t.after(() => child.stop());
  const base = `http://127.0.0.1:${port}`;
  await until(() => { assert.equal(child.exitCode, null, child.stdoutText + child.stderrText); return fetch(`${base}/healthz`).then(r => r.ok, () => false); }, 'serveur prêt');
  const key = settings.KARAOKE_MODE ? fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim() :
    new URL((await fetch(`${base}/`, { redirect: 'manual' })).headers.get('location'), base).searchParams.get('key');
  const call = async (route, body, headers = {}, from = base) => {
    const r = await fetch(from + route, { headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    return { status: r.status, text, body: /^[[{]/.test(text) ? JSON.parse(text) : null };
  };
  const staff = (route, body) => call(route, body, { 'x-staff-key': key });
  return { child, cwd, key, port, call, staff, phone: (route, body) => call(route, body, {}, `http://127.0.0.1:${port + 1}`), state: async () => (await staff('/api/staff/state')).body };
}
const savedLink = (more = {}) => ({ version: 1, lastAt: Date.now() - CALM_MS - 60000, lastSongAt: null, past: [], errors: {}, bugs: [], remote: { host: HOST, token: 'j'.repeat(43), acceptedAt: Date.now() - DAY, ...more } });
const writeSaved = (cwd, saved) => fs.writeFileSync(path.join(cwd, 'data', 'suivi.json'), JSON.stringify(saved));
const wholeFolder = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));

test('2, 3, 9, 12, 13. vrai serveur : une soirée pleine du mot témoin, rien n’en part, et le jeton ne paraît nulle part', { timeout: 120000 }, async t => {
  const fake = await service(t), cwd = copyFor(fake.base);
  const f = await boot(t, { cwd });
  assert.equal((await f.staff('/api/staff/table', { id: '1', name: WORD, headcount: 4 })).status, 200);
  const { url } = (await f.state()).tables.find(table => String(table.id) === '1');
  const [, , table, access] = new URL(url).pathname.split('/');
  const secrets = [WORD, KARAFUN, access, f.key, 'exemple.fr', '74512'], people = [];
  for (const name of [WORD, `${WORD} bis`, 'Troisième', 'Partie']) {
    const { body } = await f.phone('/api/table/person', { table, access, name });
    people.push({ table, access, personId: body.id, token: body.token });
    secrets.push(body.id, body.token);
  }
  assert.equal((await f.phone('/api/table/song', { ...people[0], song: { songId: 74512, title: `Chanson ${WORD}`, artist: WORD, duration: 200 } })).status, 200);
  assert.equal((await f.phone('/api/table/duet', { ...people[1], partnerId: people[2].personId, song: { songId: 74513, title: `Duo ${WORD}`, artist: WORD, duration: 200 } })).status, 200);
  const duo = (await f.state()).duoInvites[0];
  assert.equal((await f.phone('/api/table/duet/answer', { ...people[2], entryId: duo.entryId, accept: true })).status, 200);
  assert.equal((await f.staff('/api/staff/person/identify', { personId: people[0].personId, note: WORD })).status, 200);
  assert.equal((await f.staff('/api/staff/person/leave', { personId: people[3].personId })).status, 200);
  assert.equal((await f.state()).suivi.linked, false);
  assert.equal(fake.calls.length, 0, 'aucun appel sans accord');
  assert.equal((await f.staff('/api/staff/suivi/dernier')).status, 404);
  for (const route of ['/api/staff/suivi/link', '/api/staff/suivi/unlink']) {
    assert.equal((await f.call(route, { code: TYPED })).status, 403, 'réservé au bar');
    assert.equal((await f.phone(route, { code: TYPED })).status, 403);
  }
  assert.equal((await f.staff('/api/staff/suivi/link', { code: `127.0.0.1/${CODE}` })).status, 400);
  assert.equal((await f.staff('/api/staff/suivi/link', { code: TYPED })).status, 200);
  await until(() => fake.reports().length, 'premier rapport');
  const sent = fake.reports()[0], token = fake.links()[0].body.jeton, report = sent.body;
  secrets.push(token);
  for (const secret of secrets) assert.ok(!sent.text.includes(secret), secret);
  assert.ok(!Object.keys(sent.headers).some(name => /cookie|user-agent|staff/i.test(name)));
  assert.deepEqual(Object.keys(report), ['format', 'sentAt', 'startedAt', 'version', 'mode', 'karafun', 'persistence', 'activity', 'evening', 'past', 'update', 'order',
    'options', 'tonight', 'karafunTells', 'firstSteps', 'alerts', 'errors', 'bugs']);
  assert.deepEqual([report.evening.tables, report.evening.present, report.evening.waiting, report.karafun, report.karafunTells, report.activity.playing], [1, 3, 2, 'no-code', null, null],
    'la personne partie ne compte pas, le duo compte un');
  // Chaque option enregistrable par le bar, y compris une future.
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(source, /options: DEFAULT_OPTION_KEYS\.map\(/);
  assert.ok(report.options.length > 20 && report.options.every(row => [row.value, row.factory, row.barDefault].every(value => value === null || ['boolean', 'number'].includes(typeof value))));
  // Le même objet que la lecture locale, à l'instant près.
  const local = (await f.staff('/api/staff/report')).body;
  assert.deepEqual({ ...local, sentAt: 0, activity: 0 }, { ...report, sentAt: 0, activity: 0 });
  assert.equal((await f.staff('/api/staff/suivi/dernier')).text, sent.text);
  assert.equal((await f.call('/api/staff/suivi/dernier')).status, 403);
  assert.equal((await f.staff('/api/staff/evening-record?id=0123456789abcdef')).status, 404, 'le déroulé d’une soirée ne sort pas');
  // Le jeton : dans data/suivi.json, et nulle part ailleurs.
  const views = [(await f.staff('/api/staff/state')).text, (await f.staff('/api/staff/report')).text, (await f.staff('/api/staff/stats/export')).text, f.child.stdoutText, f.child.stderrText];
  for (const text of views) assert.ok(!text.includes(token) && !text.includes(PLAIN));
  const holding = () => wholeFolder(cwd).filter(file => fs.readFileSync(file).includes(token)).map(file => path.relative(cwd, file));
  assert.deepEqual(holding(), [path.join('data', 'suivi.json')]);
  assert.equal((await f.staff('/api/staff/suivi/unlink', {})).status, 200);
  assert.deepEqual([holding(), (await f.state()).suivi.linked], [[], false]);
  await until(() => fake.goodbyes().length, 'coupure dite au service');
  assert.equal(fake.reports().length, 1);
});

test('1, 4. hébergé, démonstration ou PC : aucun appel malgré un lien sur le disque ; soirée finie : plus d’« evening »', { timeout: 120000 }, async t => {
  const fake = await service(t), dir = folder(t);
  for (const [name, options] of [['hébergé', { env: { KARAOKE_HOST_DIR: dir } }], ['démonstration', { args: ['--demo'] }],
    ['PC', { env: Object.fromEntries(Object.keys(serverEnv()).filter(key => key.startsWith('KARAOKE_')).map(key => [key, undefined])) }]]) {
    const cwd = copyFor(fake.base);
    writeSaved(cwd, savedLink());
    const f = await boot(t, { cwd, ...options });
    for (const route of ['link', 'unlink']) assert.equal((await f.staff(`/api/staff/suivi/${route}`, { code: TYPED })).status, 409, `${name} ${route}`);
    assert.equal(Object.hasOwn(await f.state(), 'suivi'), false, name);
    assert.equal((await f.staff('/api/staff/suivi/dernier')).status, 404);
    await sleep(name === 'hébergé' ? 11500 : 200); // au-delà du premier envoi d'un bar relié
    await f.child.stop();
  }
  assert.equal(fake.calls.length, 0);
  // Soirée d'hier, jamais remplacée par « Nouvelle soirée ».
  const { eveningsOf } = require('../lib/report');
  const start = Date.now() - 2 * DAY;
  const [old] = eveningsOf({ id: 'x', meta: { timezone: 'UTC', startedAt: start }, events: [{ ev: 'person.joined', t: start, personId: 'a' }] });
  assert.equal(old.over(Date.now()), true);
  const report = createReport({ file: path.join(dir, 'autre.json'), disk: fs });
  assert.equal(report.evening({ id: 'x', meta: { timezone: 'UTC', startedAt: start }, events: [{ ev: 'person.joined', t: start, personId: 'a' }] }), null);
});

test('5, 7. vrai serveur : ordre au calme par le chemin du bouton ; un geste repousse, une page ouverte non ; service muet sans effet', { timeout: 180000 }, async t => {
  const fake = await service(t), cwd = copyFor(fake.base), agent = path.join(cwd, 'maintenance');
  fs.mkdirSync(agent);
  fs.writeFileSync(path.join(cwd, 'build-info.json'), JSON.stringify({ version: 'v4.3.0' }));
  const catalogue = () => fs.writeFileSync(path.join(agent, 'versions.json'), JSON.stringify({ checkedAt: new Date().toISOString(), versions: [{ version: 'v4.4.0' }] }));
  catalogue();
  const env = { KARAOKE_UPDATE_DIR: agent }, request = () => fs.existsSync(path.join(agent, 'request.json')) && JSON.parse(fs.readFileSync(path.join(agent, 'request.json'), 'utf8'));
  // Première vie : une soirée s'ouvre, le service ne répond jamais.
  let f = await boot(t, { cwd, env });
  assert.equal((await f.staff('/api/staff/table', { id: '1', headcount: 2 })).status, 200);
  const url = (await f.state()).tables.find(table => String(table.id) === '1').url, [, , table, access] = new URL(url).pathname.split('/');
  fake.answers.rapport = () => {};
  assert.equal((await f.staff('/api/staff/suivi/link', { code: TYPED })).status, 200);
  await until(() => fake.reports().length === 1, 'rapport sans réponse');
  const slow = Date.now();
  const joined = await f.phone('/api/table/person', { table, access, name: 'Ana' });
  assert.equal(joined.status, 200);
  await f.state();
  assert.ok(Date.now() - slow < 3000, 'la file répond pendant que le service se tait');
  await f.child.stop();
  // Un service qui demande une installation : la soirée est ouverte, un geste
  // date de 2 h 59, une page reste ouverte.
  fake.answers.rapport = null;
  const id = crypto.randomUUID();
  fake.answers.order = { id, version: 'v4.4.0', expiresAt: new Date(Date.now() + DAY).toISOString() };
  const file = path.join(cwd, 'data', 'suivi.json'), read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const age = async ms => { const saved = read(); saved.lastAt = Date.now() - ms; fs.writeFileSync(file, JSON.stringify(saved)); };
  await age(CALM_MS - 60000);
  fake.calls.length = 0;
  f = await boot(t, { cwd, env, port: f.port });
  await until(() => fake.reports().length === 1, 'rapport après redémarrage', 20000);
  await until(async () => (await f.state()).suivi.order?.reason === 'activity', 'ordre en attente');
  assert.equal(request(), false);
  await f.child.stop();
  // Trois heures passées, mais le bar vient de faire un geste.
  await age(CALM_MS + 1000);
  fake.calls.length = 0;
  f = await boot(t, { cwd, env, port: f.port });
  assert.equal((await f.staff('/api/staff/closing', { clear: true })).status, 200);
  await until(() => fake.reports().length === 1, 'rapport après le geste', 20000);
  await sleep(200);
  assert.deepEqual([request(), (await f.state()).suivi.order.reason], [false, 'activity']);
  await f.child.stop();
  // Vrai calme : la page du bar se relit, un téléphone aussi, et l'ordre part.
  await age(CALM_MS + 1000);
  fake.calls.length = 0;
  f = await boot(t, { cwd, env, port: f.port });
  const reading = setInterval(() => { f.state().catch(() => {}); f.phone(`/api/state?token=${joined.body.token}`).catch(() => {}); }, 300);
  try { await until(request, 'demande de mise à jour', 20000); } finally { clearInterval(reading); }
  assert.ok(fake.reports()[0].body.evening, 'la soirée est encore ouverte');
  assert.equal(request().id, id);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(agent, 'target.json'), 'utf8')), { requestId: id, version: 'v4.4.0' });
  const state = await f.state();
  assert.deepEqual([state.update.busy, state.suivi.order.state, state.people.length], [true, 'running', 1]);
  assert.equal((await f.staff('/api/staff/closing', { clear: true })).status, 503, 'même verrou que le bouton');
  await f.child.stop();
  // La nouvelle version démarre, l'agent confirme : fait, sans seconde demande.
  const { createdAt } = request();
  fs.writeFileSync(path.join(cwd, 'build-info.json'), JSON.stringify({ version: 'v4.4.0' }));
  fs.writeFileSync(path.join(agent, 'status.json'), JSON.stringify({ requestId: id, phase: 'succeeded', targetVersion: 'v4.4.0' }));
  fake.calls.length = 0;
  f = await boot(t, { cwd, env, port: f.port });
  const [first] = await until(() => fake.reports().length && fake.reports(), 'rapport de la nouvelle version', 20000);
  assert.deepEqual([first.body.version, first.body.order.id, first.body.order.state, first.body.evening.present], ['v4.4.0', id, 'done', 1]);
  assert.equal(request().createdAt, createdAt);
});
