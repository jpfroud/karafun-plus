'use strict';
// Relevé d'une soirée (evening-record.js) et pépins (lib/bugs.js) pour
// l'hébergeur : assez complet pour rejouer la soirée, sans un mot écrit par une
// personne, et absent partout où rien ne doit être gardé.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { eveningIn, eveningRecord, LINES } = require('../evening-record');
const { exportEvening } = require('../evening-stats');
const { eveningsOf, createReport } = require('../lib/report');
const { fromError, fromPage, fromSolver, fromKaraFun, isInternal, createPageQuota, PAGE_PER_HOUR } = require('../lib/bugs');
const { loadEvening, runForced, runFree } = require('./rejeu-soiree');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

const MIN = 60000, NIGHT = Date.parse('2026-12-26T20:00:00Z'), WORD = 'Zibeline';
const recordOf = (journal, options = {}) => {
  const { id } = eveningsOf(journal).at(-1);
  return eveningRecord(eveningIn(journal, { id }), { id, complete: true, ...options });
};
// Journal d'essai : [minute, sorte, champs].
const journalOf = (rows, meta = {}) => ({ id: 'journal-1', meta: { timezone: 'UTC', startedAt: NIGHT - 60 * MIN, roster: {}, tables: {}, ...meta },
  events: rows.map(([at, ev, more = {}], i) => ({ v: 1, seq: i + 1, boot: 'b', t: NIGHT + at * MIN, ev, ...more })) });
const joined = (at, personId, tableId = '1') => [at, 'person.joined', { personId, tableId }];
const asked = (at, personId, entryId, songId = 7) => [at, 'song.requested', { personId, entryId, songId, title: WORD, artist: WORD, durationSec: 180, mode: 'append', replacedEntryIds: [] }];
const sung = (at, personId, entryId, more = {}) => [[at - 0.2, 'turn.sent', { entryId, ids: [personId], ownerId: personId, queueId: `k-${entryId}`, sentAt: NIGHT, newRound: false }],
  [at, 'stage.started', { queueId: `k-${entryId}`, songId: 7, title: WORD, artist: WORD, durationSec: 180, source: 'queue', entryId, ids: [personId], ownerId: personId, ...more }],
  [at + 3, 'stage.ended', { queueId: `k-${entryId}`, playedSec: 180 }]];

test('la vraie soirée du dépôt se rejoue à l’identique depuis le relevé', async () => {
  const { events, people, tables, evening } = require('./fixtures/soiree-2026-10-15-anonyme.json');
  const meta = { eveningId: 'x', timezone: evening.timezone, roster: Object.fromEntries(people.map(p => [p.key, { name: WORD, tableId: p.table }])),
    tables: Object.fromEntries(tables.map(tb => [tb.key, { individual: tb.individual, name: WORD }])) };
  const record = recordOf({ id: 'x', meta, events }), full = exportEvening({ meta, events, now: events.at(-1).t });
  assert.equal(record.events.length, events.length);
  const seen = ({ passages, fidelity, waits, stageWaits, balance, analysis, realAnalysis, warnings, notReplayed }) => {
    const numbers = new Map(passages.map((p, i) => [p.entryId, i]));
    // Seuls changent le nom du titre et le numéro de sa demande.
    return JSON.parse(JSON.stringify({ passages, fidelity: { ...fidelity, mismatches: undefined }, waits, stageWaits, balance, analysis, realAnalysis, warnings, notReplayed },
      (key, value) => key === 'title' ? undefined : key === 'entryId' ? numbers.get(value) ?? null : value));
  };
  for (const run of [runForced, runFree]) assert.deepEqual(seen(await run(loadEvening(record))), seen(await run(loadEvening(full))), run.name);
  assert.deepEqual(record.review.anomalies.filter(row => row.kind === 'long-wait').map(row => row.value), [64.1, 71.7, 64.2, 80.6]);
  assert.deepEqual([record.review.people, record.review.sang, record.review.songs, record.review.balance, record.review.wait.max], [18, 17, 57, 0.784, 80.6]);
});

