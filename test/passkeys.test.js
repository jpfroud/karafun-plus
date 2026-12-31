'use strict';
// La clé d'un téléphone (lib/passkeys.js) : demandée, vérifiée, refusée ; puis rangée avec
// les listes (lib/sung-songs.js), sur un vrai dossier.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPasskeys, CHALLENGE_MS } = require('../lib/passkeys');
const { createSungSongs } = require('../lib/sung-songs');
const { phoneKeys } = require('./phone-key');

const ORIGIN = 'https://chant.exemple.fr', DAY = 24 * 3600 * 1000, T0 = Date.UTC(2026, 11, 1, 20);
const code = wanted => error => error.code === wanted;
function site({ base = ORIGIN, at = T0 } = {}) {
  const clock = { at }, where = { base };
  return { clock, where, keys: createPasskeys({ base: () => where.base, now: () => clock.at }) };
}

for (const rsa of [false, true]) test(`créée puis relue : ${rsa ? 'RS256' : 'ES256'}`, () => {
  const { keys } = site(), phone = phoneKeys({ origin: ORIGIN, rsa });
  const options = keys.ask('moi', { name: 'JP', bar: 'Le Bar', exclude: ['abc'] });
  assert.deepEqual([options.rp, options.user.name, options.user.displayName, options.attestation, options.authenticatorSelection.userVerification], [{ id: 'chant.exemple.fr', name: 'Le Bar' }, 'JP · Le Bar', 'JP', 'none', 'preferred']);
  assert.ok(!Buffer.from(options.user.id, 'base64url').toString().includes('JP'));
  const key = keys.accept('moi', phone.create(options));
  assert.equal(key.rp, 'chant.exemple.fr');
  // Sans le drapeau « visage vérifié » : accepté, l'iPhone hors de Safari ne le pose pas.
  assert.equal(keys.check(phone.get(keys.look()), id => id === key.id ? key : null), key);
  assert.equal(keys.check(phone.get(keys.look(), { user: undefined }), () => key), key);
});

test('refusés : autre site, autre type, défi déjà servi, périmé ou d’un autre, signature fausse, geste absent', () => {
  const { keys, clock } = site(), phone = phoneKeys({ origin: ORIGIN }), refused = code('KEY_REFUSED');
  const ask = () => keys.ask('moi', { name: 'JP', bar: '' });
  for (const more of [{ origin: 'https://chant.exemple.fr.pirate.fr' }, { type: 'webauthn.get' }, { crossOrigin: true }, { rp: 'exemple.fr' }, { flags: 0x40 }, { flags: 1 }]) {
    assert.throws(() => keys.accept('moi', phone.create(ask(), more)), refused, JSON.stringify(more));
  }
  assert.throws(() => keys.accept('autre', phone.create(ask())), refused);
  const once = phone.create(ask()), key = keys.accept('moi', once), find = () => key;
  assert.throws(() => keys.accept('moi', once), refused);
  for (const more of [{ origin: 'http://chant.exemple.fr' }, { type: 'webauthn.create' }, { rp: 'exemple.fr' }, { flags: 4 }, { spoil: true }, { user: 'autre' }]) {
    assert.throws(() => keys.check(phone.get(keys.look(), more), find), refused, JSON.stringify(more));
  }
  const again = phone.get(keys.look());
  keys.check(again, find);
  assert.throws(() => keys.check(again, find), refused);
  const late = phone.get(keys.look());
  clock.at += CHALLENGE_MS;
  assert.throws(() => keys.check(late, find), refused);
  assert.throws(() => keys.accept('moi', { ...once, response: { ...phone.create(ask()).response, attestationObject: '9g' } }), refused);
  // Des milliers de demandes de lecture n'effacent pas une création en cours.
  const slow = ask();
  for (let i = 0; i < 2100; i++) keys.look();
  assert.ok(keys.accept('moi', phone.create(slow)));
  // Un défi de création ne sert pas à entrer.
  assert.throws(() => keys.check(phone.get({ ...keys.look(), challenge: ask().challenge }), find), refused);
  assert.throws(() => keys.check(phone.get(keys.look()), () => null), code('KEY_UNKNOWN'));
  assert.throws(() => keys.check(phone.get(keys.look()), () => ({ ...key, rp: 'autre.fr' })), code('KEY_UNKNOWN'));
  const odd = (type, more) => ({ id: 'YQ', response: { clientDataJSON: Buffer.from(JSON.stringify({ type, origin: ORIGIN, ...more })).toString('base64url'), attestationObject: '9g' } });
  for (const wrong of [odd('webauthn.get', { challenge: { toString: 1, valueOf: 1 } }), undefined, null, {}, { id: 'a', response: {} }, { id: '%', response: { clientDataJSON: 'a'.repeat(40000) } }]) {
    assert.throws(() => keys.check(wrong, find), refused);
    assert.throws(() => keys.accept('moi', wrong), refused);
  }
});

