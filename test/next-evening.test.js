'use strict';
// « Prochain karaoké » : le calcul de la date (lib/next-evening.js), son texte
// (public/next-evening.js), puis de vrais serveurs, où chacun la lit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createNextEvening } = require('../lib/next-evening');
const { pagePolicy } = require('../lib/static-files');
const { NextEvening } = require('../public/next-evening');
const { serverEnv } = require('./server-mode-startup.test');
const { pcEnv } = require('./demo-server');
const { start } = require('./real-bar');

const PARIS = 'Europe/Paris';
const [THURSDAY, FRIDAY, SATURDAY] = [3, 4, 5];
const plain = text => text.replace(/\u00a0/g, ' ');

// Réglage en mémoire, à l'heure voulue. `now` : date avec son décalage.
function bar(now, { zone = PARIS, files = new Map(), log = [], enabled = () => true } = {}) {
  const clock = { at: Date.parse(now) };
  const disk = { full: false, readFileSync(file) { if (!files.has(file)) throw Object.assign(new Error('absent'), { code: 'ENOENT' }); return files.get(file); },
    mkdirSync() {}, writeFileSync(file, text) { if (disk.full) throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); files.set(file, text); },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); }, unlinkSync(file) { files.delete(file); } };
  const next = createNextEvening({ file: 'p.json', disk, zone: () => zone, enabled, log: line => log.push(line), now: () => clock.at });
  const set = change => next.save({ days: [], time: '21:00', date: null, dateTime: '21:00', ...change });
  return { next, set, disk, files, log, at: (when, options) => { clock.at = Date.parse(when); return next.at(options); } };
}

// ------------------------------------------------------------------ la date
test('toutes les semaines : le jour même jusqu’à l’heure, puis la semaine suivante ; minuit passé n’est plus la veille', () => {
  const it = bar('2027-01-04T10:00:00+01:00');
  assert.equal(it.next.at(), null, 'rien de réglé : rien');
  it.set({ days: [FRIDAY] });
  assert.equal(it.at('2027-01-04T10:00:00+01:00'), '2027-01-08T21:00:00+01:00');
  assert.equal(it.at('2027-01-08T20:59:59+01:00'), '2027-01-08T21:00:00+01:00');
  assert.equal(it.at('2027-01-08T21:00:00+01:00'), '2027-01-15T21:00:00+01:00', 'commencé : la suivante');
  it.set({ days: [THURSDAY] });
  assert.equal(it.at('2027-01-08T01:00:00+01:00'), '2027-01-14T21:00:00+01:00', 'vendredi à 1 h : le karaoké du jeudi est passé');
  it.set({ days: [SATURDAY, THURSDAY, THURSDAY], time: '20:30' });
  assert.deepEqual(it.next.view().days, [THURSDAY, SATURDAY], 'dans l’ordre, sans double');
  assert.equal(it.at('2027-01-08T01:00:00+01:00'), '2027-01-09T20:30:00+01:00');
  // Fin d'année, et un bar en avance sur le serveur.
  it.set({ days: [FRIDAY] });
  assert.equal(it.at('2027-12-30T12:00:00+01:00'), '2027-12-31T21:00:00+01:00');
  const tokyo = bar('2027-01-07T16:00:00Z', { zone: 'Asia/Tokyo' }); // vendredi, 1 h à Tokyo
  tokyo.set({ days: [THURSDAY, FRIDAY] });
  assert.equal(tokyo.next.at(), '2027-01-08T21:00:00+09:00');
});

test('changement d’heure : 21 h au bar, avant comme après', () => {
  const it = bar('2027-03-20T12:00:00+01:00');
  it.set({ days: [6] });
  assert.equal(it.at('2027-03-27T23:00:00+01:00'), '2027-03-28T21:00:00+02:00', 'le soir même du passage à l’été');
  assert.equal(it.at('2027-10-30T12:00:00+02:00'), '2027-10-31T21:00:00+01:00', 'et à l’hiver');
  const west = bar('2027-01-05T12:00:00Z', { zone: 'America/St_Johns' });
  west.set({ days: [FRIDAY] });
  assert.equal(west.next.at(), '2027-01-08T21:00:00-03:30');
});

