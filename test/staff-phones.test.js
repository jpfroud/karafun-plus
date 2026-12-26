'use strict';
// Clés des téléphones du bar (mode PC) : gardées après un redémarrage, oubliées ensemble.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createStaffPhones, PHONES_MAX } = require('../lib/staff-phones');

function setup(t, saved) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-telephones-')), file = path.join(dir, 'staff-phones.json'), log = [];
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  if (saved !== undefined) fs.writeFileSync(file, saved);
  return { file, log, open: (extra = {}) => createStaffPhones({ file, disk: fs, log: line => log.push(line), ...extra }) };
}

test('une clé par téléphone, jamais écrite en clair, qui survit au redémarrage', t => {
  const f = setup(t), phones = f.open(), key = phones.keep('clé du jour');
  assert.match(key, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(phones.keep(key), key, 'le même téléphone garde la sienne');
  assert.equal(fs.readFileSync(f.file, 'utf8').includes(key), false);
  const again = f.open();
  assert.deepEqual([again.count(), again.has(key), again.has(`${key}x`), again.has(''), again.has(undefined), again.has([key])], [1, true, false, false, false, false]);
  again.forget();
  assert.deepEqual([again.has(key), f.open().has(key), f.open().count()], [false, false, 0]);
  // Une page restée ouverte avec la clé du jour ne se redonne pas d'accès avant le redémarrage.
  assert.throws(() => again.keep('clé du jour'), error => error.status === 409 && /Redémarre/.test(error.message));
  assert.equal(f.open().count(), 0);
  assert.match(f.open().keep('clé du lendemain'), /^[A-Za-z0-9_-]{32}$/);
});

test('au-delà de la limite, le plus ancien est oublié', t => {
  const phones = setup(t).open(), keys = Array.from({ length: PHONES_MAX + 1 }, () => phones.keep());
  assert.deepEqual([phones.count(), phones.has(keys[0]), phones.has(keys[1]), phones.has(keys.at(-1))], [PHONES_MAX, false, true, true]);
});

test('fichier abîmé : aucun accès, et le journal le dit ; disque plein : aucune clé donnée', t => {
  for (const saved of ['{', '{"version":1}', '{"version":2,"phones":[]}']) {
    const f = setup(t, saved);
    assert.deepEqual([f.open().count(), f.log.length], [0, 1], saved);
  }
  assert.equal(setup(t, JSON.stringify({ version: 1, phones: [7, 'court', 'a'.repeat(64)] })).open().count(), 1);
  const full = () => { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); };
  const phones = setup(t).open({ disk: { ...fs, openSync: full, writeFileSync: full } });
  assert.throws(() => phones.keep(), /ENOSPC/);
  assert.equal(phones.count(), 0);
});

test('démonstration : rien sur le disque', t => {
  const f = setup(t), phones = f.open({ persistent: false });
  assert.equal(phones.has(phones.keep()), true);
  assert.equal(fs.existsSync(f.file), false);
});
