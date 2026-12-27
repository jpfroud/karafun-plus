'use strict';
// Retours de l'essai au bar (29/09) : table de 10, de 4, de 5 et une personne
// seule, une chanson chacun et quelques duos. On mesure factuellement :
//  - une personne qui rechante avant qu'une autre, prête, ait chanté une fois ;
//  - une table qui garde le micro deux ou trois fois de suite ;
//  - l'effet réel des bonus/malus.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');

function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const song = n => ({ songId: n, title: `Titre ${n}`, artist: 'Essai au bar' });

// Soirée de l'essai : chacun son titre, puis quelques duos (même table ou
// entre tables, acceptés).
function barEvening(options, seed) {
  const random = rng(seed);
  const s = new Scheduler(options);
  const people = [];
  for (const [tableId, count] of [['A', 10], ['B', 4], ['C', 5]]) {
    s.setHeadcount(tableId, count);
    for (let i = 0; i < count; i++) people.push(s.join({ tableId, name: `${tableId}${i + 1}` }));
  }
  people.push(s.join({ tableId: 'Comptoir', name: 'S1', headcount: 40 }));
  let n = 1;
  for (const p of people.slice().sort(() => random() - 0.5)) s.chooseSong(p, song(n++), 'append');
  for (let k = 0; k < 4; k++) {
    const a = people[Math.floor(random() * people.length)];
    const b = people[Math.floor(random() * people.length)];
    if (a === b) continue;
    const duo = s.inviteDuet(a, b.id, song(n++));
    if (duo.duet.state === 'pending') s.answerDuet(b, true, duo.entryId);
  }
  return s;
}


function tableRuns(played) {
  let same = 0, run = 1, longest = 1, previous = null;
  for (const current of played) {
    const groups = current.groups || [current.group];
    if (previous && groups.some(g => previous.includes(g))) { same++; run++; longest = Math.max(longest, run); }
    else run = 1;
    previous = groups;
  }
  return { same, longest };
}


test('Priorité : seule la ligne choisie bouge, le reste de la file garde son ordre', () => {
  const s = barEvening({}, 3);
  const before = s.readyView().filter(item => !item.future);
  const moved = before[7];
  const change = s.manualOverrideState();
  s.staffMove(moved.ids[0], 0);
  s.recordManualChange({ kind: 'priority', personId: moved.ids[0], name: moved.name, from: 8, to: 1,
    before: change, native: 'x'.repeat(64) });
  const after = s.readyView().filter(item => !item.future);
  assert.equal(after[0].entryId, moved.entryId);
  assert.deepEqual(after.slice(1).map(item => item.entryId),
    before.filter(item => item.entryId !== moved.entryId).map(item => item.entryId),
    'les autres titres restent exactement dans l’ordre affiché');
  assert.equal(s.planStatus().plan, 'manual');
  s.undoLastManualChange(null, 'x'.repeat(64));
  assert.deepEqual(s.readyView().filter(item => !item.future).map(item => item.entryId),
    before.map(item => item.entryId), 'annuler rétablit l’ordre précédent');
});

test('déplacement manuel vers le bas : le reste ne se réorganise pas', () => {
  const s = barEvening({}, 5);
  const before = s.readyView().filter(item => !item.future);
  const moved = before[1];
  s.staffMove(moved.ids[0], 5);
  const expected = before.filter(item => item.entryId !== moved.entryId).map(item => item.entryId);
  expected.splice(5, 0, moved.entryId);
  assert.deepEqual(s.readyView().filter(item => !item.future).map(item => item.entryId), expected);
});

test('retrait groupé : un titre suivant précis peut être retiré sans toucher au premier', () => {
  const s = new Scheduler();
  s.setHeadcount('1', 1);
  const p = s.join({ tableId: '1', name: 'Alice' });
  s.chooseSong(p, song(1)); s.chooseSong(p, song(2), 'append'); s.chooseSong(p, song(3), 'append');
  const second = s.songsOf(p)[1];
  s.staffRemoveEntry(p.id, second.entryId);
  assert.deepEqual(s.songsOf(p).map(item => item.songId), [1, 3]);
  s.staffRemoveEntry(p.id, s.songsOf(p)[0].entryId);
  assert.deepEqual(s.songsOf(p).map(item => item.songId), [3]);
  assert.throws(() => s.staffRemoveEntry(p.id, 'absent'), /introuvable/);
});

