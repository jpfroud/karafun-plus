'use strict';
// Écran de salle : son accès (code de quatre lettres, témoin, coupure) et ce
// qu'il reçoit, champ par champ (lib/room-screen.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createRoomScreens, roomView, SCREENS_MAX, CODE_MS, LIVE_MS } = require('../lib/room-screen');

function setup(t, saved) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-ecrans-')), file = path.join(dir, 'ecrans.json'), log = [];
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  if (saved !== undefined) fs.writeFileSync(file, saved);
  const clock = { at: 1_000_000 };
  return { file, log, clock, open: (extra = {}) => createRoomScreens({ file, disk: fs, log: line => log.push(line), now: () => clock.at, ...extra }) };
}

test('un code de quatre lettres ne donne rien avant l’accord du bar, puis sert une seule fois', t => {
  const f = setup(t), screens = f.open(), asked = screens.ask(null, 'tv');
  assert.match(asked.code, /^[B-DF-HJKMNP-TV-XZ]{4}$/);
  assert.deepEqual(screens.read(asked.token), { state: 'code', code: asked.code });
  assert.deepEqual([screens.linked(), screens.live(), fs.existsSync(f.file)], [0, 0, false]);
  assert.deepEqual(screens.ask(asked.token, 'tv'), asked, 'page rechargée : le même code');
  screens.accept(` ${asked.code.slice(0, 2).toLowerCase()} ${asked.code.slice(2)}`);
  assert.deepEqual([screens.read(asked.token), screens.linked(), screens.live()], [{ state: 'on' }, 1, 1]);
  assert.throws(() => screens.accept(asked.code), /inconnu ou expiré/);
  assert.deepEqual(screens.ask(asked.token, 'tv'), { state: 'on', token: asked.token });
  // D'une soirée à l'autre ; jamais le témoin en clair.
  assert.equal(fs.readFileSync(f.file, 'utf8').includes(asked.token), false);
  assert.equal(f.open().read(asked.token).state, 'on');
  assert.equal(f.open().live(), 0, 'relié n’est pas allumé');
});

test('un code faux ou expiré est refusé, et les essais du bar sont limités', t => {
  const f = setup(t), screens = f.open(), old = screens.ask(null, 'tv');
  f.clock.at += CODE_MS;
  assert.equal(screens.read(old.token).state, 'none');
  assert.throws(() => screens.accept(old.code), /inconnu ou expiré/);
  const good = screens.ask(old.token, 'tv');
  assert.notEqual(good.token, old.token);
  for (const bad of [undefined, null, '', 'AAAA', {}, 'x'.repeat(5000), '../..', '1234', '__proto__']) assert.throws(() => screens.accept(bad), /inconnu ou expiré/);
  assert.throws(() => screens.accept(good.code), /attends une minute/, 'dix essais faux en une minute');
  f.clock.at += 60000;
  screens.accept(good.code);
  assert.equal(screens.read(good.token).state, 'on');
});

test('les codes demandés sont limités par appareil et en tout ; un témoin inventé n’ouvre rien', t => {
  const f = setup(t), screens = f.open();
  for (let i = 0; i < 10; i++) assert.equal(screens.ask(null, 'a').state, 'code');
  assert.equal(screens.ask(null, 'a').state, 'busy');
  assert.equal(screens.ask(null, 'b').state, 'code', 'un autre appareil n’attend pas');
  for (let i = 0; i < 49; i++) assert.equal(screens.ask(null, null).state, 'code');
  assert.equal(screens.ask(null, 'c').state, 'busy', 'soixante en tout');
  f.clock.at += 60000;
  assert.equal(screens.ask(null, 'c').state, 'busy', 'soixante codes en attente : rien de plus en mémoire');
  const calm = setup(t), others = calm.open();
  for (let i = 0; i < 10; i++) { others.ask(null, 'a'); calm.clock.at += 30000; }
  assert.equal(others.ask(null, 'a').state, 'busy', 'dix codes en attente pour un appareil, même demandés lentement');
  f.clock.at += CODE_MS;
  assert.equal(screens.ask(null, 'c').state, 'code');
  for (const token of [null, undefined, '', 'x', 'a'.repeat(32), ['a'.repeat(32)], {}]) assert.equal(screens.read(token).state, 'none');
});

