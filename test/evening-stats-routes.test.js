'use strict';
// Journal et statistiques côté serveur : « Nouvelle soirée » clôt et résume
// la soirée avant de tout effacer (sans fuite de l'historique de scène ni du
// partage entre tables), routes réservées au bar, export pseudonymisé, et
// événements notés pendant la synchronisation avec KaraFun.
//
// Le serveur est chargé dans un bac à sable `vm`, sans écouter de port (voir
// server-table-routes.test.js) ; data/ et journal/ sont en mémoire.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));
const { disqueMemoire } = require('./disque-memoire');
// Copie de withoutKaraoke (fuseau.test.js:21, qui n'exporte rien : l'importer
// lancerait ses essais).
const withoutKaraoke = env => Object.fromEntries(Object.entries(env).filter(([name]) => !name.toUpperCase().startsWith('KARAOKE_')));

// Disque du harnais (plan du 8 novembre, A7, « Disque ») : data/ et journal/
// en mémoire (test/disque-memoire.js), avec les onze méthodes de la
// réparation ; toute autre méthode de fs y lève « méthode non simulée : … »
// au lieu d'atteindre le vrai disque ; les autres chemins (pages,
// package.json) vont au vrai disque. `read`, `files` et `disk` gardent la
// forme d'avant (chemins absolus pour `disk`) ; `depuis` : relevé d'un disque.
function memoryDisk(depuis = null) {
  const d = disqueMemoire({ racine: root, enMemoire: ['data', 'journal'], depuis });
  const rel = file => path.relative(root, file).split(path.sep).join('/');
  return Object.assign(d, { memFs: d.fs, read: d.lire, files: () => d.fichiers(),
    disk: { get: file => d.lire(rel(file)), set: (file, data) => d.ecrire(rel(file), data), has: file => d.existe(rel(file)) } });
}