test('historique de scène : passages récents, fin enregistrée', () => {
  const s = barEvening({}, 2);
  const selected = s.select();
  s.commit(selected);
  const entry = s.recordStage(selected, 1000);
  assert.deepEqual(entry.ids, selected.ids);
  assert.equal(s.endStage(selected, 2000).endedAt, 2000);
  assert.equal(s.stageHistory.length, 1);
});

// Retour du bar : deux tables de quatre et une personne seule, deux titres
// chacun. Au deuxième tour, la personne seule passait devant une personne
// qui avait chanté avant elle au premier tour : celle-ci la voyait chanter
// deux fois pendant sa propre attente (règle de patience de _pick).
function twoTablesAndSolo() {
  const s = new Scheduler();
  s.setHeadcount('A', 6);
  s.setHeadcount('B', 6);
  const solo = s.join({ tableId: 'Comptoir', name: 'S' });
  const people = ['A1', 'B1', 'A2', 'B2', 'S', 'A3', 'B3', 'A4', 'B4'].map(name =>
    name === 'S' ? solo : s.join({ tableId: name[0], name }));
  let n = 1;
  for (const p of people) for (let k = 0; k < 2; k++) s.chooseSong(p, song(n++), 'append');
  return { s, more: () => song(1000 + n++) };
}


// Pour chaque passage, personnes vues deux fois depuis le passage précédent
// du même chanteur.
function doublesDuringWait(played) {
  let doubles = 0;
  const last = new Map();
  played.forEach((current, index) => {
    for (const pid of current.ids) {
      if (last.has(pid)) {
        const seen = new Map();
        for (const other of played.slice(last.get(pid) + 1, index)) {
          for (const q of other.ids) seen.set(q, (seen.get(q) || 0) + 1);
        }
        doubles += [...seen.values()].filter(count => count >= 2).length;
      }
      last.set(pid, index);
    }
  });
  return doubles;
}

test('deux tables de quatre et une personne seule : le deuxième tour reprend l’ordre du premier', () => {
  const { s } = twoTablesAndSolo();
  const first = s.select();
  s.commit(first);
  const forecast = [first.names.join('&'), ...s.readyView().map(item => item.name)];
  assert.equal(forecast.length, 18);
  assert.deepEqual(forecast.slice(9), forecast.slice(0, 9), `prévision : ${forecast.join(' ')}`);
  s.songEnded(first.ids);
  const played = [first];
  for (let guard = 0; guard < 40; guard++) {
    const selected = s.select();
    if (!selected) break;
    s.commit(selected); s.songEnded(selected.ids);
    played.push(selected);
  }
  assert.deepEqual(played.map(item => item.names.join('&')), forecast, 'ordre joué = ordre annoncé');
  assert.equal(doublesDuringWait(played), 0);
});

test('chacun rajoute un titre après avoir chanté : personne ne voit quelqu’un chanter deux fois pendant son attente', () => {
  const { s, more } = twoTablesAndSolo();
  const played = [];
  for (let i = 0; i < 45; i++) {
    const selected = s.select();
    s.commit(selected); s.songEnded(selected.ids);
    played.push(selected);
    s.chooseSong(s.people.get(selected.ids[0]), more(), 'append');
  }
  const names = played.map(item => item.names.join('&'));
  assert.equal(doublesDuringWait(played), 0, names.join(' '));
  assert.equal(tableRuns(played).same, 0, `pas deux fois la même table de suite : ${names.join(' ')}`);
});

// Le bar retire le dernier titre d'une personne puis en ajoute un autre,
// sans passage entre les deux : c'est un échange, l'attente continue. Sans
// cela, la personne n'était plus protégée par la règle de patience et la
// personne seule repassait devant elle au deuxième tour.
test('titre échangé sans passage entre le retrait et l’ajout : la prévision ne bouge pas', () => {
  for (const by of ['self', 'staff']) {
    for (let k = 9; k <= 12; k++) {
      for (const name of ['A1', 'B1', 'A2', 'B2', 'S', 'A3', 'B3', 'A4', 'B4']) {
        const { s, more } = twoTablesAndSolo();
        const played = [];
        for (let i = 0; i < k; i++) {
          const selected = s.select();
          s.commit(selected); s.songEnded(selected.ids);
          played.push(selected);
        }
        const p = [...s.people.values()].find(person => person.name === name);
        if (!s.songsOf(p).length) continue;
        const before = s.readyView().map(item => item.name);
        if (by === 'staff') s.staffRemove(p.id);
        else s.removeSong(p, s.songsOf(p)[0].entryId, 'self');
        assert.equal(s.songsOf(p).length, 0);
        s.chooseSong(p, more(), 'append');
        const after = s.readyView();
        assert.deepEqual(after.map(item => item.name), before, `${by}, ${k} passages, échange de ${name}`);
        assert.equal(doublesDuringWait([...played, ...after]), 0, `${by}, ${k} passages, échange de ${name} : ${before.join(' ')}`);
      }
    }
  }
});