test('deux écrans tirent le même code : le second en a un autre', t => {
  const drawn = ['KKKK', 'KKKK', 'RRRR'], screens = setup(t).open({ draw: () => drawn.shift() });
  assert.deepEqual([screens.ask(null, 'a').code, screens.ask(null, 'b').code], ['KKKK', 'RRRR']);
});

test('« Éteindre » et « Renouveler » coupent tous les accès, codes affichés compris', t => {
  const f = setup(t), screens = f.open(), one = screens.ask(null, 'a'), here = screens.open(null), waiting = screens.ask(null, 'b');
  screens.accept(one.code);
  assert.equal(screens.open(here), here, 'même navigateur : pas un écran de plus');
  assert.equal(screens.linked(), 2);
  screens.cut();
  assert.deepEqual([one.token, here, waiting.token].map(token => screens.read(token).state), ['off', 'off', 'none']);
  assert.throws(() => screens.accept(waiting.code), /inconnu ou expiré/);
  assert.equal(f.open().read(one.token).state, 'off', 'après un redémarrage aussi');
  // Rallumer : un code neuf, et l'ancien accès ne revient pas.
  const again = screens.ask(one.token, 'a');
  screens.accept(again.code);
  assert.deepEqual([screens.read(again.token).state, screens.read(one.token).state], ['on', 'off']);
  screens.cut({ renew: true });
  assert.deepEqual([one.token, here, again.token].map(token => screens.read(token).state), ['none', 'none', 'none']);
  assert.deepEqual([screens.linked(), screens.live()], [0, 0]);
});

test('le plus ancien écran est oublié au-delà de la limite ; allumé veut dire relu depuis peu', t => {
  const f = setup(t), screens = f.open(), tokens = Array.from({ length: SCREENS_MAX + 1 }, () => screens.open(null));
  assert.deepEqual([screens.linked(), screens.read(tokens[0]).state, screens.read(tokens[1]).state], [SCREENS_MAX, 'none', 'on']);
  assert.equal(screens.live(), 1);
  f.clock.at += LIVE_MS;
  assert.equal(screens.live(), 0);
});

test('fichier abîmé : aucun accès, et le journal le dit ; disque plein : rien ne change', t => {
  for (const saved of ['{', '{"version":2,"on":[],"off":[]}', '{"version":1,"on":[]}']) {
    const f = setup(t, saved);
    assert.deepEqual([f.open().linked(), f.log.length], [0, 1], saved);
  }
  assert.equal(setup(t, JSON.stringify({ version: 1, on: [7, 'court', 'a'.repeat(64)], off: [] })).open().linked(), 1);
  const f = setup(t), screens = f.open(), token = screens.open(null);
  const full = () => { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); };
  const stuck = f.open({ disk: { ...fs, openSync: full, writeFileSync: full } });
  assert.throws(() => stuck.cut(), /ENOSPC/);
  assert.equal(stuck.read(token).state, 'on', 'pas coupé : le bar a lu l’erreur');
  assert.throws(() => stuck.open(null), /ENOSPC/);
  assert.equal(stuck.linked(), 1);
  const demo = setup(t);
  assert.equal(demo.open({ persistent: false }).open(null).length, 32);
  assert.equal(fs.existsSync(demo.file), false);
});

// ------------------------------------------------------------- ce qui sort
const line = (name, more = {}) => ({ singer: `${name} · Table 1`, name, title: 'Titre secret', artist: 'X', ids: ['p1'], img: 'https://x', song: { entryId: 'e1', settings: {} },
  singers: [{ id: 'p1', name, table: 'Table 1', individual: false }], eta: 60000, isNew: false, qi: 0.4, over: 2, ...more });
