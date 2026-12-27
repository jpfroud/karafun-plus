'use strict';
// Serveur réel (contexte isolé, faux pont KaraFun, horloge simulée) : une
// personne muette ne laisse plus la scène vide, et personne n'y perd sa place.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { server } = require('./scene-vide');
const { root, plain } = { root: require('node:path').join(__dirname, '..'), plain: value => JSON.parse(JSON.stringify(value)) };

const END = Number(/PRESENCE_END_MS = (\d+)/.exec(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server.js'), 'utf8'))[1]) / 1000;

function night(t, names, { table = i => String(i + 1), asking = true } = {}) {
  const f = server(root);
  t.after(() => f.close());
  let id = 0;
  const bridge = { ready: true, connected: true, queue: [], status: { state: 'idle' }, permissions: {},
    add(songId, singer) { this.queue.push({ queueId: `k${++id}`, songId, singer, title: `Titre ${songId}` }); },
    play() {}, next() {}, remove(queueId) { this.queue = this.queue.filter(item => item.queueId !== queueId); }, snapshot() { return null; } };
  f.setBridge(bridge);
  Object.assign(f.settings, { auto: true, autoPlay: false, pushDelaySec: 0, presenceGraceSec: 30, presenceMaxSkips: 3 });
  f.sched.opts.requirePresence = asking;
  const people = names.map((name, i) => f.sched.join({ tableId: table(i), name, headcount: 5 }));
  people.forEach((p, i) => { f.clock.now += 1000; f.sched.chooseSong(p, { songId: 101 + i, title: `Titre ${name(p)}` }); });
  function name(p) { return p.name; }
  const run = (sec, step = 1) => { for (let s = 0; s < sec; s += step) { f.clock.now += step * 1000; f.sync(); } };
  f.sync();
  return Object.assign(f, { bridge, people, run,
    asked: () => plain(f.staffState().presencePending),
    order: () => f.sched.presenceView().filter(v => !v.future).map(v => v.name),
    sent: () => bridge.queue.map(item => item.songId),
    skips: () => people.map(p => f.sched.presenceSkipsOf(p)),
    phone: p => { const s = f.publicState(p, p.tableId, new Set([p.id])); return s.tablePeople.find(row => row.id === p.id); },
    play() { bridge.status = { state: 'playing', current: { ...bridge.queue[0] } }; run(1); },
    end() { bridge.queue.shift(); bridge.status = { state: 'idle' }; run(1); } });
}

// L'option est décochée d'origine : tout ce fichier ne vaut que cochée.
test('option décochée : aucune question, aucun délai, l’ordre de la file', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan'], { asking: false });
  const order = ['Ana', 'Bob', 'Cid', 'Dan'];
  assert.deepEqual(f.sent(), [101], 'le premier titre part dès la première synchronisation');
  for (const [i, p] of f.people.entries()) {
    assert.match(f.bridge.queue[0].singer, new RegExp(`^${order[i]} `));
    const quiet = () => {
      const s = plain(f.staffState());
      assert.deepEqual([s.presencePending, s.presenceHere], [[], undefined]);
      assert.ok(s.queue.every(line => !line.waitingPresence));
      for (const q of f.people) assert.deepEqual(['needConfirm', 'presenceAsk', 'presenceEarly', 'presenceNow'].map(k => f.phone(q)[k] || null), [null, null, null, null]);
    };
    quiet(); f.play(); f.run(1); quiet();
    if (i < 3) assert.equal(f.sent()[1], 102 + i, 'la suivante part pendant la chanson');
    f.run(230, 5); quiet();
    f.bridge.queue.shift(); f.bridge.status = { state: 'idle' }; f.run(1);
    assert.equal(p.sung, 1);
  }
  assert.deepEqual(f.skips(), [0, 0, 0, 0]);
});

test('option décochée pendant une demande : la file enchaîne aussitôt, et personne n’est compté absent ensuite', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid']);
  const [ana, bob] = f.people;
  f.run(12); f.confirmPresence(bob); f.run(1); f.play();
  f.settings.pushDelaySec = 40; // Ana n'est envoyée qu'après la fin de son ancien délai
  f.sched.opts.requirePresence = false; f.sched.clearPresenceRetries(); // POST /api/staff/settings
  f.run(35);
  assert.deepEqual([f.asked(), f.sched.presenceSkipsOf(ana)], [[], 0]);
  assert.equal(f.sched.reservedNext.personId, ana.id, 'annoncée juste après, elle le reste');
  f.run(10);
  assert.deepEqual(f.sent(), [102, 101], 'Ana part sans question');
});