test('aucun mot écrit par une personne ne sort, quelle que soit la ligne ou le champ', () => {
  const hostile = Object.entries(LINES).flatMap(([ev, shape], i) => [
    // Le mot dans chaque champ connu, dans des champs inconnus, et dans les listes et objets.
    [i / 10, ev, { ...Object.fromEntries(Object.keys(shape).map(key => [key, WORD])), title: WORD, name: WORD, note: { text: WORD } }],
    [i / 10, ev, { ...Object.fromEntries(Object.keys(shape).map(key => [key, [WORD, { songId: WORD, title: WORD }]])), [WORD]: WORD }],
    [i / 10, ev, Object.fromEntries(Object.keys(shape).map(key => [key, { [WORD]: WORD, spacingSongs: WORD }]))]]);
  const journal = journalOf([joined(0, 'a'), asked(0, 'a', 'e1'), ...hostile, [20, WORD, { personId: WORD }], ...sung(21, 'a', 'e1')],
    { roster: { a: { name: WORD, tableId: '1' }, [WORD]: { name: WORD } }, tables: { 1: { name: WORD }, [WORD]: { name: WORD } }, code: WORD });
  const text = JSON.stringify(recordOf(journal));
  assert.ok(!text.includes(WORD), text.slice(Math.max(0, text.indexOf(WORD) - 200), text.indexOf(WORD) + 60));
  assert.ok(!/"songId":7\d/.test(JSON.stringify(recordOf(journalOf([joined(0, 'a'), asked(1, 'a', 'e1', 74512)])))), 'vrai numéro de chanson');
});

test('corrections du bar : ce que la file proposait, ce que le bar a choisi, et pourquoi', () => {
  const rows = [[-1, 'evening.started', { rules: { spacingSongs: 3 } }], joined(0, 'a'), joined(0, 'b'), joined(0, 'c'), asked(0, 'a', 'a1'), asked(1, 'b', 'b1'), asked(2, 'c', 'c1'), ...sung(3, 'a', 'a1'),
    asked(5, 'a', 'a2'), [7, 'staff.move', { personId: 'c', kind: 'priority', from: 2, to: 1, queue: 3 }], [8, 'staff.move', { personId: 'a', kind: 'move', from: 3, to: 2, queue: 3 }],
    [8.5, 'staff.undo', { kind: 'move', personId: 'a' }], [9, 'staff.recalculate', { count: 1 }], [9, 'staff.replan', { undone: 1 }],
    [10, 'song.removed', { personId: 'b', entryId: 'b1', by: 'staff' }], [11, 'settings.changed', { setting: 'gap', from: 2, to: 3 }],
    [11, 'settings.changed', { setting: 'gap', from: 3, to: 2, restored: true }], ...sung(12, 'c', 'c1')];
  const { corrections, anomalies, neverSang } = recordOf(journalOf(rows)).review;
  assert.deepEqual(corrections.map(row => [row.kind, row.why, row.undone]), [['priority', 'never-sang', true], ['up', 'favour', true], ['recalculate', 'unknown', false],
    ['remove', 'unknown', false], ['settings', 'unknown', false]]);
  const { at, from, to, queue, sung: before, others, waited } = corrections[0];
  assert.deepEqual([at, from, to, queue, before, others, waited], [7, 2, 1, 3, 0, 0.5, 5]);
  assert.deepEqual([corrections[4].setting, corrections[4].fromValue, corrections[4].toValue], ['gap', 2, 3]);
  assert.deepEqual(anomalies.filter(row => row.kind === 'left-unsung').map(row => row.value), [9]);
  assert.equal(neverSang, 1);
});

