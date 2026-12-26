'use strict';
// Présence sur scène : au plus deux passages par personne et par tour (son
// titre ou invitée d'un duo), et trois autres chansons entre deux passages
// d'une même personne quand un autre passage du tour le permet.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');
const { TableAccess } = require('../table-access');
const { snapshotNight, restoreNight } = require('../night-state');

let n = 1;
const song = () => ({ songId: n, title: `Titre ${n++}`, artist: 'Essai' });

// Tables B, C, D et deux solistes autour de la table étudiée.
function evening(extra, options = {}) {
  const s = new Scheduler(options);
  const people = [];
  const add = (tableId, count, prefix) => {
    s.setHeadcount(tableId, count);
    for (let i = 0; i < count; i++) people.push(s.join({ tableId, name: `${prefix}${i + 1}` }));
  };
  extra(add);
  add('B', 4, 'B'); add('C', 3, 'C'); add('D', 5, 'D');
  s.setHeadcount('Comptoir', 40);
  people.push(s.join({ tableId: 'Comptoir', name: 'S1' }), s.join({ tableId: 'Comptoir', name: 'S2' }));
  return { s, people, byName: name => people.find(p => p.name === name) };
}

const soloRefill = (s, p) => { while (s.songsOf(p).length < 2) s.chooseSong(p, song(), 'append'); };

function play(s, people, refill, passages) {
  const played = [];
  for (let k = 0; k < passages; k++) {
    for (const p of people) refill(p);
    const sel = s.select();
    if (!sel) break;
    s.commit(sel);
    s.songEnded(sel.ids);
    played.push(sel.ids.map(id => people.find(p => p.id === id).name));
  }
  return played;
}


function starEvening(options) {
  const e = evening(add => add('Y', 5, 'Y'), options);
  const star = e.byName('Y1');
  const refill = p => {
    if (p.tableId === 'Y' && p !== star) { while (e.s.songsOf(p).length < 2) e.s.inviteDuet(p, star.id, song()); }
    else soloRefill(e.s, p);
  };
  return { ...e, star, refill };
}

test('la prévision affichée est exactement l’ordre réellement chanté', () => {
  const { s, people, refill } = starEvening();
  for (const p of people) refill(p);
  play(s, people, refill, 12);
  const forecast = s.readyView().map(item => item.entryId);
  const real = [];
  for (let guard = 0; guard < 100; guard++) {
    const sel = s.select();
    if (!sel) break;
    real.push(sel.song.entryId);
    s.commit(sel); s.songEnded(sel.ids);
  }
  assert.deepEqual(real, forecast);
});

test('passage annulé, duo noté par le bar et sauvegarde : le compteur du tour reste juste', () => {
  const { s, people, star, refill } = starEvening();
  for (const p of people) refill(p);
  let sel;
  do { sel = s.select(); if (!sel.ids.includes(star.id)) { s.commit(sel); s.songEnded(sel.ids); } } while (!sel.ids.includes(star.id));
  const before = s.roundApps.get(star.id) || 0;
  s.commit(sel);
  assert.equal(s.roundApps.get(star.id), before + 1);
  s.rollbackUnplayed(sel, { requeue: true });
  assert.equal(s.roundApps.get(star.id) || 0, before, 'un duo retiré avant de chanter ne compte pas');

  const guest = people.find(p => p.name === 'B2');
  const owner = people.find(p => p.name === 'C1');
  const appsBefore = s.roundApps.get(guest.id) || 0;
  s.staffCountPartner(owner.id, guest.id);
  assert.equal(s.roundApps.get(guest.id), appsBefore + 1, 'un duo noté par le bar compte comme un passage');

  const access = new TableAccess();
  for (const id of s.tables.keys()) access.issue(id);
  const settings = { auto: false, autoPlay: false, pushDelaySec: 45, playDelaySec: 8 };
  const restored = new Scheduler({});
  restoreNight(snapshotNight({ scheduler: s, access, settings }), { scheduler: restored, access: new TableAccess(), settings: { ...settings } });
  assert.deepEqual([...restored.roundApps], [...s.roundApps]);
  assert.equal(restored.readyView().map(item => item.entryId).join(), s.readyView().map(item => item.entryId).join(),
    'après une reprise, la même file est prévue');
});