test('plus rien ne peut partir : la personne laissée derrière n’est ni demandée ni comptée absente', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid']);
  const [ana, bob] = f.people;
  f.run(12); f.confirmPresence(bob); f.run(1); f.play();
  assert.deepEqual(f.asked(), ['Ana']);
  f.settings.auto = false;
  f.run(40);
  assert.deepEqual([f.asked(), f.sched.presenceSkipsOf(ana)], [['Ana'], 0], 'envoi arrêté par le bar : son délai attend');
  f.settings.auto = true;
  f.settings.closingAt = f.clock.now + 60000;
  f.run(60, 5);
  assert.deepEqual(f.asked(), []);
  assert.equal(f.sched.presenceSkipsOf(ana), 0);
});

test('scène vide, quatre silencieux : une personne de plus toutes les dix secondes, quatre au plus ; la première qui répond chante', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan', 'Eve', 'Flo']);
  const [ana, , , , eve] = f.people;
  assert.deepEqual(f.asked(), ['Ana'], 'une seule demande au départ');
  f.run(9);
  assert.deepEqual(f.asked(), ['Ana']);
  f.run(1);
  assert.deepEqual(f.asked(), ['Ana', 'Bob']);
  f.run(10);
  assert.deepEqual(f.asked(), ['Ana', 'Bob', 'Cid']);
  assert.deepEqual(f.skips(), [0, 0, 0, 0, 0, 0], 'personne n’est absent avant trente secondes');
  f.run(10);
  assert.equal(f.sched.presenceSkipsOf(ana), 1, 'Ana, muette trente secondes, est comptée absente, une fois');
  assert.ok(f.asked().length <= 4 && f.asked().includes('Dan'));
  for (let k = 0; k < 10; k++) { f.run(1); assert.ok(f.asked().length <= 4, 'quatre demandes au plus'); }
  assert.ok(f.asked().includes('Eve'));
  f.confirmPresence(eve);
  f.run(1);
  assert.deepEqual(f.sent(), [105], 'Eve chante aussitôt, 41 s après la première demande et non 2 min 30');
  f.play();
  assert.equal(f.order()[0], 'Ana', 'Ana repasse juste après');
  assert.deepEqual(f.order().slice(1), ['Bob', 'Cid', 'Dan', 'Flo'], 'les autres gardent leur ordre');
});

test('réponse tardive : passée avant ses trente secondes, elle chante juste après, sans absence comptée', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid']);
  const [ana, bob] = f.people;
  f.run(12);
  assert.equal(f.phone(bob).presenceEarly, true, 'Bob sait qu’il peut passer plus tôt');
  assert.equal(f.phone(ana).presenceEarly, undefined);
  f.confirmPresence(bob);
  f.run(1);
  assert.deepEqual(f.sent(), [102]);
  assert.equal(f.phone(ana).needConfirm, true, 'la demande d’Ana reste ouverte');
  f.run(10);
  f.confirmPresence(ana);
  f.run(20);
  assert.deepEqual(f.skips(), [0, 0, 0]);
  f.play(); f.run(1);
  assert.deepEqual(f.sent(), [102, 101], 'Ana part juste après Bob, avant Cid');
});