const state = (more = {}) => ({ bar: { name: 'Bar', logo: '/logo/x' }, karafun: { connected: true, ready: true }, stage: null, queue: [], closing: null,
  log: ['secret'], people: [{ id: 'p1' }], waiting: [{ id: 'p2', name: 'Sans titre' }], battle: {}, ...more });
const time = at => `T${at / 60000}`;

test('cinq suivants, sans titre ni identifiant : seulement ce que l’écran montre', () => {
  const duo = { singers: [{ id: 'a', name: 'Léa', table: 'Table 3' }, { id: 'b', name: 'Max', table: 'En solo', individual: true }] };
  const view = roomView(state({ stage: line('Zoé', { title: 'Wannabe' }), queue: [line('Léa', { ...duo, isNew: true }), ...'BCDEFG'.split('').map(name => line(name))] }), { time });
  assert.deepEqual(view, { mode: 'stage', bar: { name: 'Bar', logo: '/logo/x' }, stage: { who: 'Zoé', table: 'Table 1', title: 'Wannabe' }, released: false, over: false, closing: null,
    next: [{ who: 'Léa & Max', table: 'Table 3', time: 'T1', first: true, late: false },
      ...'BCDE'.split('').map(who => ({ who, table: 'Table 1', time: 'T1', first: false, late: false }))] });
  // Ajouté dans KaraFun lui-même : le nom qu'il porte, comme sur les téléphones.
  const foreign = roomView(state({ stage: { singers: [], singer: 'Battle collective', title: 'X' }, queue: [{ singers: [], singer: '', name: 'KaraFun', eta: NaN }] }), { time });
  assert.deepEqual([foreign.stage.who, foreign.next[0]], ['Battle collective', { who: 'KaraFun', table: '', time: '', first: false, late: false }]);
});

test('salle vide, prochaine chanson, pause, fermeture : un seul état à la fois', () => {
  const queue = [line('Léa', { afterClosing: true })], closing = { at: 120000, passed: false, full: true };
  const modes = more => roomView(state(more), { time }).mode;
  assert.deepEqual([modes({}), modes({ queue }), modes({ queue, paused: true }), modes({ stage: line('A'), paused: true })], ['empty', 'soon', 'pause', 'stage']);
  const released = roomView(state({ queue, karafun: { ready: true, released: true } }), { time });
  assert.deepEqual([released.mode, released.released, released.next[0].time], ['pause', true, ''], 'en pause, l’heure ne glisse pas');
  const open = roomView(state({ queue, closing }), { time });
  assert.deepEqual([open.closing, open.next[0].late], [{ time: 'T2', passed: false, full: true }, true]);
  // Heure passée : le dernier titre finit, plus personne n'est annoncé, puis « À bientôt ».
  const passed = { at: 0, passed: true, full: true };
  const last = roomView(state({ stage: line('Zoé'), queue, closing: passed }), { time });
  assert.deepEqual([last.mode, last.next, last.closing.passed], ['stage', [], true]);
  assert.deepEqual([modes({ queue, closing: passed }), roomView(state({ queue }), { time, closed: true }).mode], ['closed', 'closed']);
  assert.deepEqual(roomView(state({ queue, bar: undefined }), { time, closed: true }), { mode: 'closed', bar: null, stage: null, next: [], released: false, over: true, closing: null });
  // Fermé par l'hébergeur pendant une chanson : elle finit, personne n'est invité à chanter.
  const ending = roomView(state({ stage: line('Zoé'), queue }), { time, closed: true });
  assert.deepEqual([ending.mode, ending.over, ending.next], ['stage', true, []]);
  // KaraFun coupé en pleine chanson : le dernier nom connu ne reste pas affiché.
  const cut = { stage: line('Zoé'), queue, karafun: { connected: false, ready: false } };
  assert.deepEqual([modes(cut), modes({ ...cut, closing: passed }), roomView(state(cut), { time, silent: true }).mode], ['stage', 'closed', 'soon']);
});
