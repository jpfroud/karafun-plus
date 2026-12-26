'use strict';
// Réglages de KaraFun activés ou désactivés par erreur (demande du 25 décembre
// 2026) : ce que la file en conclut, et ses retraits quand KaraFun les refuse.
// Le vrai pont (karafun.js) parle au faux KaraFun par un vrai WebSocket ;
// server.js tourne dans un bac à sable `vm` (--demo, aucun port ouvert).
const assert = require('node:assert/strict');
const { test: nodeTest } = require('node:test');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { KaraFunBridge } = require('../karafun');
const { startFakeKaraFun } = require('../fake-karafun');

const test = (name, fn) => nodeTest(name, { timeout: 30000 }, fn);
const CODE = '123456';
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));
const plain = value => JSON.parse(JSON.stringify(value));
const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const until = async (check, what, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`délai dépassé : ${what}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

function harness() {
  const entry = source.lastIndexOf('main().catch(');
  assert.ok(entry > 0, 'point d’entrée du serveur introuvable');
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, renameSync() {},
    readdirSync() { return []; }, unlinkSync() {} };
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [process.argv[0], path.join(root, 'server.js'), '--demo'];
  const context = { require: name => name === 'fs' ? quietFs : fromServer(name), __dirname: root, process: fixtureProcess,
    console: { ...console, log() {} }, Buffer, URL,
    setTimeout: () => ({ unref() {} }), clearTimeout() {}, setImmediate, AbortSignal };
  vm.runInNewContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, settings, journal, sync, staffState, handlers, deferTurn,
      tracked: () => tracked, battle: () => battleVote.automation, setBridge: b => { bridge = b; } };
  `, context, { filename: 'server.js' });
  const f = context.fixture;
  f.settings.auto = false;
  f.settings.autoPlay = false;
  f.journal.start({ rules: {} });
  f.events = type => f.journal.current.events.filter(e => e.ev === type).map(plain);
  f.notes = () => f.sched.log.map(line => line.msg);
  f.call = async (route, body) => plain(await f.handlers[route]({}, {}, body));
  return f;
}

// Pont connecté au faux KaraFun ; `rotation` et `admin` changent un réglage
// dans KaraFun, comme le bar, et attendent que la file l'ait reçu.
async function linked(t, f = null) {
  const port = await freePort();
  const kf = await startFakeKaraFun({ port, code: CODE, songSeconds: 600, autoplay: false });
  t.after(() => kf.close());
  const bridge = new KaraFunBridge({ bases: [kf.base] });
  t.after(() => bridge.disconnect());
  bridge.connect(CODE);
  await until(() => bridge.ready && bridge.permissions && bridge.preferences, 'pont prêt, réglages reçus');
  f?.setBridge(bridge);
  return { kf, bridge,
    rotation: async (on, order) => {
      const before = bridge.permissions;
      kf.setPreferences({ singerRotation: on }, order);
      await until(() => bridge.preferences.singerRotation === on && bridge.permissions !== before, `rotation ${on}`);
    },
    admin: async (on, open) => {
      const before = bridge.permissions;
      kf.setAdmin(on, open);
      await until(() => bridge.permissions !== before, `administrateur ${on}`);
    } };
}
// Ce que la page du bar lira une fois les messages posés.
const issues = bridge => { const list = bridge.settingsIssues(Date.now() + 5000); return list && plain(list); };
const keys = bridge => issues(bridge)?.map(issue => issue.key);

const TURN_OFF = 'Au-dessus de la file de KaraFun, ouvre la liste et choisis « Désactiver la rotation des chanteurs ».';
const REFUSED = `KaraFun refuse de retirer ce titre : la « Rotation des chanteurs » est activée. ${TURN_OFF}`;

// ---------------------------------------------------------------- ce que la file conclut des réglages
test('« Rotation des chanteurs » activée : signalée, sans accuser la file ni les invités, dans les deux ordres des messages', async t => {
  const { bridge, rotation } = await linked(t);
  assert.deepEqual(issues(bridge), [], 'fiche de réglages respectée : aucune alerte');
  for (const rightsFirst of [false, true]) {
    const order = rightsFirst ? 'droits d’abord' : 'préférences d’abord';
    await rotation(true, { rightsFirst });
    assert.deepEqual(issues(bridge), [{ key: 'rotation' }], order);
    await rotation(false, { rightsFirst });
    assert.deepEqual(issues(bridge), [], `${order} : coupée, plus d’alerte ni de relevé faussé`);
  }
});