test('réponse abîmée n’importe où : refusée, jamais une panne', () => {
  const { keys } = site(), phone = phoneKeys({ origin: ORIGIN });
  for (let i = 0; i < 400; i++) {
    const made = phone.create(keys.ask('moi', { name: 'JP' })), raw = Buffer.from(made.response.attestationObject, 'base64url');
    const cut = i % 2 ? raw.subarray(0, i % raw.length) : (raw[i * 7 % raw.length] ^= 1 << i % 8, raw);
    try { keys.accept('moi', { ...made, response: { ...made.response, attestationObject: cut.toString('base64url') } }); }
    catch (error) { assert.equal(error.code, 'KEY_REFUSED', error.stack); }
  }
});

test('adresse sans HTTPS : rien n’est proposé ; localhost, si ; trop d’essais refusés : stop, pour cette adresse', () => {
  const { keys, where, clock } = site({ base: 'http://192.168.1.20:3000' });
  assert.equal(keys.site(), null);
  assert.throws(() => keys.look(), code('KEY_REFUSED'));
  where.base = 'http://localhost:3000';
  assert.deepEqual(keys.site(), { id: 'localhost', origin: 'http://localhost:3000' });
  for (let i = 0; i < 200; i++) assert.throws(() => keys.attempt('a', () => keys.accept('moi', null)), code('KEY_REFUSED'));
  assert.throws(() => keys.attempt('a', () => 1), /Trop d’essais/);
  assert.equal(keys.attempt('b', () => 1), 1);
  clock.at += 11 * 60000;
  assert.equal(keys.attempt('a', () => 1), 1);
});

// ---------------------------------------------------------------- rangement
const hash = name => crypto.createHash('sha256').update(name).digest('hex');
const A = hash('a'), B = hash('b'), C = hash('c');
const song = (songId, at = T0) => ({ songId, title: `Titre ${songId}`, artist: 'Artiste', at });
const key = (id, rp = 'x.fr') => ({ id, jwk: { kty: 'EC' }, user: 'u', rp });
function kept(t) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cles-')), 'deja-chantees'), clock = { at: T0 };
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true, maxRetries: 3 }));
  const open = (disk = fs) => createSungSongs({ dir, disk, now: () => clock.at });
  const file = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'cles.json'), 'utf8')).keys.map(item => item.id); } catch (_) { return []; } };
  return { dir, clock, open, file, sung: open() };
}

test('« Oui » sans avoir chanté : connu du bar, et le ménage le garde ; « Retirer » ne laisse que son prénom', async t => {
  const { sung, open, clock, file, dir } = kept(t);
  assert.equal(sung.addKey(A, key('k1'), 'JP'), true);
  assert.deepEqual([sung.nameOf(A), sung.keyAt(A), sung.count(A), sung.evenings(A), sung.anyKey('x.fr'), sung.anyKey('y.fr')], ['JP', 'here', 0, 1, true, false]);
  assert.deepEqual((await sung.everyone()).people.map(row => [row.name, row.evenings]), [['JP', 1]]);
  clock.at += 30 * DAY;
  await sung.sweep();
  assert.deepEqual(file(), ['k1']);
  // Un autre navigateur, après un redémarrage.
  const after = open();
  assert.equal(after.keyById('k1').list, sung.listsOf(A)[0]);
  assert.equal(after.useKey('k1', B), true);
  assert.deepEqual([after.nameOf(B), after.keyAt(B)], ['JP', 'here']);
  assert.deepEqual(after.removeKeys(B), ['k1']);
  assert.deepEqual([after.keyAt(A), after.nameOf(A), after.count(A), fs.readdirSync(dir).filter(name => /^liste/.test(name)).length], ['', 'JP', 0, 1]);
  assert.deepEqual((await after.everyone()).people, []);
});

test('deux listes : la clé les réunit ; « Retirer » garde les chansons ; cinq clés au plus', t => {
  const { sung, file } = kept(t);
  sung.add(A, song(1), 'JP');
  sung.addKey(A, key('k1'), 'JP');
  sung.add(B, song(2), 'Jean-Pierre');
  sung.addKey(B, key('k2'), 'Jean-Pierre');
  assert.equal(sung.useKey('k1', B), true);
  assert.equal(sung.count(A), 2);
  assert.deepEqual([sung.sameList('k1', B), sung.sameList('k2', A), sung.keyAt(B)], [true, true, 'here']);
  for (const id of ['k3', 'k4', 'k5', 'k6']) sung.addKey(A, key(id), 'JP');
  assert.equal(file().length, 5);
  assert.equal(sung.removeKeys(A).length, 5);
  assert.deepEqual([sung.count(A), sung.count(B), sung.keyAt(A), file()], [2, 2, '', []]);
});