// `memory` : disque d'un serveur précédent, pour simuler un redémarrage, et
// `loaded` : la sauvegarde de soirée que NightStateStore.load() rend alors
// (sa dernière sauvegarde, `saves.at(-1)`). `env` : variables que l'essai pose
// lui-même (KARAOKE_REPAIR), sur un environnement sans KARAOKE_* (A7,
// « Environnement et fuseau »). Le journal du serveur est capté (`logged`) ;
// process.exit est noté (`exits`), jamais appelé.
function harness({ persistent = false, memory = memoryDisk(), loaded = null, env = {}, qrcode = null } = {}) {
  const entry = source.lastIndexOf('main().catch(');
  const saves = [];
  const night = { fail: null };
  const overrides = persistent ? {
    './night-state': { ...fromServer('./night-state'), NightStateStore: class {
      load() { return loaded ? JSON.parse(JSON.stringify(loaded)) : null; }
      save(snapshot) { if (night.fail) throw new Error(night.fail); saves.push(JSON.parse(JSON.stringify(snapshot))); return true; }
    } },
    './scheduler': (() => {
      const real = fromServer('./scheduler');
      return { ...real, Scheduler: class extends real.Scheduler { constructor(o) { super({ ...o, solverEnabled: false }); } } };
    })(),
    './spotify': (() => {
      const real = fromServer('./spotify');
      return { ...real, SpotifyLink: class extends real.SpotifyLink { constructor(o) { super({ ...o, file: null }); } } };
    })(),
    // Comme chaque essai du disque en mémoire : platform linux, car le job
    // Windows de la CI lance toute la suite (A7, réparation sous Windows).
    './evening-journal': (() => {
      const real = fromServer('./evening-journal');
      return { ...real, EveningJournal: class extends real.EveningJournal { constructor(o) { super({ ...o, platform: 'linux' }); } } };
    })(),
  } : {};
  // `qrcode` : module QR remplacé, pour retenir une route pendant son attente.
  if (qrcode) overrides.qrcode = qrcode;
  const logged = [];
  const exits = [];
  const fixtureProcess = Object.create(process);
  fixtureProcess.env = { ...withoutKaraoke(process.env), ...env };
  fixtureProcess.argv = [process.argv[0], path.join(root, 'server.js'), ...(persistent ? [] : ['--demo'])];
  fixtureProcess.exit = code => { exits.push(code); };
  // Horloge du système (os.uptime) pilotée par l'essai (A2, « Saut d'horloge ») :
  // par défaut, elle suit l'heure passée à checkEveningEnd (aucun saut).
  const realOs = require('node:os');
  const uptime = { start: Date.now(), base: realOs.uptime(), sec: null };
  const fakeOs = { ...realOs, uptime: () => uptime.sec ?? realOs.uptime() };
  const context = { require: name => name === 'fs' ? memory.memFs : name === 'os' ? fakeOs : overrides[name] || fromServer(name),
    __dirname: root, process: fixtureProcess, console: { ...console, log(line) { logged.push(String(line)); } }, Buffer, URL, setTimeout, clearTimeout,
    setImmediate, AbortSignal };
  vm.runInNewContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, journal, settings, access, battleVote, spotify, spotifyAutomation, sync, staffState, clearEvening,
      journalEvent, journalRoster, journalSample, noteSeen, spotifyTick, serverUpdate, STAFF_KEY, PORT, PUBLIC_PORT,
      startNight: typeof startNight === 'function' ? startNight : undefined,
      repairClosedEvenings: typeof repairClosedEvenings === 'function' ? repairClosedEvenings : undefined,
      startupRepair: () => (typeof startupRepair === 'undefined' ? undefined : startupRepair),
      checkEveningEnd: typeof checkEveningEnd === 'function' ? checkEveningEnd : undefined,
      syncEveningEnd: typeof syncEveningEnd === 'function' ? syncEveningEnd : undefined,
      eveningEnd: typeof eveningEnd === 'object' ? eveningEnd : undefined,
      eveningIssue: typeof eveningIssue === 'function' ? eveningIssue : undefined, sendStop,
      handle: server.listeners('request')[0], getTracked: () => tracked, getPending: () => pending,
      setBridge: b => { bridge = b; }, setPending: p => { pending = p; } };
  `, context, { filename: 'server.js' });
  const f = context.fixture;
  f.settings.auto = false;
  f.settings.autoPlay = false;
  // checkEveningEnd(now) avance l'horloge du système avec l'heure de l'essai ;
  // checkEveningEndRaw la laisse telle quelle (saut d'horloge), setUptime la fixe.
  const raw = f.checkEveningEnd;
  if (raw) f.checkEveningEnd = (now, call) => { uptime.sec = uptime.base + (now - uptime.start) / 1000; return raw(now, call); };
  return Object.assign(f, { memory, saves, night, logged, exits, checkEveningEndRaw: raw, setUptime: sec => { uptime.sec = sec; } });
}

function call(f, method, url, { body, port = f.PORT, headers = {} } = {}) {
  return new Promise(resolve => {
    const req = new EventEmitter();
    Object.assign(req, { method, url, headers, socket: { remoteAddress: '127.0.0.1', localPort: port }, destroy() {} });
    const out = { status: null, headers: {} };
    const res = {
      setHeader(name, value) { out.headers[name.toLowerCase()] = value; },
      getHeader(name) { return out.headers[name.toLowerCase()]; },
      hasHeader(name) { return name.toLowerCase() in out.headers; },
      removeHeader(name) { delete out.headers[name.toLowerCase()]; },
      writeHead(status, headers = {}) { out.status = status; for (const [k, v] of Object.entries(headers)) out.headers[k.toLowerCase()] = v; },
      end(data = '') {
        out.text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        out.body = /json/.test(out.headers['content-type'] || '') ? JSON.parse(out.text) : out.text;
        resolve(out);
      },
    };
    f.handle(req, res);
    setImmediate(() => { if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
  });
}
const staff = (f, route) => `${route}${route.includes('?') ? '&' : '?'}key=${encodeURIComponent(f.STAFF_KEY)}`;
const lines = text => text.trim().split('\n').map(line => JSON.parse(line));
const plain = value => JSON.parse(JSON.stringify(value));

async function joinWithSong(f, tableId, name, songId) {
  f.sched.table(tableId).headcount = 4;
  const access = f.access.get(tableId) || f.access.issue(tableId);
  const joined = await call(f, 'POST', '/api/table/person', { body: { table: tableId, access, name } });
  assert.equal(joined.status, 200, joined.text);
  const person = { table: tableId, access, personId: joined.body.id, token: joined.body.token };
  const chosen = await call(f, 'POST', '/api/table/song', { body: { ...person, song: { songId, title: `Titre ${songId}`, artist: 'Artiste' } } });
  assert.equal(chosen.status, 200, chosen.text);
  return person;
}

test('« Nouvelle soirée » : la soirée est close et résumée, puis rien d’elle ne reste dans la suivante', async () => {
  const f = harness({ persistent: true });
  f.journal.open({ rules: {} });
  const oldId = f.journal.id;
  const alice = await joinWithSong(f, '1', 'Alice', 101);
  await joinWithSong(f, '2', 'Bruno', 102);
  // Un passage complet : envoyé, sur scène, terminé.
  const sel = f.sched.select();
  f.sched.commit(sel);
  f.sched.recordStage(sel);
  f.sched.endStage(sel);
  f.sched.recordPlayed({ queueId: 1, songId: sel.song.songId, title: sel.song.title });
  f.sched.roundUse.set(alice.personId, 0.5);
  assert.equal(f.sched.stageHistory.length, 1);
  assert.ok(f.sched.recentGroups.length && f.sched.appearanceSerial);

  const reset = await call(f, 'POST', staff(f, '/api/staff/tables-clear'), { body: { confirmation: 'SUPPRIMER TOUTES LES TABLES' } });
  assert.equal(reset.status, 200, reset.text);
  // Fuite corrigée : l'historique de scène (avec les prénoms), le partage
  // entre tables, les crédits de tour et le compteur de passages repartent de zéro.
  assert.deepEqual(plain(f.sched.stageHistory), []);
  assert.deepEqual(plain(f.sched.recentGroups), []);
  assert.equal(f.sched.roundUse.size, 0);
  assert.equal(f.sched.appearanceSerial, 0);
  assert.equal(f.sched.people.size, 0);

  // Ancienne soirée archivée : clôture, résumé et heure de fin.
  const old = lines(f.memory.read(`data/soirees/${oldId}/journal.jsonl`));
  assert.equal(old.at(-1).ev, 'evening.closed');
  assert.equal(old.at(-1).by, 'staff-reset');
  assert.equal(old.at(-1).unsungSongs, 1);
  assert.equal(old.at(-1).people, 2);
  assert.ok(old.some(e => e.ev === 'turn.sent' || e.ev === 'song.requested'));
  const summary = JSON.parse(f.memory.read(`data/soirees/${oldId}/summary.json`));
  assert.equal(summary.format, 'karaoke-evening-stats');
  assert.equal(summary.global.requests, 2);
  const meta = JSON.parse(f.memory.read(`data/soirees/${oldId}/meta.json`));
  assert.ok(meta.endedAt);
  assert.equal(meta.roster[alice.personId].name, 'Alice');
  for (const line of old) assert.ok(!JSON.stringify(line).includes('Alice'), 'aucun prénom dans le journal');

  // Nouvelle soirée : nouveau journal, sauvegardé dans l'instantané.
  assert.notEqual(f.journal.id, oldId);
  const fresh = lines(f.memory.read(`data/soirees/${f.journal.id}/journal.jsonl`));
  assert.equal(fresh[0].ev, 'evening.started');
  assert.ok(fresh.some(e => e.ev === 'table.opened' && e.tableId === 'Comptoir'), 'le groupe « En solo » ouvre la nouvelle soirée');
  assert.equal(f.saves.at(-1).evening.id, f.journal.id);
  const newMeta = JSON.parse(f.memory.read(`data/soirees/${f.journal.id}/meta.json`));
  assert.equal(newMeta.tables.Comptoir.name, 'En solo');

  // Les deux soirées sont consultables.
  const list = await call(f, 'GET', staff(f, '/api/staff/stats/evenings'));
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.evenings.map(e => e.id).sort(), [oldId, f.journal.id].sort());
  const archived = await call(f, 'GET', staff(f, `/api/staff/stats?evening=${oldId}`));
  assert.equal(archived.status, 200);
  assert.equal(archived.body.evening.current, false);
  assert.equal(archived.body.names.people[alice.personId], 'Alice');
  assert.equal(archived.body.stats.global.requests, 2);
});

test('statistiques : réservées au bar, prénoms au bar seulement, export pseudonymisé par défaut', async () => {
  const f = harness({ persistent: true });
  f.journal.open({ rules: {} });
  const alice = await joinWithSong(f, '4', 'Alice', 201);
  const page = await call(f, 'GET', '/stats');
  assert.equal(page.status, 403);
  const pageOk = await call(f, 'GET', staff(f, '/stats'));
  assert.equal(pageOk.status, 200);
  assert.match(pageOk.text, /Statistiques de la soirée/);
  const publicPort = await call(f, 'GET', staff(f, '/api/staff/stats'), { port: f.PUBLIC_PORT });
  assert.equal(publicPort.status, 403, 'jamais par le tunnel public, même avec la clé');
  assert.equal((await call(f, 'GET', '/api/staff/stats/export')).status, 403);
  assert.equal((await call(f, 'GET', '/api/staff/stats/evenings')).status, 403);

  const view = await call(f, 'GET', staff(f, '/api/staff/stats'));
  assert.equal(view.status, 200);
  assert.equal(view.body.evening.current, true);
  assert.equal(view.body.names.people[alice.personId], 'Alice');
  assert.equal(view.body.names.tables['4'], 'Table 4');
  assert.equal(view.body.stats.global.requests, 1);
  assert.ok(Array.isArray(view.body.insights));
  assert.equal(view.body.journalError, null);
  assert.equal((await call(f, 'GET', staff(f, '/api/staff/stats?evening=../../etc'))).status, 404);
  assert.equal((await call(f, 'GET', staff(f, '/api/staff/stats?evening=2020-01-01_2000_abcd'))).status, 404);

  const exported = await call(f, 'GET', staff(f, '/api/staff/stats/export?evening=current'));
  assert.equal(exported.status, 200);
  // Nom tiré de l'ouverture de la soirée (A5) : sa date et son heure, puis
  // la fin de son identifiant.
  assert.match(exported.headers['content-disposition'], new RegExp(`^attachment; filename="soiree-\\d{4}-\\d{2}-\\d{2}_\\d{4}_${f.journal.id.slice(-4)}\\.json"$`));
  const person = f.sched.people.get(alice.personId);
  for (const secret of ['Alice', f.STAFF_KEY, person.token, alice.access, alice.personId]) {
    assert.ok(!exported.text.includes(secret), `export sans ${secret === 'Alice' ? 'prénom' : 'secret'}`);
  }
  assert.equal(exported.body.privacy.names, 'pseudonymized');
  assert.equal(exported.body.people[0].key, 'S01');
  const named = await call(f, 'GET', staff(f, '/api/staff/stats/export?names=1'));
  assert.match(named.headers['content-disposition'], /-prenoms\.json"$/);
  assert.equal(named.body.people[0].name, 'Alice');
  assert.ok(!named.text.includes(f.STAFF_KEY) && !named.text.includes(person.token));
});

test('synchronisation : envoi, passage sur scène, fin, causes d’attente et relevés notés dans le journal', async () => {
  const f = harness();
  f.journal.open({ rules: {} });
  f.sched.opts.requirePresence = true;
  const queue = [];
  const bridge = { ready: true, connected: true, queue, permissions: {}, status: { state: 'idle' }, calls: [],
    snapshot: () => ({ ready: true }), add(songId, singer) { this.calls.push(['add', songId, singer]); },
    remove(id) { this.calls.push(['remove', id]); }, next() {}, play() { this.calls.push(['play']); } };
  f.setBridge(bridge);
  const alice = await joinWithSong(f, '1', 'Alice', 301);
  f.settings.auto = true;
  f.settings.pushDelaySec = 0;
  f.sync();
  const evs = () => f.journal.read(f.journal.id).events;
  const last = type => evs().filter(e => e.ev === type).at(-1);
  // « Je suis là » demandé : la file attend la présence.
  assert.deepEqual(plain(last('presence.asked').personIds), [alice.personId]);
  assert.equal(last('karaoke.phase').blocker, 'awaiting-presence');
  const confirmed = await call(f, 'POST', '/api/table/confirm', { body: alice });
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.ok(f.getPending(), 'envoi parti après la confirmation');
  assert.equal(last('karaoke.phase').blocker, 'sending');
  // KaraFun confirme l'ajout : passage envoyé, relevé de la file.
  queue.push({ queueId: 77, songId: 301, singer: f.getPending().sel.label, title: 'Titre 301' });
  f.sync();
  const sent = last('turn.sent');
  assert.equal(sent.queueId, 77);
  assert.deepEqual(plain(sent.ids), [alice.personId]);
  assert.ok(last('queue.sample'));
  assert.equal(last('karaoke.phase').blocker, 'autoplay-off');
  // Sur scène puis fin du titre.
  bridge.status = { state: 'playing', songPlaying: { queueId: 77 } };
  f.sync();
  const started = last('stage.started');
  assert.equal(started.source, 'queue');
  assert.equal(started.queueId, 77);
  assert.deepEqual(plain(started.ids), [alice.personId]);
  assert.equal(last('karaoke.phase').phase, 'singing');
  queue.splice(0);
  bridge.status = { state: 'idle' };
  f.sync();
  assert.equal(last('stage.ended').queueId, 77);
  assert.equal(last('karaoke.phase').blocker, 'empty');
  // Titres hors file : Battle et titre natif.
  queue.push({ queueId: 90, songId: 5, title: 'Battle', options: { mod: 'battle' } }, { queueId: 91, songId: 6, title: 'Natif', singer: 'Zoé · Table 9' });
  bridge.status = { state: 'playing', songPlaying: { queueId: 91 } };
  f.sync();
  assert.equal(last('stage.started').source, 'native');
  assert.ok(!JSON.stringify(evs()).includes('Zoé'), 'le nom affiché par KaraFun n’est pas noté');
  // KaraFun déconnecté : cause notée une fois.
  bridge.ready = false;
  f.sync(); f.sync();
  assert.equal(evs().filter(e => e.ev === 'karaoke.phase' && e.blocker === 'offline').length, 1);
  // Vue du bar sur la soirée en cours.
  const view = await call(f, 'GET', staff(f, '/api/staff/stats'));
  assert.equal(view.body.stats.global.ours, 1);
  assert.equal(view.body.stats.timeline.stages.length, 2);
  // Signe de vie d'un téléphone : au plus un toutes les 5 minutes.
  const person = f.sched.people.get(alice.personId);
  f.noteSeen(person); f.noteSeen(person);
  assert.equal(evs().filter(e => e.ev === 'person.seen').length, 1);
});

test('actions du bar notées : réglages, fermeture, départs, retour, transfert, Battle et Spotify', async () => {
  const f = harness();
  f.journal.open({ rules: {} });
  const alice = await joinWithSong(f, '1', 'Alice', 401);
  const bruno = await joinWithSong(f, '1', 'Bruno', 402);
  const evs = () => f.journal.read(f.journal.id).events;
  const has = (type, test = () => true) => evs().some(e => e.ev === type && test(e));
  const ok = async (route, body) => {
    const r = await call(f, 'POST', staff(f, route), { body });
    assert.equal(r.status, 200, `${route} : ${r.text}`);
    return r.body;
  };
  await ok('/api/staff/settings', { lineTableTurn: false, presenceGraceSec: 40 });
  assert.ok(has('settings.changed', e => e.setting === 'lineTableTurn' && e.from === true && e.to === false));
  assert.ok(has('settings.changed', e => e.setting === 'presenceGraceSec' && e.to === 40));
  // Heure à venir quelle que soit l'heure du lancement : passée (« 23:30 »
  // lancé à 23:36), la fermeture décalée repartirait de maintenant.
  const soon = new Date(Date.now() + 2 * 3600000);
  await ok('/api/staff/closing', { time: `${String(soon.getHours()).padStart(2, '0')}:${String(soon.getMinutes()).padStart(2, '0')}` });
  await ok('/api/staff/closing', { extendMin: 10 });
  assert.ok(has('closing.set', e => e.deltaMin === 10));
  await ok('/api/staff/closing', { clear: true });
  assert.ok(has('closing.cleared', e => e.reason === undefined), 'retrait par le bar : sans motif');
  const order = f.sched.presenceView().filter(v => !v.future).map(v => v.ids[0]);
  await ok('/api/staff/move', { personId: order[1], toIndex: 0, priority: true });
  assert.ok(has('staff.move', e => e.kind === 'priority' && e.from === 2 && e.to === 1));
  await ok('/api/staff/queue-recalculate', {});
  assert.ok(has('staff.recalculate'));
  await ok('/api/staff/person/leave', { personId: bruno.personId });
  assert.ok(has('person.left', e => e.by === 'staff' && e.personId === bruno.personId));
  await ok('/api/staff/person/reactivate', { personId: bruno.personId });
  assert.ok(has('person.reactivated'));
  await ok('/api/staff/queue-clear', { confirmation: 'VIDER TOUTES LES CHANSONS' });
  assert.ok(has('staff.queueCleared', e => e.songs === 1));
  // Le titre vidé n'est plus « en attente » dans les statistiques.
  const cleared = (await call(f, 'GET', staff(f, '/api/staff/stats'))).body.stats.singers.find(s => s.id === alice.personId);
  assert.equal(cleared.waiting, 0);
  assert.deepEqual(cleared.songs.map(s => [s.status, s.removedBy]), [['removed', 'staff']]);
  // Transfert vers un autre téléphone.
  const share = await call(f, 'POST', '/api/table/person/share', { body: alice });
  const claim = await call(f, 'POST', '/api/table/person/claim', { body: { table: alice.table, access: alice.access, personId: alice.personId, code: share.body.code } });
  assert.equal(claim.status, 200, claim.text);
  assert.ok(has('person.transferred'));
  // Ajout après l'heure de fermeture : accepté, plus aucun refus noté.
  f.settings.closingAt = Date.now() - 60000;
  const late = await call(f, 'POST', '/api/table/song', { body: { ...alice, token: claim.body.token, song: { songId: 403, title: 'Tard' } } });
  assert.equal(late.status, 200, late.text);
  assert.ok(!has('closing.refused'));
  f.settings.closingAt = null;
  // Battle : proposition, votes et décision, une seule fois chacun.
  f.battleVote.minVoters = 1;
  f.battleVote.propose({ personId: alice.personId, personName: 'Alice', eligiblePersonIds: [alice.personId, bruno.personId],
    songs: [{ songId: 7, title: 'Battle', artist: 'X' }] });
  f.battleVote.vote({ personId: bruno.personId, choice: 7 });
  assert.equal(evs().filter(e => e.ev === 'battle.proposed').length, 1);
  assert.equal(evs().filter(e => e.ev === 'battle.vote').length, 2);
  assert.ok(has('battle.decided', e => e.outcome === 'approved' && e.voters === 2 && e.yes === 2));
  f.battleVote.resolve({ outcome: 'dismissed' });
  assert.ok(has('battle.resolved', e => e.outcome === 'dismissed'));
  f.battleVote.endCooldownNow();
  assert.ok(has('battle.cooldownLifted'));
  f.battleVote.staffLaunch({ song: { songId: 8, title: 'Bar' } });
  assert.ok(has('battle.staffLaunch', e => e.title === 'Bar'));
  f.battleVote.updateAutomation('failed', 'essai');
  assert.ok(has('battle.automation', e => e.status === 'failed'));
  // Spotify relancé par l'automate puis lecture automatique suspendue.
  Object.defineProperty(f.spotify, 'connected', { value: true, configurable: true });
  f.spotify.resume = async () => 'done';
  f.spotify.config.autoResume = true;
  f.settings.autoPlay = true;
  f.setBridge({ ready: true, queue: [], status: { state: 'idle' }, permissions: {}, add() {}, remove() {}, play() {} });
  f.spotifyAutomation.step = () => 'resume';
  f.spotifyAutomation.settle = () => {};
  await f.spotifyTick();
  assert.ok(has('spotify', e => e.action === 'resume' && e.trigger === 'auto' && e.result === 'done'));
  assert.ok(has('autoplay.held'));
  f.spotify.resume = async () => { throw new Error('Spotify injoignable'); };
  await f.spotifyTick();
  assert.ok(has('spotify', e => e.result === 'error'));
  // « Options par défaut » : retrait de l'heure noté comme tel (les statistiques gardent l'heure).
  await ok('/api/staff/closing', { time: `${String(soon.getHours()).padStart(2, '0')}:${String(soon.getMinutes()).padStart(2, '0')}` });
  await ok('/api/staff/settings-reset', { confirmation: 'OPTIONS PAR DÉFAUT' });
  assert.equal(f.settings.closingAt, null);
  assert.ok(has('closing.cleared', e => e.reason === 'settings-reset'));
  const text = JSON.stringify(evs());
  for (const name of ['Alice', 'Bruno']) assert.ok(!text.includes(name), name);
});

test('Battle : après un redémarrage, ni la proposition ni les votes ne sont notés deux fois', async () => {
  const voters = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  const battleFile = path.join(root, 'data', 'battle-vote.json');
  // Premier serveur : vote ouvert puis arrêt brutal ; second serveur sur le
  // même disque, soirée reprise et scrutin rechargé depuis data/battle-vote.json.
  const restart = (before, after) => {
    const f = harness({ persistent: true });
    f.journal.open({ rules: {} });
    f.battleVote.propose({ personId: 'p1', personName: 'Alice', eligiblePersonIds: voters,
      songs: [{ songId: 9001, title: 'Battle Un' }, { songId: 9002, title: 'Battle Deux' }] });
    before(f);
    const ballotId = f.battleVote.ballot.id;
    const saved = f.journal.snapshot();
    const g = harness({ persistent: true, memory: f.memory });
    assert.equal(g.journal.open({ resume: saved }), true, 'même soirée');
    assert.equal(g.battleVote.ballot.id, ballotId, 'scrutin rechargé');
    after(g);
    const rows = lines(g.memory.read(`data/soirees/${saved.id}/journal.jsonl`)).filter(e => e.ballotId === ballotId);
    const count = ev => rows.filter(e => e.ev === ev).length;
    return { g, rows, count, votes: rows.filter(e => e.ev === 'battle.vote').map(e => e.voterId) };
  };
  // Vote après le redémarrage.
  let r = restart(f => f.battleVote.vote({ personId: 'p2', choice: 9001 }), g => g.battleVote.vote({ personId: 'p3', choice: 'none' }));
  assert.equal(r.count('battle.proposed'), 1);
  assert.deepEqual(r.votes, ['p1', 'p2', 'p3'], 'chaque votant une seule fois');
  const stats = (await call(r.g, 'GET', staff(r.g, '/api/staff/stats'))).body.stats;
  assert.equal(stats.global.battle.proposals, 1);
  assert.equal(stats.global.battle.votes, 3);
  assert.deepEqual(stats.singers.map(s => [s.id, s.battleProposals, s.battleVotes]),
    [['p1', 1, 1], ['p2', 0, 1], ['p3', 0, 1]]);
  // Vote arrivé à échéance pendant l'arrêt : décision au redémarrage.
  r = restart(f => {
    f.battleVote.vote({ personId: 'p2', choice: 9001 });
    const file = JSON.parse(f.memory.disk.get(battleFile));
    file.ballot.closesAt = Date.now() - 1000;
    f.memory.disk.set(battleFile, JSON.stringify(file));
  }, g => g.battleVote.tick());
  assert.equal(r.count('battle.proposed'), 1);
  assert.deepEqual(r.votes, ['p1', 'p2']);
  assert.deepEqual(r.rows.filter(e => e.ev === 'battle.decided').map(e => e.outcome), ['quorum']);
  // Battle déjà demandée avant l'arrêt, écartée par le bar après.
  r = restart(f => { for (const id of voters.slice(1)) f.battleVote.vote({ personId: id, choice: 9002 }); },
    g => g.battleVote.resolve({ outcome: 'dismissed' }));
  assert.equal(r.count('battle.proposed'), 1);
  assert.deepEqual(r.votes, voters);
  assert.equal(r.count('battle.decided'), 1);
  assert.equal(r.count('battle.resolved'), 1);
});

// Regression: retours du bar — une personne arrivée après l'ouverture du
// vote Battle vote aussi. Son admission n'ajoute rien au journal ; son vote
// y est noté une fois et la décision donne l'électorat final, même après
// un redémarrage.
test('Battle : électorat agrandi pendant le vote, au journal et après un redémarrage', async () => {
  const battleFile = path.join(root, 'data', 'battle-vote.json');
  const f = harness({ persistent: true });
  f.journal.open({ rules: {} });
  f.battleVote.propose({ personId: 'p1', personName: 'Alice', eligiblePersonIds: ['p1', 'p2', 'p3', 'p4', 'p5'],
    songs: [{ songId: 9101, title: 'Battle Un' }, { songId: 9102, title: 'Battle Deux' }] });
  const ballotId = f.battleVote.ballot.id;
  const count = () => f.journal.read(f.journal.id).events.filter(e => e.ballotId === ballotId).length;
  const before = count();
  assert.equal(f.battleVote.admit(['p1', 'p6']), true);
  assert.equal(count(), before, 'l’admission seule n’ajoute rien au journal');
  assert.deepEqual(JSON.parse(f.memory.disk.get(battleFile)).ballot.eligiblePersonIds, ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'],
    'électorat agrandi enregistré sur le disque');
  f.battleVote.vote({ personId: 'p6', choice: 9102 });
  const saved = f.journal.snapshot();
  const g = harness({ persistent: true, memory: f.memory });
  assert.equal(g.journal.open({ resume: saved }), true);
  assert.equal(g.battleVote.view().eligible, 6, 'électorat agrandi rechargé');
  for (const id of ['p2', 'p3', 'p4', 'p5']) g.battleVote.vote({ personId: id, choice: 9102 });
  assert.equal(g.battleVote.view().phase, 'requested', 'tout l’électorat agrandi a voté : clôture');
  const rows = lines(g.memory.read(`data/soirees/${saved.id}/journal.jsonl`)).filter(e => e.ballotId === ballotId);
  assert.equal(rows.filter(e => e.ev === 'battle.proposed').length, 1);
  assert.deepEqual(rows.filter(e => e.ev === 'battle.proposed').map(e => e.eligible), [5], 'électorat à l’ouverture');
  assert.deepEqual(rows.filter(e => e.ev === 'battle.vote').map(e => e.voterId), ['p1', 'p6', 'p2', 'p3', 'p4', 'p5'],
    'chaque votant une fois, arrivée comprise');
  assert.deepEqual(rows.filter(e => e.ev === 'battle.decided').map(e => [e.outcome, e.voters, e.eligible, e.closedBy]),
    [['approved', 6, 6, 'all-voted']], 'la décision donne l’électorat final');
  const stats = (await call(g, 'GET', staff(g, '/api/staff/stats'))).body.stats;
  assert.equal(stats.global.battle.votes, 6);
  // Le déroulé de la page des statistiques garde les deux nombres : à
  // l'ouverture (5) et à la clôture (6), pour ne jamais montrer plus de voix
  // que de votants possibles.
  assert.deepEqual(stats.timeline.battles.filter(x => x.ballotId === ballotId).map(x => [x.kind, x.eligible, x.voters ?? null]),
    [['proposed', 5, null], ['decided', 6, 6]], 'électorat final dans le déroulé');
});

test('titre passé dans KaraFun avant d’être chanté, commandes du bar et fermeture atteinte', async () => {
  const f = harness();
  f.journal.open({ rules: {} });
  const queue = [];
  const bridge = { ready: true, connected: true, queue, permissions: {}, status: { state: 'idle' }, calls: [],
    snapshot: () => ({ ready: true }), add(songId, singer) { this.calls.push(['add', songId, singer]); },
    remove(id) { this.calls.push(['remove', id]); }, next() { this.calls.push(['next']); }, play() { this.calls.push(['play']); } };
  f.setBridge(bridge);
  const evs = () => f.journal.read(f.journal.id).events;
  const last = type => evs().filter(e => e.ev === type).at(-1);
  await joinWithSong(f, '1', 'Alice', 501);
  await joinWithSong(f, '2', 'Bruno', 502);
  f.settings.auto = true;
  f.settings.pushDelaySec = 0;
  f.sync();
  queue.push({ queueId: 61, songId: f.getPending().sel.song.songId, singer: f.getPending().sel.label });
  f.sync();
  const sent = last('turn.sent');
  // Le titre disparaît de KaraFun sans avoir été lancé.
  queue.splice(0);
  f.sync();
  assert.equal(last('turn.unsent').reason, 'skipped-in-karafun');
  assert.equal(last('turn.unsent').entryId, sent.entryId);
  // Ajout sans confirmation : signalé.
  const pending = { sel: f.sched.select(), before: new Set(), at: Date.now() - 20000, attempts: 1 };
  f.setPending(pending);
  f.sync();
  assert.equal(last('send.unconfirmed').entryId, pending.sel.song.entryId);
  // Commandes « Suivant » et « Lecture » du bar.
  const next = await call(f, 'POST', staff(f, '/api/staff/kf'), { body: { action: 'next' } });
  assert.equal(next.status, 200, next.text);
  assert.ok(last('staff.next'));
  const play = await call(f, 'POST', staff(f, '/api/staff/kf'), { body: { action: 'play' } });
  assert.equal(play.status, 200, play.text);
  assert.ok(last('staff.play'));
  // Spotify relancé par le bar.
  f.spotify.resume = async () => 'done';
  const spotify = await call(f, 'POST', staff(f, '/api/staff/spotify'), { body: { action: 'play' } });
  assert.equal(spotify.status, 200, spotify.text);
  assert.equal(last('spotify').trigger, 'staff');
  assert.equal(last('karaoke.phase').blocker, 'recovered-pending');
  // Journal pas encore ouvert : la page le dit au lieu d'échouer.
  const g = harness();
  assert.equal((await call(g, 'GET', staff(g, '/api/staff/stats'))).status, 404);
});

test('heure de fermeture atteinte avec des titres prêts : notée une seule fois', async () => {
  const f = harness();
  f.journal.open({ rules: {} });
  f.setBridge({ ready: true, connected: true, queue: [], permissions: {}, status: { state: 'idle' },
    snapshot: () => ({}), add() {}, remove() {}, next() {}, play() {} });
  await joinWithSong(f, '1', 'Alice', 601);
  f.settings.auto = true;
  f.settings.closingAt = Date.now() - 60000;
  f.sync(); f.sync();
  const events = f.journal.read(f.journal.id).events;
  assert.equal(events.filter(e => e.ev === 'closing.reached').length, 1);
  assert.equal(events.filter(e => e.ev === 'karaoke.phase').at(-1).blocker, 'closing');
});

test('signes de vie des téléphones, lecture automatique rétablie et absent à l’appel', async () => {
  const f = harness();
  f.journal.open({ rules: {} });
  const alice = await joinWithSong(f, '1', 'Alice', 701);
  const bruno = await joinWithSong(f, '1', 'Bruno', 702);
  const evs = () => f.journal.read(f.journal.id).events;
  // Un téléphone qui gère deux personnes : chacune donne signe de vie.
  const url = `/api/state?table=1&access=${alice.access}&token=${alice.token}&token=${bruno.token}`;
  assert.equal((await call(f, 'GET', url)).status, 200);
  assert.deepEqual(evs().filter(e => e.ev === 'person.seen').map(e => e.personId).sort(), [alice.personId, bruno.personId].sort());
  const other = await joinWithSong(f, '2', 'Chloé', 703);
  // Soirée du 10 octobre : des pages restées ouvertes en arrière-plan ont
  // noté des signes de vie jusqu'au lendemain midi. Page cachée : rien.
  const hidden = { headers: { 'x-page-visible': '0' } };
  assert.equal((await call(f, 'GET', `/api/state?token=${other.token}`, hidden)).status, 200);
  assert.ok(!evs().some(e => e.ev === 'person.seen' && e.personId === other.personId), 'page cachée : pas de signe de vie');
  const dan = await joinWithSong(f, '1', 'Dan', 704);
  assert.equal((await call(f, 'GET', `/api/state?table=1&access=${alice.access}&token=${dan.token}`, hidden)).status, 200);
  assert.ok(!evs().some(e => e.ev === 'person.seen' && e.personId === dan.personId), 'page de table cachée : pas de signe de vie');
  assert.equal((await call(f, 'GET', `/api/state?token=${other.token}`)).status, 200);
  assert.ok(evs().some(e => e.ev === 'person.seen' && e.personId === other.personId));
  // Un titre démarre pendant que la lecture automatique est suspendue.
  const queue = [{ queueId: 81, songId: 9, title: 'Natif' }];
  const bridge = { ready: true, connected: true, queue, permissions: {}, status: { state: 'playing', songPlaying: { queueId: 81 } },
    snapshot: () => ({}), add() {}, remove: async () => ({ ok: true }), next() {}, play() {} };
  f.setBridge(bridge);
  f.settings.autoPlayHeld = true;
  f.sync();
  assert.ok(evs().some(e => e.ev === 'autoplay.released'));
  // Absent à l'appel : le bar retire le titre suivant.
  const sel = f.sched.select();
  f.sched.commit(sel);
  f.getTracked().push({ queueId: 82, sel, addedAt: Date.now(), startedAt: null });
  queue.push({ queueId: 82, songId: sel.song.songId, singer: sel.label });
  const absent = await call(f, 'POST', staff(f, '/api/staff/kf'), { body: { action: 'absent', queueId: 82 } });
  assert.equal(absent.status, 200, absent.text);
  assert.ok(evs().some(e => e.ev === 'staff.absent' && e.entryId === sel.song.entryId));
});

// Regression: relecture PR #11 — evening.started de la nouvelle soirée notait
// la lecture et l'envoi automatiques de la soirée précédente.
test('« Nouvelle soirée » : les règles notées au début sont celles qui s’appliquent', async () => {
  for (const [auto, sending] of [[true, true], [false, false]]) {
    const f = harness({ persistent: true });
    f.journal.open({ rules: {} });
    f.settings.auto = auto;
    f.settings.autoPlay = true;
    if (sending) f.setPending({ sel: { ids: [], song: { songId: 1, title: 'x', entryId: 'e' }, label: 'x' }, before: new Set(), at: Date.now(), attempts: 1 });
    const reset = await call(f, 'POST', staff(f, '/api/staff/tables-clear'), { body: { confirmation: 'SUPPRIMER TOUTES LES TABLES' } });
    assert.equal(reset.status, 200, reset.text);
    assert.equal(reset.body.autoStopped, sending);
    const started = f.journal.current.events.find(e => e.ev === 'evening.started');
    assert.deepEqual({ auto: started.rules.auto, autoPlay: started.rules.autoPlay }, { auto: f.settings.auto, autoPlay: false });
    assert.equal(f.settings.auto, auto && !sending);
  }
});

// Liste des soirées et export (plan du 8 novembre, A5) : l'ouverture de
// chaque soirée (meta.karaoke.openedAt, sinon celle de son summary.json pour
// une archive encore sans karaoke, sinon startedAt ; la soirée en cours : sa
// première activité), triée, avec l'état de data/soirees/.bornage.json et la
// marque d'une soirée découpée ; le nom des fichiers exportés prend la même
// ouverture, au fuseau de la soirée.
test('A5 : /api/staff/stats/evenings : ouverture (meta.karaoke, summary.json, startedAt), tri, état de .bornage.json (retry, failed) et soirée découpée ; « Supprimer toutes les tables » écrit karaoke et closedBy (staff-reset) ; nom d’export à l’ouverture, au fuseau de la soirée, -prenoms gardé, « Ce soir » à sa première activité et non à la création de son journal ; /api/staff/stats donne closedBy ; une archive dont un champ de meta.json est mal formé s’ouvre et s’exporte encore', async () => {
  const { exportFileName } = require('../evening-journal');
  const f = harness({ persistent: true });
  // « Ce soir » : journal créé à la remise à zéro du matin, douze heures avant
  // sa première activité (KaraFun resté connecté). Son ouverture, et le nom de
  // son export, sont à cette activité, jamais à la création du journal (A7).
  const clock = f.journal.now;
  f.journal.now = () => clock() - 12 * 3600000;
  f.journal.open({ rules: {} });
  f.journal.now = clock;
  const P = text => Date.parse(`${text}:00+01:00`);
  const put = (id, name, data) => f.memory.disk.set(path.join(root, 'data', 'soirees', id, name), typeof data === 'string' ? data : JSON.stringify(data));
  const evening = (id, startedAt, extra = {}) => ({ format: 'karaoke-evening-meta', version: 1, eveningId: id, startedAt, endedAt: startedAt + 20 * 3600000,
    timezone: 'Europe/Paris', roster: { p1: { name: 'Léa', tableId: '1' } }, tables: { 1: { name: 'Table 1', individual: false } }, ...extra });
  const ids = { auto: '2026-11-06_0800_aaaa', old: '2026-11-01_1900_bbbb', failed: '2026-10-30_1900_cccc', retry: '2026-10-29_1900_dddd',
    piece: '2026-10-28_1900_eeee', bad: '2026-10-27_1900_ffff' };
  const closedLine = (t, fields) => JSON.stringify({ v: 1, seq: 2, t, ev: 'evening.closed', boot: 'b', ...fields }) + '\n';
  const started = t => JSON.stringify({ v: 1, seq: 1, t, ev: 'evening.started', boot: 'b', rules: {} }) + '\n';
  // Close d'office le 7 novembre à 8 h, karaoké le 6 de 20:40 à 01:55.
  put(ids.auto, 'meta.json', evening(ids.auto, P('2026-11-06T08:00'), { endedAt: P('2026-11-07T08:00'),
    karaoke: { openedAt: P('2026-11-06T20:40'), closedAt: P('2026-11-07T01:55') }, closedBy: 'auto' }));
  put(ids.auto, 'journal.jsonl', started(P('2026-11-06T08:00')) + closedLine(P('2026-11-07T08:00'), { by: 'auto', reason: 'morning', closedAt: P('2026-11-07T08:00') }));
  // Ancienne archive, sans karaoke : l'ouverture de son résumé.
  put(ids.old, 'meta.json', evening(ids.old, P('2026-11-01T19:00')));
  put(ids.old, 'journal.jsonl', started(P('2026-11-01T19:00')) + closedLine(P('2026-11-02T15:00'), { by: 'staff-reset' }));
  put(ids.old, 'summary.json', { format: 'karaoke-evening-stats', evening: { openedAt: P('2026-11-01T21:10'), closedAt: null } });
  for (const id of [ids.failed, ids.retry]) {
    put(id, 'meta.json', evening(id, P(`2026-10-${id.slice(8, 10)}T19:00`)));
    put(id, 'journal.jsonl', started(P(`2026-10-${id.slice(8, 10)}T19:00`)));
  }
  put(ids.piece, 'meta.json', evening(ids.piece, P('2026-10-28T19:00'), { karaoke: { openedAt: P('2026-10-28T21:00'), closedAt: null }, closedBy: 'auto',
    split: { from: '2026-10-20_1900_9999', part: 1, generation: 1, rule: 'v1' } }));
  put(ids.piece, 'journal.jsonl', started(P('2026-10-28T19:00')));
  // Champ mal formé (startedAt en texte, que computeStats tolère).
  put(ids.bad, 'meta.json', { ...evening(ids.bad, 0), startedAt: 'pas une heure' });
  put(ids.bad, 'journal.jsonl', started(P('2026-10-27T19:00')));
  put('', '.bornage.json', { rule: 'v1', checked: { [ids.auto]: 'ok', [ids.old]: 'ok', [ids.piece]: 'ok',
    [ids.failed]: { status: 'failed', attempts: 1, code: 'BAD_JSON', version: 'v3.5.0' }, [ids.retry]: { status: 'retry', attempts: 1, code: 'EBUSY', version: 'v3.5.0' } } });
  const alice = await joinWithSong(f, '1', 'Alice', 801);
  const firstActivity = f.journal.read(f.journal.id).events.find(e => e.ev === 'person.joined' || e.ev === 'song.requested' || e.ev === 'table.opened').t;

  const list = await call(f, 'GET', staff(f, '/api/staff/stats/evenings'));
  assert.equal(list.status, 200);
  const rows = list.body.evenings;
  assert.deepEqual(rows.map(row => row.id), [f.journal.id, ids.auto, ids.old, ids.failed, ids.retry, ids.piece, ids.bad], 'tri par ouverture');
  const byId = new Map(rows.map(row => [row.id, row]));
  assert.deepEqual([byId.get(f.journal.id).openedAt, byId.get(ids.auto).openedAt, byId.get(ids.old).openedAt, byId.get(ids.failed).openedAt],
    [firstActivity, P('2026-11-06T20:40'), P('2026-11-01T21:10'), P('2026-10-30T19:00')]);
  assert.equal(byId.get(ids.bad).openedAt, null);
  assert.deepEqual(rows.map(row => [row.repair, row.split]), [[null, false], ['ok', false], ['ok', false], ['failed', false], ['retry', false],
    ['ok', true], [null, false]]);
  // Le nom du fichier exporté prend l'ouverture, au fuseau de la soirée.
  const name = async (id, names = false) => (await call(f, 'GET', staff(f, `/api/staff/stats/export?evening=${id}${names ? '&names=1' : ''}`))).headers['content-disposition'];
  assert.equal(await name(ids.auto), 'attachment; filename="soiree-2026-11-06_2040_aaaa.json"');
  assert.equal(await name(ids.auto, true), 'attachment; filename="soiree-2026-11-06_2040_aaaa-prenoms.json"');
  assert.equal(await name(ids.old), 'attachment; filename="soiree-2026-11-01_2110_bbbb.json"');
  const tonight = await name('current');
  assert.equal(tonight, `attachment; filename="${exportFileName({ id: f.journal.id, openedAt: firstActivity, timeZone: f.journal.current.meta.timezone })}"`);
  assert.notEqual(tonight, `attachment; filename="soiree-${f.journal.id}.json"`, '« Ce soir » : pas l’heure de création du journal');
  // Archive au champ mal formé : elle s'ouvre et s'exporte encore, au nom de
  // son identifiant.
  const bad = await call(f, 'GET', staff(f, `/api/staff/stats?evening=${ids.bad}`));
  assert.equal(bad.status, 200);
  const badExport = await call(f, 'GET', staff(f, `/api/staff/stats/export?evening=${ids.bad}`));
  assert.equal(badExport.status, 200);
  assert.equal(badExport.headers['content-disposition'], `attachment; filename="soiree-${ids.bad}.json"`);
  // closedBy de la soirée choisie : meta.closedBy, sinon le by de sa ligne
  // evening.closed ; la fin de la soirée, C.
  const auto = await call(f, 'GET', staff(f, `/api/staff/stats?evening=${ids.auto}`));
  assert.deepEqual([auto.body.evening.closedBy, auto.body.evening.endedAt], ['auto', P('2026-11-07T08:00')]);
  assert.equal((await call(f, 'GET', staff(f, `/api/staff/stats?evening=${ids.old}`))).body.evening.closedBy, 'staff-reset');
  assert.equal((await call(f, 'GET', staff(f, '/api/staff/stats'))).body.evening.closedBy, null, 'soirée en cours');
  // « Supprimer toutes les tables » : karaoke et closedBy dans meta.json.
  const oldId = f.journal.id;
  const reset = await call(f, 'POST', staff(f, '/api/staff/tables-clear'), { body: { confirmation: 'SUPPRIMER TOUTES LES TABLES' } });
  assert.equal(reset.status, 200, reset.text);
  const meta = JSON.parse(f.memory.read(`data/soirees/${oldId}/meta.json`));
  const summary = JSON.parse(f.memory.read(`data/soirees/${oldId}/summary.json`));
  assert.equal(meta.closedBy, 'staff-reset');
  assert.deepEqual(meta.karaoke, { openedAt: Math.max(summary.evening.openedAt, firstActivity), closedAt: summary.evening.closedAt ?? null });
  assert.ok(alice.personId);
});

// ------------------------------------------------------------------ démarrage et réparation (A3, A4)
// Soirées du disque en mémoire. Journal mêlé de plusieurs nuits de karaoké à
// Paris (A4) : la nuit k commence `debut` + k jours, à sa table ; ses
// `inscrits` s'inscrivent, puis chacun de ses `chanteurs` demande et chante
// un titre ; un matin calme sépare deux nuits (coupure à 8 h). `close` : close
// par le bar 5 min après sa dernière ligne.
const MIN = 60000, DAY = 24 * 60 * MIN;
const PARIS = 'Europe/Paris';
const NUIT_1 = Date.parse('2026-10-20T20:00:00+02:00');
function soireeMelee({ id, nuits, debut = NUIT_1, close = false, noms = {} }) {
  const events = [];
  const add = (t, ev, fields, boot) => events.push({ ...fields, v: 1, seq: events.length + 1, t, ev, boot });
  add(debut - 30 * MIN, 'evening.started', { rules: {} }, 'nuit-1');
  nuits.forEach((nuit, k) => {
    const t0 = debut + k * DAY, boot = `nuit-${k + 1}`;
    if (nuit.ouverte !== true) add(t0, 'table.opened', { tableId: nuit.table, individual: false }, boot);
    (nuit.inscrits || []).forEach((pid, i) => add(t0 + (i + 1) * MIN, 'person.joined', { personId: pid, tableId: nuit.table }, boot));
    (nuit.chanteurs || []).forEach((pid, s) => {
      const ts = t0 + (10 + 30 * s) * MIN, entryId = `e${k}-${s}`;
      add(ts - 5 * MIN, 'song.requested', { personId: pid, entryId, songId: 100 + s, title: `Titre ${s}` }, boot);
      add(ts, 'stage.started', { queueId: k * 10 + s + 1, ids: [pid], ownerId: pid, entryId, durationSec: 200 }, boot);
      add(ts + 4 * MIN, 'stage.ended', { queueId: k * 10 + s + 1, playedSec: 240 }, boot);
    });
  });
  let endedAt = null;
  if (close) { endedAt = events.at(-1).t + 5 * MIN; add(endedAt, 'evening.closed', { by: 'staff-reset' }, `nuit-${nuits.length}`); }
  const roster = {}, tables = {};
  for (const nuit of nuits) {
    tables[nuit.table] = { name: `Table ${nuit.table}`, individual: false };
    for (const pid of [...(nuit.inscrits || []), ...(nuit.chanteurs || [])]) roster[pid] = { name: noms[pid] || `Prénom ${pid}`, tableId: nuit.table };
  }
  return { meta: { format: 'karaoke-evening-meta', version: 1, eveningId: id, startedAt: debut - 30 * MIN, endedAt,
    app: { version: 'v3.5.0', commit: null }, timezone: PARIS, roster, tables }, events };
}
const texte = events => events.map(e => JSON.stringify(e)).join('\n') + '\n';
function poser(memory, id, { meta, events }) {
  memory.ecrire(`data/soirees/${id}/meta.json`, JSON.stringify(meta, null, 1));
  memory.ecrire(`data/soirees/${id}/journal.jsonl`, texte(events));
}
const archiveMelee = (memory, id) => poser(memory, id, soireeMelee({ id, close: true,
  nuits: [{ table: '1', inscrits: ['a1', 'b1'], chanteurs: ['a1', 'b1'] }, { table: '2', inscrits: ['a2'], chanteurs: ['a2'] }] }));
const lireJson = (memory, rel) => JSON.parse(memory.lire(rel));
const eveningLines = (memory, id) => lines(memory.lire(`data/soirees/${id}/journal.jsonl`));
// Lignes du journal du serveur écrites par appLog, sans leur heure.
const serverLog = f => [...f.memory.contenus('journal')].filter(([rel]) => /^journal\/serveur-.*\.log$/.test(rel))
  .flatMap(([, text]) => text.split('\n').filter(Boolean).map(line => line.slice(line.indexOf(' ') + 1)));
const ACTIVE = 'Réparation des soirées : active.';
const COUPEE = 'Réparation des soirées : coupée (KARAOKE_REPAIR=off). La remise à zéro du matin reste. Pour la rallumer, retire KARAOKE_REPAIR (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »).';
const prudence = value => `Réparation des soirées : coupée par prudence, KARAOKE_REPAIR="${value}" non reconnue (attendu : off). Corrige la valeur, ou retire-la pour rallumer la réparation (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »).`;
const FIN = /^Réparation des soirées closes terminée : (\d+) vérifiées, (\d+) découpées, (\d+) en échec, (\d+) à refaire ; en \d+ ms\.$/;
const notesOf = f => f.sched.log.map(entry => entry.msg);
const REPAIR_NOTE = 'Au démarrage, la soirée précédente n’a pas pu être séparée de celle-ci : elle est peut-être encore là. ' +
  'Envoi automatique coupé : vérifie la file, puis « Supprimer toutes les tables » si la soirée précédente est encore là. Préviens le mainteneur.';
const turn = () => new Promise(resolve => setImmediate(resolve));
// Attend `ready()`, en cédant la main entre deux essais ; jamais un délai fixe.
async function until(ready, label, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > deadline) assert.fail(`${label} : rien après ${ms} ms`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

// Premier démarrage d'une copie neuve : soirée ouverte, puis « Alice » et
// « Bruno » inscrits à la table 1 ; rend le harnais et leurs identifiants.
async function firstNight(options = {}) {
  const f = harness({ persistent: true, ...options });
  f.startNight();
  const alice = await joinWithSong(f, '1', 'Alice', 101);
  const bruno = await joinWithSong(f, '1', 'Bruno', 102);
  return { f, pA: alice.personId, pB: bruno.personId };
}

// Règles en vigueur d'après le journal seul : celles du début, puis chaque changement.
function rulesOf(f, id) {
  const events = lines(f.memory.read(`data/soirees/${id}/journal.jsonl`));
  const rules = { ...events.find(e => e.ev === 'evening.started').rules };
  for (const e of events) if (e.ev === 'settings.changed' && e.setting in rules) rules[e.setting] = e.to;
  return { rules, events };
}

// Avant : une soirée ouverte au démarrage notait les réglages d'origine du
// programme, pas ceux que la sauvegarde restaurait juste après ; le rejeu et
// les statistiques lisaient donc les mauvaises règles.
test('soirée neuve ouverte au démarrage : le journal décrit les règles restaurées, sans les compter comme des gestes du bar', async () => {
  const { f } = await firstNight();
  Object.assign(f.sched.opts, { lineHeadStartMin: 20, lineTableTurn: false, requirePresence: true });
  f.settings.pushDelaySec = 25;
  await joinWithSong(f, '1', 'Chloé', 103);
  const loaded = plain(f.saves.at(-1));
  assert.equal(loaded.settings.pushDelaySec, 25);
  // Le journal de cette soirée est perdu : le démarrage en ouvre un neuf.
  const g = harness({ persistent: true, loaded });
  g.startNight();
  const { rules, events } = rulesOf(g, g.journal.id);
  assert.deepEqual([rules.waitLine, rules.lineHeadStartMin, rules.lineTableTurn, rules.requirePresence, rules.pushDelaySec], [true, 20, false, true, 25]);
  assert.ok(events.filter(e => e.ev === 'settings.changed').every(e => e.restored === true));
  const stats = await call(g, 'GET', staff(g, `/api/staff/stats?evening=${g.journal.id}`));
  assert.equal(stats.status, 200, stats.text);
  assert.doesNotMatch(stats.text, /"settings":[1-9]/, 'aucun réglage touché par le bar');
});

// Étape de sauvegarde du jalon 2 (C1) : après un retour arrière, une version
// d'avant le jalon 2 refait les tables sans `instance` mais garde les
// personnes entières, `movedFrom` compris. Revenue au jalon 2, la table
// reprise reçoit une instance neuve et le `movedFrom` qui la nomme est retiré :
// sans cela, la table passerait pour reprise sous le même numéro et ses
// téléphones ne recevraient que { relocated, tableClosed: true }.
test('C1 : table reprise sans instance après un retour arrière : movedFrom qui la nomme retiré avec un avertissement, sa page rend son état, sans tableClosed', async () => {
  const f = harness({ persistent: true });
  f.startNight();
  const alice = await joinWithSong(f, '1', 'Alice', 101);
  const bruno = await joinWithSong(f, '1', 'Bruno', 102);
  f.sched.table('2').headcount = 4;
  f.access.issue('2');
  const moved = await call(f, 'POST', staff(f, '/api/staff/people/move'), { body: { personIds: [alice.personId], from: '1', to: '2' } });
  assert.equal(moved.status, 200, moved.text);
  const loaded = plain(f.saves.at(-1));
  const saved = loaded.scheduler.people.find(p => p.id === alice.personId);
  assert.equal(saved.movedFrom?.tableId, '1', 'déplacement sauvegardé');
  // Sauvegarde réécrite par une version d'avant le jalon 2 : tables sans instance.
  for (const table of loaded.scheduler.tables) delete table.instance;
  const start = serverLog(f).length;
  const g = harness({ persistent: true, memory: f.memory, loaded });
  g.startNight();
  const person = g.sched.people.get(alice.personId);
  assert.equal(person.tableId, '2');
  assert.equal(person.movedFrom, undefined, 'movedFrom qui nomme une table reprise sans instance : retiré');
  assert.match(g.sched.table('1', false).instance, /^[a-f0-9]{12}$/, 'instance neuve');
  assert.ok(serverLog(g).slice(start).some(line => /déplacement de table de la personne .* retiré : la table 1 reprise sans identifiant d'instance/.test(line)),
    `avertissement au journal du serveur : ${serverLog(g).slice(start).join(' | ')}`);
  const state = await call(g, 'GET', `/api/state?table=1&access=${encodeURIComponent(bruno.access)}`, { port: g.PUBLIC_PORT,
    headers: { 'x-person-tokens': JSON.stringify([alice.token, bruno.token]) } });
  assert.equal(state.status, 200, state.text);
  assert.equal(state.body.tableClosed, undefined, 'la page de la table rend son état');
  assert.ok(state.body.tablePeople.some(p => p.id === bruno.personId), 'Bruno garde sa page');
});

test('A3 : startNight() répare la soirée en cours avant journal.open : soirée de deux nuits sauvegardée, premier morceau archivé, la soirée reprise à son dernier morceau, un seul app.started, résultat gardé pour la vérification de démarrage', async () => {
  const { f, pA, pB } = await firstNight();
  const id = f.journal.id;
  assert.equal(f.saves.at(-1).evening.id, id, 'la sauvegarde désigne la soirée en cours');
  poser(f.memory, id, soireeMelee({ id, nuits: [{ table: '1', inscrits: [pA, pB], chanteurs: [pA, pB] },
    { table: '1', ouverte: true, chanteurs: [pB] }], noms: { [pA]: 'Alice', [pB]: 'Bruno' } }));
  const loaded = f.saves.at(-1);
  loaded.settings.auto = true;
  // L'essai porte sur la réparation avant journal.open, pas sur la fin de
  // soirée : ses nuits datent d'octobre, et la vérification de démarrage
  // (A2) remettrait à zéro le dernier morceau. Interrupteur coupé, elle n'y
  // touche pas.
  loaded.settings.autoNewEvening = false;
  const g = harness({ persistent: true, memory: f.memory, loaded });
  // Le journal du serveur est celui de f (même disque) : seules les lignes
  // de ce démarrage jugent l'ordre.
  const start = serverLog(f).length;
  g.startNight();
  assert.equal(g.journal.id, id, 'dernier morceau : l’identifiant d’origine, pointé par la sauvegarde');
  const meta = g.journal.current.meta;
  assert.equal(meta.split?.part, 2);
  const previous = meta.split.previous;
  assert.ok(previous && previous !== id, 'morceau archivé nommé');
  const archived = lireJson(g.memory, `data/soirees/${previous}/meta.json`);
  assert.equal(archived.split.part, 1);
  assert.equal(eveningLines(g.memory, previous).at(-1).ev, 'evening.closed');
  // journal.open après la réparation : un seul app.started de ce démarrage,
  // après les lignes reportées du morceau en cours.
  const events = g.journal.current.events;
  const started = events.filter(e => e.ev === 'app.started' && e.boot === g.journal.boot);
  assert.equal(started.length, 1);
  assert.equal(started[0].restored, true);
  assert.ok(events.indexOf(started[0]) > events.findLastIndex(e => e.carried === true), 'reprise notée après les lignes reportées');
  const r = g.startupRepair();
  assert.equal(r.status, 'split');
  assert.equal(r.current, true);
  assert.equal(r.previous.id, previous);
  assert.equal(r.previous.cut, meta.split.cut);
  assert.equal(g.settings.auto, true, 'découpage réussi : l’envoi n’est pas coupé par la réparation');
  const log = serverLog(g).slice(start);
  const at = text => log.findIndex(line => line.startsWith(text));
  assert.ok(at(ACTIVE) >= 0 && at(ACTIVE) < at(`Réparation : ${id} découpée en 2 morceaux`), log.join('\n'));
  assert.ok(at(`Réparation : ${id} découpée en 2 morceaux`) < at('Soirée restaurée :'), log.join('\n'));
  // Sans sauvegarde (installation neuve) : rien à réparer.
  const fresh = harness({ persistent: true });
  fresh.startNight();
  assert.equal(fresh.startupRepair(), null);
  assert.ok(serverLog(fresh).includes(ACTIVE));
});

test('A4 : soirée en cours en échec au démarrage (journal d’origine impossible à réécrire, EIO) : ouverte telle quelle, envoi automatique coupé, une note au bar, retry noté, la file démarre', async () => {
  const { f, pA, pB } = await firstNight();
  const id = f.journal.id;
  poser(f.memory, id, soireeMelee({ id, nuits: [{ table: '1', inscrits: [pA, pB], chanteurs: [pA, pB] },
    { table: '1', ouverte: true, chanteurs: [pB] }] }));
  const before = f.memory.lire(`data/soirees/${id}/journal.jsonl`);
  const loaded = f.saves.at(-1);
  loaded.settings.auto = true;
  const g = harness({ persistent: true, memory: f.memory, loaded });
  g.memory.crochet = (op, chemin, info) => (op === 'rename' && info.vers === `data/soirees/${id}/journal.jsonl` ? 'EIO' : null);
  g.startNight();
  g.memory.crochet = null;
  assert.equal(g.startupRepair().status, 'retry');
  assert.equal(g.journal.id, id);
  assert.equal(g.journal.current.meta.split, undefined, 'soirée ouverte telle quelle, sans découpage');
  assert.ok(g.memory.lire(`data/soirees/${id}/journal.jsonl`).startsWith(before), 'journal d’origine intact');
  assert.equal(g.settings.auto, false, 'envoi automatique coupé');
  const notes = notesOf(g).filter(msg => msg.includes('n’a pas pu être séparée'));
  assert.equal(notes.length, 1, notesOf(g).join('\n'));
  assert.equal(notes[0], REPAIR_NOTE);
  const failures = serverLog(g).filter(line => line.startsWith(`Réparation : ${id} en échec`));
  assert.deepEqual(failures, [`Réparation : ${id} en échec à l'étape « journal » (EIO, essai 1 sur 3) : reprise au prochain démarrage.`]);
  assert.deepEqual(lireJson(g.memory, 'data/soirees/.bornage.json').checked[id], { status: 'retry', attempts: 1, code: 'EIO', version: g.journal.app.version });
  assert.equal(g.saves.length, 1, 'première sauvegarde obligatoire écrite');
  assert.equal(g.saves[0].settings.auto, false);
  assert.equal((await call(g, 'GET', '/healthz')).status, 200);
  // Réparation qui lève (appel mal formé) : comptée comme un échec, une ligne
  // sans le message de l'erreur, la soirée ouverte telle quelle.
  const h = harness({ persistent: true, memory: g.memory, loaded });
  h.journal.repair = () => { throw new TypeError('message de Léa'); };
  h.startNight();
  assert.equal(h.startupRepair().status, 'failed');
  assert.equal(h.journal.id, id);
  assert.equal(h.settings.auto, false);
  assert.ok(notesOf(h).includes(REPAIR_NOTE));
  const thrown = serverLog(h).filter(line => line.startsWith(`Réparation : ${id} en échec au démarrage`));
  assert.equal(thrown.length, 1);
  assert.match(thrown[0], /^Réparation : \S+ en échec au démarrage \(TypeError\) : soirée ouverte telle quelle\. Pile : at /);
  assert.ok(!thrown[0].includes('Léa'), 'jamais le message de l’erreur');
});