test('une date précise passe devant les jours, puis s’efface seule', () => {
  const it = bar('2027-01-04T10:00:00+01:00');
  it.set({ days: [FRIDAY], date: '2027-01-16', dateTime: '19:30' });
  assert.equal(it.next.at(), '2027-01-16T19:30:00+01:00', 'même après un vendredi');
  assert.equal(it.at('2027-01-16T19:30:00+01:00'), '2027-01-22T21:00:00+01:00');
  assert.deepEqual([it.next.view().date, it.next.view().days], [null, [FRIDAY]], 'effacée aussi du réglage');
  // Sans jours, il ne reste rien, même si l'application a dormi tout ce temps.
  it.at('2027-02-01T10:00:00+01:00');
  it.set({ date: '2027-02-05' });
  const later = bar('2027-06-01T10:00:00+02:00', { files: it.files });
  assert.deepEqual([later.next.at(), later.next.view().next, later.next.view().date], [null, null, null]);
});

test('soirée en cours : la suivante, même avant l’heure annoncée ; bar en retard : personne n’est renvoyé à la semaine suivante', () => {
  const it = bar('2027-01-04T10:00:00+01:00'), singing = { singing: true }, late = { late: true };
  it.set({ days: [THURSDAY, FRIDAY] });
  assert.equal(it.at('2027-01-08T20:15:00+01:00', singing), '2027-01-14T21:00:00+01:00');
  assert.equal(it.at('2027-01-08T01:00:00+01:00', singing), '2027-01-08T21:00:00+01:00', 'après minuit, ce soir est bien la suivante');
  it.set({ days: [FRIDAY], date: '2027-01-08', dateTime: '20:30' });
  assert.equal(it.at('2027-01-08T20:00:00+01:00', singing), '2027-01-15T21:00:00+01:00', 'date de ce soir comprise');
  it.set({ days: [FRIDAY] });
  assert.equal(it.at('2027-01-08T20:59:00+01:00', late), '2027-01-08T21:00:00+01:00');
  for (const time of ['21:00', '21:59']) assert.equal(it.at(`2027-01-08T${time}:00+01:00`, late), null, time);
  assert.equal(it.at('2027-01-08T22:00:00+01:00', late), '2027-01-15T21:00:00+01:00');
});

test('gardé d’un démarrage à l’autre ; refus et disque plein ne changent rien ; fichier abîmé : rien d’annoncé', () => {
  const it = bar('2027-01-04T10:00:00+01:00');
  it.set({ days: [FRIDAY], time: '20:00' });
  const before = it.next.view();
  for (const [change, reason] of [[{ days: [7] }, /Jours/], [{ days: 'lundi' }, /Jours/], [{ time: '24:00' }, /heure/], [{ dateTime: '' }, /heure/],
    [{ date: '2027-02-30' }, /Date invalide/], [{ date: '08/01/2027' }, /Date invalide/], [{ date: undefined }, /Date invalide/],
    [{ date: '2027-01-03' }, /déjà passée/], [{ date: '2028-02-01' }, /année/]]) assert.throws(() => it.set(change), reason, JSON.stringify(change));
  it.disk.full = true;
  assert.throws(() => it.set({ days: [SATURDAY] }), /écriture impossible \(ENOSPC\)/);
  assert.deepEqual(it.next.view(), before);
  assert.deepEqual(bar('2027-01-04T10:00:00+01:00', { files: it.files }).next.view(), before, 'relu');
  for (const text of ['{', '{"version":2}', '{"version":1,"days":[9],"time":"21:00","date":null,"dateTime":"21:00"}']) {
    const log = [], broken = bar('2027-01-04T10:00:00+01:00', { files: new Map([['p.json', text]]), log });
    assert.deepEqual([broken.next.at(), log.length], [null, 1], text);
    broken.set({ days: [FRIDAY] });
    assert.ok(broken.next.at(), 'réparé au réglage suivant');
  }
  const off = bar('2027-01-04T10:00:00+01:00', { files: it.files, enabled: () => false });
  assert.deepEqual([off.next.at(), off.next.view()], [null, null], 'démonstration, soirée unique');
  assert.throws(() => off.set({ days: [FRIDAY] }), error => error.status === 409);
});

