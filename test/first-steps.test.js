'use strict';
// Guide « Premiers pas » : qui le voit s'ouvrir, où il reprend, et sa table d'essai.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createFirstSteps, STEPS } = require('../lib/first-steps');

function setup(t, { fresh = true, saved, persistent = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-premiers-pas-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const file = path.join(dir, 'premiers-pas.json'), log = [], tables = new Map(), removed = [];
  if (saved !== undefined) fs.writeFileSync(file, saved);
  let count = 0, stuck = false;
  const trial = { create() { const id = `Essai ${++count}`; tables.set(id, { url: `http://exemple.test/${id}`, arrived: false, chosen: false, started: false, loaded: false }); return id; },
    facts: id => tables.get(id) || null,
    async remove(id) { if (stuck) throw new Error('KaraFun absent'); removed.push(id); tables.delete(id); } };
  const world = { fresh, asked: 0 };
  const open = (extra = {}) => createFirstSteps({ file, disk: fs, persistent, trial, log: line => log.push(line),
    fresh: () => { world.asked++; return world.fresh; }, ...extra });
  return { file, log, tables, removed, world, open, block: () => { stuck = true; }, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}
const at = (guide, step) => guide.act({ action: 'step', step });

test('installation neuve : s’ouvre seul, et le reste après un code faux et un redémarrage', async t => {
  const f = setup(t);
  const guide = f.open();
  assert.deepEqual(guide.view(), { done: false, step: 'where', place: null, app: null, system: null, checks: {}, phone: false, auto: true, trial: null });
  assert.deepEqual(guide.progress(), { done: false, step: 'where' });
  f.world.fresh = false;
  assert.equal(f.open().view().auto, true, 'écrit dès la première lecture');
  assert.equal(guide.view({ busy: true }).auto, false, 'jamais par-dessus une vraie soirée');
});

test('bar qui a déjà servi : rien ne s’ouvre, rien n’est écrit, le guide reste à portée', async t => {
  const f = setup(t, { fresh: false });
  const guide = f.open();
  assert.deepEqual([guide.view().auto, guide.progress()], [false, { done: true, step: 'where' }]);
  assert.equal(fs.existsSync(f.file), false);
  await guide.act({ action: 'open' });
  await guide.act({ action: 'where', place: 'here', app: 'stage' });
  assert.deepEqual([guide.view().step, guide.view().auto, f.open().view().app], ['remote', false, 'stage']);
});

test('fichier abîmé : le guide se tait et le journal le dit ; un champ abîmé reprend sa valeur', t => {
  for (const saved of ['{', 'null', '{"version":9}']) {
    const f = setup(t, { saved });
    assert.deepEqual([f.open().view().auto, f.world.asked, f.log.length], [false, 0, 1], saved);
  }
  const f = setup(t, { saved: JSON.stringify({ version: 1, auto: true, done: 'oui', step: 'lune', place: 3, app: 'autre', system: 'linux', checks: { pause: true, qr: 'x', intrus: true }, trial: { table: 4 } }) });
  assert.deepEqual(f.open().view(), { done: false, step: 'where', place: null, app: null, system: null, checks: { pause: true }, phone: false, auto: true, trial: null });
});

test('démonstration : ni ouverture seule, ni fichier', async t => {
  const f = setup(t, { persistent: false });
  const guide = f.open();
  assert.equal(guide.view().auto, false);
  await at(guide, 'settings');
  assert.deepEqual([guide.view().step, fs.existsSync(f.file)], ['settings', false]);
});

test('reprise sur un autre appareil : étape, réponses et réglages confirmés', async t => {
  const f = setup(t), guide = f.open();
  await guide.act({ action: 'where', place: 'other', app: 'karafun', system: 'mac' });
  await guide.act({ action: 'app', app: 'stage' });
  await at(guide, 'settings');
  await guide.act({ action: 'check', key: 'pause' });
  const again = f.open();
  await again.act({ action: 'open' });
  assert.deepEqual(again.view(), { done: false, step: 'settings', place: 'other', app: 'stage', system: 'mac', checks: { pause: true }, phone: false, auto: true, trial: null });
});

test('téléphone du bar : coché une fois, gardé ; un guide d’une version d’avant reste où il en était', async t => {
  const f = setup(t), guide = f.open();
  await at(guide, 'phone');
  await guide.act({ action: 'phone' });
  assert.deepEqual([f.open().view().step, f.open().view().phone], ['phone', true]);
  for (const [step, done] of [['welcome', false], ['ready', true]]) {
    const old = setup(t, { saved: JSON.stringify({ version: 1, auto: true, done, step, place: 'here', app: 'karafun', checks: { pause: true }, trial: null }) });
    assert.deepEqual([old.open().progress(), old.open().view().phone], [{ done, step }, false]);
  }
});

test('demandes refusées : rien ne change', async t => {
  const f = setup(t), guide = f.open(), before = guide.view();
  for (const body of [{}, undefined, { action: 'toString' }, { action: 'step', step: 'fin' }, { action: 'where', place: 'here' }, { action: 'where', app: 'stage' },
    { action: 'app', app: 'x' }, { action: 'system', system: 'linux' }, { action: 'check', key: 'admin' }]) await assert.rejects(guide.act(body), { status: 400 });
  assert.deepEqual(guide.view(), before);
});

test('essai : trois coches qui restent, puis la table disparaît en quittant l’étape', async t => {
  const f = setup(t), guide = f.open();
  await at(guide, 'try');
  assert.deepEqual(guide.view().trial, { table: 'Essai 1', url: 'http://exemple.test/Essai 1', arrived: false, chosen: false, started: false, loaded: false });
  await at(guide, 'try');
  await guide.act({ action: 'open' });
  assert.equal(f.tables.size, 1, 'une seule table, même demandée deux fois');
  Object.assign(f.tables.get('Essai 1'), { arrived: true, chosen: true, started: true });
  guide.view();
  Object.assign(f.tables.get('Essai 1'), { chosen: false, started: false });
  assert.equal(guide.view().trial.started, true, 'chanson finie : la coche reste');
  assert.equal(f.open().view().trial.started, true, 'après un redémarrage aussi');
  assert.equal(guide.trialTable(), 'Essai 1');
  await at(guide, 'welcome');
  assert.deepEqual([f.removed, guide.view().trial, guide.trialTable()], [['Essai 1'], null, null]);
});

test('essai : table perdue avec la soirée, puis refaite ; retrait impossible sans bloquer', async t => {
  const f = setup(t), guide = f.open();
  await at(guide, 'try');
  f.tables.clear();
  assert.equal(guide.view().trial, null);
  await at(guide, 'try');
  assert.equal(guide.view().trial.table, 'Essai 2');
  f.block();
  await at(guide, 'settings');
  assert.deepEqual([guide.view().step, f.log], ['settings', ['Table d’essai non retirée : KaraFun absent']]);
});

test('passer ou terminer : plus d’ouverture seule, table retirée ; rouvert, il repart du début', async t => {
  const f = setup(t), guide = f.open();
  await at(guide, 'try');
  await guide.act({ action: 'finish' });
  assert.deepEqual([guide.progress(), f.removed, f.open().view().auto], [{ done: true, step: 'ready' }, ['Essai 1'], false]);
  await guide.act({ action: 'open' });
  assert.deepEqual([guide.progress(), guide.view().auto], [{ done: true, step: 'where' }, false]);
});

test('disque plein : le guide continue en mémoire', async t => {
  const f = setup(t);
  const guide = f.open({ disk: { ...fs, openSync() { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); }, writeFileSync() { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); } } });
  await at(guide, STEPS[2]);
  assert.equal(guide.view().step, 'settings');
  assert.ok(f.log.every(line => /ENOSPC/.test(line)) && f.log.length > 0, f.log.join());
});