// Notes au bar de la réparation (soirée en cours en échec, ou soirée close)
// écrites par ce démarrage, après le journal du bar repris de `save` ; toutes
// quand ce journal a été remis à zéro (sauvegarde d'une soirée déjà close, A3).
const repairNotes = (f, save) => {
  const notes = notesOf(f), restored = save.scheduler.log.map(entry => entry.msg);
  const kept = restored.every((msg, i) => notes[i] === msg) ? restored.length : 0;
  return notes.slice(kept).filter(msg => msg.includes('n’a pas pu être séparée') || msg.includes('réparation impossible'));
};
const CLOSED_RETRY_NOTE = /^Soirée du \S+ \d+ \S+ · \d\d:\d\d : réparation impossible pour l’instant, réessayée au prochain démarrage\.$/;

test('A4 : sauvegarde qui désigne une soirée déjà close et fusionnée (arrêt entre la clôture et la sauvegarde), sa copie impossible à écrire (EIO) : un seul essai à ce démarrage, que la passe des soirées closes ne refait pas ; au bar, la seule note d’une soirée close ; envoi automatique inchangé', async () => {
  const { f } = await firstNight();
  const id = f.journal.id;
  poser(f.memory, id, soireeMelee({ id, close: true, nuits: [{ table: '1', inscrits: ['a1'], chanteurs: ['a1'] },
    { table: '2', inscrits: ['a2'], chanteurs: ['a2'] }] }));
  const loaded = f.saves.at(-1);
  loaded.settings.auto = true;
  const g = harness({ persistent: true, memory: f.memory, loaded });
  const start = serverLog(g).length;
  g.memory.crochet = (op, chemin) => (op === 'write' || op === 'open') && chemin.startsWith(`data/soirees-originales/${id}/`) ? 'EIO' : null;
  g.startNight();
  const r = g.startupRepair();
  assert.deepEqual([r.id, r.status, r.current, r.attempts], [id, 'retry', false, 1], 'soirée close : pas la soirée en cours');
  assert.notEqual(g.journal.id, id, 'journal.open ne rouvre pas une soirée close');
  assert.equal(g.settings.auto, true, 'envoi automatique inchangé');
  assert.equal(g.saves[0].settings.auto, true);
  const counts = await g.repairClosedEvenings();
  g.memory.crochet = null;
  assert.deepEqual(plain(counts), { verified: 0, cut: 0, failed: 0, retry: 0 }, 'la passe ne la refait pas');
  assert.deepEqual(lireJson(g.memory, 'data/soirees/.bornage.json').checked[id], { status: 'retry', attempts: 1, code: 'EIO', version: g.journal.app.version },
    'un seul essai à ce démarrage');
  const failures = serverLog(g).slice(start).filter(line => line.startsWith(`Réparation : ${id} en échec`));
  assert.deepEqual(failures, [`Réparation : ${id} en échec à l'étape « copie » (EIO, essai 1 sur 3) : reprise au prochain démarrage.`]);
  const notes = repairNotes(g, loaded);
  assert.equal(notes.length, 1, notes.join('\n'));
  assert.match(notes[0], CLOSED_RETRY_NOTE);
});

const CLOSED_FAILED_NOTE = /^Soirée du \S+ \d+ \S+ · \d\d:\d\d : réparation impossible, à vérifier : préviens le mainteneur\.$/;