test('effacer la liste, ne plus rien garder, effacer la personne, douze mois : les clés partent', async t => {
  for (const act of [sung => sung.forget(A), sung => sung.forget(A, { all: true }), sung => sung.refuse(A), sung => sung.discard({ id: sung.listsOf(A)[0] })]) {
    const { sung, file } = kept(t);
    sung.add(A, song(1), 'JP');
    sung.addKey(A, key('k1'), 'JP');
    act(sung);
    assert.deepEqual([file(), sung.keyById('k1'), sung.useKey('k1', C)], [[], null, false], String(act));
  }
  const { sung, clock, file } = kept(t);
  sung.addKey(A, key('k1'), 'JP');
  clock.at += 366 * DAY;
  await sung.sweep();
  assert.deepEqual([file(), sung.keyById('k1')], [[], null]);
});

test('la dernière chanson retirée : la clé reste ; « Séparer » : elle reste avec sa liste', t => {
  const { sung } = kept(t);
  sung.add(A, song(1), 'JP');
  sung.addKey(A, key('k1'), 'JP');
  sung.remove(A, 1);
  assert.deepEqual([sung.count(A), sung.keyAt(A), sung.nameOf(A)], [0, 'here', 'JP']);
  sung.add(B, song(2), 'Léa');
  const [mine, hers] = [sung.listsOf(A)[0], sung.listsOf(B)[0]];
  sung.join({ id: mine }, { id: hers });
  assert.deepEqual([sung.keyAt(B), sung.count(A)], ['elsewhere', 1]);
  sung.split({ hash: B });
  assert.deepEqual([sung.keyById('k1').list, sung.keyAt(B), sung.keyAt(A), sung.listsOf(B)], [mine, '', 'here', [hers]]);
});

test('« Ne plus rien garder » sur un téléphone de deux : sa clé part, la liste reste à l’autre', t => {
  const { sung, file } = kept(t);
  sung.add(A, song(1), 'JP');
  sung.addKey(A, key('k1'), 'JP');
  sung.useKey('k1', B);
  sung.refuse(A);
  assert.deepEqual([file(), sung.count(B), sung.addKey(A, key('k2'), 'JP')], [[], 1, false]);
});

test('« Ne plus rien garder » depuis le navigateur reconnu, pas celui de la création : la clé part aussi', t => {
  const { sung, file } = kept(t);
  sung.add(A, song(1), 'JP');
  sung.addKey(A, key('k1'), 'JP');
  sung.useKey('k1', B);
  sung.refuse(B);
  assert.deepEqual([file(), sung.count(A)], [[], 1]);
});

test('identifiant déjà gardé : refusé, la première clé reste ; disque plein pendant une réunion : la clé suit au geste suivant', t => {
  const { sung, open, file } = kept(t);
  sung.addKey(A, key('k1'), 'JP');
  assert.equal(sung.addKey(B, key('k1'), 'Léa'), false);
  assert.equal(sung.keyById('k1').by, A);
  sung.add(B, song(2), 'Léa');
  sung.addKey(B, key('k2'), 'Léa');
  let full = true;
  const stop = (name, act) => { if (full && String(name).includes('cles')) throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); return act(); };
  const late = open({ ...fs, writeFileSync: (name, ...rest) => stop(name, () => fs.writeFileSync(name, ...rest)), openSync: (name, ...rest) => stop(name, () => fs.openSync(name, ...rest)) });
  assert.throws(() => late.useKey('k1', B), code('ENOSPC'));
  full = false;
  late.useKey('k1', B);
  assert.deepEqual([late.keyAt(B), late.removeKeys(B).sort(), file()], ['here', ['k1', 'k2'], []]);
});

test('disque qui refuse : erreur, et la clé d’avant reste ; fichier abîmé : aucune clé, la liste intacte', t => {
  const { sung, dir, open, file } = kept(t);
  sung.add(A, song(1), 'JP');
  sung.addKey(A, key('k1'), 'JP');
  const full = open({ ...fs, writeFileSync: (name, ...rest) => { if (String(name).includes('cles')) throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); return fs.writeFileSync(name, ...rest); },
    openSync: (name, ...rest) => { if (String(name).includes('cles')) throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); return fs.openSync(name, ...rest); } });
  assert.throws(() => full.addKey(A, key('k2'), 'JP'), code('ENOSPC'));
  assert.deepEqual([full.keyById('k2'), !!full.keyById('k1'), file()], [null, true, ['k1']]);
  fs.writeFileSync(path.join(dir, 'cles.json'), '{');
  const broken = open();
  assert.deepEqual([broken.keyById('k1'), broken.keyAt(A), broken.count(A)], [null, '', 1]);
  broken.addKey(A, key('k3'), 'JP');
  assert.equal(fs.readFileSync(path.join(dir, 'cles.json.abime'), 'utf8'), '{', 'le fichier abîmé reste à part');
});