test('file pas administrateur : signalée avec ce qu’elle ne peut pas faire, et les droits laissés aux invités', async t => {
  const { bridge, admin, rotation } = await linked(t);
  const refused = ['ajouter des titres', 'modifier la file', 'commander la lecture', 'régler les volumes'];
  await admin(false);
  assert.deepEqual(issues(bridge), [{ key: 'admin', refused }], 'invités limités à « Voir la file d’attente »');
  await admin(false, { sendPhotos: true, managePlayback: true });
  const seenAt = Date.now();
  const list = issues(bridge);
  assert.ok(Math.abs(list[1].seenAt - seenAt) < 2000, 'heure du relevé');
  assert.deepEqual(list.map(({ seenAt: _, ...issue }) => issue), [
    { key: 'admin', refused: ['ajouter des titres', 'modifier la file', 'régler les volumes'] },
    { key: 'guests', rights: ['commander la lecture', 'envoyer des photos'], hidden: false }]);
  // Rotation activée entre-temps : la file n'est toujours pas administrateur, le refus de « Gérer la file » ne dit plus rien.
  bridge.settingsIssues(Date.now() + 5000);
  await rotation(true);
  assert.deepEqual(issues(bridge).filter(issue => issue.key !== 'guests'), [{ key: 'rotation' },
    { key: 'admin', refused: ['ajouter des titres', 'régler les volumes'] }]);
  await rotation(false);
  await admin(true);
  assert.equal(keys(bridge).includes('admin'), false, 'cochée dans « Participants » : l’alerte part');
});

test('« Demander les options » décochée : signalée ; plusieurs réglages faux : le plus grave d’abord', async t => {
  const { kf, bridge, rotation, admin } = await linked(t);
  const ask = async on => { kf.setPreferences({ askOptions: on }); await until(() => bridge.preferences.askOptions === on, `options ${on}`); };
  await ask(false);
  assert.deepEqual(issues(bridge), [{ key: 'askOptions' }]);
  await admin(false);
  await rotation(true);
  assert.deepEqual(keys(bridge), ['rotation', 'admin', 'askOptions']);
  await rotation(false);
  await admin(true);
  await ask(true);
  assert.deepEqual(issues(bridge), []);
  // KaraFun fermé : ses réglages ne sont plus connus.
  await rotation(true);
  kf.close();
  await until(() => !bridge.ready, 'KaraFun perdu');
  assert.equal(issues(bridge), null);
  assert.equal(bridge.connectionState().remoteOff, true, 'fermé ou télécommande coupée : le bar sait où cliquer');
});

// ---------------------------------------------------------------- retraits
test('retrait : confirmé quand le titre est sorti de la file de KaraFun, refusé avec la raison', async t => {
  const { kf, bridge, rotation, admin } = await linked(t);
  kf.manualAdd(70002, 'Bar');
  kf.manualAdd(70003, 'Bar');
  await until(() => bridge.queue.length === 2, 'deux titres');
  const [first, second] = bridge.queue.map(item => item.queueId);
  assert.deepEqual(await bridge.remove(first), { ok: true });
  assert.deepEqual(bridge.queue.map(item => item.queueId), [second], 'sorti avant l’annonce');
  assert.deepEqual(await bridge.remove(first), { ok: true }, 'déjà sorti : KaraFun répond pareil');
  await rotation(true);
  assert.deepEqual(bridge.queueRefusal(), { why: 'la « Rotation des chanteurs » est activée', fix: TURN_OFF });
  assert.deepEqual(await bridge.remove(second), { ok: false, reason: 'refused',
    why: 'la « Rotation des chanteurs » est activée', message: REFUSED });
  assert.deepEqual(bridge.queue.map(item => item.queueId), [second]);
  await rotation(false);
  await admin(false);
  assert.equal((await bridge.remove(second)).message, `KaraFun refuse de retirer ce titre : ${bridge.username} n’est pas administrateur. ` +
    `Dans KaraFun, clique sur « Télécommande », ouvre « Participants » et coche ${bridge.username}.`);
  await admin(true);
  assert.equal(bridge.queueRefusal(), null);
  const lost = bridge.remove(second);
  bridge.disconnect();
  assert.equal((await lost).reason, 'lost', 'connexion perdue avant la réponse');
  assert.throws(() => bridge.remove(second), /Pas connecté à KaraFun/);
});

