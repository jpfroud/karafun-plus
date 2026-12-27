'use strict';
// QR de table imprimés une seule fois : la liste et son secret (lib/lasting-qr.js),
// puis de vrais serveurs. Trois soirées de suite avec les mêmes QR, redémarrage en
// pleine soirée et fin de soirée automatique compris ; ce qu'un scan ouvre, ce
// qu'il refuse, et ce qui ne sort jamais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { pcEnv } = require('./demo-server');
const { createLastingQr, WRONG_PER_MINUTE } = require('../lib/lasting-qr');

// ------------------------------------------------------------------ la liste
function memory(files = {}) {
  const kept = new Map(Object.entries(files)), disk = { fail: null, modes: {} };
  return Object.assign(disk, { kept, mkdirSync() {},
    readFileSync(file) { if (!kept.has(file)) throw Object.assign(new Error('absent'), { code: 'ENOENT' }); return kept.get(file); },
    writeFileSync(file, text, { mode } = {}) { if (disk.fail) throw Object.assign(new Error(`plein : ${file}`), { code: disk.fail }); kept.set(file, text); disk.modes[file] = mode; },
    renameSync(from, to) { if (!kept.has(from)) throw Object.assign(new Error('absent'), { code: 'ENOENT' }); kept.set(to, kept.get(from)); kept.delete(from); }, unlinkSync(file) { kept.delete(file); } });
}
const FILE = 'qr-tables.json';
const open = (disk, more = {}) => createLastingQr({ file: FILE, disk, ...more });
const partsOf = row => row.path.split('/').slice(2).map(decodeURIComponent);