test('A4 : sauvegarde d’une soirée close notée ok, split ou failed à cette version, son meta.json illisible une fois au démarrage (EBUSY, avant de savoir si elle est ouverte) : entrée gardée ; ok ou split, aucune note au bar, rien ne la réessaierait ; failed, la note d’une soirée close notée failed, jamais « réessayée » ; envoi automatique inchangé ; la passe des soirées closes n’y change rien', async () => {
  for (const [kept, expected] of [['ok', []], ['split', []], ['failed', [CLOSED_FAILED_NOTE]]]) {
    const { f } = await firstNight();
    const id = f.journal.id;
    poser(f.memory, id, soireeMelee({ id, close: true, nuits: [{ table: '1', inscrits: ['a1'], chanteurs: ['a1'] },
      { table: '2', inscrits: ['a2'], chanteurs: ['a2'] }] }));
    const entry = kept === 'failed' ? { status: 'failed', attempts: 3, code: 'ENOSPC', version: f.journal.app.version } : kept;
    f.memory.ecrire('data/soirees/.bornage.json', JSON.stringify({ rule: 'v1', checked: { [id]: entry } }) + '\n');
    const loaded = f.saves.at(-1);
    loaded.settings.auto = true;
    const g = harness({ persistent: true, memory: f.memory, loaded });
    let fois = 1;
    g.memory.crochet = (op, chemin) => (op === 'read' && chemin === `data/soirees/${id}/meta.json` && fois-- > 0 ? 'EBUSY' : null);
    g.startNight();
    g.memory.crochet = null;
    const notes = repairNotes(g, loaded);
    assert.equal(notes.length, expected.length, `${kept} :\n${notes.join('\n')}`);
    expected.forEach((note, i) => assert.match(notes[i], note, kept));
    const r = g.startupRepair();
    assert.deepEqual([r.id, r.status, r.current, r.attempts, r.kept], [id, 'retry', false, null, kept], kept);
    assert.notEqual(g.journal.id, id, `${kept} : soirée close, une nouvelle ouverte`);
    assert.equal(g.settings.auto, true, `${kept} : envoi automatique inchangé`);
    assert.deepEqual(lireJson(g.memory, 'data/soirees/.bornage.json').checked[id], entry, `${kept} : entrée gardée`);
    // La passe des soirées closes ne la revoit pas : rien ne change.
    const files = g.memory.contenus(`data/soirees/${id}`);
    const index = g.memory.lire('data/soirees/.bornage.json');
    const counts = await g.repairClosedEvenings();
    assert.deepEqual(plain(counts), { verified: 0, cut: 0, failed: 0, retry: 0 }, kept);
    assert.deepEqual(g.memory.contenus(`data/soirees/${id}`), files, `${kept} : fichiers tels quels`);
    assert.equal(g.memory.lire('data/soirees/.bornage.json'), index, `${kept} : index tel quel`);
    assert.deepEqual(repairNotes(g, loaded), notes, `${kept} : aucune note de plus`);
  }
});

test('A4 : soirée en cours dont meta.json ne se lit pas (EACCES durable), trois démarrages de suite : un essai par démarrage, retry 1 puis 2, puis failed (attempts: 3), jamais refaite par la passe du démarrage qui vient de l’essayer ; au premier, soirée en cours en échec (envoi automatique coupé, une seule note), puis les notes d’une soirée close', async () => {
  const { f, pA, pB } = await firstNight();
  const id = f.journal.id;
  poser(f.memory, id, soireeMelee({ id, nuits: [{ table: '1', inscrits: [pA, pB], chanteurs: [pA, pB] },
    { table: '1', ouverte: true, chanteurs: [pB] }] }));
  const memory = f.memory;
  const loaded = f.saves.at(-1);
  loaded.settings.auto = true;
  memory.crochet = (op, chemin) => (op === 'read' && chemin === `data/soirees/${id}/meta.json` ? 'EACCES' : null);
  const attempts = () => lireJson(memory, 'data/soirees/.bornage.json').checked[id];
  const entry = (status, n) => ({ status, attempts: n, code: 'EACCES', version: f.journal.app.version });
  try {
    // Premier démarrage : la soirée de la sauvegarde, illisible, compte comme
    // la soirée en cours ; journal.open en commence une nouvelle.
    let start = serverLog(f).length;
    const g = harness({ persistent: true, memory, loaded });
    g.startNight();
    assert.notEqual(g.journal.id, id);
    await g.repairClosedEvenings();
    assert.deepEqual(attempts(), entry('retry', 1), 'premier démarrage : un seul essai');
    let failures = serverLog(g).slice(start).filter(line => line.startsWith(`Réparation : ${id} en échec`));
    assert.equal(failures.length, 1, failures.join('\n'));
    assert.match(failures[0], /\(EACCES, essai 1 sur 3\) : reprise au prochain démarrage\.$/);
    assert.deepEqual(repairNotes(g, loaded), [REPAIR_NOTE]);
    assert.equal(g.settings.auto, false, 'soirée en cours en échec : envoi automatique coupé');
    // Résultat gardé pour le second commit (repairFailed, A2) : l'échec est
    // celui de la soirée en cours.
    const r = g.startupRepair();
    assert.deepEqual([r.id, r.status, r.current, r.attempts], [id, 'retry', true, 1]);
    // Démarrages suivants : la sauvegarde désigne la soirée nouvelle, la
    // passe des soirées closes reprend l'ancienne, une fois par démarrage.
    let previous = g;
    // Sans meta.json lisible, la note la nomme par son identifiant.
    for (const [n, status, note] of [[2, 'retry', `Soirée ${id} : réparation impossible pour l’instant, réessayée au prochain démarrage.`],
      [3, 'failed', `Soirée ${id} : réparation impossible, à vérifier : préviens le mainteneur.`]]) {
      start = serverLog(previous).length;
      const save = previous.saves.at(-1);
      const h = harness({ persistent: true, memory, loaded: save });
      h.startNight();
      await h.repairClosedEvenings();
      assert.deepEqual(attempts(), entry(status, n), `démarrage ${n}`);
      failures = serverLog(h).slice(start).filter(line => line.startsWith(`Réparation : ${id} en échec`));
      assert.equal(failures.length, 1, `démarrage ${n} :\n${failures.join('\n')}`);
      assert.ok(failures[0].includes(`(EACCES, essai ${n} sur 3)`), failures[0]);
      assert.deepEqual(repairNotes(h, save), [note], `démarrage ${n}`);
      previous = h;
    }
  } finally { memory.crochet = null; }
});

test('A3 : sauvegarde dont l’identifiant de soirée est mal formé (« ../x », 42, null, une date en lettres) : rien à réparer (startupRepair() null), aucune ligne « Réparation : », envoi automatique inchangé, aucune note de la réparation au bar, une soirée nouvelle ouverte', async () => {
  const { f } = await firstNight();
  const id = f.journal.id;
  for (const bad of ['../x', 42, null, '2026-13-45_9999_zzzz']) {
    const label = JSON.stringify(bad);
    const loaded = plain(f.saves.at(-1));
    loaded.evening.id = bad;
    loaded.settings.auto = true;
    const g = harness({ persistent: true, memory: f.memory, loaded });
    const start = serverLog(f).length;
    g.startNight();
    assert.equal(g.startupRepair(), null, label);
    assert.deepEqual(serverLog(g).slice(start).filter(line => line.startsWith('Réparation :')), [], label);
    assert.equal(g.settings.auto, true, label);
    assert.equal(g.saves[0].settings.auto, true, label);
    assert.deepEqual(repairNotes(g, loaded), [], label);
    assert.notEqual(g.journal.id, id, `${label} : soirée nouvelle`);
  }
});

test('A3 : meta.roster de la soirée en cours au démarrage qui suit sa réparation : les personnes de la veille ni reportées ni citées n’y reviennent pas (journalRoster, puis journalNames à chaque ligne) ; soirée jamais découpée dont la ligne person.joined et meta.json ont échoué : le prénom revient au redémarrage', async () => {
  const { f, pA, pB } = await firstNight();
  const id = f.journal.id;
  poser(f.memory, id, soireeMelee({ id, nuits: [{ table: '1', inscrits: [pA, pB], chanteurs: [pA, pB] },
    { table: '1', ouverte: true, chanteurs: [pB] }], noms: { [pA]: 'Alice', [pB]: 'Bruno' } }));
  // Interrupteur coupé : la vérification de démarrage (A2) ne remet pas à
  // zéro ce dernier morceau d'octobre ; l'essai porte sur meta.roster.
  const g = harness({ persistent: true, memory: f.memory, loaded: { ...f.saves.at(-1), settings: { ...f.saves.at(-1).settings, autoNewEvening: false } } });
  g.startNight();
  assert.ok(g.journal.current.meta.split, 'morceau découpé par la réparation');
  assert.ok(g.sched.people.has(pA) && g.sched.people.has(pB), 'la veille reste en mémoire');
  const roster = () => g.journal.current.meta.roster;
  assert.deepEqual(Object.keys(roster()), [pB], 'Alice, ni reportée ni citée, ne revient pas');
  assert.equal(roster()[pB].name, 'Bruno');
  // Une ligne qui ne la cite pas (signe de vie du téléphone) ne la fait pas
  // entrer ; une ligne qui la cite, oui ; un prénom présent suit la mémoire.
  g.journalEvent('person.seen', { personId: pA });
  assert.equal(Object.hasOwn(roster(), pA), false, 'person.seen ne cite pas');
  g.sched.people.get(pB).name = 'Bruno B.';
  g.journalEvent('person.seen', { personId: pB });
  assert.equal(roster()[pB].name, 'Bruno B.', 'prénom d’une personne déjà présente mis à jour');
  g.journalEvent('song.requested', { personId: pA, entryId: 'x1', songId: 7, title: 'Titre' });
  assert.equal(roster()[pA]?.name, 'Alice', 'citée par sa demande : elle entre');
  // Inscrite dans le morceau (person.joined, noté par l'ordonnanceur) : elle
  // entre aussi.
  const zoe = g.sched.join({ tableId: '1', name: 'Zoé' });
  assert.equal(roster()[zoe.id]?.name, 'Zoé');
  // Démarrage suivant : ces lignes, écrites à l'heure réelle, sont une
  // activité après le C du morceau (le matin du 22 octobre), que la
  // réparation recoupe (génération 2). Alice (sa demande) et Zoé (son
  // inscription) sont dans le nouveau morceau ; Bruno, qui n'y a qu'un signe
  // de vie de son téléphone, ni reporté ni cité, n'y revient pas, bien qu'il
  // reste en mémoire.
  const h = harness({ persistent: true, memory: g.memory, loaded: g.saves.at(-1) });
  h.startNight();
  assert.equal(h.journal.current.meta.split?.generation, 2);
  assert.ok(h.sched.people.has(pB));
  assert.deepEqual(Object.keys(h.journal.current.meta.roster).sort(), [pA, zoe.id].sort());

  // Soirée jamais découpée : la ligne person.joined de Zoé et meta.json en
  // échec, puis redémarrage simulé : son prénom revient dans meta.roster.
  const k = harness({ persistent: true });
  k.startNight();
  const kid = k.journal.id;
  k.sched.table('1').headcount = 4;
  const access = k.access.get('1') || k.access.issue('1');
  k.memory.crochet = (op, chemin) => ((op === 'append' && chemin === `data/soirees/${kid}/journal.jsonl`) ||
    (op === 'write' && chemin.startsWith(`data/soirees/${kid}/meta.json`)) ? 'EIO' : null);
  const joined = await call(k, 'POST', '/api/table/person', { body: { table: '1', access, name: 'Zoé' } });
  k.memory.crochet = null;
  assert.equal(joined.status, 200, joined.text);
  const zid = joined.body.id;
  assert.equal(Object.hasOwn(lireJson(k.memory, `data/soirees/${kid}/meta.json`).roster, zid), false, 'meta.json sans Zoé sur le disque');
  assert.ok(!eveningLines(k.memory, kid).some(e => e.ev === 'person.joined' && e.personId === zid), 'ligne person.joined perdue');
  const m = harness({ persistent: true, memory: k.memory, loaded: k.saves.at(-1) });
  m.startNight();
  assert.equal(m.journal.current.meta.split, undefined);
  assert.equal(m.journal.current.meta.roster[zid]?.name, 'Zoé', 'prénom revenu dans meta.roster');
});

test('A4 : KARAOKE_REPAIR : off, OFF et « off » avec une espace finale coupent (deuxième ligne), 0 coupe par prudence (troisième ligne, valeur coupée à 20 caractères), vide ou absente : active ; .bornage.json écrit seulement avec la réparation active', async () => {
  const ARCHIVE = '2026-10-20_1930_a0a0';
  for (const [value, line, active] of [[undefined, ACTIVE, true], ['', ACTIVE, true], ['off', COUPEE, false], ['OFF', COUPEE, false],
    ['off ', COUPEE, false], ['0', prudence('0'), false], ['valeur-beaucoup-trop-longue', prudence('valeur-beaucoup-trop'), false]]) {
    const label = JSON.stringify(value);
    const memory = memoryDisk();
    archiveMelee(memory, ARCHIVE);
    const before = memory.contenus('data/soirees');
    const f = harness({ persistent: true, memory, env: value === undefined ? {} : { KARAOKE_REPAIR: value } });
    f.startNight();
    const counts = await f.repairClosedEvenings();
    const status = serverLog(f).filter(text => text.startsWith('Réparation des soirées :'));
    assert.deepEqual(status, [line], label);
    assert.equal(f.journal.repairEnabled, active, label);
    assert.equal(memory.existe('data/soirees/.bornage.json'), active, `${label} : .bornage.json`);
    if (active) {
      assert.deepEqual(plain(counts), { verified: 1, cut: 1, failed: 0, retry: 0 }, label);
      assert.equal(lireJson(memory, 'data/soirees/.bornage.json').checked[ARCHIVE], 'split', label);
    } else {
      assert.equal(counts, null, label);
      for (const [rel, text] of before) assert.equal(memory.lire(rel), text, `${label} : ${rel} inchangé`);
      assert.equal(memory.fichiers('data/soirees-originales').length, 0, label);
      assert.ok(!serverLog(f).some(text => text.startsWith('Réparation des soirées closes')), `${label} : aucune passe`);
    }
  }
});

test('A7 : environnement du harnais sans KARAOKE_* : avec KARAOKE_REPAIR=off posé dans l’environnement de l’essai, puis rendu, un harnais neuf répare quand même la soirée fusionnée ; disque du harnais : statSync sur data/ lève « méthode non simulée »', async () => {
  const ARCHIVE = '2026-10-20_1930_b1b1';
  const had = Object.hasOwn(process.env, 'KARAOKE_REPAIR');
  const saved = process.env.KARAOKE_REPAIR;
  process.env.KARAOKE_REPAIR = 'off';
  let f;
  try {
    const memory = memoryDisk();
    archiveMelee(memory, ARCHIVE);
    f = harness({ persistent: true, memory });
    f.startNight();
  } finally {
    if (had) process.env.KARAOKE_REPAIR = saved; else delete process.env.KARAOKE_REPAIR;
  }
  assert.ok(serverLog(f).includes(ACTIVE));
  const counts = await f.repairClosedEvenings();
  assert.deepEqual(plain(counts), { verified: 1, cut: 1, failed: 0, retry: 0 });
  assert.equal(lireJson(f.memory, 'data/soirees/.bornage.json').checked[ARCHIVE], 'split');
  assert.throws(() => f.memory.memFs.statSync(path.join(root, 'data')), { message: 'méthode non simulée : fs.statSync("data"). ' +
    'Le disque en mémoire n\'a que existsSync, readFileSync, writeFileSync, appendFileSync, renameSync, unlinkSync, mkdirSync, readdirSync, ' +
    'openSync, fsyncSync et closeSync (A4, « Trace et contraintes ») : réécris l\'appel avec elles.' });
});

test('A4 : liste de data/soirees qui lève EIO (crochet d’erreur), deux démarrages de suite : la ligne « interrompue » avec sa pile sans le message, les routes répondent, aucune exception ne sort du bac à sable, .bornage.json pas réécrit', async () => {
  const ARCHIVE = '2026-10-20_1930_c2c2';
  const memory = memoryDisk();
  archiveMelee(memory, ARCHIVE);
  memory.ecrire('data/soirees/.bornage.json', JSON.stringify({ rule: 'v1', checked: { '2026-10-01_1900_dddd': 'ok' } }) + '\n');
  const index = memory.octets('data/soirees/.bornage.json');
  const escaped = [];
  const catcher = error => escaped.push(error);
  process.on('uncaughtException', catcher);
  try {
    let loaded = null;
    for (const start of [1, 2]) {
      const f = harness({ persistent: true, memory, loaded });
      f.startNight();
      memory.crochet = (op, chemin) => (op === 'readdir' && chemin === 'data/soirees' ? 'EIO' : null);
      // Une mise à jour au premier tour : la liste se lit dans une minuterie,
      // hors de la promesse, d'où une exception sortirait du rappel.
      let polls = 0;
      f.serverUpdate.isBusy = () => polls++ === 0;
      const counts = await f.repairClosedEvenings();
      assert.equal(counts, null, `démarrage ${start}`);
      const stopped = serverLog(f).filter(line => line.startsWith('Réparation des soirées closes'));
      assert.equal(stopped.length, start, `démarrage ${start} : une ligne par démarrage\n${stopped.join('\n')}`);
      assert.match(stopped.at(-1), /^Réparation des soirées closes interrompue \(Error, code EIO\) : reprise au prochain démarrage\. Pile : at .+$/);
      // Le message de l'erreur (« EIO: readdir '<chemin>' ») n'y est pas.
      assert.ok(!stopped.at(-1).includes('EIO:') && !stopped.at(-1).includes('soirees\''), `pile sans le message de l’erreur : ${stopped.at(-1)}`);
      assert.ok(!stopped.at(-1).includes(root), 'aucun chemin absolu dans la pile');
      for (const route of ['/healthz', staff(f, '/api/staff/state'), staff(f, '/api/staff/stats/evenings')]) {
        assert.equal((await call(f, 'GET', route)).status, 200, `${route.split('?')[0]} au démarrage ${start}`);
      }
      memory.crochet = null;
      assert.ok(memory.octets('data/soirees/.bornage.json').equals(index), `démarrage ${start} : .bornage.json pas réécrit`);
      loaded = f.saves.at(-1);
    }
    await turn();
  } finally { process.off('uncaughtException', catcher); }
  assert.deepEqual(escaped, [], 'aucune exception sortie d’un rappel');
});

test('A3 : réparation des soirées closes (A4) : une à une après la mise en écoute (setImmediate), arrêtée pendant une mise à jour (isBusy) puis reprise ; notes au bar d’un échec (retry, failed) ; ligne de fin ; une archive notée failed n’est pas refaite au démarrage suivant, et l’est si la version ou la règle change', async () => {
  const A = '2026-10-20_1930_a1a1', B = '2026-10-21_1930_b2b2', C = '2026-10-22_1930_c3c3', D = '2026-10-23_1930_d4d4';
  const memory = memoryDisk();
  archiveMelee(memory, A);
  archiveMelee(memory, B);
  // C : un champ de meta.json mal formé (failed, BAD_META) ; D : la copie
  // impossible à écrire (retry, EIO).
  const bad = soireeMelee({ id: C, close: true, nuits: [{ table: '1', inscrits: ['c1'], chanteurs: ['c1'] }] });
  poser(memory, C, { meta: { ...bad.meta, startedAt: 'pas une heure' }, events: bad.events });
  archiveMelee(memory, D);
  const f = harness({ persistent: true, memory });
  f.startNight();
  assert.equal(memory.existe('data/soirees/.bornage.json'), false, 'aucune soirée close réparée pendant startNight()');
  const calls = [];
  const probes = [];
  const repair = f.journal.repair.bind(f.journal);
  let busy = false, busyCalls = 0;
  f.serverUpdate.isBusy = () => { if (busy) busyCalls++; return busy; };
  f.journal.repair = options => {
    const r = repair(options);
    calls.push([options.id, r.status]);
    // Relevé au tour de boucle suivant : une passe qui enchaînerait les
    // soirées sans rendre la main relèverait 4, 4, 4, 4.
    setImmediate(() => probes.push(calls.length));
    if (calls.length === 1) busy = true;
    return r;
  };
  memory.crochet = (op, chemin) => (op === 'write' || op === 'open') && chemin.startsWith(`data/soirees-originales/${D}/`) ? 'EIO' : null;
  const done = f.repairClosedEvenings();
  assert.ok(calls.length <= 1, 'au plus une soirée avant de rendre la main');
  await until(() => busyCalls >= 2, 'attente de la fin de la mise à jour');
  assert.equal(calls.length, 1, 'aucune soirée pendant la mise à jour');
  busy = false;
  const counts = await done;
  memory.crochet = null;
  assert.deepEqual(calls, [[A, 'split'], [B, 'split'], [C, 'failed'], [D, 'retry']]);
  assert.deepEqual(probes.slice(0, 4), [1, 2, 3, 4], 'une soirée par tour de boucle');
  assert.deepEqual(plain(counts), { verified: 2, cut: 2, failed: 1, retry: 1 });
  const end = serverLog(f).filter(line => line.startsWith('Réparation des soirées closes'));
  assert.equal(end.length, 1, end.join('\n'));
  assert.deepEqual(FIN.exec(end[0])?.slice(1), ['2', '2', '1', '1'], end[0]);
  const notes = notesOf(f);
  assert.equal(notes.filter(msg => msg.endsWith('à vérifier : préviens le mainteneur.')).length, 1, notes.join('\n'));
  assert.equal(notes.filter(msg => msg.endsWith('réessayée au prochain démarrage.')).length, 1, notes.join('\n'));
  assert.ok(notes.includes(`Soirée ${C} : réparation impossible, à vérifier : préviens le mainteneur.`), notes.join('\n'));
  assert.ok(notes.some(msg => /^Soirée du \S+ \d+ \S+ · \d\d:\d\d : réparation impossible pour l’instant, réessayée au prochain démarrage\.$/.test(msg)), notes.join('\n'));
  const index = lireJson(memory, 'data/soirees/.bornage.json').checked;
  assert.equal(index[C].status, 'failed');
  assert.equal(index[D].status, 'retry');

  // Démarrage suivant, même version : C n'est pas refaite ; D l'est.
  const g = harness({ persistent: true, memory, loaded: f.saves.at(-1) });
  g.startNight();
  const again = [];
  const repairG = g.journal.repair.bind(g.journal);
  g.journal.repair = options => { again.push(options.id); return repairG(options); };
  assert.deepEqual(plain(await g.repairClosedEvenings()), { verified: 1, cut: 1, failed: 0, retry: 0 });
  assert.deepEqual(again, [D], 'failed de cette version : pas refaite');
  // Autre version : C est refaite.
  const h = harness({ persistent: true, memory, loaded: g.saves.at(-1) });
  h.startNight();
  h.journal.app = { ...h.journal.app, version: 'v9.9.9' };
  const redone = [];
  const repairH = h.journal.repair.bind(h.journal);
  h.journal.repair = options => { redone.push(options.id); return repairH(options); };
  assert.deepEqual(plain(await h.repairClosedEvenings()), { verified: 0, cut: 0, failed: 1, retry: 0 });
  assert.deepEqual(redone, [C]);
  // Autre règle : l'entrée failed d'une autre règle est retirée, C est refaite.
  const rewritten = lireJson(memory, 'data/soirees/.bornage.json');
  memory.ecrire('data/soirees/.bornage.json', JSON.stringify({ ...rewritten, rule: 'v0' }) + '\n');
  const k = harness({ persistent: true, memory, loaded: h.saves.at(-1) });
  k.startNight();
  const ruled = [];
  const repairK = k.journal.repair.bind(k.journal);
  k.journal.repair = options => { ruled.push(options.id); return repairK(options); };
  await k.repairClosedEvenings();
  assert.deepEqual(ruled, [C], 'règle changée : C refaite');
});