test('« Retirer » de la page du bar : annoncé une fois confirmé, jamais quand KaraFun refuse', async t => {
  const f = harness();
  const { kf, bridge, rotation } = await linked(t, f);
  kf.manualAdd(70002, 'Bar');
  await until(() => bridge.queue.length === 1, 'titre dans KaraFun');
  const { queueId } = bridge.queue[0];
  await rotation(true);
  await assert.rejects(f.call('POST /api/staff/kf', { action: 'remove', queueId }), { message: REFUSED });
  assert.equal(kf.state().queue.length, 1, 'le titre reste dans KaraFun');
  await rotation(false);
  assert.deepEqual(await f.call('POST /api/staff/kf', { action: 'remove', queueId }), { ok: true });
  assert.deepEqual([kf.state().queue, bridge.queue], [[], []], 'annoncé après sa sortie de la file');
});

// Titre suivant de la file, envoyé pour de vrai au faux KaraFun, puis suivi.
async function loadNext(f, bridge) {
  const sel = f.sched.select();
  f.sched.commit(sel);
  const known = bridge.queue.map(item => item.queueId);
  const added = () => bridge.queue.find(item => !known.includes(item.queueId));
  bridge.add(sel.song.songId, sel.label, 99999, {});
  await until(added, 'titre chargé dans KaraFun');
  const tr = { queueId: added().queueId, sel, addedAt: Date.now(), startedAt: null };
  f.tracked().push(tr);
  f.sync();
  return tr;
}
function singers(f, names) {
  return names.map((name, i) => {
    const p = f.sched.join({ tableId: String(i + 1), name, headcount: 2 });
    f.sched.chooseSong(p, { songId: 70010 + i, title: `Titre ${name}`, artist: 'Artiste' });
    return p;
  });
}

test('« Absent » refusé par KaraFun : le titre reste à chanter, sans absence comptée ; accepté, il revient à la personne', async t => {
  const f = harness();
  const { bridge, rotation } = await linked(t, f);
  singers(f, ['Léa', 'Tom', 'Zoé']);
  const tr = await loadNext(f, bridge);
  const person = f.sched.people.get(tr.sel.ids[0]);
  await rotation(true);
  await assert.rejects(f.call('POST /api/staff/kf', { action: 'absent', queueId: tr.queueId }), { message: REFUSED });
  assert.equal(!!tr.absent, false, 'titre de nouveau à chanter');
  assert.deepEqual(f.events('staff.absent'), []);
  assert.ok(f.notes().includes(`« ${tr.sel.song.title} » (${tr.sel.label}) reste dans KaraFun, qui refuse de le retirer : la « Rotation des chanteurs » est activée.`),
    f.notes().join(' | '));
  await rotation(false);
  assert.deepEqual(await f.call('POST /api/staff/kf', { action: 'absent', queueId: tr.queueId }), { ok: true });
  f.sync();
  assert.deepEqual(f.events('staff.absent').map(e => e.entryId), [tr.sel.song.entryId]);
  assert.equal(person.song.entryId, tr.sel.song.entryId, 'son titre lui revient');
});

test('« Retirer la sélection » : seuls les retraits confirmés sont comptés', async t => {
  const f = harness();
  const { bridge, rotation } = await linked(t, f);
  const [lea, tom] = singers(f, ['Léa', 'Tom']);
  const tr = await loadNext(f, bridge);
  const waiting = tr.sel.ids[0] === lea.id ? tom : lea;
  const items = [{ personId: waiting.id, entryId: waiting.song.entryId }];
  await rotation(true);
  assert.deepEqual(await f.call('POST /api/staff/remove-many', { items, queueIds: [tr.queueId] }), { ok: true, removed: 1, skipped: 1,
    message: '1 titre retiré ; 1 ignoré (KaraFun refuse : la « Rotation des chanteurs » est activée).' });
  assert.equal(bridge.queue.length, 1);
  await rotation(false);
  // Soirée reprise sans code de KaraFun : rien n'en sort, et le bar le sait.
  f.setBridge(null);
  assert.equal((await f.call('POST /api/staff/remove-many', { queueIds: [tr.queueId] })).message, '0 titre retiré ; 1 ignoré (KaraFun non connecté).');
  f.setBridge(bridge);
  assert.deepEqual(await f.call('POST /api/staff/remove-many', { queueIds: [tr.queueId] }),
    { ok: true, removed: 1, skipped: 0, message: '1 titre retiré.' });
  assert.deepEqual(bridge.queue, []);
});