test('liste : même QR après une relecture ; un jeton par table, aucun autre nom ne passe', () => {
  const disk = memory(), qr = open(disk);
  assert.deepEqual([qr.view(), qr.list(), disk.kept.size], [{ count: 0, places: null, error: null }, [], 0], 'rien demandé, rien écrit');
  qr.save({ names: ['Table 1', '2', '  Terrasse  nord ', '', 'Bar & Cie'], places: 6 });
  const list = qr.list();
  assert.deepEqual(list.map(row => [row.id, row.name]), [['1', 'Table 1'], ['2', 'Table 2'], ['Terrasse nord', 'Terrasse nord'], ['Bar & Cie', 'Bar & Cie']]);
  assert.equal(disk.modes[`${FILE}.tmp`], 0o600);
  const again = open(disk);
  assert.deepEqual(again.list(), list);
  assert.equal(again.places(), 6);
  for (const row of list) {
    const [id, token] = partsOf(row);
    assert.match(token, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(again.find(id, token), id);
    for (const other of ['3', '1 ', 'Comptoir', ...list.map(x => x.id).filter(x => x !== id)]) assert.equal(again.find(other, token), null, `${other} avec le jeton de ${id}`);
  }
  for (const bad of [undefined, null, '', 'x'.repeat(22), {}, ['1']]) assert.equal(again.find('1', bad), null);
  assert.equal(again.find(['1'], partsOf(list[0])[1]), null);
  const { secret } = JSON.parse(disk.kept.get(FILE));
  assert.doesNotMatch(JSON.stringify([again.view(), again.list()]), new RegExp(secret), 'le secret ne sort jamais');
});

test('liste changée : les autres QR ne bougent pas, une table retirée est refusée, « Renouveler » les refuse tous', () => {
  const disk = memory(), qr = open(disk);
  qr.save({ count: 3, places: 4 });
  const before = Object.fromEntries(qr.list().map(row => [row.id, partsOf(row)[1]]));
  qr.save({ names: ['1', 'Terrasse', '3'], places: 8 });
  assert.deepEqual([qr.find('1', before[1]), qr.find('2', before[2]), qr.find('3', before[3])], ['1', null, '3']);
  // Un nombre garde les tables qui ont un nom.
  qr.save({ count: 2, places: 8 });
  assert.deepEqual(qr.list().map(row => row.id), ['1', '2', 'Terrasse']);
  assert.equal(qr.find('2', before[2]), '2', 'remise dans la liste, son QR marche de nouveau');
  qr.renew();
  assert.deepEqual(Object.entries(before).map(([id, token]) => qr.find(id, token)), [null, null, null]);
  assert.equal(open(disk).find(...partsOf(qr.list()[0])), '1');
});

test('liste : ce qui est refusé ne change rien', () => {
  const disk = memory(), qr = open(disk);
  assert.throws(() => qr.renew(), { status: 409 });
  qr.save({ count: 2, places: 4 });
  const before = disk.kept.get(FILE);
  for (const [body, words] of [[{ count: 60, places: 4 }, /de 1 à 59/], [{ count: 0, places: 4 }, /de 1 à 59/], [{ count: 2 }, /de 1 à 40/], [{ count: 2, places: 41 }, /de 1 à 40/],
    [{ names: Array.from({ length: 60 }, (_, i) => String(i)), places: 4 }, /59 tables au plus/], [{ names: ['Terrasse', 'terrasse'], places: 4 }, /deux fois/],
    [{ names: ['7', 'Table 7'], places: 4 }, /deux fois/], [{ names: ['a/b'], places: 4 }, /ne peut pas/], [{ names: ['..'], places: 4 }, /ne peut pas/],
    [{ names: ['\ud800'], places: 4 }, /ne peut pas/], [{ names: ['x'.repeat(21)], places: 4 }, /trop long/], [{ names: ['Comptoir'], places: 4 }, /personnes seules/],
    [{ names: ['En solo'], places: 4 }, /personnes seules/], [{ names: [7], places: 4 }, /invalide/], [{ names: 'Table 1', places: 4 }, /invalide/]]) {
    assert.throws(() => qr.save(body), words, JSON.stringify(body));
  }
  disk.fail = 'ENOSPC';
  assert.throws(() => qr.save({ count: 5, places: 4 }), error => error.status === 503 && !error.message.includes(FILE));
  assert.deepEqual([qr.view().count, disk.kept.get(FILE)], [2, before], 'disque plein : rien ne change en mémoire non plus');
});

test('fichier abîmé ou d’une version inconnue : dit au bar, jamais écrasé ; démonstration : rien sur le disque', () => {
  for (const text of ['{', '{"version":2}', JSON.stringify({ version: 1, secret: 'court', places: 4, tables: ['1'] }), JSON.stringify({ version: 1, secret: 'x'.repeat(22), places: 4, tables: ['1', '1'] })]) {
    const lines = [], disk = memory({ [FILE]: text }), qr = open(disk, { log: line => lines.push(line) });
    assert.match(qr.view().error, /ne se lit plus/);
    assert.equal(qr.view().count, 0);
    assert.equal(lines.length, 1);
    assert.equal(disk.kept.get(FILE), text);
    qr.save({ count: 1, places: 4 });
    assert.deepEqual([qr.view().error, disk.kept.get(`${FILE}.illisible`)], [null, text]);
  }
  const disk = memory(), demo = open(disk, { persistent: false });
  demo.save({ count: 2, places: 4 });
  demo.renew();
  assert.deepEqual([demo.view().count, disk.kept.size], [2, 0]);
});

test('relu : une casse changée garde le QR imprimé ; disque plein sur un fichier abîmé, l’essai suivant passe', () => {
  const disk = memory(), qr = open(disk);
  qr.save({ names: ['Terrasse'], places: 4 });
  const [before] = qr.list();
  qr.save({ names: ['terrasse', 'Bar'], places: 4 });
  assert.deepEqual(qr.list()[0], before);
  const broken = memory({ [FILE]: '{' }), other = open(broken);
  broken.fail = 'ENOSPC';
  assert.throws(() => other.save({ count: 1, places: 4 }), /ENOSPC/);
  broken.fail = null;
  other.save({ count: 1, places: 4 });
  assert.deepEqual([other.view().count, other.view().error, broken.kept.get(`${FILE}.illisible`)], [1, null, '{']);
});

test('jetons refusés : comptés par adresse, sur une minute', () => {
  let at = 1000;
  const qr = open(memory(), { now: () => at });
  for (let i = 0; i < WRONG_PER_MINUTE; i++) assert.equal(qr.refuse('a'), 0);
  assert.equal(qr.refuse('a'), 60);
  assert.equal(qr.refuse('b'), 0, 'une autre adresse n’attend pas');
  at += 59500;
  assert.equal(qr.refuse('a'), 1);
  at += 500;
  assert.equal(qr.refuse('a'), 0);
});

// ------------------------------------------------------------ vrais serveurs
// Horloge avancée d'un nombre fixe de millisecondes, démarrage du système compris :
// « le lendemain » pour le programme, sans attendre.
const CLOCK = `const os = require('node:os'), ahead = Number(process.env.ESSAI_AVANCE || 0), Real = Date, uptime = os.uptime;
os.uptime = () => uptime() + ahead / 1000;
globalThis.Date = class extends Real { constructor(...args) { if (args.length) super(...args); else super(Real.now() + ahead); } static now() { return Real.now() + ahead; } };`;
const clockFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-horloge-')), 'horloge.js');
fs.writeFileSync(clockFile, CLOCK);
test.after(() => fs.rmSync(path.dirname(clockFile), { recursive: true, force: true, maxRetries: 3 }));
// Avance qui mène à cette heure locale, `days` jours plus tard.
function aheadTo(days, hour) { const at = new Date(); at.setDate(at.getDate() + days); at.setHours(hour, 0, 0, 0); return at - Date.now(); }

async function start(t, { dir = sandboxCopy(), env = serverEnv(), args = [], ahead = 0 } = {}) {
  const port = await choosePorts(3700);
  const child = launch([...args, '--no-open', '--port', String(port), '--public-port', String(port + 1)],
    { cwd: dir, env: { ...env, ESSAI_AVANCE: String(ahead), NODE_OPTIONS: `--require "${clockFile.replace(/\\/g, '/')}"` } });
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await child.stop(); } };
  t.after(stop);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/readyz`).then(r => r.json(), () => null)) break;
    assert.ok(i < 300 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const key = env.KARAOKE_STAFF_KEY_FILE ? fs.readFileSync(env.KARAOKE_STAFF_KEY_FILE, 'utf8').trim()
    : new URL((await fetch(`${base}/`, { redirect: 'manual' })).headers.get('location'), base).searchParams.get('key');
  const ask = async (address, route, body, headers = {}) => {
    const r = await fetch(address + route, { redirect: 'manual', headers: { ...headers, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
    const text = await r.text();
    return { status: r.status, headers: r.headers, text, cookie: r.headers.getSetCookie().map(line => line.split(';')[0]).join('; '), body: /json/.test(r.headers.get('content-type')) ? JSON.parse(text) : null };
  };
  const staff = (route, body) => ask(base, route, body, { 'x-staff-key': key });
  const phone = (route, body, headers) => ask(`http://127.0.0.1:${port + 1}`, route, body, headers);
  const scan = (row, headers) => { const [table, token] = partsOf({ path: new URL(row.url).pathname }); return phone('/api/table/scan', { table, token }, headers); };
  const tables = async () => (await staff('/api/staff/state')).body.tables.filter(table => table.id !== 'Comptoir');
  // Un client : il scanne, sa table s'ouvre, il s'inscrit et choisit une chanson.
  const sing = async (row, name) => {
    const opened = await scan(row);
    assert.equal(opened.status, 200, opened.text);
    const [, , table, access] = opened.body.url.split('/').map(decodeURIComponent);
    const me = await phone('/api/table/person', { table, access, name });
    assert.equal(me.status, 200, me.text);
    const song = await phone('/api/table/song', { table, access, personId: me.body.id, token: me.body.token, song: { songId: 42, title: 'Titre', artist: 'Artiste' } }, { cookie: me.cookie });
    assert.equal(song.status, 200, song.text);
    return { ...me.body, table, access, url: opened.body.url, cookie: me.cookie };
  };
  return { dir, base, child, key, staff, phone, scan, sing, tables, stop, state: async () => (await staff('/api/staff/state')).body };
}