// ------------------------------------------------------------------ le texte
test('écrit en toutes lettres, en français et en anglais, avec l’heure du bar ; jamais une date passée', () => {
  const eve = Date.parse('2027-01-07T12:00:00Z'), say = (iso, now = eve, lang = 'fr') => plain(NextEvening.line(iso, lang, now));
  assert.equal(say('2027-01-08T21:00:00+01:00'), 'Prochain karaoké : vendredi 8 janvier, 21 h');
  assert.equal(say('2027-01-08T21:00:00+01:00', eve, 'en'), 'Next karaoke: Friday 8 January, 9 pm');
  assert.equal(say('2027-02-01T20:30:00+01:00'), 'Prochain karaoké : lundi 1er février, 20 h 30');
  assert.equal(say('2027-02-01T00:05:00+01:00', eve, 'en'), 'Next karaoke: Monday 1 February, 12:05 am');
  const day = time => Date.parse(`2027-01-08T${time}:00+01:00`);
  assert.equal(say('2027-01-08T21:00:00+01:00', day('09:00')), 'Prochain karaoké : ce soir, 21 h');
  assert.equal(say('2027-01-08T21:00:00+01:00', day('09:00'), 'en'), 'Next karaoke: tonight, 9 pm');
  assert.equal(say('2027-01-08T15:00:00+01:00', day('09:00')), 'Prochain karaoké : aujourd’hui, 15 h');
  assert.equal(say('2027-01-08T21:00:00+01:00', day('01:00')), 'Prochain karaoké : vendredi 8 janvier, 21 h', 'dans la nuit de jeudi, « ce soir » tromperait');
  // Téléphone d'un voyageur : l'heure du bar, pas la sienne.
  assert.equal(say('2027-01-08T21:00:00+09:00', Date.parse('2027-01-07T20:00:00Z')), 'Prochain karaoké : ce soir, 21 h');
  assert.equal(say('2027-01-08T21:00:00-03:30', Date.parse('2027-01-08T23:00:00Z')), 'Prochain karaoké : ce soir, 21 h');
  for (const gone of ['2027-01-07T12:00:00+00:00', '2026-12-31T21:00:00+01:00', '', null, undefined, 'demain', '<b>', '2027-13-41T21:00:00+01:00']) assert.equal(say(gone), '', String(gone));
});

test('jours de l’affiche : une phrase juste, du seul jour à la semaine entière', () => {
  for (const [days, text] of [[[4], 'Tous les vendredis'], [[3, 4], 'Tous les jeudis et vendredis'], [[0, 3, 5], 'Tous les lundis, jeudis et samedis'],
    [[1, 2, 3, 4, 5], 'Du mardi au samedi'], [[0, 1, 2, 3, 4, 5, 6], 'Tous les jours'], [[], '']]) assert.equal(NextEvening.weekly(days), text);
});

// ------------------------------------------------------------ vrais serveurs
const ahead = when => Date.parse(when) - Date.now(); // un mercredi, puis un vendredi de janvier 2032
const inParis = env => ({ ...env, TZ: PARIS });
const EVERY_FRIDAY = { days: [FRIDAY], time: '21:00', date: null, dateTime: '21:00' };

for (const [mode, env] of [['mode serveur', serverEnv], ['mode PC', pcEnv]]) {
  test(`${mode} : réglé une fois, lu par qui chante et sur un lien mort, gardé après « Supprimer toutes les tables » et un redémarrage`, async t => {
    const settings = inParis(env());
    let bar = await start(t, { env: settings, ahead: ahead('2032-01-09T20:00:00+01:00') });
    const [row] = (await bar.staff('/api/staff/lasting-qr', { count: 1, places: 4 })).body.tables;
    const lea = await bar.sing(row, 'Léa');
    const read = (access = lea.access) => bar.phone(`/api/state?${new URLSearchParams({ table: lea.table, access })}`);
    // Rien de réglé : rien de plus nulle part, et aucun fichier.
    assert.deepEqual((await bar.state()).nextEvening, { days: [], time: '21:00', date: null, dateTime: '21:00', next: null });
    assert.deepEqual([(await read()).body.nextEvening, 'next' in (await read('x'.repeat(22))).body], [undefined, false]);
    assert.equal(fs.existsSync(path.join(bar.dir, 'data', 'prochain-karaoke.json')), false);

    assert.equal((await bar.phone('/api/staff/next-evening', EVERY_FRIDAY)).status, 403, 'un client ne règle rien');
    const saved = await bar.staff('/api/staff/next-evening', EVERY_FRIDAY);
    assert.deepEqual([saved.status, saved.body.nextEvening.next], [200, '2032-01-09T21:00:00+01:00']);
    assert.equal((await bar.staff('/api/staff/next-evening', { ...EVERY_FRIDAY, days: [9] })).status, 400);
    assert.equal((await read()).body.nextEvening, '2032-01-16T21:00:00+01:00', 'qui chante ce soir lit la suivante');
    // Lien faux, puis lien d'une soirée finie : la même réponse.
    const wrong = await read('x'.repeat(22));
    assert.deepEqual([wrong.status, wrong.body.code, wrong.body.next], [403, 'TABLE_ACCESS', '2032-01-09T21:00:00+01:00']);
    assert.equal((await bar.staff('/api/staff/tables-clear', { confirmation: 'SUPPRIMER TOUTES LES TABLES' })).status, 200);
    assert.deepEqual([(await read()).status, (await read()).body], [wrong.status, wrong.body]);
    if (mode === 'mode serveur') assert.equal((await bar.staff('/api/staff/report')).body.nextEvening, '2032-01-09T21:00:00+01:00');
    // L'affiche se prépare avec la clé du bar.
    assert.equal((await bar.phone('/affiche')).status, 403);
    const poster = await fetch(`${bar.base}/affiche?key=${bar.key}`);
    assert.deepEqual([poster.status, poster.headers.get('content-security-policy')], [200, pagePolicy(await poster.text())], 'politique ordinaire des pages');
    assert.equal((await bar.phone('/next-evening.js')).status, 200, 'le texte est servi aux téléphones');
    // Endormie jusqu'à la semaine suivante : la date passée ne revient pas.
    await bar.stop();
    bar = await start(t, { dir: bar.dir, env: settings, ahead: ahead('2032-01-14T12:00:00+01:00') });
    assert.equal((await bar.state()).nextEvening.next, '2032-01-16T21:00:00+01:00');
  });
}