test('gestes qui sortiraient un titre de KaraFun : refusés d’avance pendant la rotation, rien n’est annoncé ni changé', async t => {
  const f = harness();
  const { kf, bridge, rotation } = await linked(t, f);
  singers(f, ['Léa', 'Tom', 'Zoé']);
  const stage = await loadNext(f, bridge);
  bridge.play();
  await until(() => bridge.status.state === 'playing', 'premier titre lancé');
  f.sync();
  const tr = await loadNext(f, bridge);
  const [singer, next] = [stage, tr].map(item => f.sched.people.get(item.sel.ids[0]));
  const last = [...f.sched.people.values()].find(p => p !== singer && p !== next);
  f.settings.auto = true;
  assert.equal(f.staffState().priorityPull?.queueId, tr.queueId, 'sans la rotation, le retrait est proposé');
  await rotation(true);
  assert.equal(f.staffState().priorityPull, null, 'plus proposé');
  await assert.rejects(f.call('POST /api/staff/move', { personId: last.id, toIndex: 0, priority: true, pullLoaded: true, queueId: tr.queueId }),
    { message: 'KaraFun refuse de retirer un titre (la « Rotation des chanteurs » est activée) : rien n’a été retiré ni avancé. ' +
      '« Priorité » sans retrait fait passer la personne juste après lui.' });
  assert.throws(() => f.deferTurn(next),
    { message: 'KaraFun refuse de sortir ton titre : ton passage ne peut pas être repoussé pour l’instant. Demande au bar.' });
  assert.equal((await f.call('POST /api/staff/duo-mark', { queueId: stage.queueId, partnerId: next.id })).message,
    `Duo noté. Le titre suivant de ${next.name} reste dans KaraFun, qui refuse de le retirer : la « Rotation des chanteurs » est activée. ${TURN_OFF}`);
  assert.equal(tr.pulled ?? null, null, 'le titre chargé reste à chanter');
  const inKaraFun = () => kf.state().queue.some(item => String(item.queueId) === tr.queueId);
  assert.ok(inKaraFun());
  assert.equal(bridge.lastError, null, 'aucun retrait demandé pour rien');
  await rotation(false);
  f.deferTurn(next);
  await until(() => !inKaraFun(), 'rotation coupée : « Pas prêt » sort le titre');
});

// Relevé sur KaraFun Stage : la rotation activée sort de la file envoyée les titres qui attendent (« Hors rotation »).
test('rotation activée pendant une chanson : le titre suivant, « Hors rotation », n’est ni passé ni retiré, et ne retient pas les autres', async t => {
  const f = harness();
  const { kf, bridge, rotation } = await linked(t, f);
  singers(f, ['Léa', 'Tom', 'Zoé']);
  const stage = await loadNext(f, bridge);
  bridge.play();
  await until(() => bridge.status.state === 'playing', 'premier titre lancé');
  f.sync();
  const tr = await loadNext(f, bridge);
  const waiting = `« ${tr.sel.song.title} » (${tr.sel.label}) attend « Hors rotation » dans KaraFun, où la « Rotation des chanteurs » vient d’être activée. Il revient dans la file quand tu la désactives.`;
  await rotation(true);
  assert.deepEqual(bridge.queue.map(item => item.queueId), [stage.queueId], 'seule reste la chanson en cours');
  f.sync(); f.sync();
  assert.ok(f.tracked().includes(tr), 'toujours suivi');
  assert.deepEqual(f.events('turn.unsent'), []);
  assert.equal(f.notes().filter(note => note === waiting).length, 1, f.notes().join(' | '));
  // La soirée continue : le titre d'après part, et KaraFun le montre.
  const next = await loadNext(f, bridge);
  f.settings.auto = true;
  assert.deepEqual([f.staffState().queue[0].queueId, kf.state().queue.length], [next.queueId, 3]);
  // Personne partie : KaraFun refuse le retrait, rien ne l'annonce fait, même quand sa file arrive avant sa réponse.
  const asked = bridge.remove(tr.queueId);
  kf.manualAdd(70002, 'Bar');
  assert.equal((await asked).reason, 'refused');
  await f.call('POST /api/staff/person/leave', { personId: tr.sel.ids[0] });
  await until(() => !bridge._removals.size, 'refus reçu');
  f.sync();
  assert.equal(f.staffState().removalPending, 1);
  assert.ok(!f.notes().some(note => note.startsWith('Retrait KaraFun confirmé')), f.notes().join(' | '));
  await rotation(false);
  assert.ok(bridge.queue.some(item => item.queueId === tr.queueId), 'rotation coupée : de retour dans la file');
  tr.removeRequestedAt -= 20000;
  f.sync();
  await until(() => !kf.state().queue.some(item => String(item.queueId) === tr.queueId), 'retiré pour de vrai');
  await until(() => !bridge.queue.some(item => item.queueId === tr.queueId), 'sa sortie est reçue');
  f.sync();
  assert.equal(f.staffState().removalPending, 0);
  // Titre que le bar a supprimé dans KaraFun pendant la rotation : passé, une fois la file de nouveau complète.
  await rotation(true);
  f.sync();
  assert.ok(f.tracked().includes(next));
  kf.drop(next.queueId);
  await rotation(false);
  f.sync();
  assert.equal(f.tracked().includes(next), false);
  assert.deepEqual(f.events('turn.unsent').map(e => [e.queueId, e.reason]), [[tr.queueId, 'cancelled'], [next.queueId, 'skipped-in-karafun']]);
});