for (const [mode, env] of [['mode serveur', () => serverEnv()], ['mode PC', pcEnv]]) {
  test(`${mode} : imprimés une fois, les mêmes QR ouvrent trois soirées, redémarrage et fin automatique compris`, async t => {
    const settings = env();
    let bar = await start(t, { env: settings, ahead: aheadTo(1, 21) });
    const { dir } = bar;
    const printed = (await bar.staff('/api/staff/lasting-qr', { count: 4, places: 6 })).body.tables;
    assert.equal(printed.length, 4);
    assert.deepEqual((await bar.tables()).map(table => table.id), ['1'], 'la page du bar ne se remplit pas');
    // Première soirée.
    const lea = await bar.sing(printed[1], 'Léa');
    assert.deepEqual((await bar.tables()).map(table => [table.id, table.name, table.headcount]), [['1', 'Table 1', null], ['2', 'Table 2', 6]]);
    assert.equal((await bar.scan(printed[1])).body.url, lea.url, 'un second scan mène à la même table');
    // Redémarrage en pleine soirée : même soirée, même place.
    await bar.stop();
    bar = await start(t, { dir, env: settings, ahead: aheadTo(1, 22) });
    assert.equal((await bar.scan(printed[1])).body.url, lea.url);
    assert.equal((await bar.state()).people.length, 1);
    // Le lendemain : la soirée s'est close seule, le QR collé ouvre la suivante.
    await bar.stop();
    bar = await start(t, { dir, env: settings, ahead: aheadTo(2, 21) });
    assert.deepEqual([(await bar.state()).autoClose?.kind, (await bar.tables()).length], ['reset', 0], bar.child.stdoutText);
    assert.equal((await bar.phone(`/api/state?${new URLSearchParams({ table: lea.table, access: lea.access })}`)).body.code, 'TABLE_ACCESS', 'le lien de la veille est mort');
    const max = await bar.sing(printed[1], 'Max');
    assert.deepEqual([max.table, max.access === lea.access, (await bar.tables()).map(table => table.id)], ['2', false, ['2']]);
    await bar.sing(printed[3], 'Zoé');
    // Troisième soirée, ouverte à la main cette fois.
    assert.equal((await bar.staff('/api/staff/tables-clear', { confirmation: 'SUPPRIMER TOUTES LES TABLES' })).status, 200);
    await bar.sing(printed[1], 'Tom');
    await bar.sing(printed[0], 'Ana');
    assert.deepEqual((await bar.state()).people.map(person => person.name).sort(), ['Ana', 'Tom']);
    assert.deepEqual((await bar.staff('/api/staff/lasting-qr')).body.tables, printed, 'les mêmes QR, toujours');

    // Ce qui ne sort nulle part : le secret du bar, et les jetons ailleurs que sur « Imprimer ».
    const { secret } = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'qr-tables.json'), 'utf8'));
    const tokens = printed.map(row => partsOf({ path: new URL(row.url).pathname })[1]);
    const seen = [(await bar.staff('/api/staff/state')).text, (await bar.staff('/api/staff/stats/export')).text, (await bar.staff('/api/staff/report')).text,
      (await bar.phone(`/api/state?${new URLSearchParams({ table: '2', access: (await bar.tables()).find(table => table.id === '2').url.split('/').pop() })}`)).text];
    await bar.stop();
    const files = fs.readdirSync(dir, { recursive: true }).map(name => path.join(dir, name)).filter(file => /[\\/](?:data|journal)[\\/]/.test(file) && !file.endsWith('qr-tables.json') && fs.statSync(file).isFile());
    assert.ok(files.length > 3);
    for (const text of [...seen, bar.child.stdoutText, ...files.map(file => fs.readFileSync(file, 'utf8'))]) {
      for (const hidden of [secret, ...tokens]) assert.equal(text.includes(hidden), false);
    }
    // Retour à une version d'avant : le fichier de trop ne la gêne pas, et le QR
    // du soir marche encore.
    fs.writeFileSync(path.join(dir, 'server.js'), fs.readFileSync(path.join(dir, 'server.js'), 'utf8')
      .replace("path.join(STORE, 'data', 'qr-tables.json')", "path.join(STORE, 'data', 'absent.json')"));
    bar = await start(t, { dir, env: settings, ahead: aheadTo(2, 22) });
    assert.deepEqual((await bar.tables()).map(table => table.id).sort(), ['1', '2']);
    assert.equal((await bar.state()).people.length, 2);
  });
}