test('A3 : première sauvegarde obligatoire en panne (NightStateStore qui lève à chaque écriture), trois démarrages de suite d’une soirée de l’avant-veille : startNight() lève à chacun, avant toute clôture, et aucun dossier nouveau dans data/soirees', async () => {
  const { f } = await firstNight();
  const id = f.journal.id;
  poser(f.memory, id, soireeMelee({ id, nuits: [{ table: '1', inscrits: ['x1'], chanteurs: ['x1'] }] }));
  const folders = () => f.memory.fichiers('data/soirees').map(rel => rel.split('/')[2]).filter((name, i, all) => all.indexOf(name) === i);
  const before = folders();
  const loaded = f.saves.at(-1);
  for (const start of [1, 2, 3]) {
    const g = harness({ persistent: true, memory: f.memory, loaded });
    g.night.fail = 'Disque plein';
    assert.throws(() => g.startNight(), /^Error: Disque plein$/, `démarrage ${start} : le démarrage échoue`);
    assert.equal(g.saves.length, 0, `démarrage ${start}`);
    assert.ok(!eveningLines(g.memory, id).some(e => e.ev === 'evening.closed'), `démarrage ${start} : aucune clôture`);
    assert.deepEqual(folders(), before, `démarrage ${start} : aucun dossier nouveau dans data/soirees`);
  }
});

test('A4 : index .bornage.json impossible à lire (EIO) pendant la passe des soirées closes : la soirée close attend, comptée « à refaire » dans la ligne de fin, une seule ligne pour l’index, aucune note au bar, rien de réécrit', async () => {
  const ARCHIVE = '2026-10-20_1930_e5e5';
  const memory = memoryDisk();
  archiveMelee(memory, ARCHIVE);
  memory.ecrire('data/soirees/.bornage.json', JSON.stringify({ rule: 'v1', checked: {} }) + '\n');
  const before = memory.contenus('data/soirees');
  const f = harness({ persistent: true, memory });
  f.startNight();
  const notes = notesOf(f).length;
  memory.crochet = (op, chemin) => (op === 'read' && chemin === 'data/soirees/.bornage.json' ? 'EIO' : null);
  const counts = await f.repairClosedEvenings();
  memory.crochet = null;
  assert.deepEqual(plain(counts), { verified: 0, cut: 0, failed: 0, retry: 1 });
  const log = serverLog(f);
  assert.equal(log.filter(line => line.startsWith('Réparation : index data/soirees/.bornage.json impossible à lire (EIO)')).length, 1, log.join('\n'));
  assert.deepEqual(FIN.exec(log.find(line => line.startsWith('Réparation des soirées closes terminée')))?.slice(1), ['0', '0', '0', '1']);
  assert.equal(notesOf(f).length, notes, 'aucune note au bar pour une attente');
  for (const [rel, text] of before) if (rel.startsWith(`data/soirees/${ARCHIVE}/`) || rel.endsWith('.bornage.json')) assert.equal(memory.lire(rel), text, rel);
});

// A2 : fin de soirée en direct, dans le bac à sable (heure passée en argument
// à checkEveningEnd, comme le veut « Même horloge »).
const bornes = require('../evening-bounds');
// Première activité du morceau en cours, et son C quand aucun titre n'a
// commencé sur scène : son matin de clôture (A1).
function morningOf(f) {
  const first = bornes.firstActivityOf({ events: f.journal.current.events });
  return bornes.closingMorning(first, bornes.safeTimeZone(f.journal.current.meta.timezone).zone);
}

test('A2 : remise à zéro du matin : soirée close par « auto » datée de C, soirée neuve, bandeau reset, note, état vivant à neuf', async () => {
  const { f } = await firstNight();
  const before = f.journal.id;
  const cut = morningOf(f);
  const out = f.checkEveningEnd(cut + DAY, 'minute');
  assert.equal(out.action, 'reset');
  assert.equal(out.over.at, cut);
  assert.notEqual(f.journal.id, before, 'soirée neuve');
  const archived = f.journal.read(before);
  assert.equal(archived.meta.closedBy, 'auto');
  assert.equal(archived.meta.endedAt, cut, 'meta.endedAt daté de C');
  const closed = archived.events.find(e => e.ev === 'evening.closed');
  assert.equal(closed.by, 'auto');
  assert.equal(closed.reason, 'morning');
  assert.equal(closed.closedAt, cut);
  assert.ok(Number.isFinite(closed.firstActivityAt));
  const banner = f.settings.autoClose;
  assert.deepEqual([banner.kind, banner.closedAt, banner.eveningId, banner.autoStopped, banner.privateEvent], ['reset', cut, before, false, false]);
  assert.equal(banner.at, cut + DAY);
  assert.match(notesOf(f).at(-1), /^Nouvelle soirée automatique \(\d\d:\d\d\) : soirée du \S+ \d+ \S+ archivée\. Options remises par défaut\.$/);
  assert.equal(f.eveningEnd.hold, false);
  assert.equal(f.eveningEnd.series, null);
  assert.ok(serverLog(f).some(line => /Fin de soirée : remise à zéro à .* archivée/.test(line)));
});

test('A2 : remise à zéro du matin, sauvegarde de soirée en panne : la remise à zéro va au bout (soirée neuve, bandeau reset, tables écrites), panne de sauvegarde notée, ni alerte check-failed ni note de panne', async () => {
  const { f } = await firstNight();
  const before = f.journal.id;
  const cut = morningOf(f);
  f.night.fail = 'Disque plein';
  const out = f.checkEveningEnd(cut + DAY, 'minute');
  assert.equal(out?.action, 'reset');
  assert.notEqual(f.journal.id, before, 'soirée neuve');
  assert.equal(f.settings.autoClose?.kind, 'reset');
  assert.equal(f.eveningIssue(), null, 'aucune alerte check-failed');
  assert.equal(f.eveningEnd.series, null);
  // Notes de la soirée neuve : celle de la remise à zéro, seule.
  assert.deepEqual(plain(notesOf(f).map(note => note.replace(/\(\d\d:\d\d\).*/, '…'))), ['Nouvelle soirée automatique …']);
  assert.equal(f.staffState().persistenceError, 'Disque plein');
  assert.ok(serverLog(f).some(line => line.startsWith('ERREUR sauvegarde de soirée : Disque plein.')));
  const tables = lireJson(f.memory, 'data/tables.json').tables;
  assert.deepEqual(tables.map(t => t.individual === true), [true], 'tables de la soirée neuve écrites (« En solo » seule)');
});

test('A2 : attente : mise à jour en cours, envois retenus (sendStop « evening-end »), alerte et note des 2 h ; interrupteur coupé, l’attente cesse', async () => {
  const { f } = await firstNight();
  const cut = morningOf(f);
  f.serverUpdate.isBusy = () => true;
  const out = f.checkEveningEnd(cut + 3 * 3600000, 'minute');
  assert.deepEqual([out.action, out.reason, out.delayed], ['wait', 'update', true]);
  assert.equal(f.eveningEnd.hold, true);
  f.setBridge({ ready: true, permissions: {} });
  assert.equal(f.sendStop(), 'evening-end');
  assert.deepEqual({ ...f.eveningIssue() }, { kind: 'delayed', reason: 'update', since: cut });
  assert.match(notesOf(f).at(-1), /^Nouvelle soirée automatique en retard depuis \d\d:\d\d : une mise à jour est en cours\./);
  f.settings.autoNewEvening = false;
  assert.equal(f.checkEveningEnd(cut + 4 * 3600000, 'minute').action, 'none');
  assert.equal(f.eveningEnd.hold, false);
  assert.notEqual(f.sendStop(), 'evening-end');
  f.setBridge(null);
});

test('A2 : remise à zéro du matin, disque plein (tables, Battle et sauvegarde de soirée en panne) : elle va au bout, soirée neuve, « En solo », note, une ligne par fichier, ni alerte check-failed ni note de panne', async () => {
  const { f } = await firstNight();
  const before = f.journal.id;
  f.night.fail = 'ENOSPC';
  f.memory.crochet = (op, chemin) => (op === 'write' && /^data\/(tables|battle-vote)\.json/.test(chemin) ? 'ENOSPC' : null);
  const out = f.checkEveningEnd(morningOf(f) + DAY, 'minute');
  f.memory.crochet = null;
  assert.equal(out?.action, 'reset');
  assert.ok(f.journal.current && f.journal.id !== before, 'soirée neuve ouverte');
  assert.equal(f.eveningIssue(), null, 'aucune alerte check-failed');
  assert.equal(f.eveningEnd.series, null);
  assert.equal(f.sched.table('Comptoir', false)?.individual, true, '« En solo » prête');
  assert.deepEqual(plain(notesOf(f).map(note => note.replace(/\(\d\d:\d\d\).*/, '…'))), ['Nouvelle soirée automatique …']);
  assert.equal(f.staffState().persistenceError, 'ENOSPC', 'panne de la sauvegarde affichée');
  const lines = serverLog(f).filter(line => line.startsWith('Fin de soirée : écriture de data/'));
  assert.deepEqual(lines.map(line => line.split(' impossible')[0]),
    ['Fin de soirée : écriture de data/battle-vote.json', 'Fin de soirée : écriture de data/tables.json', 'Fin de soirée : écriture de data/tables.json']);
});

test('A2 : attente d’une sauvegarde en panne, KaraFun absent : chaque vérification retente la sauvegarde ; réparée, la remise à zéro suit', async () => {
  const { f } = await firstNight();
  const before = f.journal.id;
  const cut = morningOf(f);
  f.night.fail = 'Disque plein';
  f.setBridge({ ready: true, queue: [], status: { state: 'idle' }, permissions: {}, add() {}, remove() {}, play() {} });
  f.sync();
  f.setBridge(null);
  assert.equal(f.staffState().persistenceError, 'Disque plein');
  assert.deepEqual([f.checkEveningEnd(cut + DAY, 'minute').action, f.checkEveningEnd(cut + DAY, 'minute').reason], ['wait', 'save']);
  f.night.fail = null;
  assert.equal(f.checkEveningEnd(cut + DAY + 60000, 'minute').action, 'wait');
  assert.equal(f.staffState().persistenceError, null, 'sauvegarde retentée par la vérification');
  assert.equal(f.checkEveningEnd(cut + DAY + 120000, 'minute').action, 'reset');
  assert.notEqual(f.journal.id, before);
});

test('A2 : garde : exception avant le matin, rien de coupé ; à partir de M, envoi coupé une fois, alerte check-failed, ligne sans le message ; réussite, série close', async () => {
  const { f } = await firstNight();
  f.settings.auto = true;
  // M gardé par une vérification réussie : le prochain 8 h après la table « 1 ».
  // gstack-timing-ok: horloge réelle voulue (« avant M ») ; seul un lancement à quelques millisecondes de 8 h la fausserait.
  assert.equal(f.checkEveningEnd(Date.now(), 'minute').action, 'none');
  const morning = f.eveningEnd.morning;
  assert.ok(Number.isFinite(morning) && morning > Date.now());
  const events = f.journal.current.events;
  Object.defineProperty(f.journal.current, 'events', { configurable: true, get() { throw new TypeError('boum chez Léa'); } });
  assert.equal(f.checkEveningEnd(Date.now(), 'minute'), null);
  assert.equal(f.settings.auto, true, 'avant M : aucune fin possible, rien n’est coupé');
  assert.equal(f.eveningIssue(), null);
  assert.match(notesOf(f).at(-1), /^Fin de soirée automatique en panne : rien n’est coupé \(aucune fin possible avant \d\d:\d\d\)\.$/);
  // Même série, à partir de M : la première exception coupe l'envoi.
  assert.equal(f.checkEveningEnd(morning + 60000, 'minute'), null);
  assert.equal(f.settings.auto, false);
  assert.equal(f.eveningIssue().kind, 'check-failed');
  const lines = serverLog(f).filter(text => text.includes('vérification en échec'));
  assert.equal(lines.length, 2);
  assert.match(lines[1], /vérification en échec \(TypeError, appel : minute\) : envoi automatique coupé, alerte au bar\. Pile : at /);
  assert.ok(lines.every(line => !line.includes('Léa')), 'jamais le message de l’erreur');
  f.settings.auto = true;
  f.checkEveningEnd(morning + 120000, 'minute');
  assert.equal(f.settings.auto, true, 'même message : l’envoi réactivé reste actif');
  Object.defineProperty(f.journal.current, 'events', { configurable: true, writable: true, value: events });
  f.checkEveningEnd(Date.now(), 'minute');
  assert.equal(f.eveningIssue(), null, 'vérification réussie : série close');
});

test('A2 : découpage en direct : activité après C, morceau d’avant C archivé à part, soirée continue, bandeau split, marque durable, envoi suspendu', async () => {
  const { f, pA } = await firstNight();
  const id = f.journal.id;
  const cut = morningOf(f);
  f.journal.append('song.requested', { personId: pA, entryId: 'e-apres', songId: 7, title: 'Après' }, cut + 3600000);
  f.settings.auto = true;
  const out = f.checkEveningEnd(cut + 2 * 3600000, 'minute');
  assert.equal(out.action, 'split');
  assert.equal(f.journal.id, id, 'la soirée continue sous son identifiant');
  const banner = f.settings.autoClose;
  assert.deepEqual([banner.kind, banner.closedAt, banner.autoStopped, banner.privateEvent], ['split', cut, true, false]);
  assert.notEqual(banner.eveningId, id);
  assert.equal(f.settings.splitHandledAt, cut);
  assert.equal(f.settings.auto, false, 'Bruno, d’avant C, a encore un titre');
  assert.equal(notesOf(f).at(-1), `Soirée du ${new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long',
    timeZone: bornes.safeTimeZone(f.journal.current.meta.timezone).zone }).format(banner.openedAt)} archivée à part. ` +
    '1 personne de cette soirée-là est encore inscrite. Envoi automatique suspendu.');
  assert.equal(f.checkEveningEnd(cut + 3 * 3600000, 'minute').action, 'none', 'jamais refait');
});

test('A2 : découpage impossible (KARAOKE_REPAIR=off) : keep, envoi coupé une fois par démarrage, alerte split-off, rien n’attend', async () => {
  const { f, pA } = await firstNight({ env: { KARAOKE_REPAIR: 'off' } });
  const cut = morningOf(f);
  f.journal.append('song.requested', { personId: pA, entryId: 'e-apres', songId: 7, title: 'Après' }, cut + 3600000);
  f.settings.auto = true;
  assert.equal(f.checkEveningEnd(cut + 2 * 3600000, 'minute').action, 'keep');
  assert.equal(f.settings.auto, false);
  assert.equal(f.eveningIssue().kind, 'split-off');
  assert.equal(f.eveningEnd.hold, false);
  f.settings.auto = true;
  f.checkEveningEnd(cut + 3 * 3600000, 'minute');
  assert.equal(f.settings.auto, true, 'verrou posé : pas de seconde coupure');
});

test('A2 : envoi coupé par la fin de soirée (découpage impossible, garde en panne) pendant une pause des droits KaraFun : le retour des droits ne le rallume pas', async () => {
  const bridge = addToQueue => ({ ready: true, queue: [], status: { state: 'idle' }, permissions: { addToQueue }, add() {}, remove() {}, play() {} });
  for (const scenario of ['découpage impossible', 'garde en panne']) {
    const { f, pA } = await firstNight(scenario === 'découpage impossible' ? { env: { KARAOKE_REPAIR: 'off' } } : {});
    const cut = morningOf(f);
    f.settings.auto = true;
    f.setBridge(bridge(false));
    f.sync();
    assert.equal(f.settings.auto, false, `${scenario} : droits perdus, envoi en pause`);
    if (scenario === 'découpage impossible') {
      f.journal.append('song.requested', { personId: pA, entryId: 'e-apres', songId: 7, title: 'Après' }, cut + 3600000);
      assert.equal(f.checkEveningEnd(cut + 2 * 3600000, 'minute').action, 'keep');
    } else {
      f.checkEveningEnd(Date.now(), 'minute');
      const events = f.journal.current.events;
      Object.defineProperty(f.journal.current, 'events', { configurable: true, get() { throw new TypeError('boum'); } });
      assert.equal(f.checkEveningEnd(f.eveningEnd.morning + 60000, 'minute'), null);
      assert.equal(f.eveningIssue().kind, 'check-failed');
      Object.defineProperty(f.journal.current, 'events', { configurable: true, writable: true, value: events });
    }
    f.setBridge(bridge(true));
    f.sync();
    assert.equal(f.settings.auto, false, `${scenario} : droits retrouvés, l’envoi reste coupé`);
    f.setBridge(null);
  }
});

test('A2 : settings.auto ne s’écrit que dans setAuto (garde statique)', () => {
  const writes = source.split('\n').map((text, i) => ({ text, line: i + 1 })).filter(({ text }) => /\bsettings\.auto\s*=(?!=)/.test(text));
  const inside = source.slice(0, source.indexOf('function setAuto(')).split('\n').length;
  assert.deepEqual(writes.map(w => w.line), [inside + 1], `affectations hors de setAuto : ${writes.map(w => `l. ${w.line}`).join(', ')}`);
});

test('A2 : saut d’horloge : heure murale avancée de plus de 15 min de plus que le système, la soirée n’est que découpée, jamais remise à zéro', async () => {
  const { f } = await firstNight();
  const id = f.journal.id;
  const cut = morningOf(f);
  f.checkEveningEnd(Date.now(), 'minute');
  // Le système n'avance que d'une minute quand l'heure saute au lendemain.
  f.setUptime(require('node:os').uptime() + 60);
  const out = f.checkEveningEndRaw(cut + DAY, 'minute');
  assert.equal(out.action, 'split');
  assert.equal(f.journal.id, id, 'découpée, pas remise à zéro');
  assert.equal(f.settings.autoClose.kind, 'split');
  assert.ok(serverLog(f).some(line => /^.*Fin de soirée : horloge du PC avancée de \d+ min, la soirée en cours ne sera que découpée\.$/.test(line)));
});

test('A2 : heure du PC reculée sous la dernière ligne du morceau : rien n’est clos tant qu’elle dure, une ligne une fois ; rattrapée, la remise à zéro a lieu', async () => {
  const { f, pA } = await firstNight();
  const cut = morningOf(f);
  // Ligne datée après l'heure de la vérification (pas une activité).
  f.journal.append('person.seen', { personId: pA }, cut + DAY + 30 * 60000);
  assert.equal(f.checkEveningEnd(cut + DAY, 'minute').action, 'none');
  assert.equal(f.checkEveningEnd(cut + DAY + 60000, 'minute').action, 'none');
  assert.equal(serverLog(f).filter(line => line.includes('horloge du PC reculée de')).length, 1);
  assert.match(serverLog(f).find(line => line.includes('horloge du PC reculée de')), /reculée de \d+ min, rien n’est clos avant le \d\d\/\d\d à \d\d:\d\d\.$/);
  assert.equal(f.checkEveningEnd(cut + DAY + 31 * 60000, 'minute').action, 'reset');
});

test('A2 : interrupteur « Nouvelle soirée automatique le matin » : route des réglages, note du matin une fois, rallumé, la vérification suivante remet à zéro', async () => {
  const { f } = await firstNight();
  const cut = morningOf(f);
  const off = await call(f, 'POST', staff(f, '/api/staff/settings'), { body: { autoNewEvening: false } });
  assert.equal(off.status, 200);
  assert.equal(f.settings.autoNewEvening, false);
  assert.equal(notesOf(f).at(-1), 'Nouvelle soirée automatique le matin : coupée.');
  assert.equal(f.checkEveningEnd(cut + DAY, 'minute').action, 'none');
  assert.match(notesOf(f).at(-1), /^Soirée du \S+ \d+ \S+ non close : nouvelle soirée automatique coupée\.$/);
  f.checkEveningEnd(cut + DAY + 60000, 'minute');
  const unclosed = () => notesOf(f).filter(msg => msg.endsWith('non close : nouvelle soirée automatique coupée.')).length;
  assert.equal(unclosed(), 1, 'une note par matin');
  // Le matin suivant, toujours coupé : une nouvelle note.
  f.checkEveningEnd(cut + 2 * DAY, 'minute');
  f.checkEveningEnd(cut + 2 * DAY + 60000, 'minute');
  assert.equal(unclosed(), 2, 'une note le matin suivant');
  assert.equal((await call(f, 'POST', staff(f, '/api/staff/settings'), { body: { autoNewEvening: true } })).status, 200);
  assert.equal(f.checkEveningEnd(cut + 2 * DAY + 120000, 'minute').action, 'reset');
});

// Bandeau du découpage avec trois personnes d'avant C (Bruno et Chloé à la
// table 1, Aline à la table 2) et Alice active après C.
async function splitBanner() {
  const { f, pA, pB } = await firstNight();
  const pC = (await joinWithSong(f, '1', 'Chloé', 103)).personId;
  const pL = (await joinWithSong(f, '2', 'Aline', 104)).personId;
  const cut = morningOf(f);
  f.journal.append('song.requested', { personId: pA, entryId: 'e-apres', songId: 7, title: 'Après' }, cut + 3600000);
  assert.equal(f.checkEveningEnd(cut + 2 * 3600000, 'minute').action, 'split');
  return { f, pA, pB, pC, pL, cut, banner: f.settings.autoClose };
}

test('A2 : découpage refusé par le journal (coupure refusée) : une ligne au journal du serveur, ni recoupe aux vérifications suivantes ni envois retenus par sync()', async () => {
  const { f, pA } = await firstNight();
  const cut = morningOf(f);
  f.journal.append('song.requested', { personId: pA, entryId: 'e-apres', songId: 7, title: 'Après' }, cut + 3600000);
  let asked = 0;
  f.journal.splitAt = () => { asked++; return { refused: 'cut' }; };
  f.checkEveningEnd(cut + 2 * 3600000, 'minute');
  assert.equal(asked, 1, 'découpage demandé');
  f.checkEveningEnd(cut + 2 * 3600000 + 60000, 'minute');
  assert.equal(asked, 1, 'coupure refusée : pas retentée');
  assert.equal(f.eveningEnd.hold, false);
  f.setBridge({ ready: true, permissions: {} });
  f.syncEveningEnd(cut + 2 * 3600000 + 120000);
  assert.equal(f.eveningEnd.hold, false, 'aucun envoi retenu par sync()');
  assert.notEqual(f.sendStop(), 'evening-end');
  f.setBridge(null);
  assert.equal(serverLog(f).filter(line => line.startsWith('Fin de soirée : recoupe refusée (cut)')).length, 1);
  assert.equal(f.settings.autoClose, undefined, 'aucun bandeau');
});

test('A2 : exécutant de la fin de soirée en échec (découpage qui lève) : sync() ne retient plus les envois, l’envoi réactivé repart ; la vérification de la minute retente sans recouper', async () => {
  const { f, pA } = await firstNight();
  const cut = morningOf(f);
  f.journal.append('song.requested', { personId: pA, entryId: 'e-apres', songId: 7, title: 'Après' }, cut + 3600000);
  let asked = 0;
  f.journal.splitAt = () => { asked++; throw new Error('boum'); };
  assert.equal(f.checkEveningEnd(cut + 2 * 3600000, 'minute'), null);
  assert.equal(f.eveningIssue().kind, 'check-failed');
  f.settings.auto = true; // le bar réactive l'envoi
  f.setBridge({ ready: true, permissions: {} });
  f.syncEveningEnd(cut + 2 * 3600000 + 2000);
  assert.equal(f.eveningEnd.hold, false, 'aucun envoi retenu par sync()');
  assert.notEqual(f.sendStop(), 'evening-end');
  f.setBridge(null);
  f.checkEveningEnd(cut + 2 * 3600000 + 60000, 'minute');
  assert.equal(asked, 2, 'la vérification de la minute retente le découpage');
  assert.equal(f.settings.auto, true, 'même série : pas de seconde coupure');
});