test('toujours muette au bout de ses trente secondes : une absence, et la demande suivante sonne de nouveau', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid']);
  const [ana, bob] = f.people;
  f.run(12);
  const first = f.phone(ana).presenceAsk;
  f.confirmPresence(bob);
  f.run(1); f.play();
  const second = f.phone(ana).presenceAsk;
  assert.notEqual(second, first);
  f.run(16);
  assert.equal(f.sched.presenceSkipsOf(ana), 1, 'comptée pendant la chanson de Bob, trente secondes après sa demande');
  assert.equal(f.phone(ana).presenceAsk, second, 'une seule sonnerie de plus, pas deux');
  assert.equal(f.sched.reservedNext.personId, ana.id, 'toujours la prochaine');
  f.run(60, 5);
  assert.equal(f.sched.presenceSkipsOf(ana), 1, 'rien de plus tant que la scène est occupée');
});

test('deux réponses à la fois : la mieux placée chante, l’autre garde sa place et n’est plus dérangée', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  const [, bob, cid] = f.people;
  f.run(21);
  f.sched.confirm(cid); f.sched.confirm(bob);
  f.run(1);
  assert.deepEqual(f.sent(), [102]);
  f.play();
  assert.deepEqual(f.order(), ['Ana', 'Cid', 'Dan']);
  assert.deepEqual(f.skips(), [0, 0, 0, 0]);
});

test('silencieuse pendant une chanson : la suivante est demandée à l’approche de la fin et enchaîne après le délai de la première', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  const [ana, bob, cid] = f.people;
  f.confirmPresence(ana); f.run(1); f.play();
  f.run(60, 5);
  assert.deepEqual(f.asked(), ['Bob'], 'loin de la fin : une seule demande');
  f.run(180, 5);
  assert.deepEqual(f.asked(), ['Bob', 'Cid'], 'proche de la fin : Cid aussi, pas Dan');
  f.confirmPresence(cid); f.run(1);
  assert.deepEqual(f.sent(), [101], 'rien ne part tant que Bob peut répondre');
  const asked = f.phone(bob).presenceAsk;
  f.end(); f.run(1);
  assert.deepEqual(f.sent(), [], 'chanson finie : Bob garde quelques secondes, même si Cid est là');
  assert.equal(f.phone(bob).presenceNow, true);
  assert.notEqual(f.phone(bob).presenceAsk, asked, 'son téléphone sonne une seconde fois');
  f.run(END - 3);
  assert.deepEqual(f.sent(), []);
  f.run(2);
  assert.deepEqual(f.sent(), [103], 'toujours muet : Cid part');
  assert.deepEqual(f.skips(), [0, 0, 0, 0]);
  f.play();
  assert.deepEqual(f.order(), ['Bob', 'Dan']);
  assert.equal(bob.sung, 0);
});

test('la première répond pendant son délai de fin de chanson : elle chante, la seconde garde sa place', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  const [ana, bob, cid] = f.people;
  f.confirmPresence(ana); f.run(1); f.play();
  f.run(240, 5);
  f.confirmPresence(cid); f.run(1);
  f.end(); f.run(END - 3);
  f.confirmPresence(bob); f.run(1);
  assert.deepEqual(f.sent(), [102]);
  assert.deepEqual(f.skips(), [0, 0, 0, 0]);
  assert.deepEqual(f.order(), ['Cid', 'Dan']);
});