// Échange de titre : seul un retrait réel, sans passage entre le retrait et
// l'ajout, garde l'attente. Retrait du bar sans titre, passage annulé puis
// nouveau passage, et deuxième vidage de la liste commencent une attente.
test('échange de titre : retrait du bar sans titre, passage annulé, liste revidée', () => {
  const fresh = () => {
    const s = new Scheduler();
    s.setHeadcount('A', 4); s.setHeadcount('B', 4); s.setHeadcount('C', 4);
    const [a, b, c] = ['A', 'B', 'C'].map(t => s.join({ tableId: t, name: `${t}1` }));
    return { s, a, b, c };
  };
  // Le bar confirme un retrait resté affiché alors que la liste était déjà vide.
  {
    const { s, a, b } = fresh();
    s.chooseSong(a, song(1)); s.chooseSong(b, song(2)); s.chooseSong(b, song(3), 'append');
    for (let i = 0; i < 2; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
    assert.equal(s.songsOf(a).length, 0);
    s.staffRemove(a.id);
    s.chooseSong(a, song(4), 'append');
    assert.equal(a.readySerial, s.appearanceSerial, 'retrait sans titre : nouvelle attente');
  }
  // Retrait après un envoi, envoi annulé, puis vrai passage avant l'ajout.
  {
    const { s, a, b, c } = fresh();
    s.chooseSong(a, song(1)); s.chooseSong(b, song(2)); s.chooseSong(c, song(3));
    const first = s.select(); s.commit(first); s.songEnded(first.ids);
    const p = s.people.get(first.ids[0]);
    s.chooseSong(p, song(4), 'append');
    const skipped = s.select(); s.commit(skipped);
    s.removeSong(p, p.song.entryId);
    s.rollbackUnplayed(skipped);
    const sung = s.select(); s.commit(sung); s.songEnded(sung.ids);
    s.chooseSong(p, song(5));
    assert.equal(p.readySerial, s.appearanceSerial, 'un passage a eu lieu pendant la liste vide');
  }
  // Échange, puis liste revidée autrement (départ) et rechoisie : nouvelle attente.
  {
    const { s, a, b } = fresh();
    s.chooseSong(a, song(1)); s.chooseSong(b, song(2)); s.chooseSong(b, song(3), 'append');
    const sel = s.select(); s.commit(sel); s.songEnded(sel.ids);
    const p = s.people.get(sel.ids[0]);
    s.chooseSong(p, song(4), 'append');
    const before = p.readySerial;
    s.removeSong(p, p.song.entryId);
    s.chooseSong(p, song(5));
    assert.equal(p.readySerial, before, 'échange : même attente');
    assert.equal(p.emptiedAt, undefined, 'la marque d’échange sert une seule fois');
  }
});

// Relecture : un déplacement du bar ne touche que la ligne déplacée, même si l'ordre gardé fait alors voir un double.
test('un déplacement du bar garde l’ordre des autres lignes', () => {
  let broken = 0, total = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const s = new Scheduler();
    const random = rng(seed);
    let n = 1;
    for (let t = 0; t < 3; t++) {
      s.setHeadcount(`T${t}`, 6);
      const count = 1 + Math.floor(random() * 4);
      for (let k = 0; k < count; k++) {
        const p = s.join({ tableId: `T${t}`, name: `T${t}-${k}` });
        s.chooseSong(p, song(n++), 'append'); s.chooseSong(p, song(n++), 'append');
      }
    }
    for (let i = 0; i < 4; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
    const before = s.presenceView().filter(v => !v.future).map(v => v.ids[0]);
    if (before.length < 4) continue;
    const moved = before[before.length - 1];
    s.staffMove(moved, 1);
    const after = s.presenceView().filter(v => !v.future).map(v => v.ids[0]);
    const others = list => list.filter(pid => pid !== moved);
    total++;
    if (JSON.stringify(others(after)) !== JSON.stringify(others(before))) broken++;
  }
  assert.ok(total >= 20, `${total} essais`);
  assert.equal(broken, 0, `${broken} déplacements sur ${total} ont bougé d’autres lignes`);
});

// Même règle sur un cas où la patience aurait réordonné les autres lignes :
// un passage avancé en tête par le bar.
test('un passage avancé en tête par le bar ne réordonne pas les autres lignes', () => {
  const s = new Scheduler();
  const random = rng(2);
  let n = 1;
  for (let t = 0; t < 3; t++) {
    s.setHeadcount(`T${t}`, 6);
    const count = 1 + Math.floor(random() * 4);
    for (let k = 0; k < count; k++) {
      const p = s.join({ tableId: `T${t}`, name: `T${t}-${k}` });
      for (let j = 0; j < 4; j++) s.chooseSong(p, song(n++), 'append');
    }
  }
  for (let i = 0; i < 4; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
  const before = s.presenceView().filter(v => !v.future).map(v => v.ids[0]);
  const moved = before[2];
  s.staffMove(moved, 0);
  const after = s.presenceView().filter(v => !v.future).map(v => v.ids[0]);
  const others = list => list.filter(pid => pid !== moved);
  assert.deepEqual(others(after), others(before));
});

// Relecture : un duo corrigé sur un passage ancien ne fait pas reculer le
// dernier passage du nouveau partenaire, qui garde sa place.
test('duo corrigé sur un passage ancien : le partenaire garde sa place', () => {
  const s = new Scheduler();
  const names = ['O', 'Q', 'B', 'C', 'D', 'P', 'E'];
  const people = Object.fromEntries(names.map((name, i) => {
    s.setHeadcount(`S${i}`, 4);
    const p = s.join({ tableId: `S${i}`, name });
    for (let k = 0; k < 3; k++) s.chooseSong(p, song(i * 10 + k + 1), 'append');
    return [name, p];
  }));
  const played = [];
  for (let i = 0; i < names.length; i++) {
    const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); played.push(sel);
  }
  const first = played.find(sel => sel.ids[0] === people.O.id);
  const lastP = people.P.lastAppearanceTurn;
  s.staffCountPartner(people.O.id, people.Q.id, first);
  s.staffUncountPartner(first.staffDuo, first, []);
  s.staffCountPartner(people.O.id, people.P.id, { song: { entryId: first.song.entryId }, turn: people.O.lastAppearanceTurn });
  assert.equal(people.P.lastAppearanceTurn, lastP);
  const order = s.readyView().map(v => v.name);
  assert.ok(order.indexOf('P') > order.indexOf('D'), order.join(' '));
});

// Relecture : un titre envoyé puis remis en file (« Pas prêt », retrait du
// bar) rend à sa personne son début d'attente, même si elle a choisi un autre
// titre entre-temps.
test('passage remis en file : la personne retrouve son début d’attente', () => {
  const s = new Scheduler();
  const people = ['A', 'B', 'C', 'D', 'E'].map((name, i) => { s.setHeadcount(String(i + 1), 4); return s.join({ tableId: String(i + 1), name }); });
  let n = 1;
  for (const p of people) s.chooseSong(p, song(n++));
  const play = () => { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); return sel; };
  for (let i = 0; i < 5; i++) { const sel = play(); s.chooseSong(s.people.get(sel.ids[0]), song(n++)); }
  const sent = s.select(); s.commit(sent);
  const owner = s.people.get(sent.ids[0]);
  const before = owner.readySerial;
  s.chooseSong(owner, song(n++), 'append');
  assert.ok(owner.readySerial >= before);
  s.rollbackUnplayed(sent, { requeue: true });
  assert.ok(owner.readySerial <= before, `${owner.readySerial} > ${before}`);
  assert.ok(owner.readySerial <= s.appearanceSerial);
});