test('A2 : « OK » du bandeau (auto-close/ack) : un autre at, mal formé compris, ne ferme rien (409 BANNER_CHANGED) ; le bon le ferme ; ensuite 409 BANNER_CLOSED', async () => {
  const { f } = await firstNight();
  f.checkEveningEnd(morningOf(f) + DAY, 'minute');
  const { at } = f.settings.autoClose;
  for (const wrong of [at + 1, String(at), null, undefined]) {
    const out = await call(f, 'POST', staff(f, '/api/staff/auto-close/ack'), { body: { at: wrong } });
    assert.deepEqual([out.status, out.body.code, out.body.error], [409, 'BANNER_CHANGED', 'Le bandeau a changé : rien n’a été fermé.'], String(wrong));
  }
  assert.ok(f.settings.autoClose, 'rien n’est fermé');
  const ok = await call(f, 'POST', staff(f, '/api/staff/auto-close/ack'), { body: { at } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(f.settings.autoClose, undefined);
  assert.equal(f.staffState().autoClose, null);
  const again = await call(f, 'POST', staff(f, '/api/staff/auto-close/ack'), { body: { at } });
  assert.deepEqual([again.status, again.body.code, again.body.error], [409, 'BANNER_CLOSED', 'Bandeau déjà fermé.']);
});

// Rappel du début de soirée (demande du 25 décembre 2026) : « Démarrer en pause » et le QR code
// ne sont pas transmis par KaraFun. La fermeture suit la soirée, pas le démarrage du programme.
test('rappel du début de soirée : « Oui, c’est vérifié » le ferme pour toute la soirée, redémarrage compris ; chaque nouvelle soirée le ramène', async () => {
  const reminder = f => f.staffState().startReminder;
  const done = (f, at) => call(f, 'POST', staff(f, '/api/staff/start-reminder/done'), { body: { at } });
  const { f } = await firstNight();
  const id = f.journal.id;
  const first = f.journal.current.meta.startedAt;
  assert.equal(reminder(f), first, 'première soirée : rappel affiché, inscriptions comprises');
  // Page restée ouverte sur une autre soirée, ou demande mal formée : rien n'est fermé.
  for (const wrong of [first - 1, String(first), null, undefined, [first]]) {
    const out = await done(f, wrong);
    assert.deepEqual([out.status, out.body.code, out.body.error], [409, 'NEW_EVENING', 'Nouvelle soirée commencée : le rappel reste affiché.'], String(wrong));
  }
  assert.equal(reminder(f), first, 'rien n’est fermé');
  for (const again of [1, 2]) assert.equal((await done(f, first)).status, 200, `geste ${again}, par exemple depuis un second appareil`);
  assert.equal(reminder(f), null, 'fermé, page rechargée comprise');

  // Redémarrage en pleine soirée : même soirée, toujours fermé.
  const g = harness({ persistent: true, memory: f.memory, loaded: plain(f.saves.at(-1)) });
  g.startNight();
  assert.equal(g.journal.id, id, 'même soirée');
  assert.equal(reminder(g), null, 'fermé avant le redémarrage : il le reste');

  // Nouvelle soirée du matin, puis « Supprimer toutes les tables » : il revient chaque fois.
  assert.equal(g.checkEveningEnd(morningOf(g) + DAY, 'minute').action, 'reset');
  assert.notEqual(g.journal.id, id);
  assert.ok(reminder(g) > first, 'nouvelle soirée automatique');
  assert.equal((await done(g, first)).status, 409, 'page restée sur la soirée d’avant');
  const second = reminder(g);
  assert.equal((await done(g, second)).status, 200);
  assert.equal(reminder(g), null);
  assert.equal((await call(g, 'POST', staff(g, '/api/staff/tables-clear'), { body: { confirmation: 'SUPPRIMER TOUTES LES TABLES' } })).status, 200);
  assert.ok(reminder(g) > second, '« Supprimer toutes les tables »');

  // Programme laissé ouvert, soirée découpée à la reprise : c'est une nouvelle
  // soirée aussi, même si elle garde son identifiant.
  const { f: h, pA } = await firstNight();
  assert.equal((await done(h, reminder(h))).status, 200);
  const cut = morningOf(h);
  h.journal.append('song.requested', { personId: pA, entryId: 'e-apres', songId: 7, title: 'Après' }, cut + 3600000);
  assert.equal(h.checkEveningEnd(cut + 2 * 3600000, 'minute').action, 'split');
  assert.equal(reminder(h), cut, 'soirée découpée');
  assert.equal((await done(h, cut)).status, 200);
  const k = harness({ persistent: true, memory: h.memory, loaded: plain(h.saves.at(-1)) });
  k.startNight();
  assert.equal(reminder(k), null, 'fermé dans la soirée découpée, puis redémarrage');
});

test('A2 : previousEvening et « Retirer les personnes de la soirée précédente » : rangées par table puis prénom, liste partielle, personne active depuis gardée, inconnus et partis ignorés, 400 et 409 sans rien au journal, person.left previous-evening, vide sans bandeau du découpage', async () => {
  const { f, pB, pC, pL, cut, banner } = await splitBanner();
  const shown = plain(f.staffState().previousEvening);
  assert.deepEqual(shown.map(row => [row.name, row.table, row.titles, row.inKaraFun]),
    [['Bruno', 'Table 1', 1, 0], ['Chloé', 'Table 1', 1, 0], ['Aline', 'Table 2', 1, 0]]);
  const leave = body => call(f, 'POST', staff(f, '/api/staff/auto-close/leave-previous'), { body });
  const count = () => f.journal.current.events.length;
  const before = count();
  for (const personIds of ['x', [1], [pB, pB], null]) {
    const out = await leave({ at: banner.at, personIds });
    assert.deepEqual([out.status, out.body.code, out.body.error],
      [400, 'BAD_REQUEST', 'Requête invalide (personIds) : recharge la page du bar, puis refais le geste.'], JSON.stringify(personIds));
  }
  for (const [at, code, error] of [[banner.at + 1, 'BANNER_CHANGED', 'Le bandeau a changé : personne n’a été retiré.'],
    ['x', 'BANNER_CHANGED', 'Le bandeau a changé : personne n’a été retiré.']]) {
    const out = await leave({ at, personIds: [pB] });
    assert.deepEqual([out.status, out.body.code, out.body.error], [409, code, error]);
  }
  assert.equal(count(), before, 'rien au journal');
  // Chloé agit pendant la soirée en cours : confirmée, elle est gardée.
  f.sched.people.get(pC).lastActionAt = cut + 3 * 3600000;
  const out = await leave({ at: banner.at, personIds: [pB, pC, 'inconnu'] });
  assert.equal(out.status, 200, out.text);
  assert.deepEqual(out.body, { removed: 1, titles: 1, kept: ['Chloé'], ignored: 1 });
  assert.ok(f.sched.people.get(pB).withdrawnAt, 'Bruno parti');
  assert.equal(f.sched.people.get(pL).withdrawnAt, null, 'Aline, non confirmée, reste');
  const left = f.journal.current.events.filter(e => e.ev === 'person.left');
  assert.deepEqual(left.map(e => [e.personId, e.by, e.reason]), [[pB, 'staff', 'previous-evening']]);
  assert.deepEqual(plain(f.staffState().previousEvening).map(row => row.name), ['Aline'], 'les nombres du bandeau suivent');
  // Second envoi après une panne réseau : rien de plus. Une fiche « prénom à
  // saisir » (QR individuel ouvert) n'est pas une personne gardée : ignorée.
  const placeholder = f.sched.join({ tableId: '2', name: 'Solo 9', nameRequired: true }).id;
  const twice = await leave({ at: banner.at, personIds: [pB, 'inconnu', placeholder] });
  assert.deepEqual(twice.body, { removed: 0, titles: 0, kept: [], ignored: 3 });
  assert.equal(f.sched.people.get(placeholder).withdrawnAt, null);
  // Bandeau fermé (« Les garder »), puis bandeau d'une autre sorte.
  assert.equal((await call(f, 'POST', staff(f, '/api/staff/auto-close/ack'), { body: { at: banner.at } })).status, 200);
  assert.deepEqual(plain(f.staffState().previousEvening), [], 'rien sans bandeau du découpage');
  const closed = await leave({ at: banner.at, personIds: [pL] });
  assert.deepEqual([closed.status, closed.body.code, closed.body.error], [409, 'BANNER_CLOSED', 'Bandeau déjà fermé : rien n’a été retiré.']);
  f.settings.autoClose = { ...banner, kind: 'reset' };
  const other = await leave({ at: banner.at, personIds: [pL] });
  assert.deepEqual([other.status, other.body.code], [409, 'BANNER_CHANGED']);
  assert.deepEqual(plain(f.staffState().previousEvening), []);
  assert.equal(f.sched.people.get(pL).withdrawnAt, null);
});

test('A2 : QR individuel retenu pendant une remise à zéro automatique : 409 NEW_EVENING, aucune invitation laissée', async () => {
  let release, asked = false;
  const held = new Promise(resolve => { release = resolve; });
  const qrcode = { ...require('qrcode'), toDataURL: async () => { asked = true; await held; return 'data:image/png;base64,AA=='; } };
  const { f } = await firstNight({ qrcode });
  const pendingRoute = call(f, 'POST', staff(f, '/api/staff/solo-invite'), { body: {} });
  await until(() => asked, 'attente du QR');
  assert.equal(f.checkEveningEnd(morningOf(f) + DAY, 'minute').action, 'reset');
  release();
  const out = await pendingRoute;
  assert.deepEqual([out.status, out.body.code, out.body.error], [409, 'NEW_EVENING', 'Nouvelle soirée commencée : refais le QR individuel.']);
});

test('A3 : coupure faite en direct, sauvegarde d’avant sa marque (arrêt juste après) : au démarrage, bandeau du découpage et règle d’envoi sans recoupe ; au démarrage suivant, rien de refait', async () => {
  const { f } = await firstNight();
  const cut = morningOf(f);
  f.journal.append('song.requested', { personId: [...f.sched.people.keys()][0], entryId: 'e-apres', songId: 7, title: 'Après' }, cut + 3600000);
  assert.equal(f.checkEveningEnd(cut + 2 * 3600000, 'minute').action, 'split');
  const archived = f.journal.current.meta.split.previous;
  // Sauvegarde sans la marque ni le bandeau : l'arrêt a suivi la coupure.
  const loaded = plain(f.saves.at(-1));
  delete loaded.settings.splitHandledAt;
  delete loaded.settings.autoClose;
  loaded.settings.auto = true;
  const g = harness({ persistent: true, memory: f.memory, loaded });
  g.startNight();
  const banner = g.settings.autoClose;
  assert.deepEqual([banner.kind, banner.closedAt, banner.eveningId, banner.autoStopped], ['split', cut, archived, true]);
  assert.equal(g.settings.splitHandledAt, cut, 'marque écrite');
  assert.equal(g.settings.auto, false, 'Bruno, d’avant la coupure, a encore un titre');
  assert.equal(g.journal.current.meta.split.cut, cut, 'rien de recoupé');
  // Démarrage suivant : la marque est écrite, rien n'est refait. (Horloge de
  // l'essai : la coupure est demain matin, après l'`at` réel du bandeau ; la
  // règle du retour de version, soirée commencée plus de 60 s après `at`, le
  // retire donc ici sans avertissement.)
  const announced = notesOf(g).filter(note => note.includes('archivée à part')).length;
  const h = harness({ persistent: true, memory: g.memory, loaded: plain(g.saves.at(-1)) });
  h.startNight();
  assert.equal(h.settings.splitHandledAt, cut, 'marque gardée');
  assert.equal(notesOf(h).filter(note => note.includes('archivée à part')).length, announced, 'aucun second bandeau ni note');
  assert.equal(h.journal.current.meta.split.cut, cut);
});

test('A3 : sauvegarde d’une soirée déjà close (arrêt entre la clôture et la sauvegarde) : mémoire remise à zéro au démarrage sans nouvelle archive ni person.joined restored ; close d’office, bandeau de remise à zéro daté après le début de la nouvelle soirée et gardé au démarrage suivant ; close par le bouton, aucun bandeau', async () => {
  const folders = memory => new Set(memory.fichiers().filter(rel => /^data\/soirees\/[^/]+\/meta\.json$/.test(rel)).map(rel => rel.split('/')[2]));
  // Close d'office : la remise à zéro du matin, puis un arrêt avant sa sauvegarde.
  const { f } = await firstNight();
  const before = plain(f.saves.at(-1));
  const closedId = f.journal.id;
  const cut = morningOf(f);
  assert.equal(f.checkEveningEnd(cut + DAY, 'minute').action, 'reset');
  const known = folders(f.memory);
  const g = harness({ persistent: true, memory: f.memory, loaded: before });
  g.startNight();
  assert.notEqual(g.journal.id, closedId);
  assert.equal(g.sched.people.size, 0, 'mémoire de la soirée close remise à zéro');
  assert.deepEqual([...folders(g.memory)].filter(id => !known.has(id)), [g.journal.id], 'aucune seconde archive');
  assert.equal(g.journal.current.events.filter(e => e.ev === 'person.joined').length, 0, 'aucun person.joined restored');
  const banner = g.settings.autoClose;
  assert.deepEqual([banner.kind, banner.closedAt, banner.eveningId, banner.privateEvent], ['reset', cut, closedId, false]);
  assert.ok(banner.at >= g.journal.current.meta.startedAt, 'bandeau daté après le début de la nouvelle soirée');
  assert.equal(banner.titles, 0, 'titres tirés du résumé de la soirée close : aucun chanté');
  const h = harness({ persistent: true, memory: g.memory, loaded: plain(g.saves.at(-1)) });
  h.startNight();
  assert.deepEqual(plain(h.settings.autoClose), plain(banner), 'bandeau gardé au démarrage suivant');
  // Close par le bouton : aucun bandeau.
  const b = await firstNight();
  const saved = plain(b.f.saves.at(-1));
  assert.equal((await call(b.f, 'POST', staff(b.f, '/api/staff/tables-clear'), { body: { confirmation: 'SUPPRIMER TOUTES LES TABLES' } })).status, 200);
  const k = harness({ persistent: true, memory: b.f.memory, loaded: saved });
  k.startNight();
  assert.equal(k.sched.people.size, 0);
  assert.equal(k.settings.autoClose, undefined, 'close par le bouton : aucun bandeau');
});

// Refus de duo motivé (plan du 8 novembre, B2 et B4) : le petit mot de bout en
// bout. Seul /api/state du téléphone qui gère l'invitant le montre ; il n'est
// ni dans les sauvegardes, ni dans /api/staff/state (journal du bar compris),
// ni dans le journal de la soirée, ni dans l'export, ni dans le journal du
// serveur. Après un redémarrage simulé, l'avis garde `why` sans `message`, et un
// avis fait d'un seul petit mot redevient le refus d'aujourd'hui.
test('B2 : petit mot d’un refus de bout en bout : seul le téléphone de l’invitant le lit, aucune sortie ne le garde ; après un redémarrage, why sans message', async () => {
  const MARK = 'repère-petit-mot-B2';
  const f = harness({ persistent: true });
  f.startNight();
  const max = await joinWithSong(f, '1', 'Max', 101);
  const lea = await joinWithSong(f, '2', 'Léa', 102);
  const zoe = await joinWithSong(f, '3', 'Zoé', 103);
  for (const [to, songId] of [[lea, 201], [zoe, 202]]) {
    const invited = await call(f, 'POST', '/api/table/duet', { body: { ...max, partnerId: to.personId, song: { songId, title: `Duo ${songId}`, artist: 'Artiste' } } });
    assert.equal(invited.status, 200, invited.text);
  }
  const refused = await call(f, 'POST', '/api/table/duet/answer', { body: { ...lea, accept: false, reason: 'tooHard', message: `${MARK}-1` } });
  assert.equal(refused.status, 200, refused.text);
  const alone = await call(f, 'POST', '/api/table/duet/answer', { body: { ...zoe, accept: false, message: `${MARK}-2` } });
  assert.equal(alone.status, 200, alone.text);
  const inbox = async (g, who) => {
    const state = await call(g, 'GET', `/api/state?table=${who.table}&access=${who.access}&token=${who.token}`);
    assert.equal(state.status, 200, state.text);
    return state.body.tablePeople.find(p => p.id === who.personId).inbox.filter(n => n.kind === 'duoRefused').map(n => n.params);
  };
  assert.deepEqual(plain(await inbox(f, max)), [{ name: 'Léa', title: 'Duo 201', why: 'tooHard', message: `${MARK}-1` },
    { name: 'Zoé', title: 'Duo 202', message: `${MARK}-2` }]);
  // Essai de fuite : aucune autre sortie ne garde le repère.
  const leaks = [];
  const scan = (label, value) => { if (JSON.stringify(value ?? '').includes(MARK)) leaks.push(label); };
  f.saves.forEach((save, i) => scan(`sauvegarde ${i}`, save));
  scan('/api/staff/state', (await call(f, 'GET', staff(f, '/api/staff/state'))).text);
  scan('export', (await call(f, 'GET', staff(f, '/api/staff/stats/export?evening=current'))).text);
  scan('export avec prénoms', (await call(f, 'GET', staff(f, '/api/staff/stats/export?evening=current&names=1'))).text);
  scan('/api/state d’un autre téléphone', (await call(f, 'GET', `/api/state?table=${lea.table}&access=${lea.access}&token=${lea.token}`)).text);
  for (const [rel, text] of [...f.memory.contenus('data'), ...f.memory.contenus('journal')]) scan(rel, text);
  assert.deepEqual(leaks, []);
  assert.ok(f.saves.length > 0, 'la route a bien sauvegardé');
  // Redémarrage simulé sur la dernière sauvegarde : why gardé, message perdu.
  const g = harness({ persistent: true, memory: f.memory, loaded: f.saves.at(-1) });
  g.startNight();
  assert.deepEqual(plain(await inbox(g, max)), [{ name: 'Léa', title: 'Duo 201', why: 'tooHard' }, { name: 'Zoé', title: 'Duo 202' }]);
  // Soirée close ensuite : journal.jsonl, meta.json et summary.json sans le repère.
  const reset = await call(g, 'POST', staff(g, '/api/staff/tables-clear'), { body: { confirmation: 'SUPPRIMER TOUTES LES TABLES' } });
  assert.equal(reset.status, 200, reset.text);
  for (const [rel, text] of [...g.memory.contenus('data'), ...g.memory.contenus('journal')]) scan(`${rel} après la clôture`, text);
  assert.deepEqual(leaks, []);
  assert.ok([...g.memory.contenus('data/soirees')].some(([rel]) => rel.endsWith('/summary.json')), 'soirée close résumée');
});

// Demande du 20 décembre 2026 : les titres les plus joués, toutes soirées
// confondues. La route lit le résumé de chaque soirée close (une fois par
// démarrage), recalcule la soirée en cours, et ne rend que des titres et des
// comptes : aucun prénom.
test('titres joués : /api/staff/stats/songs est réservée au bar et compte toutes les soirées, celle en cours comprise ; un résumé abîmé ou d’un autre format se relit dans le journal, une soirée illisible est comptée à part, une soirée close n’est lue qu’une fois', async () => {
  const f = harness({ persistent: true });
  f.journal.open({ rules: {} });
  const P = text => Date.parse(`${text}:00+01:00`);
  const put = (id, name, data) => f.memory.disk.set(path.join(root, 'data', 'soirees', id, name), typeof data === 'string' ? data : JSON.stringify(data));
  const metaOf = (id, startedAt, extra = {}) => ({ format: 'karaoke-evening-meta', version: 1, eveningId: id, startedAt, endedAt: startedAt + 6 * 3600000,
    timezone: 'Europe/Paris', roster: { p1: { name: 'Léa', tableId: '1' } }, tables: { 1: { name: 'Table 1', individual: false } },
    karaoke: { openedAt: startedAt, closedAt: startedAt + 6 * 3600000 }, closedBy: 'staff-reset', ...extra });
  // Journal d'une soirée close : un titre chanté 200 s.
  const journalOf = (t0, title, artist) => [['evening.started', 0, { rules: {} }], ['app.started', 0, { restored: false, offlineMs: 0 }],
    ['table.opened', 0, { tableId: '1', individual: false }], ['person.joined', 0, { personId: 'p1', tableId: '1' }],
    ['song.requested', 60, { personId: 'p1', entryId: 'e1', title, artist, mode: 'replace' }],
    ['stage.started', 120, { queueId: 1, entryId: 'e1', ids: ['p1'], ownerId: 'p1', source: 'queue' }], ['stage.ended', 320, { queueId: 1, playedSec: 200 }],
    ['evening.closed', 6 * 3600, { by: 'staff-reset', unsungSongs: 0 }]]
    .map(([ev, sec, fields], index) => JSON.stringify({ v: 1, seq: index + 1, t: t0 + sec * 1000, ev, boot: 'b', ...fields }) + '\n').join('');
  const stage = (title, artist, start, playedSec, durationSec = 200) => ({ title, artist, start, playedSec, durationSec, ongoing: false, source: 'queue', ids: ['p1'], ownerId: 'p1' });
  const ids = { summary: '2026-12-10_1900_aaaa', broken: '2026-12-11_1900_bbbb', other: '2026-12-12_1900_cccc', lost: '2026-12-13_1900_dddd' };
  const t = { summary: P('2026-12-10T19:00'), broken: P('2026-12-11T19:00'), other: P('2026-12-12T19:00'), lost: P('2026-12-13T19:00') };
  // Résumé au bon format : lui seul est lu (son journal ne dit rien d'autre) ; son faux départ de 5 s ne compte pas.
  put(ids.summary, 'meta.json', metaOf(ids.summary, t.summary));
  put(ids.summary, 'journal.jsonl', journalOf(t.summary, 'Jamais lu', 'Journal'));
  put(ids.summary, 'summary.json', { format: 'karaoke-evening-stats', version: 1, evening: { openedAt: t.summary },
    timeline: { stages: [stage('Toxic', 'Britney Spears', t.summary + 600000, 200), stage('Valse', 'Strauss', t.summary + 900000, 180),
      stage('Faux départ', 'Personne', t.summary + 1200000, 5)] } });
  // Résumé abîmé, puis résumé d'un autre format : la soirée se relit dans son journal.
  put(ids.broken, 'meta.json', metaOf(ids.broken, t.broken));
  put(ids.broken, 'journal.jsonl', journalOf(t.broken, 'toxic', 'BRITNEY SPEARS'));
  put(ids.broken, 'summary.json', '{ "format": "karaoke-evening-stats", "timeline": ');
  put(ids.other, 'meta.json', metaOf(ids.other, t.other));
  put(ids.other, 'journal.jsonl', journalOf(t.other, 'Rock', 'Groupe'));
  put(ids.other, 'summary.json', { format: 'autre-chose', timeline: { stages: [stage('Intrus', 'Personne', t.other, 200)] } });
  // Ni résumé ni journal lisible : comptée à part.
  put(ids.lost, 'meta.json', metaOf(ids.lost, t.lost));
  put(ids.lost, 'journal.jsonl', journalOf(t.lost, 'Perdu', 'Personne'));
  put('', '.bornage.json', { rule: 'v1', checked: Object.fromEntries(Object.values(ids).map(id => [id, 'ok'])) });
  f.memory.crochet = (op, chemin) => op === 'read' && chemin === `data/soirees/${ids.lost}/journal.jsonl` ? 'EIO' : null;
  // Soirée en cours : un titre sur scène, compté dès son départ.
  const alice = await joinWithSong(f, '1', 'Alice', 901);
  const entryId = f.sched.people.get(alice.personId).song.entryId;
  f.journalEvent('stage.started', { queueId: 9, entryId, ids: [alice.personId], ownerId: alice.personId, source: 'queue' });

  assert.equal((await call(f, 'GET', '/api/staff/stats/songs')).status, 403, 'sans la clé du bar');
  assert.equal((await call(f, 'GET', staff(f, '/api/staff/stats/songs'), { port: f.PUBLIC_PORT })).status, 403, 'jamais par le tunnel public');
  const reads = name => f.memory.ops.filter(op => op.op === 'read' && op.chemin === `data/soirees/${ids.summary}/${name}`).length;
  const before = reads('summary.json');
  // Deux demandes en même temps : un seul calcul, la même réponse.
  const [first, twin] = await Promise.all([call(f, 'GET', staff(f, '/api/staff/stats/songs')), call(f, 'GET', staff(f, '/api/staff/stats/songs'))]);
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(twin.body, first.body);
  assert.equal(reads('summary.json') - before, 1, 'résumé lu une fois pour les deux demandes');
  const { songs, generatedAt, ...counts } = first.body;
  assert.deepEqual(counts, { evenings: 4, unreadable: 1, passages: 5, distinct: 4, once: 3 });
  assert.ok(Number.isFinite(generatedAt));
  assert.deepEqual(songs.map(song => [song.title, song.artist, song.passages, song.evenings]),
    [['toxic', 'BRITNEY SPEARS', 2, 2], ['Titre 901', 'Artiste', 1, 1], ['Rock', 'Groupe', 1, 1], ['Valse', 'Strauss', 1, 1]],
  'le plus joué d’abord, puis le plus récent ; l’écriture de la soirée la plus récente est gardée');
  assert.equal(songs[0].lastAt, t.broken + 120000, 'dernier passage du titre');
  // Dernière soirée : son ouverture, celle du menu « Soirée », pas l'heure du passage.
  assert.equal(songs[0].lastEveningAt, t.broken);
  assert.equal(songs.find(song => song.title === 'Rock').lastEveningAt, t.other);
  const listed = (await call(f, 'GET', staff(f, '/api/staff/stats/evenings'))).body.evenings.find(row => row.current);
  assert.equal(songs[1].lastEveningAt, listed.openedAt ?? listed.startedAt, 'soirée en cours : son ouverture, à défaut son début');
  for (const secret of ['Alice', 'Léa', alice.personId, 'p1', 'Jamais lu', 'Intrus', 'Perdu', 'Faux départ']) {
    assert.ok(!first.text.includes(secret), `réponse sans « ${secret} »`);
  }
  // Demande suivante : la soirée close n'est pas relue ; la soirée en cours l'est (un titre de plus).
  // Le premier titre a duré 200 s (lignes datées ici : arrêté aussitôt, ce serait un faux départ).
  const second = await joinWithSong(f, '2', 'Bruno', 902);
  const now = Date.now();
  f.journal.append('stage.ended', { queueId: 9, playedSec: 200 }, now + 200000);
  f.journal.append('stage.started', { queueId: 10, entryId: f.sched.people.get(second.personId).song.entryId, ids: [second.personId], ownerId: second.personId,
    source: 'queue' }, now + 210000);
  const later = await call(f, 'GET', staff(f, '/api/staff/stats/songs'));
  assert.equal(reads('summary.json') - before, 1, 'soirée close gardée en mémoire');
  assert.equal(later.body.passages, 6);
  assert.ok(later.body.songs.some(song => song.title === 'Titre 902'), 'la soirée en cours est recalculée à chaque demande');
  // Une réparation réécrit la soirée (autre fin) : elle est relue.
  put(ids.summary, 'meta.json', metaOf(ids.summary, t.summary, { endedAt: t.summary + 7 * 3600000 }));
  put(ids.summary, 'summary.json', { format: 'karaoke-evening-stats', version: 1, evening: { openedAt: t.summary },
    timeline: { stages: [stage('Toxic', 'Britney Spears', t.summary + 600000, 200)] } });
  const repaired = await call(f, 'GET', staff(f, '/api/staff/stats/songs'));
  assert.equal(reads('summary.json') - before, 2, 'soirée réécrite : relue');
  assert.equal(repaired.body.passages, 5);
  assert.ok(!repaired.body.songs.some(song => song.title === 'Valse'));
  // La liste des soirées illisible : une réponse d'erreur, jamais un rejet qui arrêterait la file.
  const list = f.journal.list;
  f.journal.list = () => { throw new Error('disque en panne'); };
  const failed = await call(f, 'GET', staff(f, '/api/staff/stats/songs'));
  assert.equal(failed.status, 500);
  assert.deepEqual(failed.body, { error: 'Titres joués illisibles pour le moment.' });
  f.journal.list = list;
  assert.equal((await call(f, 'GET', staff(f, '/api/staff/stats/songs'))).status, 200, 'la demande suivante repart');
});

// ------------------------------------------------------------------ nouvelle soirée automatique : options par défaut
// Demande du gérant du 20 décembre 2026 : la nouvelle soirée automatique
// remet aussi toutes les options à leur valeur d'origine, par la même liste
// que « Remettre les options par défaut ». Le bouton « Supprimer toutes les
// tables » ne change pas : il garde les réglages du bar.
const CHANGED_OPTIONS = { autoPlay: true, pushDelaySec: 10, playDelaySec: 2, repeatWarnMin: 0, presenceGraceSec: 60, presenceMaxSkips: 5,
  requirePresence: true,
  singerSongSettings: false, maxSongSec: 300, duoOnly: true, onePersonPerPhone: true, lineHeadStartMin: 20, lineTableTurn: false,
  lineFirstFirst: true, battleCooldownMin: 10, battleRejectedCooldownMin: 2, battleVoteMin: 3, battleMinVoters: 2 };
const SPOTIFY_CHANGED = { autoResume: false, autoPause: false, resumeDelaySec: 30, pauseLeadSec: 5 };
const spotifyOptions = f => Object.fromEntries(Object.keys(SPOTIFY_CHANGED).map(key => [key, f.spotify.config[key]]));
// Tous les réglages que reçoit la page du bar, sauf l'envoi automatique (jugé
// à part) et le bandeau de la fin de soirée, qui n'est pas un réglage.
const optionsOf = f => { const { auto, autoClose, ...rest } = plain(f.staffState().settings); return { ...rest, spotify: spotifyOptions(f) }; };
const startedRules = f => plain(f.journal.current.events.find(e => e.ev === 'evening.started').rules);
async function changedNight() {
  const night = await firstNight();
  const changed = await call(night.f, 'POST', staff(night.f, '/api/staff/settings'), { body: CHANGED_OPTIONS });
  assert.equal(changed.status, 200, changed.text);
  night.f.spotify.setOptions(SPOTIFY_CHANGED);
  return night;
}
const freshServer = () => { const f = harness({ persistent: true }); f.startNight(); return f; };

test('nouvelle soirée automatique : toutes les options reviennent à leur valeur d’origine (réglages, rotation, Battle, Spotify) ; la soirée neuve note ces règles, sans ligne settings.changed ; la note du bar et le bandeau le disent', async () => {
  const fresh = freshServer();
  const { f } = await changedNight();
  for (const key of [...Object.keys(CHANGED_OPTIONS), 'spotify']) assert.notDeepEqual(optionsOf(f)[key], optionsOf(fresh)[key], `${key} changé avant la remise à zéro`);
  assert.equal(f.checkEveningEnd(morningOf(f) + DAY, 'minute').action, 'reset');
  assert.deepEqual(optionsOf(f), optionsOf(fresh), 'les options d’un serveur neuf');
  const { auto: sent, ...noted } = startedRules(f);
  const { auto, ...expected } = startedRules(fresh);
  assert.deepEqual(noted, expected, 'règles notées au début de la soirée neuve : celles d’origine');
  assert.equal(f.journal.current.events.filter(e => e.ev === 'settings.changed').length, 0, 'aucune ligne settings.changed dans la soirée neuve');
  assert.equal(f.settings.autoClose.defaults, true, 'bandeau : options remises par défaut');
  assert.match(notesOf(f).at(-1), /^Nouvelle soirée automatique \(\d\d:\d\d\) : soirée du \S+ \d+ \S+ archivée\. Options remises par défaut\.$/);
  // Les réglages Battle remis sont aussi écrits : un redémarrage ne ramène pas les anciens.
  const battle = lireJson(f.memory, 'data/battle-vote.json');
  assert.deepEqual([battle.cooldownMs, battle.rejectedCooldownMs, battle.voteDurationMs, battle.minVoters],
    [fresh.battleVote.cooldownMs, fresh.battleVote.rejectedCooldownMs, fresh.battleVote.voteDurationMs, fresh.battleVote.minVoters]);
  // La sauvegarde de la soirée neuve porte les options d'origine.
  const again = harness({ persistent: true, memory: f.memory, loaded: plain(f.saves.at(-1)) });
  again.startNight();
  assert.deepEqual(optionsOf(again), optionsOf(fresh), 'gardées au redémarrage suivant');
});

test('nouvelle soirée automatique, envoi automatique : rallumé comme à l’origine quand rien de la veille ne reste dans KaraFun, même coupé par le bar ou par une suspension passée ; suspendu, bandeau compris, dès qu’un titre de la veille y reste, même déjà coupé', async () => {
  const reset = async ({ auto, left = false, stale = false }) => {
    const { f } = await firstNight();
    f.settings.auto = auto;
    if (stale) {
      f.settings.autoClose = { kind: 'reset', at: Date.now() - 3600000, closedAt: Date.now() - 7200000, eveningId: null, openedAt: null,
        titles: null, singers: null, autoStopped: true, privateEvent: false };
    }
    if (left) {
      const sel = f.sched.select();
      f.sched.commit(sel);
      f.getTracked().push({ queueId: 82, sel, addedAt: Date.now(), startedAt: null });
    }
    assert.equal(f.checkEveningEnd(morningOf(f) + DAY, 'minute').action, 'reset');
    const line = serverLog(f).find(text => text.startsWith('Fin de soirée : remise à zéro à '));
    return [f.settings.auto, f.settings.autoClose.autoStopped, startedRules(f).auto, / ; envoi automatique ([^.]+)\.$/.exec(line)?.[1], f.staffState().autoBlocked];
  };
  const SUSPENDED = 'la fin de soirée automatique l’a suspendu, à réactiver depuis son bandeau';
  assert.deepEqual(await reset({ auto: true }), [true, false, true, 'inchangé', null], 'allumé, rien ne reste : il le reste');
  assert.deepEqual(await reset({ auto: false }), [true, false, true, 'rallumé', null], 'coupé par le bar, rien ne reste : rallumé');
  assert.deepEqual(await reset({ auto: false, stale: true }), [true, false, true, 'rallumé', null], 'suspension d’un bandeau passé, rien ne reste : rallumé');
  assert.deepEqual(await reset({ auto: true, left: true }), [false, true, false, 'suspendu', SUSPENDED], 'allumé, un titre de la veille reste : suspendu');
  assert.deepEqual(await reset({ auto: false, left: true }), [false, true, false, 'suspendu', SUSPENDED], 'déjà coupé, un titre de la veille reste : suspendu avec le bandeau');
});

test('nouvelle soirée automatique, KaraFun refuse l’ajout de titres : envoi automatique laissé coupé, la note le dit, et il reprend seul au retour des droits', async () => {
  const bridge = addToQueue => ({ ready: true, queue: [], status: { state: 'idle' }, permissions: { addToQueue }, add() {}, remove() {}, play() {} });
  const { f } = await firstNight();
  f.setBridge(bridge(false));
  assert.equal(f.checkEveningEnd(morningOf(f) + DAY, 'minute').action, 'reset');
  assert.equal(f.settings.auto, false);
  assert.equal(f.settings.autoClose.autoStopped, false, 'pas la suspension de la fin de soirée : rien à vérifier dans KaraFun');
  assert.equal(startedRules(f).auto, false);
  assert.match(notesOf(f).at(-1), /archivée\. Options remises par défaut \(envoi automatique laissé coupé : KaraFun refuse l’ajout de titres\)\.$/);
  assert.ok(serverLog(f).some(line => /^Fin de soirée : remise à zéro à .* ; envoi automatique laissé coupé \(KaraFun refuse l’ajout de titres\)\.$/.test(line)));
  f.setBridge(bridge(true));
  f.sync();
  assert.equal(f.settings.auto, true, 'droits retrouvés : l’envoi reprend seul');
  assert.equal(notesOf(f).at(-1), 'Droits KaraFun retrouvés : envoi automatique réactivé.');
  f.setBridge(null);
});

test('nouvelle soirée automatique, réglages Battle impossibles à écrire et réglages Spotify en échec : la remise à zéro va au bout, les options reviennent en mémoire, une ligne au journal du serveur, la note dit ce qui n’a pas été remis', async () => {
  const fresh = freshServer();
  const { f } = await changedNight();
  const before = f.journal.id;
  f.memory.crochet = (op, chemin) => (op === 'write' && /^data\/battle-vote\.json/.test(chemin) ? 'ENOSPC' : null);
  const setOptions = f.spotify.setOptions;
  f.spotify.setOptions = () => { throw new Error('disque plein'); };
  const out = f.checkEveningEnd(morningOf(f) + DAY, 'minute');
  f.memory.crochet = null;
  f.spotify.setOptions = setOptions;
  assert.equal(out?.action, 'reset');
  assert.notEqual(f.journal.id, before, 'soirée neuve');
  const { spotify, ...rest } = optionsOf(f);
  const { spotify: original, ...expected } = optionsOf(fresh);
  assert.deepEqual(rest, expected, 'réglages, rotation et Battle remis en mémoire');
  assert.deepEqual(spotify, SPOTIFY_CHANGED, 'automatismes Spotify tels quels');
  assert.match(notesOf(f).at(-1), /archivée\. Options remises par défaut\. Automatismes Spotify non remis : disque plein\.$/);
  const lines = serverLog(f).filter(line => line.startsWith('Fin de soirée : écriture de data/battle-vote.json impossible'));
  assert.equal(lines.length, 2, `une ligne pour le vote remis à zéro, une pour ses réglages :\n${lines.join('\n')}`);
  assert.ok(serverLog(f).some(line => line === 'Fin de soirée : automatismes Spotify non remis par défaut pendant la remise à zéro automatique (disque plein).'));
  // Réglages déjà d'origine : rien à réécrire, donc aucun échec à signaler de plus que celui du vote.
  const same = (await firstNight()).f;
  same.memory.crochet = (op, chemin) => (op === 'write' && /^data\/battle-vote\.json/.test(chemin) ? 'ENOSPC' : null);
  same.spotify.setOptions = () => { throw new Error('rien à écrire'); };
  assert.equal(same.checkEveningEnd(morningOf(same) + DAY, 'minute').action, 'reset');
  same.memory.crochet = null;
  assert.match(notesOf(same).at(-1), /archivée\. Options remises par défaut\.$/);
  assert.equal(serverLog(same).filter(line => line.startsWith('Fin de soirée : écriture de data/battle-vote.json impossible')).length, 1);
  assert.ok(!serverLog(same).some(line => line.includes('Spotify')));
});

test('options par défaut au démarrage sur une soirée close d’office avant sa sauvegarde : remises comme le matin, envoi rallumé ; soirée close par « Supprimer toutes les tables » : les réglages du bar sont gardés', async () => {
  const fresh = freshServer();
  // Close d'office, arrêt avant la sauvegarde de la soirée neuve : la sauvegarde lue porte encore les réglages de la veille.
  const { f } = await changedNight();
  const saved = plain(f.saves.at(-1));
  assert.equal(saved.settings.pushDelaySec, 10);
  assert.equal(f.checkEveningEnd(morningOf(f) + DAY, 'minute').action, 'reset');
  const g = harness({ persistent: true, memory: f.memory, loaded: saved });
  g.startNight();
  const { spotify, ...rest } = optionsOf(g);
  const { spotify: original, ...expected } = optionsOf(fresh);
  assert.deepEqual(rest, expected, 'options d’origine au démarrage');
  assert.equal(g.settings.autoClose.defaults, true);
  assert.equal(g.settings.auto, true, 'envoi automatique rallumé');
  const { auto, ...noted } = startedRules(g);
  const { auto: first, ...boot } = startedRules(fresh);
  assert.deepEqual(noted, boot, 'les règles notées au début de la soirée sont celles qui s’appliquent');
  // « Supprimer toutes les tables » : seuls la lecture automatique, l'heure de fermeture et « Duos uniquement » repartent.
  const b = await changedNight();
  const cleared = await call(b.f, 'POST', staff(b.f, '/api/staff/tables-clear'), { body: { confirmation: 'SUPPRIMER TOUTES LES TABLES' } });
  assert.equal(cleared.status, 200, cleared.text);
  const kept = optionsOf(b.f);
  for (const [key, value] of Object.entries(CHANGED_OPTIONS)) {
    assert.deepEqual(kept[key], ['autoPlay', 'duoOnly'].includes(key) ? !value : value, `bouton : ${key}`);
  }
  assert.deepEqual(kept.spotify, SPOTIFY_CHANGED);
  assert.equal(b.f.settings.autoClose, undefined);
  assert.equal(notesOf(b.f).at(-1), 'Nouvelle soirée : anciens accès effacés et nouvel accès « En solo » créé.');
});

// ------------------------------------------------------------------ nom et logo du bar
test('nom et logo du bar : gardés par une nouvelle soirée et par un redémarrage, hors de la sauvegarde de la soirée', async () => {
  const { f } = await firstNight();
  await post(f, '/api/staff/bar', { name: 'Le Bar à Thym' });
  assert.equal(lireJson(f.memory, 'data/bar.json').name, 'Le Bar à Thym');
  assert.equal(f.checkEveningEnd(morningOf(f) + DAY, 'minute').action, 'reset');
  assert.deepEqual(plain(f.staffState().bar), { name: 'Le Bar à Thym', logo: null }, 'nouvelle soirée');
  assert.ok(!JSON.stringify(f.saves.at(-1)).includes('Le Bar à Thym'), 'un réglage du bar, pas de la soirée');
  const again = harness({ persistent: true, memory: f.memory, loaded: plain(f.saves.at(-1)) });
  again.startNight();
  assert.deepEqual(plain(again.staffState().bar), { name: 'Le Bar à Thym', logo: null }, 'redémarrage');
});

// ------------------------------------------------------------------ options par défaut du bar et réglages d'usine
// Demande du gérant du 21 décembre 2026 : deux niveaux. Les options par
// défaut du bar (data/default-options.json : seulement les réglages qui
// diffèrent de l'usine) reviennent à chaque nouvelle soirée et par
// « Remettre les options par défaut » ; « Revenir aux réglages d'usine »
// efface ce fichier et remet les valeurs de l'installation.
const DEFAULTS_FILE = 'data/default-options.json';
const BAR_DEFAULTS = { lineHeadStartMin: 2, presenceGraceSec: 60, battleMinVoters: 2, resumeDelaySec: 30 };
const SAVE_DEFAULTS = { confirmation: 'GARDER CES OPTIONS' };
const RESET_DEFAULTS = { confirmation: 'OPTIONS PAR DÉFAUT' };
const FACTORY_RESET = { confirmation: 'RÉGLAGES D’USINE' };
const NO_BAR_DEFAULTS = { savedAt: null, changed: [], differs: [], error: null };
const UNREADABLE = 'Options par défaut illisibles : les réglages d’usine s’appliquent. Enregistre de nouveau tes options par défaut, ou reviens aux réglages d’usine.';
const defaultsState = f => plain(f.staffState().defaultOptions);
const sorted = list => [...list].sort();
// Les options d'un serveur neuf, avec celles du bar par-dessus.
const withBarDefaults = f => {
  const options = optionsOf(f);
  return { ...options, lineHeadStartMin: 2, presenceGraceSec: 60, battleMinVoters: 2, spotify: { ...options.spotify, resumeDelaySec: 30 } };
};
const post = async (f, route, body) => {
  const out = await call(f, 'POST', staff(f, route), { body });
  assert.equal(out.status, 200, `${route} : ${out.text}`);
  return out;
};
// Soirée où le bar a changé quatre réglages (et, pour ce soir seulement, la
// lecture automatique et « Duos uniquement »), puis les a enregistrés.
async function barNight() {
  const night = await firstNight();
  await post(night.f, '/api/staff/settings', { lineHeadStartMin: 2, presenceGraceSec: 60, battleMinVoters: 2, autoPlay: true, duoOnly: true });
  night.f.spotify.setOptions({ resumeDelaySec: 30 });
  await post(night.f, '/api/staff/settings-defaults', SAVE_DEFAULTS);
  return night;
}

test('options par défaut du bar : enregistrées (seuls les écarts à l’usine, jamais les réglages d’un soir), elles reviennent par « Remettre les options par défaut », à la nouvelle soirée automatique et après un redémarrage ; une soirée reprise garde ses réglages', async () => {
  const fresh = freshServer();
  const expected = withBarDefaults(fresh);
  const { f } = await barNight();
  const file = lireJson(f.memory, DEFAULTS_FILE);
  assert.deepEqual(sorted(Object.keys(file)), ['options', 'savedAt', 'version']);
  assert.equal(file.version, 1);
  assert.ok(Number.isFinite(Date.parse(file.savedAt)), 'date de l’enregistrement');
  assert.deepEqual(file.options, BAR_DEFAULTS, 'seulement les écarts à l’usine, sans la lecture automatique ni « Duos uniquement »');
  const state = defaultsState(f);
  assert.deepEqual({ ...state, changed: sorted(state.changed) }, { savedAt: file.savedAt, changed: sorted(Object.keys(BAR_DEFAULTS)), differs: [], error: null });
  assert.equal(notesOf(f).at(-1), 'Options par défaut enregistrées : 4 réglages différents des réglages d’usine.');
  assert.ok(serverLog(f).includes('Options par défaut enregistrées : presenceGraceSec, lineHeadStartMin, battleMinVoters, resumeDelaySec.'), serverLog(f).join('\n'));
  // Changés ce soir : ils diffèrent des options par défaut jusqu'à la remise.
  await post(f, '/api/staff/settings', { lineHeadStartMin: 3, playDelaySec: 4 });
  assert.deepEqual(defaultsState(f).differs, ['playDelaySec', 'lineHeadStartMin']);
  await post(f, '/api/staff/settings-reset', RESET_DEFAULTS);
  assert.deepEqual(optionsOf(f), expected, 'remise : les options du bar');
  assert.deepEqual(defaultsState(f).differs, []);
  assert.equal(notesOf(f).at(-1), 'Options remises par défaut.');
  // Nouvelle soirée automatique : les options du bar, notées au début de la soirée neuve.
  await post(f, '/api/staff/settings', { lineHeadStartMin: 5, presenceGraceSec: 90 });
  f.spotify.setOptions({ resumeDelaySec: 0 });
  assert.equal(f.checkEveningEnd(morningOf(f) + DAY, 'minute').action, 'reset');
  assert.deepEqual(optionsOf(f), expected, 'matin : les options du bar');
  assert.equal(startedRules(f).presenceGraceSec, 60, 'règles notées : celles du bar');
  // Soirée reprise après un redémarrage : ses réglages restent ; le fichier
  // est relu, et la remise y revient encore. Spotify garde sa propre
  // sauvegarde, que le harnais n'écrit pas (file: null) : jugé après la remise.
  await post(f, '/api/staff/settings', { presenceGraceSec: 120 });
  const again = harness({ persistent: true, memory: f.memory, loaded: plain(f.saves.at(-1)) });
  again.startNight();
  const { spotify: notSaved, ...resumed } = optionsOf(again);
  const { spotify: barSpotify, ...expectedRest } = expected;
  assert.deepEqual(resumed, { ...expectedRest, presenceGraceSec: 120 }, 'soirée reprise : ses réglages');
  assert.deepEqual(sorted(defaultsState(again).changed), sorted(Object.keys(BAR_DEFAULTS)), 'fichier relu');
  await post(again, '/api/staff/settings-reset', RESET_DEFAULTS);
  assert.deepEqual(optionsOf(again), expected, 'remise après le redémarrage : les options du bar');
});

test('« Revenir aux réglages d’usine » : efface d’abord les options par défaut du bar (suppression impossible : erreur, rien ne change), puis remet les valeurs de l’installation, et la nouvelle soirée suivante aussi', async () => {
  const fresh = freshServer();
  const { f } = await barNight();
  const before = f.memory.lire(DEFAULTS_FILE);
  await post(f, '/api/staff/settings', { presenceMaxSkips: 6 });
  const optionsBefore = optionsOf(f);
  const stateBefore = defaultsState(f);
  f.memory.crochet = (op, chemin) => (op === 'unlink' && chemin === DEFAULTS_FILE ? 'EACCES' : null);
  const refused = await call(f, 'POST', staff(f, '/api/staff/settings-reset'), { body: FACTORY_RESET });
  f.memory.crochet = null;
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, 'Réglages d’usine non remis : le fichier des options par défaut ne peut pas être supprimé (EACCES).');
  assert.equal(f.memory.lire(DEFAULTS_FILE), before, 'fichier gardé');
  assert.deepEqual(optionsOf(f), optionsBefore, 'aucune option changée');
  assert.deepEqual(defaultsState(f), stateBefore, 'options par défaut du bar gardées');
  await post(f, '/api/staff/settings-reset', FACTORY_RESET);
  assert.equal(f.memory.existe(DEFAULTS_FILE), false, 'fichier effacé');
  assert.deepEqual(optionsOf(f), optionsOf(fresh), 'valeurs de l’installation');
  assert.deepEqual(defaultsState(f), NO_BAR_DEFAULTS);
  assert.equal(notesOf(f).at(-1), 'Réglages d’usine remis : options par défaut du bar effacées.');
  assert.ok(serverLog(f).includes('Réglages d’usine remis : options par défaut du bar effacées.'));
  await post(f, '/api/staff/settings', { lineHeadStartMin: 6, battleMinVoters: 9 });
  assert.equal(f.checkEveningEnd(morningOf(f) + DAY, 'minute').action, 'reset');
  assert.deepEqual(optionsOf(f), optionsOf(fresh), 'nouvelle soirée : valeurs de l’installation');
  // Sans options du bar, le retour à l'usine ne trouve rien à effacer.
  await post(f, '/api/staff/settings-reset', FACTORY_RESET);
  assert.deepEqual(defaultsState(f), NO_BAR_DEFAULTS);
});

test('enregistrer les options par défaut : confirmation exigée ; rien qui diffère de l’usine : pas de fichier ; écriture ou suppression impossible : erreur, l’ancien fichier et les options par défaut restent ; valeur hors bornes jamais enregistrée', async () => {
  const { f } = await firstNight();
  const missing = await call(f, 'POST', staff(f, '/api/staff/settings-defaults'), { body: {} });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, 'Confirmation de l’enregistrement des options par défaut manquante.');
  await post(f, '/api/staff/settings-defaults', SAVE_DEFAULTS);
  assert.equal(f.memory.existe(DEFAULTS_FILE), false, 'rien à garder : pas de fichier');
  assert.equal(notesOf(f).at(-1), 'Options par défaut enregistrées : les réglages d’usine.');
  assert.deepEqual(defaultsState(f), NO_BAR_DEFAULTS);
  // Un premier enregistrement, puis une écriture impossible.
  await post(f, '/api/staff/settings', { presenceMaxSkips: 5 });
  await post(f, '/api/staff/settings-defaults', SAVE_DEFAULTS);
  assert.equal(notesOf(f).at(-1), 'Options par défaut enregistrées : 1 réglage différent des réglages d’usine.');
  const first = f.memory.lire(DEFAULTS_FILE);
  const firstState = defaultsState(f);
  await post(f, '/api/staff/settings', { presenceMaxSkips: 7, lineFirstFirst: true });
  f.memory.crochet = (op, chemin) => (op === 'write' && chemin === `${DEFAULTS_FILE}.tmp` ? 'ENOSPC' : null);
  const full = await call(f, 'POST', staff(f, '/api/staff/settings-defaults'), { body: SAVE_DEFAULTS });
  f.memory.crochet = null;
  assert.equal(full.status, 400);
  assert.equal(full.body.error, 'Options par défaut non enregistrées : écriture impossible (ENOSPC).');
  assert.equal(f.memory.lire(DEFAULTS_FILE), first, 'ancien fichier gardé');
  assert.deepEqual(defaultsState(f), { ...firstState, differs: ['presenceMaxSkips', 'lineFirstFirst'] }, 'la valeur 5 reste l’option par défaut');
  // Revenu aux valeurs d'usine : l'enregistrement retire le fichier (suppression impossible : erreur, fichier gardé).
  await post(f, '/api/staff/settings', { presenceMaxSkips: 3, lineFirstFirst: false });
  f.memory.crochet = (op, chemin) => (op === 'unlink' && chemin === DEFAULTS_FILE ? 'EPERM' : null);
  const kept = await call(f, 'POST', staff(f, '/api/staff/settings-defaults'), { body: SAVE_DEFAULTS });
  f.memory.crochet = null;
  assert.equal(kept.status, 400);
  assert.equal(kept.body.error, 'Options par défaut non enregistrées : écriture impossible (EPERM).');
  assert.equal(f.memory.lire(DEFAULTS_FILE), first);
  await post(f, '/api/staff/settings-defaults', SAVE_DEFAULTS);
  assert.equal(f.memory.existe(DEFAULTS_FILE), false, 'aucun écart : fichier retiré');
  assert.deepEqual(defaultsState(f), NO_BAR_DEFAULTS);
  // Valeur hors des bornes de la page (vote Battle de 90 s, écrit à la main) : jamais enregistrée, une ligne au journal du serveur.
  f.battleVote.cooldownMs = 90000;
  await post(f, '/api/staff/settings', { presenceMaxSkips: 4 });
  await post(f, '/api/staff/settings-defaults', SAVE_DEFAULTS);
  assert.deepEqual(lireJson(f.memory, DEFAULTS_FILE).options, { presenceMaxSkips: 4 });
  assert.ok(serverLog(f).includes('Options par défaut : « battleCooldownMin » non enregistré (1.5), hors des bornes de la page du bar.'), serverLog(f).join('\n'));
});