test('doublée faute de réponse : elle revient juste après, avant les premiers passages arrivés depuis, sans absence comptée', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid']);
  const [ana, bob, cid] = f.people;
  // Chacun chante une fois, puis choisit un second titre.
  for (const p of [ana, bob, cid]) {
    f.confirmPresence(p); f.run(1); f.play(); f.run(200, 5);
    f.sched.chooseSong(p, { songId: 201 + f.people.indexOf(p), title: `Encore ${p.name}` });
    if (p !== cid) { f.end(); f.run(1); }
  }
  assert.equal(f.order()[0], 'Ana', 'la prochaine, à son second passage');
  const fresh = ['Eve', 'Flo', 'Gus', 'Hal', 'Ida'].map((name, i) => {
    const p = f.sched.join({ tableId: String(5 + i), name, headcount: 5 });
    f.sched.chooseSong(p, { songId: 501 + i, title: name });
    return p;
  });
  f.run(1);
  const [head, next] = f.sched.presenceView().map(v => f.sched.people.get(v.ids[0]));
  assert.equal(head.id, ana.id);
  assert.ok(fresh.includes(next));
  f.sched.confirm(next);
  f.end(); f.run(END + 1);
  assert.match(f.bridge.queue[0].singer, new RegExp(`^${next.name} `), 'Ana s’est tue : quelqu’un d’autre chante');
  f.play();
  assert.equal(f.order()[0], 'Ana', 'juste après, avant les autres nouveaux');
  f.confirmPresence(ana); f.end(); f.run(1);
  assert.match(f.bridge.queue[0].singer, /^Ana /);
  assert.equal(f.sched.presenceSkipsOf(ana), 0);
});

test('la première répond avant la fin : elle chante, la seconde garde sa place', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  const [ana, bob, cid] = f.people;
  f.confirmPresence(ana); f.run(1); f.play();
  f.run(240, 5);
  f.confirmPresence(cid); f.confirmPresence(bob); f.run(1);
  assert.deepEqual(f.sent(), [101, 102]);
  assert.deepEqual(f.asked(), []);
  assert.deepEqual(f.order(), ['Cid', 'Dan']);
});

test('duo interrogé en second : la réponse de l’invitée suffit', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid'], { table: i => i ? '2' : '1' });
  const [, bob, cid] = f.people;
  f.sched.removeSong(bob, bob.song.entryId); f.sched.removeSong(cid, cid.song.entryId);
  f.sched.inviteDuet(bob, cid.id, { songId: 301, title: 'Duo' });
  f.run(12);
  assert.deepEqual(f.asked().sort(), ['Ana', 'Bob', 'Cid']);
  f.confirmPresence(cid); f.run(1);
  assert.deepEqual(f.sent(), [301]);
});

test('« Pas prêt » : la personne qui repousse n’est pas demandée en second', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  const [ana, bob] = f.people;
  f.deferTurn(ana, 1); f.run(1);
  assert.deepEqual(f.asked(), ['Bob']);
  f.run(45);
  assert.ok(!f.asked().includes('Ana'), 'Ana a dit « Pas prêt »');
  assert.equal(f.sched.presenceSkipsOf(ana), 0);
  assert.equal(f.sched.isDeferred(ana), true);
  assert.equal(bob.withdrawnAt || 0, 0);
});

test('priorité du bar : seule sa personne est demandée, comme avant', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  const cid = f.people[2];
  f.sched.staffMove(cid.id, 0); f.run(1);
  assert.deepEqual(f.asked(), ['Cid']);
  f.run(25);
  assert.deepEqual(f.asked(), ['Cid'], 'le geste du bar tient trente secondes');
  assert.equal(f.sched.presenceSkipsOf(cid), 0);
});

test('un téléphone qui porte plusieurs personnes : chacune sa demande, la réponse ne vaut que pour elle', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid'], { table: () => '1' });
  const [ana, bob] = f.people;
  f.run(12);
  const rows = f.publicState(ana, '1', new Set(f.people.map(p => p.id))).tablePeople.filter(row => row.needConfirm);
  assert.deepEqual(plain(rows.map(row => [row.name, !!row.presenceEarly])), [['Ana', false], ['Bob', true]]);
  assert.notEqual(rows[0].presenceAsk, rows[1].presenceAsk);
  f.confirmPresence(bob); f.run(1);
  assert.equal(f.sched.confirmedForTurn([ana.id]), false);
  assert.deepEqual(f.sent(), [102]);
});

test('personne ne répond : les absences ne vont pas plus vite qu’avant', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  f.run(140);
  assert.deepEqual(f.skips(), [1, 1, 1, 1], 'avant, la deuxième absence d’Ana venait après 2 min 30');
  f.run(300);
  assert.ok(f.people.some(p => p.maybeGone), 'et le bar est toujours prévenu');
});