// Relecture : « Je pars » vide la file de la personne ; un titre rechoisi
// ensuite commence une nouvelle attente, même juste après un retrait.
test('retrait du dernier titre puis « Je pars » : l’attente recommence', () => {
  const { s, more } = twoTablesAndSolo();
  for (let i = 0; i < 9; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
  const solo = [...s.people.values()].find(p => p.name === 'S');
  s.removeSong(solo, s.songsOf(solo)[0].entryId, 'self');
  s.leave(solo);
  s.chooseSong(solo, more(), 'append');
  assert.equal(solo.readySerial, s.appearanceSerial);
});

// Relecture : un titre échangé pendant qu'un passage part vers KaraFun, puis
// ce passage annulé (retiré avant d'être chanté) : toujours un échange.
test('échange de titre pendant un envoi ensuite annulé : l’attente est gardée', () => {
  const s = new Scheduler();
  for (const t of ['A', 'B', 'C', 'D']) s.setHeadcount(t, 4);
  const people = ['A', 'B', 'C', 'D'].map(t => s.join({ tableId: t, name: `${t}1` }));
  people.forEach((p, i) => s.chooseSong(p, song(i + 1)));
  const first = s.select(); s.commit(first); s.songEnded(first.ids);
  const inFlight = s.select(); s.commit(inFlight);
  const p = people.find(q => !first.ids.includes(q.id) && !inFlight.ids.includes(q.id));
  const before = p.readySerial || 0;
  s.removeSong(p, p.song.entryId);
  s.rollbackUnplayed(inFlight);
  s.chooseSong(p, song(9));
  assert.equal(p.readySerial || 0, before);
});

// Relecture : titre retiré juste avant ou pendant l'envoi d'un passage
// ensuite annulé, puis rechoisi : l'attente continue, à sa place.
test('échange de titre autour d’un passage annulé : l’attente continue', () => {
  for (const removeFirst of [true, false]) {
    const { s, more } = twoTablesAndSolo();
    for (let i = 0; i < 9; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
    const b1 = [...s.people.values()].find(p => p.name === 'B1');
    const before = b1.readySerial;
    let sent;
    if (removeFirst) { s.removeSong(b1, s.songsOf(b1)[0].entryId, 'self'); sent = s.select(); s.commit(sent); }
    else { sent = s.select(); s.commit(sent); s.removeSong(b1, s.songsOf(b1)[0].entryId, 'self'); }
    s.rollbackUnplayed(sent, { requeue: true });
    s.chooseSong(b1, more(), 'append');
    assert.equal(b1.readySerial, before, `removeFirst=${removeFirst}`);
    const order = s.readyView().map(x => x.name);
    assert.ok(order.indexOf('B1') < order.indexOf('S'), `removeFirst=${removeFirst}: ${order.join(' ')}`);
  }
});

// Relecture : un duo annulé ne rend l'échange de titre qu'à la personne dont
// le titre est parti, pas à l'invitée, qui commence une nouvelle attente.
test('duo annulé : l’invitée sans titre ne garde pas une ancienne attente', () => {
  const s = new Scheduler();
  const people = ['A', 'B', 'C', 'D'].map(t => s.join({ tableId: t, name: `${t}1`, headcount: 2 }));
  let n = 1;
  people.forEach(p => s.chooseSong(p, song(n++), 'append'));
  const play = () => { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); return sel; };
  const guest = s.people.get(play().ids[0]);
  assert.equal(s.songsOf(guest).length, 0);
  for (let i = 0; i < 3; i++) play();
  const owner = people.find(p => p.id !== guest.id);
  for (const p of people) if (p.id !== guest.id) s.chooseSong(p, song(n++), 'append');
  const duo = s.inviteDuet(owner, guest.id, song(n++));
  s.answerDuet(guest, true, duo.entryId);
  let sel = s.select();
  while (!sel.ids.includes(guest.id)) { s.commit(sel); s.songEnded(sel.ids); sel = s.select(); }
  s.commit(sel);
  s.rollbackUnplayed(sel, { requeue: true });
  assert.equal(guest.emptiedAt, undefined, 'l’invitée n’est pas en échange de titre');
  s.chooseSong(guest, song(n++), 'append');
  assert.equal(guest.readySerial, s.appearanceSerial, 'nouvelle attente pour l’invitée');
});

// Même règle quand l'invitée choisit son titre pendant l'envoi du duo.
test('duo annulé : l’invitée qui choisit un titre pendant l’envoi ne garde pas une ancienne attente', () => {
  const s = new Scheduler();
  const people = ['A', 'B', 'C', 'D'].map(t => s.join({ tableId: t, name: `${t}1`, headcount: 2 }));
  let n = 1;
  people.forEach(p => s.chooseSong(p, song(n++), 'append'));
  const play = () => { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); return sel; };
  const guest = s.people.get(play().ids[0]);
  for (let i = 0; i < 3; i++) play();
  const owner = people.find(p => p.id !== guest.id);
  for (const p of people) if (p.id !== guest.id) s.chooseSong(p, song(n++), 'append');
  const duo = s.inviteDuet(owner, guest.id, song(n++));
  s.answerDuet(guest, true, duo.entryId);
  let sel = s.select();
  while (!sel.ids.includes(guest.id)) { s.commit(sel); s.songEnded(sel.ids); sel = s.select(); }
  s.commit(sel);
  s.chooseSong(guest, song(n++), 'append');
  s.rollbackUnplayed(sel, { requeue: true });
  assert.equal(guest.readySerial, s.appearanceSerial);
});