test('options par défaut lues au démarrage : valeur hors bornes, d’un autre type ou inconnue écartée (réglage d’usine, une ligne au journal du serveur), réglage d’un mode par tours retiré ignoré sans rien dire ; démarrage sans sauvegarde de soirée : la soirée neuve les prend ; fichier illisible : réglages d’usine et erreur montrée au bar, jusqu’au prochain enregistrement ou au retour à l’usine', async () => {
  const memory = memoryDisk();
  memory.ecrire(DEFAULTS_FILE, '{"version":1,"savedAt":"2026-12-21T01:10:00.000Z","options":{"lineHeadStartMin":2,"presenceMaxSkips":99,"presenceGraceSec":"x",' +
    '"singerSongSettings":"non","inconnu":true,"weightedTables":true,"gap":9,"autoResume":false,"__proto__":{"gap":9}}}');
  const f = harness({ persistent: true, memory });
  f.startNight();
  assert.deepEqual(defaultsState(f), { savedAt: '2026-12-21T01:10:00.000Z', changed: ['lineHeadStartMin', 'autoResume'], differs: [], error: null });
  assert.equal(f.sched.opts.lineHeadStartMin, 2, 'soirée neuve : les options du bar');
  assert.equal(f.spotify.config.autoResume, false);
  assert.equal(f.settings.presenceMaxSkips, 3, 'valeur écartée : réglage d’usine');
  const log = serverLog(f);
  for (const [key, shown] of [['presenceMaxSkips', '99'], ['presenceGraceSec', '"x"'], ['singerSongSettings', '"non"'], ['inconnu', 'true'],
    ['__proto__', '{"gap":9}']]) {
    assert.ok(log.includes(`Options par défaut : « ${key} » écarté (${shown}), réglage d’usine utilisé.`), `${key} :\n${log.join('\n')}`);
  }
  assert.ok(!log.some(line => /weightedTables|« gap »/.test(line)), log.join('\n'));
  // Démarrage sans sauvegarde de soirée, écritures impossibles : les options
  // reviennent en mémoire (Spotify tel quel) et le journal du serveur le dit.
  const failing = memoryDisk();
  failing.ecrire(DEFAULTS_FILE, JSON.stringify({ version: 1, savedAt: null, options: { battleMinVoters: 2, resumeDelaySec: 30 } }));
  const k = harness({ persistent: true, memory: failing });
  failing.crochet = (op, chemin) => (op === 'write' && /^data\/battle-vote\.json/.test(chemin) ? 'ENOSPC' : null);
  k.spotify.setOptions = () => { throw new Error('disque plein'); };
  k.startNight();
  failing.crochet = null;
  assert.equal(k.battleVote.minVoters, 2, 'réglage Battle remis en mémoire');
  assert.equal(k.spotify.config.resumeDelaySec, 3, 'Spotify tel quel');
  assert.ok(serverLog(k).includes('Démarrage : réglages Battle par défaut non écrits dans data/battle-vote.json (ENOSPC).'), serverLog(k).join('\n'));
  assert.ok(serverLog(k).includes('Démarrage : automatismes Spotify non remis aux options par défaut (disque plein).'));
  // Fichier illisible, version inconnue, options absentes ou en liste.
  for (const [text, label] of [['pas du JSON', 'illisible'], ['{"version":2,"options":{"lineHeadStartMin":2}}', 'version inconnue'],
    ['{"version":1}', 'options absentes'], ['{"version":1,"options":[2]}', 'options en liste'], ['null', 'null']]) {
    const disk = memoryDisk();
    disk.ecrire(DEFAULTS_FILE, text);
    const g = harness({ persistent: true, memory: disk });
    g.startNight();
    assert.deepEqual(defaultsState(g), { ...NO_BAR_DEFAULTS, error: UNREADABLE }, label);
    assert.equal(g.sched.opts.lineHeadStartMin, 45, `${label} : réglages d’usine`);
    assert.ok(serverLog(g).some(line => line.startsWith('Options par défaut illisibles (data/default-options.json, ')), `${label} :\n${serverLog(g).join('\n')}`);
  }
  // Le prochain enregistrement remplace le fichier illisible ; le retour à l'usine l'efface.
  const saved = memoryDisk();
  saved.ecrire(DEFAULTS_FILE, 'pas du JSON');
  const g = harness({ persistent: true, memory: saved });
  g.startNight();
  await post(g, '/api/staff/settings', { lineHeadStartMin: 3 });
  await post(g, '/api/staff/settings-defaults', SAVE_DEFAULTS);
  assert.deepEqual(lireJson(saved, DEFAULTS_FILE).options, { lineHeadStartMin: 3 });
  assert.equal(defaultsState(g).error, null);
  const erased = memoryDisk();
  erased.ecrire(DEFAULTS_FILE, 'pas du JSON');
  const h = harness({ persistent: true, memory: erased });
  h.startNight();
  await post(h, '/api/staff/settings-reset', FACTORY_RESET);
  assert.equal(erased.existe(DEFAULTS_FILE), false);
  assert.deepEqual(defaultsState(h), NO_BAR_DEFAULTS);
});