test('la personne qui vient de chanter n’est pas rappelée plus tôt qu’avant', t => {
  const f = night(t, ['Ana', 'Bob']);
  const [ana] = f.people;
  f.sched.chooseSong(ana, { songId: 201, title: 'Encore' }, 'append');
  f.confirmPresence(ana); f.run(1); f.play(); f.run(240, 5); f.end();
  f.run(20);
  assert.deepEqual(f.asked(), ['Bob']);
});

test('le bar voit qui est demandé et qui a répondu ; demandes notées une fois au journal', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  f.confirmPresence(f.people[0]); f.run(1); f.play();
  f.run(240, 5);
  f.confirmPresence(f.people[2]);
  const s = plain(f.staffState());
  assert.deepEqual([s.presencePending, s.presenceHere], [['Bob'], ['Cid']]);
  assert.deepEqual(s.queue.filter(line => line.waitingPresence).map(line => line.name), ['Bob']);
});

test('redémarrage pendant une demande : la place laissée derrière est gardée ; une sauvegarde d’avant, avec son compteur retiré, se relit', t => {
  const { Scheduler } = require('../scheduler');
  const { TableAccess } = require('../table-access');
  const { snapshotNight, restoreNight } = require('../night-state');
  const f = night(t, ['Ana', 'Bob', 'Cid', 'Dan']);
  const [ana, bob, cid] = f.people;
  f.run(12);
  f.sched.confirm(cid);
  f.sched.letPresentPass(ana.id, cid.id);
  bob.held = 1; // compteur de « recule de 3 places », dans les sauvegardes jusqu'à la v4.9.0
  const access = new TableAccess();
  for (const id of f.sched.tables.keys()) access.issue(id);
  const saved = plain(snapshotNight({ scheduler: f.sched, settings: f.settings, access }));
  const again = new Scheduler({ requirePresence: true });
  restoreNight(saved, { scheduler: again, access: new TableAccess(), settings: {} });
  assert.equal(again.select().ids[0], cid.id);
  assert.deepEqual(again.presenceView().map(v => v.name), ['Cid', 'Ana', 'Bob', 'Dan']);
  assert.equal(again.presenceSkipsOf(again.people.get(ana.id)), 0);
  // Relancé scène vide : la file redemande depuis le début, sans rien compter.
  const g = night(t, ['Ana', 'Bob', 'Cid']);
  g.run(5);
  assert.deepEqual(g.skips(), [0, 0, 0]);
});

test('soliste déplacé par le bar que personne ne gère au téléphone : jamais compté absent, jamais bloquant', t => {
  const f = night(t, ['Ana', 'Bob', 'Cid']);
  const ana = f.people[0];
  f.sched.table(ana.tableId, false).individual = true;
  ana.movedFrom = { table: '9' };
  f.run(200);
  assert.equal(f.sched.presenceSkipsOf(ana), 0);
  assert.equal(f.sched.songsOf(ana).length, 1);
  f.confirmPresence(f.people[1]); f.run(1);
  assert.deepEqual(f.sent(), [102]);
});

test('au téléphone : la seconde personne lit qu’elle peut chanter plus tôt', () => {
  const alerts = require('../public/alerts');
  const words = lang => alerts.wording(alerts.translator(require('../public/client-i18n').CLIENT_TRANSLATIONS.en, () => lang));
  const item = early => ({ kind: 'presence', person: { name: 'Bob', ...(early ? { presenceEarly: true } : {}) } });
  assert.equal(words('fr').askingNotice(item(true)).title, 'Bob peut chanter plus tôt\u00a0?');
  assert.equal(words('en').askingNotice(item(true)).title, 'Can Bob sing sooner?');
  assert.equal(words('fr').askingNotice(item(false)).title, 'C’est bientôt au tour de Bob\u00a0!');
});
