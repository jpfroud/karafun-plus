'use strict';
// Écriture durable (lib/durable-write.js) et ses appelants : ordre des appels,
// verrou d'un antivirus sous Windows, échec sans fichier temporaire.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { renameRetry, writeDurable, writeSmallFile } = require('../lib/durable-write');
const { NightStateStore } = require('../night-state');

const refused = code => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
// Disque qui note chaque appel ; `locks` : codes des premiers renommages refusés.
function recorder(locks = []) {
  const calls = [];
  return { calls, disk: {
    openSync: (file, flags) => { calls.push(['open', path.basename(file).replace(/\.\d+\.[0-9a-f]{8}\.tmp$/, '.tmp'), flags]); return 7; },
    writeFileSync: (target, data, options) => { calls.push(['write', typeof target === 'number' ? 'fd' : path.basename(target), String(data), ...(options ? [options] : [])]); },
    fsyncSync: () => { calls.push(['fsync']); }, closeSync: () => { calls.push(['close']); },
    mkdirSync: () => {}, unlinkSync: () => { calls.push(['unlink']); },
    renameSync: () => { if (locks.length) { calls.push(['refus']); throw refused(locks.shift()); } calls.push(['rename']); },
  } };
}

test('écrit, synchronisé, renommé, puis le dossier synchronisé (hors Windows)', () => {
  const linux = recorder();
  writeDurable('/data/soiree-a.json', 'x', { disk: linux.disk, platform: 'linux' });
  assert.deepEqual(linux.calls, [['open', 'soiree-a.json.tmp', 'wx'], ['write', 'fd', 'x'], ['fsync'], ['close'], ['rename'],
    ['open', 'data', 'r'], ['fsync'], ['close']]);
  const windows = recorder();
  writeDurable('/data/soiree-a.json', 'x', { disk: windows.disk, platform: 'win32' });
  assert.equal(windows.calls.at(-1)[0], 'rename', 'Windows ne synchronise pas un dossier');
  const small = recorder();
  writeSmallFile('/data/tables.json', '{}', { disk: small.disk, platform: 'linux' });
  assert.deepEqual(small.calls, [['write', 'tables.json.tmp', '{}', { flush: true }], ['rename']], 'jamais un fichier vide après une coupure');
});

// Le fichier est alors déjà à sa place : lever aurait suspendu l'envoi
// automatique à chaque action du bar (saveNight, server.js).
test('dossier que son système de fichiers ne sait pas synchroniser (partage de VirtualBox) : la sauvegarde réussit ; une vraie erreur remonte', () => {
  const attempt = (code, at) => {
    const { disk, calls } = recorder();
    let syncs = 0, error = null;
    disk.fsyncSync = () => { if (++syncs === at) throw Object.assign(new Error(`${code}: fsync`), { code }); };
    try { writeDurable('/data/soiree-a.json', 'x', { disk, platform: 'linux' }); } catch (e) { error = e.code; }
    const count = what => calls.filter(([name]) => name === what).length;
    return { error, renamed: count('rename'), leftOpen: count('open') - count('close') };
  };
  for (const code of ['EINVAL', 'ENOTSUP', 'ENOSYS']) {
    assert.deepEqual(attempt(code, 2), { error: null, renamed: 1, leftOpen: 0 }, `dossier, ${code}`);
    assert.deepEqual(attempt(code, 1), { error: code, renamed: 0, leftOpen: 0 }, `fichier, ${code} : jamais annoncé écrit`);
  }
  assert.deepEqual(attempt('EIO', 2), { error: 'EIO', renamed: 1, leftOpen: 0 });
});

test('Windows : un renommage refusé par un antivirus est refait après 10, 50 puis 200 ms, et pas davantage', () => {
  const attempt = (locks, platform = 'win32') => {
    const waits = [], { disk, calls } = recorder([...locks]);
    let error = null;
    try { renameRetry('a', 'b', { disk, platform, sleep: ms => waits.push(ms) }); } catch (e) { error = e.code; }
    return { waits, error, done: calls.at(-1)[0] === 'rename' };
  };
  assert.deepEqual(attempt(['EPERM', 'EBUSY']), { waits: [10, 50], error: null, done: true });
  assert.deepEqual(attempt(['EACCES', 'EPERM', 'EPERM', 'EBUSY']), { waits: [10, 50, 200], error: 'EBUSY', done: false });
  assert.deepEqual(attempt(['ENOSPC']), { waits: [], error: 'ENOSPC', done: false }, 'un disque plein ne se réessaie pas');
  assert.deepEqual(attempt(['EPERM'], 'linux'), { waits: [], error: 'EPERM', done: false });
});

// Avant : au premier verrou, NightStateStore.save levait, et saveNight coupait
// l'envoi automatique en pleine soirée.
test('sauvegarde de soirée : un verrou de quelques millisecondes ne se voit pas', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karafun-durable-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const store = new NightStateStore(path.join(dir, 'soiree'), { platform: 'win32', sleep: () => {} });
  const rename = fs.renameSync;
  let locks = 2;
  fs.renameSync = (from, to) => { if (locks-- > 0) throw refused('EPERM'); return rename.call(fs, from, to); };
  try { assert.equal(store.save({ scheduler: { version: 1 } }), true); } finally { fs.renameSync = rename; }
  assert.deepEqual(fs.readdirSync(dir), ['soiree-b.json'], 'aucun fichier temporaire laissé');
  // Verrou qui dure : l'erreur remonte, rien ne reste, et l'essai suivant réussit.
  fs.renameSync = () => { throw refused('EPERM'); };
  try { assert.throws(() => store.save({ scheduler: { version: 2 } }), { code: 'EPERM' }); } finally { fs.renameSync = rename; }
  assert.deepEqual(fs.readdirSync(dir), ['soiree-b.json']);
  assert.equal(store.save({ scheduler: { version: 2 } }), true);
});