test('options par défaut : les bornes lues dans le fichier sont celles de la page du bar et de Spotify (minimum et maximum acceptés, un de moins ou de plus refusé, des deux côtés)', async () => {
  const BOUNDS = { pushDelaySec: [0, 180], playDelaySec: [0, 30], repeatWarnMin: [0, 240], presenceGraceSec: [10, 300], presenceMaxSkips: [1, 10],
    maxSongSec: [120, 900], lineHeadStartMin: [0, 120], battleCooldownMin: [1, 120],
    battleRejectedCooldownMin: [1, 120], battleVoteMin: [1, 120], battleMinVoters: [1, 100] };
  const SPOTIFY_BOUNDS = { resumeDelaySec: [0, 300], pauseLeadSec: [0, 10] };
  const tries = ([min, max]) => [[min, true], [max, true], [min - 1, false], [max + 1, false]];
  const { f } = await firstNight();
  for (const [key, bounds] of Object.entries(BOUNDS)) {
    for (const [value, ok] of tries(bounds)) {
      const out = await call(f, 'POST', staff(f, '/api/staff/settings'), { body: { [key]: value } });
      assert.equal(out.status, ok ? 200 : 400, `page du bar, ${key} = ${value}`);
    }
  }
  for (const [key, bounds] of Object.entries(SPOTIFY_BOUNDS)) {
    for (const [value, ok] of tries(bounds)) {
      let accepted = true;
      try { f.spotify.setOptions({ [key]: value }); } catch { accepted = false; }
      assert.equal(accepted, ok, `Spotify, ${key} = ${value}`);
    }
  }
  const all = { ...BOUNDS, ...SPOTIFY_BOUNDS };
  for (const [index, label] of ['minimum', 'maximum', 'un de moins', 'un de plus'].entries()) {
    const options = Object.fromEntries(Object.entries(all).map(([key, bounds]) => [key, tries(bounds)[index][0]]));
    const memory = memoryDisk();
    memory.ecrire(DEFAULTS_FILE, JSON.stringify({ version: 1, savedAt: null, options }));
    const g = harness({ persistent: true, memory });
    const dropped = serverLog(g).filter(line => line.startsWith('Options par défaut : « '));
    assert.equal(dropped.length, index < 2 ? 0 : Object.keys(all).length, `${label} :\n${dropped.join('\n')}`);
  }
});

test('options par défaut en démo : le fichier n’est ni lu ni écrit ; enregistrer, remettre et revenir à l’usine marchent en mémoire', async () => {
  const memory = memoryDisk();
  const text = JSON.stringify({ version: 1, savedAt: null, options: { lineHeadStartMin: 3 } });
  memory.ecrire(DEFAULTS_FILE, text);
  const f = harness({ memory });
  f.journal.open({ rules: {} });
  assert.deepEqual(defaultsState(f), NO_BAR_DEFAULTS, 'fichier ignoré');
  assert.equal(f.sched.opts.lineHeadStartMin, 45);
  await post(f, '/api/staff/settings', { lineHeadStartMin: 2, playDelaySec: 5 });
  await post(f, '/api/staff/settings-defaults', SAVE_DEFAULTS);
  const state = defaultsState(f);
  assert.deepEqual([state.changed, state.differs, state.error], [['playDelaySec', 'lineHeadStartMin'], [], null]);
  assert.ok(Number.isFinite(Date.parse(state.savedAt)));
  assert.equal(memory.lire(DEFAULTS_FILE), text, 'fichier inchangé');
  await post(f, '/api/staff/settings', { lineHeadStartMin: 6 });
  await post(f, '/api/staff/settings-reset', RESET_DEFAULTS);
  assert.equal(f.sched.opts.lineHeadStartMin, 2, 'remise : les options gardées en mémoire');
  await post(f, '/api/staff/settings-reset', FACTORY_RESET);
  assert.equal(f.sched.opts.lineHeadStartMin, 45);
  assert.deepEqual(defaultsState(f), NO_BAR_DEFAULTS);
  assert.equal(memory.lire(DEFAULTS_FILE), text, 'fichier inchangé');
});

// v4.4.0 : les modes par tours n'existent plus. Une soirée sauvegardée dans
// l'un d'eux reprend dans la file d'attente, sans que personne perde sa place,
// son titre ni la ligne placée par le bar ; le bar l'apprend une seule fois.
test('soirée sauvegardée en mode par tours : reprise dans la file d’attente, titres et geste du bar gardés, avis montré une seule fois', async () => {
  const { f } = await firstNight();
  await joinWithSong(f, '1', 'Chloé', 103);
  const diane = await joinWithSong(f, '2', 'Diane', 104);
  await post(f, '/api/staff/move', { personId: diane.personId, toIndex: 0, priority: true });
  const loaded = plain(f.saves.at(-1));
  const songsOf = state => state.scheduler.people.map(p => [p.name, p.songs.map(song => song.entryId)]);
  const resume = opts => {
    const saved = structuredClone(loaded);
    Object.assign(saved.scheduler.opts, opts);
    const g = harness({ persistent: true, memory: f.memory, loaded: saved });
    g.startNight();
    return g;
  };
  for (const opts of [{ waitLine: false }, { waitLine: false, tableRotation: true, weightedTables: true, firstRunMax: 2, guestIsTurn: true,
    interleaveArrivals: false, gap: 2, cap: 9, solverEnabled: true }]) {
    const g = resume(opts);
    const { waitLine, tableRotation, weightedTables, firstRunMax, guestIsTurn, interleaveArrivals, gap, cap, solverEnabled } = g.sched.opts;
    assert.deepEqual([waitLine, tableRotation, weightedTables, firstRunMax, guestIsTurn, interleaveArrivals, gap, cap, solverEnabled],
      [true, false, false, 0, false, true, 4, 2, false]);
    assert.equal(g.sched.solverBridge, null, 'aucun optimiseur');
    assert.equal(g.sched.reservedNext?.id, f.sched.reservedNext.id, 'priorité du bar gardée');
    assert.equal(g.sched.manualChanges.length, 1, 'geste du bar encore annulable');
    assert.equal(notesOf(g).filter(note => /les modes par tours n’existent plus/.test(note)).length, 1);
    assert.ok(g.journal.current.events.some(e => e.ev === 'settings.changed' && e.setting === 'waitLine' && e.from === false && e.to === true && e.restored));
    const saved = plain(g.saves.at(-1));
    assert.deepEqual(songsOf(saved), songsOf(loaded), 'titres gardés');
    assert.equal(g.staffState().turnsNotice, true);
    // Redémarrage avant que le bar ait répondu : l'avis reste ; après, plus jamais.
    const h = harness({ persistent: true, memory: g.memory, loaded: saved });
    h.startNight();
    assert.equal(h.staffState().turnsNotice, true);
    assert.equal(notesOf(h).filter(note => /les modes par tours n’existent plus/.test(note)).length, 1, 'une seule note');
    await post(h, '/api/staff/turns-notice/done', {});
    assert.equal(h.staffState().turnsNotice, false);
    h.saveNight({ required: true });
    const k = harness({ persistent: true, memory: h.memory, loaded: plain(h.saves.at(-1)) });
    k.startNight();
    assert.equal(k.staffState().turnsNotice, false);
  }
  // Le bar resté dans la file d'attente n'est pas dérangé, même avec un mode gardé en réserve.
  assert.equal(resume({ waitLine: true, tableRotation: true }).staffState().turnsNotice, false);
  // Avant la v4.0.0, sans `waitLine` : seule la rotation des tables était un choix.
  const v3 = tableRotation => {
    const saved = structuredClone(loaded);
    delete saved.scheduler.opts.waitLine;
    saved.scheduler.opts.tableRotation = tableRotation;
    const g = harness({ persistent: true, memory: f.memory, loaded: saved });
    g.startNight();
    assert.equal(g.sched.opts.waitLine, true);
    return g.staffState().turnsNotice;
  };
  assert.deepEqual([v3(false), v3(true)], [false, true]);
  // Options par défaut du bar enregistrées avec un mode par tours.
  const memory = memoryDisk();
  memory.ecrire(DEFAULTS_FILE, JSON.stringify({ version: 1, savedAt: null, options: { waitLine: false, tableRotation: true, lineHeadStartMin: 30 } }));
  const d = harness({ persistent: true, memory });
  d.startNight();
  assert.deepEqual([d.sched.opts.waitLine, d.sched.opts.tableRotation, d.sched.opts.lineHeadStartMin], [true, false, 30]);
  assert.deepEqual(defaultsState(d).changed, ['lineHeadStartMin']);
  assert.equal(d.staffState().turnsNotice, true);
});

test('« Pas prêt » : ce qui le rend, l’efface ou le laisse finir écrit sa ligne, une fois, sans le compter deux fois', () => {
  const f = harness();
  f.journal.open({ rules: {} });
  f.sched.table('1'); f.sched.setHeadcount('1', 4, 'staff');
  const people = ['Ana', 'Bob', 'Cyd'].map((name, i) => {
    const p = f.sched.join({ tableId: '1', name });
    f.sched.chooseSong(p, { songId: i + 1, title: `Titre ${i}`, artist: 'A', duration: 180 }, 'append');
    return p;
  });
  const [ana] = people, entryId = ana.song.entryId;
  const seen = () => f.journal.current.events.filter(e => e.ev.startsWith('defer.')).map(e => [e.ev, e.how || (e.resumed ? 'resumed' : 'asked')]);
  f.sync();
  f.sched.deferPassage(ana.id, { ids: [ana.id], entryId }, 1);
  const kept = { ...ana.deferral };
  f.sync(); f.sync();
  assert.deepEqual(seen(), [['defer.requested', 'asked']]);
  ana.deferral = null; // effacé par un geste du bar
  f.sync(); f.sync();
  f.sched._restoreDeferral(ana, kept); // rendu par l'annulation de ce geste
  f.sync(); f.sync();
  ana.deferral.until = Date.now() - 1;
  f.sync(); f.sync();
  assert.deepEqual(seen(), [['defer.requested', 'asked'], ['defer.ended', 'dropped'], ['defer.requested', 'resumed'], ['defer.ended', 'expired']]);
  const { computeStats } = require('../evening-stats');
  const { meta, events } = f.journal.current;
  assert.deepEqual([computeStats({ meta, events, now: Date.now() }).global.deferrals.count, computeStats({ meta, events, now: Date.now() }).global.deferrals.songs], [1, 1]);
});