test('chez un hébergeur : soirée fermée, le QR imprimé et l’écran de salle donnent la date ; l’assistance ne règle rien ; soirée unique et démonstration : absent', async t => {
  const host = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-hebergeur-'));
  t.after(() => fs.rmSync(host, { recursive: true, force: true, maxRetries: 3 }));
  const write = data => { fs.writeFileSync(path.join(host, 'n.json'), JSON.stringify(data)); fs.renameSync(path.join(host, 'n.json'), path.join(host, 'hebergeur.json')); };
  const until = async done => { for (let i = 0; !await done(); i++) { assert.ok(i < 100); await new Promise(resolve => setTimeout(resolve, 100)); } };
  const env = inParis(serverEnv({ KARAOKE_HOST_DIR: host, KARAOKE_TRUSTED_PROXIES: '127.0.0.0/8' }));
  write({ clientAccess: { open: false } });
  const bar = await start(t, { env, ahead: ahead('2032-01-07T12:00:00+01:00') });
  const [row] = (await bar.staff('/api/staff/lasting-qr', { count: 1, places: 4 })).body.tables;
  assert.equal((await bar.scan(row)).body.bar, undefined, 'ni nom, ni date : rien de plus qu’avant');
  await bar.staff('/api/staff/next-evening', EVERY_FRIDAY);
  const closed = await bar.scan(row);
  assert.deepEqual([closed.status, closed.body.code, closed.body.bar], [409, 'NOT_OPEN', { name: null, logo: null, next: '2032-01-09T21:00:00+01:00' }]);
  const asked = await bar.phone('/api/ecran/code', {});
  assert.equal((await bar.staff('/api/staff/room-screen', { action: 'link', code: asked.body.code })).status, 200);
  const screen = async () => (await bar.phone('/api/ecran', undefined, { cookie: asked.cookie })).body;
  assert.deepEqual([(await screen()).mode, (await screen()).nextEvening], ['closed', '2032-01-09T21:00:00+01:00']);
  write({ clientAccess: { open: true } });
  await until(async () => (await screen()).mode === 'empty');
  assert.equal('nextEvening' in await screen(), false, 'soirée ouverte : l’écran parle de ce soir');
  const assist = await new Promise((resolve, reject) => {
    require('node:http').request({ host: '127.0.0.1', port: new URL(bar.base).port, path: '/api/staff/next-evening', method: 'POST',
      headers: { host: 'bar.exemple.fr', 'x-karaoke-assist': 'act', 'content-type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject).end(JSON.stringify(EVERY_FRIDAY));
  });
  assert.equal(assist, 403);
  write({ clientAccess: { open: false }, oneNight: true });
  await until(async () => !(await bar.state()).nextEvening);
  assert.deepEqual([(await bar.staff('/api/staff/next-evening', EVERY_FRIDAY)).status, 'nextEvening' in (await bar.staff('/api/staff/report')).body], [409, false]);
  const demo = await start(t, { env: inParis(pcEnv()), args: ['--demo'] });
  assert.equal('nextEvening' in await demo.state(), false);
  assert.equal((await demo.staff('/api/staff/next-evening', EVERY_FRIDAY)).status, 409);
});