// Relecture : une personne arrivée pendant un passage ensuite annulé
// n'attend pas depuis un passage qui n'existe plus.
test('passage annulé : une arrivée pendant ce passage n’attend pas depuis un passage disparu', () => {
  const { s, more } = twoTablesAndSolo();
  for (let i = 0; i < 9; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
  s.setHeadcount('C', 4);
  const sent = s.select(); s.commit(sent);
  const late = s.join({ tableId: 'C', name: 'X' });
  s.chooseSong(late, more(), 'append');
  s.rollbackUnplayed(sent, { requeue: true });
  assert.ok(late.readySerial <= s.appearanceSerial, `${late.readySerial} > ${s.appearanceSerial}`);
});

// Relecture : un passage passé dans KaraFun sans être chanté (titre non
// rendu) ; rechoisir un titre avant ou après l'annulation garde l'attente.
test('passage annulé, titre rechoisi avant ou après l’annulation : même attente', () => {
  for (const repickFirst of [true, false]) {
    const s = new Scheduler();
    const people = ['A', 'B', 'C', 'D'].map(t => s.join({ tableId: t, name: `${t}1`, headcount: 2 }));
    let n = 1;
    people.forEach(p => s.chooseSong(p, song(n++), 'append'));
    const play = () => { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); return sel; };
    const owner = s.people.get(play().ids[0]);
    play();
    s.chooseSong(owner, song(n++), 'append');
    const waitStart = owner.readySerial;
    play(); play();
    people.forEach(p => { if (!s.songsOf(p).length) s.chooseSong(p, song(n++), 'append'); });
    const sel = s.select();
    assert.equal(sel.ids[0], owner.id);
    s.commit(sel);
    if (repickFirst) s.chooseSong(owner, song(n++), 'append');
    s.rollbackUnplayed(sel, { requeue: true });
    if (!repickFirst) s.chooseSong(owner, song(n++), 'append');
    assert.equal(owner.readySerial, waitStart, `rechoisi ${repickFirst ? 'avant' : 'après'} l’annulation`);
  }
});

