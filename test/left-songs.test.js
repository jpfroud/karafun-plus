'use strict';
// L'attente rendue à qui revient (lib/left-songs.js) : la même qu'à son départ, ni plus
// ni moins, quelle que soit la durée de son absence. Ordonnanceur réel, horloge simulée.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler } = require('../scheduler');
const leftSongs = require('../lib/left-songs');

const MIN = 60000, START = Date.UTC(2030, 0, 5, 20);
function evening(t) {
  const real = Date.now;
  let now = START;
  Date.now = () => now;
  t.after(() => { Date.now = real; });
  const sched = new Scheduler();
  let songId = 100;
  const join = (table, name) => { sched.table(table).headcount = 6; return sched.join({ tableId: table, name }); };
  const ask = (p, title = `Titre ${++songId}`) => { sched.chooseSong(p, { songId: ++songId, title, artist: 'Test' }, 'append'); return sched.songsOf(p).at(-1); };
  return { sched, join, ask, wait: minutes => { now += minutes * MIN; },
    sing: p => {
      const sel = sched.select({ stageFree: true });
      assert.equal(sel?.ids[0], p.id, 'c’est son tour');
      sched.commit(sel); now += 4 * MIN; sched.songEnded(sel.ids); sched.endStage(sel);
    },
    // Un passage de `p`, posé tel quel : seules comptent ici les fins de passage.
    pass: p => { const turn = ++sched.appearanceSerial; p.lastAppearanceTurn = p.placeTurn = turn; now += 4 * MIN; sched.stageEnds.set(turn, now); },
    waited: p => Date.now() - sched._lineBase(p.id),
    away: (p, minutes, sent) => {
      const kept = leftSongs.keep(sched, p, sent);
      sched.leave(p, 'staff');
      now += minutes * MIN;
      const backAt = Date.now(), backTurn = sched._waitSerial();
      p.withdrawnAt = null;
      for (const item of kept.songs) sched.chooseSong(p, item, 'append');
      leftSongs.giveWait(sched, p, { ...kept, backAt, backTurn });
      return kept;
    } };
}
const near = (got, wanted, what) => assert.ok(Math.abs(got - wanted) < 1000, `${what} : ${got / MIN} min au lieu de ${wanted / MIN}`);

test('jamais monté sur scène : vingt minutes d’attente, une heure d’absence, toujours vingt minutes', t => {
  const bar = evening(t), jp = bar.join('1', 'JP');
  const titles = [bar.ask(jp, 'Un'), bar.ask(jp, 'Deux')].map(song => song.title);
  bar.wait(20);
  const before = bar.waited(jp), serial = bar.sched._waitSerial() - jp.readySerial;
  const kept = bar.away(jp, 60);
  assert.deepEqual(kept.songs.map(song => song.title), titles);
  near(bar.waited(jp), before, 'attente');
  assert.equal(bar.sched._waitSerial() - jp.readySerial, serial);
  assert.deepEqual(bar.sched.songsOf(jp).map(song => song.title), titles);
});

for (const passages of [1, 6, 14]) test(`a déjà chanté, ${passages} passage(s) d’attente depuis, sept pendant son absence`, t => {
  const bar = evening(t), jp = bar.join('1', 'JP'), others = ['2', '3', '4'].map(id => bar.join(id, `Table ${id}`));
  bar.ask(jp); bar.wait(1);
  bar.sing(jp);
  bar.ask(jp, 'Encore');
  // Le bar tourne sans arrêt : un passage toutes les quatre minutes, jamais JP.
  for (let n = 0; n < passages; n++) bar.pass(others[n % 3]);
  const before = bar.waited(jp), kept = leftSongs.keep(bar.sched, jp);
  assert.ok(before > 0);
  bar.sched.leave(jp, 'staff');
  for (let n = 0; n < 7; n++) bar.pass(others[n % 3]);
  const backAt = Date.now(), backTurn = bar.sched._waitSerial();
  jp.withdrawnAt = null;
  for (const item of kept.songs) bar.sched.chooseSong(jp, item, 'append');
  leftSongs.giveWait(bar.sched, jp, { ...kept, backAt, backTurn });
  // Au passage près : son repère est une fin de passage. Jamais plus d'attente qu'avant.
  const after = bar.waited(jp);
  assert.ok(after <= before + 1000 && after >= before - 5 * MIN, `${after / MIN} min, au lieu de ${before / MIN}`);
  assert.equal(jp.sung, 1, 'ses passages comptent toujours');
});

test('un titre déjà dans KaraFun revient en tête, avec l’attente d’avant son envoi', t => {
  const bar = evening(t), jp = bar.join('1', 'JP');
  bar.ask(jp, 'Un'); bar.ask(jp, 'Deux'); bar.ask(jp, 'Trois');
  bar.wait(20);
  const before = bar.waited(jp), sel = bar.sched.select({ stageFree: true });
  bar.sched.commit(sel);
  const kept = leftSongs.keep(bar.sched, jp, [sel]);
  assert.deepEqual(kept.songs.map(song => song.title), ['Un', 'Deux', 'Trois']);
  near(kept.waited, before, 'attente');
});

test('reprise de la soirée : une valeur abîmée est oubliée, le reste est gardé', () => {
  const good = { songs: [{ entryId: 'a', songId: 5, title: 'Un', artist: 'X', duet: true }], waited: 1000, turns: 2, backAt: 9, backTurn: 3, late: true };
  assert.deepEqual(leftSongs.clean(good), { songs: [{ entryId: 'a', songId: 5, title: 'Un', artist: 'X', img: null, duration: null, duet: true }], waited: 1000, turns: 2, backAt: 9, backTurn: 3, late: true });
  for (const bad of [null, 'x', {}, { songs: [] }, { ...good, waited: -1 }, { ...good, turns: 'x' }, { ...good, songs: [{ songId: 5 }] }]) assert.equal(leftSongs.clean(bad), null);
});
