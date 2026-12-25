'use strict';
// File d'attente (lib/scheduler/line.js) : ce que la règle promet aux clients,
// vérifié sur des soirées tirées au hasard et non sur des cas choisis.
//
// Chaque soirée dure quatre heures : 8 à 16 tables de une à huit personnes
// arrivent étalées sur deux heures et demie, chacun prépare un à trois titres,
// en redemande ou non après avoir chanté. Le vrai ordonnanceur choisit chaque
// passage. L'attente et les doublements sont mesurés ici, depuis la salle (qui
// est monté sur scène, quand), sans lire l'état de l'ordonnanceur : une erreur
// de la règle ne peut pas se cacher dans sa propre mesure.
//
// Doublement : pendant que quelqu'un attend avec un titre prêt, une même autre
// personne chante deux de ses titres. Les duos, les bonus et les gestes du bar
// ont leurs propres exceptions, bornées et vérifiées dans wait-line.test.js.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');

const EVENINGS = 25;
const MINUTE = 60000;
// Tirage reproductible (mulberry32) : une soirée qui échoue se rejoue par son numéro.
const seeded = seed => () => {
  seed = (seed + 0x6D2B79F5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

function playEvening(number, options) {
  const random = seeded(number * 7919 + 13);
  const between = (low, high) => low + Math.floor(random() * (high - low + 1));
  const start = Date.UTC(2026, 11, 18, 20, 0, 0), end = start + 240 * MINUTE;
  const realNow = Date.now;
  let now = start;
  Date.now = () => now;
  try {
    const s = new Scheduler(options);
    const singers = [], passages = [], agenda = [];
    let titles = 0;
    const plan = (at, run) => { agenda.push({ at, run, order: agenda.length }); agenda.sort((a, b) => a.at - b.at || a.order - b.order); };
    const until = at => {
      while (agenda.length && agenda[0].at <= at) { const next = agenda.shift(); now = Math.max(now, next.at); next.run(); }
      now = at;
    };
    // `ready` : depuis quand cette personne a un titre prêt et n'est pas sur scène.
    const ask = (singer, count) => {
      for (let k = 0; k < count; k++) s.chooseSong(singer.person, { songId: ++titles, title: `Titre ${titles}`, artist: 'Essai' }, 'append');
      if (!singer.songs && !singer.onStage) singer.ready = now;
      singer.songs += count;
    };
    for (let t = 1, tables = between(8, 16); t <= tables; t++) {
      const size = [1, 1, 2, 2, 3, 4, 5, 6, 8][between(0, 8)], arrival = random() < 0.35 ? between(0, 30) : between(0, 150);
      plan(start + arrival * MINUTE, () => s.setHeadcount(`T${t}`, size));
      for (let k = 1; k <= size; k++) {
        const singer = { name: `T${t}-${k}`, songs: 0, again: 0.35 + random() * 0.65 };
        singers.push(singer);
        plan(start + arrival * MINUTE + between(20, 600) * 1000, () => { singer.person = s.join({ tableId: `T${t}`, name: singer.name }); ask(singer, between(1, 3)); });
      }
    }
    let stage = null;
    const leaveStage = () => {
      if (!stage) return;
      const { sel, singer } = stage;
      stage = null;
      s.songEnded(sel.ids);
      s.endStage(sel);
      singer.onStage = false;
      singer.ready = singer.songs ? now : null;
      if (!singer.songs && random() < singer.again) plan(now + between(0, 25) * MINUTE, () => ask(singer, between(1, 2)));
    };
    while (now < end) {
      until(now + 45000);
      const sel = s.select();
      if (!sel) { leaveStage(); until(now + MINUTE); continue; }
      assert.equal(s.readyView()[0].entryId, sel.song.entryId, `soirée ${number} : le premier annoncé est celui qui passe`);
      const singer = singers.find(candidate => candidate.person?.id === sel.ids[0]);
      s.commit(sel);
      until(now + between(120, 240) * 1000);
      leaveStage();
      s.recordStage(sel);
      stage = { sel, singer };
      passages.push({ singer, at: now, ready: singer.ready });
      singer.songs--;
      singer.onStage = true;
    }
    return passages;
  } finally { Date.now = realNow; }
}

// Personnes qui ont chanté deux de leurs titres pendant l'attente du passage `index`.
function overtakers(passages, index) {
  const { singer, ready } = passages[index];
  const seen = new Map();
  for (let k = index - 1; k >= 0 && passages[k].at >= ready; k--) {
    if (passages[k].singer !== singer) seen.set(passages[k].singer, (seen.get(passages[k].singer) || 0) + 1);
  }
  return [...seen].filter(([, times]) => times > 1).map(([other]) => other.name);
}

for (const { title, options, most } of [
  { title: 'la plus ancienne attente seule : personne ne chante deux fois pendant l’attente d’un autre', options: { lineTableTurn: false }, most: 0 },
  { title: 'avec l’alternance des tables (réglage d’origine) : une seule personne, une seule fois au plus', options: {}, most: 1 },
]) {
  test(title, () => {
    let sung = 0;
    for (let number = 1; number <= EVENINGS; number++) {
      const passages = playEvening(number, options);
      sung += passages.length;
      passages.forEach((passage, index) => {
        const names = overtakers(passages, index);
        assert.ok(names.length <= most, `soirée ${number}, passage ${index + 1} : ${passage.singer.name} a vu chanter deux fois ${names.join(', ')}`);
      });
    }
    assert.ok(sung > EVENINGS * 40, `des soirées pleines (${sung} passages)`);
  });
}