test('anomalies : même personne de suite, premier passage dépassé, blanc, titre perdu ; un titre retiré par le bar n’est pas perdu', () => {
  const lost = queueId => ({ entryId: 'z', ids: ['a'], queueId, reason: 'skipped-in-karafun' });
  const rows = [[-1, 'evening.started', { rules: { spacingSongs: 3 } }], [-1, 'karaoke.phase', { phase: 'silent', blocker: 'empty' }], joined(0, 'a'), joined(0, 'b'),
    asked(0, 'a', 'a1'), asked(0.5, 'b', 'b1'), asked(0.6, 'a', 'a2'), asked(0.6, 'a', 'a3'), ...sung(1, 'a', 'a1'), [4, 'karaoke.phase', { phase: 'between', blocker: 'loading' }],
    ...sung(9, 'a', 'a2'), [9, 'karaoke.phase', { phase: 'singing' }], ...sung(12.3, 'a', 'a3'), [15.4, 'turn.unsent', lost('k1')], [15.4, 'turn.unsent', lost('k2')],
    [15.5, 'staff.pulled', { queueId: 'k2', entryId: 'z', ids: ['a'] }], ...sung(16, 'b', 'b1')].sort((x, y) => x[0] - y[0]);
  const { anomalies, interruptions } = recordOf(journalOf(rows)).review, of = kind => anomalies.filter(row => row.kind === kind);
  assert.deepEqual([of('back-to-back').length, of('passed-over').map(row => row.value), of('silence').map(row => row.value), of('unsent').length], [2, [3], [5], 1]);
  // « File d'attente » suit le même écart ; à deux chanteurs qui alternent, personne n'est plus reposé.
  const songs = order => [...order].flatMap((id, i) => [asked(i / 100, id, `${id}${i}`), ...sung(1 + i * 4, id, `${id}${i}`)]).sort((x, y) => x[0] - y[0]);
  const repeats = order => recordOf(journalOf([[-1, 'evening.started', { rules: { waitLine: true, spacingSongs: 3 } }], joined(0, 'a'), joined(0, 'b'), joined(0, 'c'), ...songs(order)]))
    .review.anomalies.filter(row => row.kind === 'back-to-back').map(row => row.value);
  assert.deepEqual([repeats('abac'), repeats('abab')], [[1], []]);
  assert.deepEqual([interruptions.silences, interruptions.silencesMin], [1, 5]);
});

test('relecture de la PR : « En solo » au rejeu, « Pas prêt » pas disponible, coupure après le dernier titre comptée', async () => {
  const solo = journalOf([joined(0, 'a', 's'), joined(0, 'b', 's'), asked(0, 'a', 'a1'), asked(0, 'b', 'b1'), ...sung(1, 'a', 'a1'), ...sung(5, 'b', 'b1')], { tables: { s: { individual: true, name: WORD } } });
  const record = recordOf(solo), full = exportEvening({ ...solo, now: solo.events.at(-1).t });
  assert.deepEqual(record.tables, [{ key: 'T1', individual: true }]);
  const repeats = [];
  for (const source of [record, full]) repeats.push((await runForced(loadEvening(source))).realAnalysis.tableRepeats);
  assert.deepEqual(repeats, [0, 0]);

  const twice = more => recordOf(journalOf([[-1, 'evening.started', { rules: { spacingSongs: 3 } }], joined(0, 'a'), joined(0, 'b'), asked(0, 'a', 'a1'), asked(0, 'b', 'b1'), asked(0.1, 'a', 'a2'),
    ...more, ...sung(1, 'a', 'a1'), ...sung(5, 'a', 'a2')])).review.anomalies.filter(row => row.kind === 'back-to-back').length;
  assert.deepEqual([twice([]), twice([[0.2, 'defer.requested', { ownerId: 'b', personIds: ['b'], entryId: 'b1', songs: 2, until: NIGHT + 20 * MIN }]])], [1, 0]);

  const late = recordOf(journalOf([joined(0, 'a'), asked(0, 'a', 'a1'), ...sung(3, 'a', 'a1'), [7, 'karaoke.phase', { phase: 'silent', blocker: 'offline' }], [9, 'app.started', { restored: true }],
    [10, 'karaoke.phase', { phase: 'silent', blocker: 'empty' }], [15, 'evening.closed', { by: 'staff', reason: 'staff-reset' }]])).review;
  assert.deepEqual([late.durationMin, late.interruptions.karafunLost, late.interruptions.karafunLostMin, late.interruptions.restarts], [15, 1, 3, 1]);
});