// Relecture : un duo noté sans passage connu ajoute un passage au compteur ;
// le retirer le rend, et personne n'attend depuis un passage disparu.
test('duo noté puis retiré sans passage connu : début d’attente ramené au compteur', () => {
  const s = new Scheduler();
  const [a, b, c] = ['A', 'B', 'C'].map(t => { s.setHeadcount(t, 2); return s.join({ tableId: t, name: t }); });
  s.chooseSong(a, song(1));
  const sel = { song: { entryId: 'inconnu' } };
  s.staffCountPartner(a.id, b.id, sel);
  s.chooseSong(c, song(2));
  assert.equal(c.readySerial, s.appearanceSerial);
  s.staffUncountPartner(sel.staffDuo, sel, []);
  assert.ok((c.readySerial || 0) <= s.appearanceSerial, `${c.readySerial} > ${s.appearanceSerial}`);
});

// Relecture : un titre retiré pendant qu'un duo noté sans passage connu
// compte un passage reste un échange quand le bar retire ce duo.
test('duo noté puis retiré sans passage connu : un échange de titre fait entre-temps est gardé', () => {
  const s = new Scheduler();
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(t => { s.setHeadcount(t, 2); return s.join({ tableId: t, name: t }); });
  s.chooseSong(a, song(1)); s.chooseSong(c, song(2));
  const first = s.select(); s.commit(first); s.songEnded(first.ids);
  assert.deepEqual(first.names, ['A']);
  const before = c.readySerial;
  const sel = { song: { entryId: 'inconnu' } };
  s.staffCountPartner(d.id, b.id, sel); // D n'a jamais chanté : le duo ajoute un passage
  assert.equal(s.appearanceSerial, 2);
  s.removeSong(c, c.song.entryId);
  s.staffUncountPartner(sel.staffDuo, sel, []);
  s.chooseSong(c, song(3));
  assert.equal(c.readySerial, before);
});