test('le bar qui ne touche à rien : aucun fichier de plus, aucun QR qui reste', async t => {
  const bar = await start(t);
  assert.deepEqual((await bar.state()).lastingQr, { count: 0, places: null, error: null });
  assert.equal(fs.existsSync(path.join(bar.dir, 'data', 'qr-tables.json')), false);
  assert.deepEqual((await bar.tables()).map(table => table.id), ['1']);
  assert.equal((await bar.phone('/api/table/scan', { table: '1', token: 'x'.repeat(22) })).body.code, 'TABLE_ACCESS');
});

test('un scan : table partie, renommée, nom pris, regroupée, QR renouvelé, téléphone placé ailleurs, limite', async t => {
  const bar = await start(t), post = async (route, body) => { const answer = await bar.staff(route, body); assert.equal(answer.status, 200, answer.text); return answer.body; };
  const rows = Object.fromEntries((await post('/api/staff/lasting-qr', { names: ['1', '2', '3', '4', '5', 'Terrasse'], places: 6 })).tables.map(row => [row.id, row]));
  // Ouvrir la page ne crée rien, quel que soit le jeton ; une adresse tronquée est refusée.
  const page = await bar.phone(new URL(rows[2].url).pathname);
  assert.deepEqual([page.status, page.headers.get('referrer-policy'), page.headers.get('cache-control')], [200, 'no-referrer', 'no-store']);
  assert.equal((await bar.phone('/q/2/court')).status, 404);
  assert.equal((await bar.phone('/q/2')).status, 403);
  assert.equal((await bar.tables()).length, 1);
  // Places données par le bar : gardées ; sans places, celles de la liste.
  await post('/api/staff/table', { id: '3', headcount: 2 });
  await bar.scan(rows[3]);
  await bar.scan(rows[1]);
  assert.deepEqual((await bar.tables()).map(table => [table.id, table.headcount]), [['1', 6], ['3', 2]]);
  // Table partie : une table neuve, et l'ancien client n'y revient pas.
  const lea = await bar.sing(rows[2], 'Léa');
  await post('/api/staff/table-left', { id: '2' });
  const max = await bar.sing(rows[2], 'Max');
  assert.notEqual(max.access, lea.access);
  const old = await bar.phone(`/api/state?${new URLSearchParams({ table: '2', access: lea.access })}`, undefined, { 'x-person-tokens': JSON.stringify([lea.token]), cookie: lea.cookie });
  assert.deepEqual([old.status, old.body.code, old.body.place], [403, 'TABLE_ACCESS', undefined]);
  // Renommée ce soir : même table ; son nom d'avant pris par une autre : un nom à part.
  await post('/api/staff/table/rename', { tableId: '2', name: 'Table 5' });
  assert.equal((await bar.scan(rows[2])).body.url, max.url);
  await bar.scan(rows[5]);
  assert.deepEqual((await bar.tables()).filter(table => ['2', '5'].includes(table.id)).map(table => table.name).sort(), ['Table 5', 'Table 5 (2)']);
  // Regroupée puis fermée : ses gens restent où ils sont, le QR rouvre une table vide.
  await post('/api/staff/people/move', { from: '2', personIds: [max.id], to: '3', closeSource: true });
  assert.equal((await bar.scan(rows[2])).status, 200);
  const state = await bar.state();
  assert.deepEqual([state.people.find(person => person.name === 'Max').tableId, state.tables.find(table => table.id === '2').activeCount], ['3', 0]);
  // Le QR du soir renouvelé pour une table : le scan suit.
  const { url } = await post('/api/staff/table-rotate', { id: '1' });
  assert.equal((await bar.scan(rows[1])).body.url, new URL(url).pathname);
  // Nom avec une espace ou un accent : l'adresse imprimée le porte.
  assert.match((await bar.scan(rows.Terrasse)).body.url, /^\/t\/Terrasse\//);
  // Limite de soixante, « En solo » comprise.
  await post('/api/staff/table-left', { id: '4' }).catch(() => {});
  for (let n = 10; (await bar.state()).tables.length < 60; n++) await post('/api/staff/table', { id: String(n), headcount: 2 });
  const full = await bar.scan(rows[4]);
  assert.deepEqual([full.status, full.body.code], [409, 'TABLE_LIMIT']);
  assert.equal((await bar.scan(rows[1])).status, 200, 'une table déjà ouverte reste ouverte à tous');
  await post('/api/staff/table-left', { id: '10' });
  assert.equal((await bar.scan(rows[4])).status, 200);
  // Renouvelés : refusés, sauf à dire où est déjà ce téléphone ; ses gens restent.
  const tom = await bar.sing(rows[1], 'Tom');
  assert.equal((await bar.staff('/api/staff/lasting-qr/renew', {})).status, 400, 'confirmation exigée');
  await post('/api/staff/lasting-qr/renew', { confirmation: 'RENOUVELER LES QR' });
  const dead = await bar.scan(rows[1]);
  assert.deepEqual([dead.status, dead.body.code, dead.body.place], [403, 'TABLE_ACCESS', undefined]);
  assert.equal((await bar.scan(rows[5], { cookie: tom.cookie })).body.place, tom.url);
  assert.equal((await bar.phone(`/api/state?${new URLSearchParams({ table: '1', access: tom.access })}`)).status, 200);
  // Vingt-neuf refus de plus, puis « réessaie » ; le vrai QR passe toujours.
  let last;
  for (let i = 0; i < 31; i++) last = await bar.phone('/api/table/scan', { table: '1', token: 'x'.repeat(22) });
  assert.deepEqual([last.status, last.body.code, Number(last.headers.get('retry-after')) > 0], [429, 'TABLE_SCAN_BUSY', true]);
  const [fresh] = (await bar.staff('/api/staff/lasting-qr')).body.tables;
  assert.equal((await bar.scan(fresh)).status, 200);
  // Réservé au bar.
  for (const route of ['/api/staff/lasting-qr', '/qr-fixe/1.svg']) for (const answer of [await bar.phone(route, undefined, { 'x-staff-key': bar.key })]) assert.equal(answer.status, 403, route);
  assert.equal((await bar.phone('/api/staff/lasting-qr', { count: 1, places: 1 })).status, 403);
  assert.match((await bar.staff('/qr-fixe/Terrasse.svg')).text, /^<svg/);
  assert.equal((await bar.staff('/qr-fixe/9.svg')).status, 404);
});

test('chez un hébergeur : soirée pas encore ouverte, dite sans rien créer ; soirée unique : pas de QR qui restent ; l’assistance n’y touche pas', async t => {
  const host = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-hebergeur-'));
  t.after(() => fs.rmSync(host, { recursive: true, force: true, maxRetries: 3 }));
  const write = data => { fs.writeFileSync(path.join(host, 'n.json'), JSON.stringify(data)); fs.renameSync(path.join(host, 'n.json'), path.join(host, 'hebergeur.json')); };
  write({ barName: 'Bar d’essai', clientAccess: { open: false } });
  const bar = await start(t, { env: serverEnv({ KARAOKE_HOST_DIR: host, KARAOKE_TRUSTED_PROXIES: '127.0.0.0/8' }) });
  const [row, other] = (await bar.staff('/api/staff/lasting-qr', { count: 2, places: 4 })).body.tables;
  const before = await bar.tables(), { lastAt } = (await bar.staff('/api/staff/report')).body.activity;
  const closed = await bar.scan(other);
  assert.deepEqual([closed.status, closed.body.code, closed.body.error, closed.body.bar.name], [409, 'NOT_OPEN', 'Le karaoké n’a pas encore commencé.', 'Bar d’essai']);
  assert.equal((await bar.phone('/api/table/scan', { table: '2', token: 'x'.repeat(22) })).body.code, 'TABLE_ACCESS', 'un faux QR n’apprend pas si le bar est ouvert');
  assert.deepEqual([await bar.tables(), (await bar.staff('/api/staff/report')).body.activity.lastAt], [before, lastAt]);
  const until = async done => { for (let i = 0; !await done(); i++) { assert.ok(i < 100); await new Promise(resolve => setTimeout(resolve, 100)); } };
  write({ clientAccess: { open: true } });
  await until(async () => (await bar.scan(other)).status === 200);
  // L'assistance ne voit ni ces adresses, ni leur compte.
  const assist = async (route, body) => new Promise((resolve, reject) => {
    const req = require('node:http').request({ host: '127.0.0.1', port: new URL(bar.base).port, path: route, method: body ? 'POST' : 'GET',
      headers: { host: 'bar.exemple.fr', 'x-karaoke-assist': 'act', 'content-type': 'application/json' } }, res => {
      let text = ''; res.on('data', part => { text += part; }).on('end', () => resolve({ status: res.statusCode, text })); }).on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  assert.equal((await assist('/api/staff/lasting-qr')).status, 403);
  assert.equal((await assist('/api/staff/lasting-qr/renew', { confirmation: 'RENOUVELER LES QR' })).status, 403);
  assert.doesNotMatch((await assist('/api/staff/state')).text, /lastingQr|\/q\//);
  write({ clientAccess: { open: true }, oneNight: true });
  await until(async () => !(await bar.state()).lastingQr);
  assert.equal((await bar.staff('/api/staff/lasting-qr', { count: 3, places: 4 })).status, 409);
  assert.equal((await bar.scan(row)).status, 200);
});