test('une soirée par relevé : table d’essai absente, nuits séparées, trop long = bilan seul', () => {
  const trial = journalOf([joined(0, 'a')]);
  trial.events.push({ v: 1, t: NIGHT + MIN, ev: 'song.requested', personId: 'essai', entryId: 'x', songId: 3, trial: true });
  assert.deepEqual(recordOf(trial).events.map(e => e.ev), ['person.joined']);
  const DAY = 24 * 60, both = journalOf([joined(0, 'a'), asked(1, 'a', 'a1'), ...sung(3, 'a', 'a1'), joined(DAY, 'b'), asked(DAY + 1, 'b', 'b1'), ...sung(DAY + 4, 'b', 'b1')]);
  const nights = eveningsOf(both);
  assert.equal(nights.length, 2);
  for (const { id } of nights) {
    const { evening, review, events } = eveningRecord(eveningIn(both, { id }), { id, complete: true });
    assert.deepEqual([evening.id, review.songs, events.filter(e => e.ev === 'stage.started').length], [id, 1, 1]);
  }
  assert.equal(eveningIn(both, { id: 'f'.repeat(16) }), null);
  assert.equal(eveningIn({ ...both, id: 'autre' }, { id: nights[0].id, startedAt: nights[0].startedAt }).startedAt, nights[0].startedAt, 'journal renommé au découpage');
  const short = recordOf(both, { maxBytes: 100 });
  assert.deepEqual([short.events, short.review.songs], [null, 1]);
});

test('pépins : la signature seule, jamais le texte ; bornés, gardés, les pages comptées à part', t => {
  const root = path.join(__dirname, '..'), caught = new TypeError(`${WORD}\nat ${WORD} (server.js:1:1)`);
  caught.stack = [`TypeError: ${caught.message}`, `    at node:internal/${WORD}:4:2`, `    at x (${path.join(root, 'node_modules', 'qr', 'index.js')}:3:1)`,
    `    at x (${path.join(root, 'lib', 'report.js')}:12:3)`].join('\n');
  assert.deepEqual(fromError(caught), { where: 'server', kind: 'TypeError', at: 'lib/report.js:12', system: null });
  assert.deepEqual([isInternal(caught), isInternal(new Error(WORD)), isInternal(Object.assign(new Error(WORD), { code: 'ENOSPC' }))], [true, false, true]);
  assert.deepEqual([fromSolver('Délai de l’optimiseur dépassé.').kind, fromSolver('Plan remplacé par un état plus récent.'), fromSolver(WORD).kind, fromSolver(null)], ['Timeout', null, 'Failed', null]);
  assert.deepEqual([fromKaraFun('remote.AddToQueueRequest').kind, fromKaraFun(null).kind], ['AddToQueue', 'Unknown']);
  const good = { page: 'singer', kind: 'TypeError', file: 'client.html', line: 12 };
  assert.deepEqual(fromPage(good, 'Mozilla/5.0 (iPhone)'), { where: 'singer', kind: 'TypeError', at: 'client.html:12', system: 'ios' });
  for (const bad of [null, [], { ...good, kind: WORD }, { ...good, file: WORD }, { ...good, file: '../server.js' }, { ...good, file: 'staff.html' }, { ...good, line: 1e6 }, { ...good, line: '12' }, { ...good, page: '__proto__' }]) {
    assert.equal(fromPage(bad), null, JSON.stringify(bad));
  }
  const allowed = createPageQuota(() => NIGHT);
  assert.equal(Array.from({ length: PAGE_PER_HOUR + 5 }, () => allowed('singer')).filter(Boolean).length, PAGE_PER_HOUR);
  assert.equal(allowed('bar'), true, 'les téléphones n’épuisent pas la part du bar');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-pepins-')), clock = { at: NIGHT };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const open = () => createReport({ file: path.join(dir, 'suivi.json'), disk: fs, now: () => clock.at });
  const facts = { journal: { id: null, events: [] }, live: {}, firstSteps: {}, options: [], tonight: {}, alerts: [] };
  const report = open();
  report.bug(fromKaraFun('remote.AddToQueueRequest'));
  for (let line = 1; line <= 30; line++) { clock.at += 1000; report.bug(fromPage({ ...good, line })); }
  report.bug(fromPage({ ...good, line: 30 }));
  report.bug({ where: 'server', kind: `${WORD} !`, at: null, system: null });
  report.flush();
  const { bugs } = open().build(facts);
  assert.deepEqual([bugs.length, bugs.filter(bug => bug.where === 'karafun').length, bugs[0].at, bugs[0].count], [9, 1, 'client.html:30', 2]);
  assert.deepEqual(Object.keys(bugs[0]), ['id', 'where', 'kind', 'at', 'count', 'firstAt', 'lastAt', 'system']);
  assert.match(bugs[0].id, /^[0-9a-f]{8}$/);
  clock.at += 8 * 24 * 60 * MIN;
  assert.deepEqual(open().build(facts).bugs, [], 'sept jours');
});