// Relecture : un titre retiré faute de « Je suis là » (trois fois manqué)
// n'est pas un échange ; le titre rechoisi commence une nouvelle attente.
test('titre retiré faute de présence : le titre suivant commence une nouvelle attente', () => {
  const { s, more } = twoTablesAndSolo();
  for (let i = 0; i < 9; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
  const solo = [...s.people.values()].find(p => p.name === 'S');
  s.removeSong(solo, s.songsOf(solo)[0].entryId, 'presence-max');
  s.chooseSong(solo, more(), 'append');
  assert.equal(solo.readySerial, s.appearanceSerial);
});

// Soirée d'essai du 27 décembre 2026 : le journal disait « Théo a retiré une
// chanson » alors que c'était l'application.
test('titre retiré faute de présence : le journal ne dit pas que la personne l’a retiré', () => {
  const s = new Scheduler();
  const theo = s.join({ tableId: '1', name: 'Théo', headcount: 1 });
  s.chooseSong(theo, { songId: 1, title: 'Un', artist: 'A' });
  assert.equal(s.skipUnconfirmed(theo.id, 1).removed, true);
  const said = s.log.map(line => line.msg).join('\n');
  assert.doesNotMatch(said, /Théo a retiré/);
  assert.match(said, /Théo n'a pas confirmé sa présence 1 fois : « Un » est retiré/);
});

// Relecture : retrait faute de « Je suis là » alors qu'un autre titre attend
// dans la liste : ce titre commence lui aussi une nouvelle attente.
test('titre retiré faute de présence avec une liste : le titre suivant commence une nouvelle attente', () => {
  const s = new Scheduler();
  s.setHeadcount('A', 6); s.setHeadcount('B', 6);
  const solo = s.join({ tableId: 'Comptoir', name: 'S' });
  const people = ['A1', 'B1', 'A2', 'B2', 'S', 'A3', 'B3', 'A4', 'B4'].map(name => name === 'S' ? solo : s.join({ tableId: name[0], name }));
  let n = 1;
  for (const p of people) for (let k = 0; k < (p === solo ? 3 : 2); k++) s.chooseSong(p, song(n++), 'append');
  for (let i = 0; i < 9; i++) { const sel = s.select(); s.commit(sel); s.songEnded(sel.ids); }
  for (let i = 0; i < 3; i++) s.skipUnconfirmed(solo.id, 3);
  assert.equal(s.songsOf(solo).length, 1);
  assert.equal(Math.max(solo.lastAppearanceTurn || 0, solo.readySerial || 0), s.appearanceSerial);
});

// Relecture : un passage annulé puis rendu laisse un repère d'échange ; un
// retrait faute de « Je suis là » l'efface, le titre rechoisi recommence.
test('passage rendu puis retiré faute de présence : le titre rechoisi commence une nouvelle attente', () => {
  const s = new Scheduler();
  const [bob, alice, carl] = ['B', 'A', 'C'].map(t => { s.setHeadcount(t, 2); return s.join({ tableId: t, name: t }); });
  s.chooseSong(bob, song(1)); s.chooseSong(alice, song(2)); s.chooseSong(carl, song(3));
  const first = s.select(); s.commit(first); s.songEnded(first.ids);
  let sel = s.select();
  while (sel.ids[0] !== alice.id) { s.commit(sel); s.songEnded(sel.ids); sel = s.select(); }
  s.commit(sel);
  s.requeueUnplayed(sel);
  assert.equal(s.songsOf(alice).length, 1, 'titre rendu');
  s.skipUnconfirmed(alice.id, 1);
  assert.equal(alice.emptiedAt, undefined);
  s.chooseSong(alice, song(4));
  assert.equal(alice.readySerial, s.appearanceSerial);
});