test('rotation activée alors qu’une Battle attend derrière une chanson : elle n’est pas donnée pour terminée', async t => {
  const f = harness();
  const { bridge, rotation } = await linked(t, f);
  singers(f, ['Léa']);
  await loadNext(f, bridge);
  bridge.play();
  await until(() => bridge.status.state === 'playing', 'chanson lancée');
  bridge.addBattle(70001, 1);
  await until(() => bridge.queue.length === 2, 'Battle dans la file');
  f.sync();
  assert.equal(f.battle().status, 'queued');
  await rotation(true);
  for (const time of ['tout de suite', 'une minute après']) {
    f.sync();
    assert.equal(f.battle().status, 'queued', time);
    f.battle().missingSince &&= 1;
  }
  assert.ok(!f.notes().some(note => note.startsWith('Battle terminée')), f.notes().join(' | '));
  await rotation(false);
  f.sync();
  assert.deepEqual([f.battle().status, bridge.queue.length], ['queued', 2], 'rotation coupée : toujours à lancer');
});

test('rotation activée entre deux chansons : le titre déjà chargé reste le prochain, et se lance', async t => {
  const f = harness();
  const { bridge, rotation } = await linked(t, f);
  singers(f, ['Léa', 'Tom']);
  const tr = await loadNext(f, bridge);
  await rotation(true);
  f.sync();
  assert.deepEqual(f.staffState().queue.map(line => line.queueId ?? null), [tr.queueId, null]);
  assert.ok(!f.notes().some(note => note.includes('Hors rotation')), 'rien ne change pour lui');
  bridge.play();
  await until(() => bridge.status.state === 'playing', 'lancé');
  f.sync();
  assert.ok(tr.startedAt, 'compté sur scène');
  bridge.next();
  await until(() => !bridge.status.current, 'fini');
  f.sync();
  assert.deepEqual([f.tracked().length, bridge.queue], [0, []], 'passage clos, rien ne reste');
});

test('retrait automatique refusé (personne partie) : il attend, avec sa raison, et part une fois le réglage corrigé', async t => {
  const f = harness();
  const { bridge, rotation } = await linked(t, f);
  singers(f, ['Léa', 'Tom']);
  const tr = await loadNext(f, bridge);
  await rotation(true);
  await f.call('POST /api/staff/person/leave', { personId: tr.sel.ids[0] });
  await until(() => bridge.lastError, 'refus reçu');
  f.sync();
  const waiting = f.staffState();
  assert.equal(waiting.removalPending, 1);
  assert.equal(waiting.kf.queueRefusal.why, 'la « Rotation des chanteurs » est activée');
  assert.equal(bridge.queue.length, 1);
  await rotation(false);
  tr.removeRequestedAt -= 20000; // nouvel essai de la file, toutes les 20 s
  f.sync();
  await until(() => !bridge.queue.length, 'titre retiré');
  f.sync();
  const done = f.staffState();
  assert.deepEqual([done.removalPending, done.kf.queueRefusal], [0, null]);
  assert.ok(f.notes().includes(`Retrait KaraFun confirmé : « ${tr.sel.song.title} »`));
});