// ------------------------------------------------------------------ vrai serveur
async function start(t, env = {}, cwd = sandboxCopy(), args = []) {
  const port = await choosePorts(3440), settings = serverEnv(env);
  const child = launch([...args, '--no-open', '--port', String(port)], { env: settings, cwd });
  t.after(() => child.stop());
  const base = `http://127.0.0.1:${port}`, phones = `http://127.0.0.1:${port + 1}`;
  for (let i = 0; !await fetch(`${base}/healthz`).then(r => r.ok, () => false); i++) {
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const key = fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
  const call = async (route, body, headers = {}, from = base) => {
    const r = await fetch(from + route, { headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    return { status: r.status, text, body: /^[[{]/.test(text) ? JSON.parse(text) : null };
  };
  return { child, cwd, base, phones, key, staff: (route, body) => call(route, body, { 'x-staff-key': key }), phone: (route, body) => call(route, body, {}, phones), call };
}
const hostDir = (t, content) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-heberge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  if (content) fs.writeFileSync(path.join(dir, 'hebergeur.json'), JSON.stringify(content));
  return dir;
};

test('vrai serveur hébergé : une soirée remplie du mot témoin, rien n’en sort, avant et après la clôture', async t => {
  const dir = hostDir(t), f = await start(t, { KARAOKE_HOST_DIR: dir });
  assert.equal((await f.staff('/api/staff/table', { id: '1', name: WORD, headcount: 4 })).status, 200);
  const url = (await f.staff('/api/staff/state')).body.tables.find(tb => String(tb.id) === '1').url;
  const [, , table, access] = new URL(url).pathname.split('/');
  const person = await f.phone('/api/table/person', { table, access, name: WORD });
  assert.equal(person.status, 200, person.text);
  const { id: personId, token } = person.body, mine = { table, access, personId, token };
  const song = await f.phone('/api/table/song', { ...mine, song: { songId: 74512, title: `Chanson ${WORD}`, artist: WORD, duration: 200 } });
  assert.equal(song.status, 200, song.text);
  assert.equal((await f.staff('/api/staff/person/identify', { personId, note: WORD })).status, 200);
  assert.equal((await f.staff('/api/staff/queue-optimize', {})).status, 200);

  const { evening } = (await f.staff('/api/staff/report')).body, route = `/api/staff/evening-record?id=${evening.id}`;
  const before = (await f.staff('/api/staff/report')).body.activity;
  const open = await f.staff(route);
  assert.deepEqual([open.status, open.body.format, open.body.version, open.body.evening.id, open.body.evening.complete], [200, 'karaoke-evening-record', 1, evening.id, false]);
  assert.deepEqual((await f.staff('/api/staff/report')).body.activity, before, 'lire n’est pas une activité');
  for (const ev of ['person.joined', 'song.requested', 'staff.replan']) assert.ok(open.body.events.some(e => e.ev === ev), ev);
  assert.equal((await f.call(route)).status, 403);
  assert.equal((await f.staff('/api/staff/evening-record?id=../data')).status, 404);

  assert.equal((await f.staff('/api/staff/tables-clear', { confirmation: 'SUPPRIMER TOUTES LES TABLES' })).status, 200);
  const closed = await f.staff(route);
  assert.deepEqual([closed.status, closed.body?.evening.complete, closed.body?.review.people], [200, true, 1]);
  const said = [open.text, closed.text, (await f.staff('/api/staff/report')).text].join('\n');
  for (const secret of [WORD, '74512', access, token, personId, f.key]) assert.ok(!said.includes(secret), secret);

  // Une page dit une erreur ; ce qu'elle ajoute ne va nulle part.
  const page = await f.phone('/api/page-error', { page: 'singer', kind: 'TypeError', file: 'client.html', line: 700, message: WORD });
  assert.equal(page.status, 200);
  assert.equal((await f.phone('/api/page-error', { page: 'bar', kind: 'TypeError', file: 'staff.html', line: 700 })).status, 400, 'un téléphone ne parle pas pour le bar');
  assert.notEqual((await f.phone('/api/page-error', { page: 'singer', message: WORD.repeat(1000) }).catch(() => ({ status: 0 }))).status, 200);
  const last = await f.staff('/api/staff/report');
  assert.deepEqual(last.body.bugs.map(bug => [bug.where, bug.kind, bug.at]), [['singer', 'TypeError', 'client.html:700']]);
  assert.ok(!last.text.includes(WORD));
  // Espace d'un seul soir : plus aucun relevé.
  fs.writeFileSync(path.join(dir, 'hebergeur.json'), JSON.stringify({ oneNight: true }));
  for (let i = 0; (await f.staff(route)).status !== 404; i++) { assert.ok(i < 100, 'toujours rendu'); await new Promise(resolve => setTimeout(resolve, 100)); }
});

test('hors du mode hébergé, ou en démonstration : ni relevé, ni route, ni script dans les pages', async t => {
  const f = await start(t, {}, sandboxCopy(), ['--demo']);
  for (const route of ['/api/staff/evening-record?id=0123456789abcdef', '/page-errors.js']) assert.equal((await f.staff(route)).status, 404, route);
  assert.equal((await f.staff('/api/page-error', { page: 'bar', kind: 'TypeError', file: 'staff.html', line: 1 })).status, 404);
  assert.ok(!(await f.call(`/staff?key=${f.key}`)).text.includes('page-errors'));
  const demo = await start(t, { KARAOKE_HOST_DIR: hostDir(t) }, sandboxCopy(), ['--demo']);
  assert.match((await demo.call(`/staff?key=${demo.key}`)).text, /<script src="\/page-errors\.js" data-page="bar">/);
  const { url } = (await demo.staff('/api/staff/state')).body.tables[0];
  for (const [route, file] of [[`${demo.base}/staff?key=${demo.key}`, 'staff.html'], [demo.phones + new URL(url).pathname, 'client.html']]) {
    const lines = text => text.split('\n').findIndex(line => line.includes('<script>'));
    assert.equal(lines(await (await fetch(route)).text()), lines(fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8')), `${file} : lignes décalées`);
  }
  const { evening } = (await demo.staff('/api/staff/report')).body;
  assert.equal((await demo.staff(`/api/staff/evening-record?id=${evening?.id || '0123456789abcdef'}`)).status, 404);
});

test('en navigateur : une erreur de la page arrive au rapport, une seule fois, sans son texte ni l’adresse', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Pépins en navigateur');
  const f = await start(t, { KARAOKE_HOST_DIR: hostDir(t) }, sandboxCopy(), ['--demo']);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${f.base}/staff?key=${f.key}`);
  await page.waitForFunction(() => document.getElementById('kfPill').textContent !== '…');
  assert.deepEqual((await f.staff('/api/staff/report')).body.bugs, [], 'une page saine ne dit rien');
  await page.evaluate(word => {
    for (let i = 0; i < 3; i++) dispatchEvent(new ErrorEvent('error', { filename: location.href, lineno: 500, message: word, error: new TypeError(word) }));
    dispatchEvent(new ErrorEvent('error', { filename: 'https://ailleurs.exemple/extension.js', lineno: 5, message: word, error: new TypeError(word) }));
    dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { promise: Promise.resolve(), reason: new TypeError('Failed to fetch') }));
  }, WORD);
  let report;
  for (let i = 0; !(report = await f.staff('/api/staff/report')).body.bugs.length; i++) { assert.ok(i < 100); await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.deepEqual(report.body.bugs.map(bug => [bug.where, bug.kind, bug.at, bug.count]), [['bar', 'TypeError', 'staff.html:500', 1]]);
  assert.ok(!report.text.includes(WORD));
});
