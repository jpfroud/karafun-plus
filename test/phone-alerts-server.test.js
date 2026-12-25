'use strict';
// Notifications des téléphones, du serveur entier (demande du gérant du
// 25 décembre 2026) : page réduite sur l'iPhone, une invitation de duo
// n'arrivait pas. server.js est chargé dans un bac à sable `vm` (--demo), sans
// port ouvert, et l'envoi au service de notifications est remplacé : aucun
// essai ne joint Apple ni Google. L'heure des notifications avance à la main.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const webPush = require('../lib/web-push');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));
const SITE = 'https://chant.exemple.fr';
const song = (songId, title) => ({ songId, title, artist: 'Artiste' });

// Abonnement tel qu'un navigateur le donne : vraies clés, adresse fictive.
function subscription(name) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint: `https://web.push.apple.com/${name}`, expirationTime: null,
    keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
}

function harness(t) {
  const clock = { at: Date.now() }, sent = [];
  t.mock.method(Date, 'now', () => clock.at);
  t.mock.method(webPush, 'send', async (phone, message, { subject }) => {
    assert.equal(subject, SITE);
    sent.push({ to: decodeURIComponent(phone.endpoint.split('/').at(-1)), ...message.notification });
    return 201;
  });
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, renameSync() {}, readdirSync() { return []; }, unlinkSync() {} };
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [...process.argv, '--demo'];
  const context = { require: name => name === 'fs' ? quietFs : fromServer(name), __dirname: root, process: fixtureProcess,
    console: { ...console, log() {} }, Buffer, URL, Date, setTimeout, clearTimeout, setImmediate, AbortSignal };
  vm.runInNewContext(source.slice(0, source.lastIndexOf('main().catch(')) + `
    ensureSoloGroup();
    globalThis.fixture = { sched, settings, handlers, access, phoneAlerts, clearEvening, handle: server.listeners('request')[0] };
  `, context, { filename: 'server.js' });
  const f = context.fixture;
  Object.assign(f.settings, { auto: false, autoPlay: false, baseUrl: SITE });

  // Requête complète d'un téléphone : { status, body, cookie } ; `body`, le texte d'une page.
  const http = (method, url, { headers = {}, body } = {}) => new Promise(resolve => {
    const req = Object.assign(new EventEmitter(), { method, url, headers, socket: { remoteAddress: '127.0.0.1', localPort: 3000 }, destroy() {} });
    const out = {};
    f.handle(req, { req, setHeader(name, value) { out[name.toLowerCase()] = value; }, getHeader: name => out[name.toLowerCase()],
      hasHeader: name => name.toLowerCase() in out, removeHeader(name) { delete out[name.toLowerCase()]; },
      writeHead(status, headers) { Object.assign(out, { status, type: headers['Content-Type'] }); },
      end(data) { resolve({ status: out.status, body: out.type.startsWith('application/json') ? JSON.parse(String(data)) : String(data), cookie: [out['set-cookie'] || []].flat().map(text => text.split(';')[0]).join('; ') }); } });
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  });
  const staff = (route, body = {}) => f.handlers[`POST /api/staff/${route}`]({}, {}, body);

  // Téléphone d'une personne : son inscription, ses relevés, son abonnement.
  // `known` : le témoin d'un téléphone déjà venu.
  async function phone(table, name, known = '') {
    f.sched.table(table).headcount = 6;
    const access = f.access.get(table) || f.access.issue(table);
    const { status, body, cookie } = await http('POST', '/api/table/person', { headers: { cookie: known }, body: { table, access, name } });
    assert.equal(status, 200, JSON.stringify(body));
    const self = { ...body, name, table, access, cookie, alerts: '', got: 0, later: {}, lang: 'fr' };
    // Une page présente ce qu'elle a : son témoin et ses jetons.
    const alertsHeader = alerts => alerts ? { 'x-alerts': JSON.stringify({ id: alerts, lang: self.lang, got: self.got, later: self.later }) } : {};
    self.read = async ({ visible = true, tokens = [self.token], cookie: sentCookie = self.cookie, alerts = self.alerts } = {}) =>
      http('GET', `/api/state?${new URLSearchParams({ table: self.table, access: self.access })}`, { headers: {
        'x-person-tokens': JSON.stringify(tokens), 'x-page-visible': visible ? '1' : '0', ...(sentCookie ? { cookie: sentCookie } : {}), ...alertsHeader(alerts) } });
    self.poll = async options => {
      const answer = await self.read(options);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      if (options?.visible !== false) self.got = answer.body.now;
      return answer.body;
    };
    self.subscribe = async (fields = {}) => {
      const answer = await http('POST', '/api/table/alerts', { headers: { cookie: self.cookie }, body: { table: self.table, access: self.access,
        personId: self.id, token: self.token, lang: self.lang, subscription: subscription(name), ...fields } });
      if (answer.status === 200) self.alerts = answer.body.id;
      return answer;
    };
    // Page réduite : elle montre l'état, le dit une dernière fois, puis dort.
    self.minimize = async () => { await self.poll(); await self.poll({ visible: false }); clock.at += 6000; };
    // Sa page la suit à sa nouvelle table : elle y copie son jeton.
    self.follow = ({ alerts = self.alerts } = {}) => http('POST', '/api/table/person/follow', { headers: { cookie: self.cookie, ...alertsHeader(alerts) },
      body: { table: self.table, access: self.access, token: self.token } });
    self.person = f.sched.people.get(self.id);
    self.path = `${SITE}/t/${table}/${access}`;
    return self;
  }
  // Le temps passe, à la cadence du serveur ; rend ce qui est parti.
  async function wait(ms) {
    for (let left = ms; left > 0; left -= 1000) { clock.at += Math.min(left, 1000); await f.phoneAlerts.tick(); }
    return sent.splice(0);
  }
  return { f, http, staff, phone, wait, sent, clock };
}

test('page réduite : l’invitation de duo arrive sur le téléphone, une seule fois ; page rouverte : plus rien', async t => {
  const { f, http, phone, wait, sent } = harness(t);
  const zoe = await phone('1', 'Zoé'), alice = await phone('2', 'Alice');
  const { key } = (await http('GET', '/api/table/alerts/key')).body;
  assert.equal(Buffer.from(key, 'base64url').length, 65, 'clé publique du serveur, que le navigateur demande');
  const { status, body } = await alice.subscribe({ hello: true });
  assert.deepEqual([status, body.sent], [200, true]);
  assert.deepEqual(sent.splice(0).map(({ to, title, navigate }) => [to, title, navigate]), [['Alice', 'Notifications activées', alice.path]], 'elle voit que tout marche');
  assert.equal((await alice.poll()).alerts, true, 'la page sait que ce serveur notifie pour elle');
  await alice.minimize();
  assert.deepEqual(await wait(8000), []);

  const duo = f.sched.inviteDuet(zoe.person, alice.id, song(1, 'Shallow'));
  assert.deepEqual(await wait(8000), [{ to: 'Alice', title: 'Zoé propose un duo à Alice', body: 'Sur « Shallow ». Réponds avant le tour de Zoé.',
    lang: 'fr', tag: `invite:${alice.id}:${duo.entryId}-2`, navigate: alice.path }]);
  assert.deepEqual(await wait(30 * 60000), [], 'une demande, une notification');

  await alice.poll();
  f.sched.notify(alice.id, 'duoCancelled', { name: 'Zoé', title: 'Shallow' });
  await alice.poll();
  await alice.poll();
  assert.deepEqual(await wait(8000), [], 'page visible : elle le montre elle-même');
});

test('en anglais, l’en-tête de la page suffit ; un abonnement inconnu lui est signalé, et elle se réabonne', async t => {
  const { f, phone, wait } = harness(t);
  const zoe = await phone('1', 'Zoé'), alice = await phone('2', 'Alice');
  await alice.subscribe();
  alice.lang = 'en';
  await alice.minimize();
  f.sched.inviteDuet(zoe.person, alice.id, song(1, 'Shallow'));
  assert.deepEqual((await wait(5000)).map(({ title, body, lang }) => [title, body, lang]),
    [['Zoé invites Alice to a duet', 'On “Shallow”. Answer before Zoé’s turn.', 'en']]);
  assert.equal('alerts' in await alice.poll({ alerts: 'inconnu' }), false);
  assert.equal('alerts' in (await alice.read({ alerts: '' })).body, false, 'page sans notifications : rien de plus dans sa réponse');
});

test('abonnement : seulement pour une personne de ce téléphone, seulement vers un service de notifications connu', async t => {
  const { f, http, phone, wait, sent } = harness(t);
  const alice = await phone('1', 'Alice'), eve = await phone('2', 'Ève');
  assert.deepEqual((({ status, body }) => [status, body.code])(await alice.subscribe({ token: eve.token })), [403, 'PERSON_ACCESS']);
  assert.equal((await http('POST', '/api/table/alerts', { body: { table: '1', access: 'x'.repeat(22), personId: alice.id, token: alice.token, subscription: subscription('x') } })).body.code, 'TABLE_ACCESS');
  for (const endpoint of ['http://web.push.apple.com/x', 'https://192.168.1.10/x', 'https://exemple.fr/x', 'file:///etc/passwd', undefined]) {
    const refused = await alice.subscribe({ subscription: { ...subscription('x'), endpoint } });
    assert.deepEqual([refused.status, refused.body.error], [400, 'Ce navigateur ne permet pas de recevoir les notifications.'], String(endpoint));
  }
  assert.deepEqual([f.phoneAlerts.size, sent.length], [0, 0]);
  // Le numéro d'abonnement d'un autre ne donne rien : ses demandes suivent les jetons présentés.
  await alice.subscribe();
  await alice.minimize();
  f.sched.notify(eve.id, 'duoCancelled', { name: 'Zoé', title: 'Shallow' });
  assert.deepEqual(await wait(8000), [], 'jamais les messages d’une autre personne');
});

test('déplacée par le bar, nouveau QR, reprise ailleurs, partie : la notification suit la personne ou s’arrête', async t => {
  const { f, http, staff, phone, wait } = harness(t);
  const alice = await phone('1', 'Alice'), bob = await phone('1', 'Bob'), carol = await phone('1', 'Carol'), dan = await phone('1', 'Dan');
  f.sched.table('2').headcount = 6;
  f.access.issue('2');
  for (const singer of [alice, bob, carol, dan]) { await singer.subscribe(); await singer.minimize(); }
  const tell = () => { for (const singer of [alice, bob, carol, dan]) f.sched.notify(singer.id, 'duoCancelled', { name: 'Zoé', title: 'Shallow' }); };

  // Alice passe à la table 2 ; Bob est repris par un autre téléphone ; Dan part.
  await staff('people/move', { from: '1', to: '2', personIds: [alice.id] });
  const { code } = await f.handlers['POST /api/table/person/share']({}, {}, { table: '1', access: bob.access, personId: bob.id, token: bob.token });
  assert.equal((await http('POST', '/api/table/person/claim', { body: { table: '1', access: bob.access, personId: bob.id, code } })).status, 200);
  await staff('person/leave', { personId: dan.id });
  tell();
  assert.deepEqual((await wait(8000)).map(({ to, navigate }) => [to, navigate]), [['Alice', alice.path], ['Carol', carol.path]],
    'le lien de la table 1 vit toujours : la page d’Alice y suit la personne');

  // Nouveau QR à la table 1 : ce lien ne gère plus personne. Alice, elle, n'y est plus.
  await staff('table-rotate', { id: '1' });
  tell();
  assert.deepEqual(await wait(8000), []);
});

// La page qui la gère : celle d'où le bar l'a déplacée, qui l'y suit ; puis la
// nouvelle, dès que le téléphone l'a suivie, même jamais ouverte.
test('déplacée : la notification ouvre la page qui la gère, table fermée, suivie ou déplacée deux fois', async t => {
  const { f, staff, phone, wait } = harness(t);
  const alice = await phone('1', 'Alice'), bob = await phone('1', 'Bob');
  const link = table => { f.sched.table(table).headcount = 6; return `${SITE}/t/${table}/${f.access.issue(table)}`; };
  const [two, , four] = ['2', '3', '4'].map(link);
  const tokens = [alice.token, bob.token];
  await alice.subscribe();
  await alice.poll({ tokens });
  await alice.minimize();
  const arrived = async () => { f.sched.notify(alice.id, 'duoCancelled', { name: 'Zoé', title: 'Shallow' }); return (await wait(12000)).map(({ to, navigate }) => [to, navigate]); };
  await staff('people/move', { from: '1', to: '2', personIds: [alice.id] });
  assert.deepEqual(await arrived(), [['Alice', alice.path]], 'pas encore suivie');

  // Sa page se réveille et la suit, puis reste à l'écran pour Bob : elle ne la montre plus.
  const { body: { relocated } } = await alice.read({ tokens });
  assert.deepEqual(relocated.map(({ name }) => name), ['Alice']);
  assert.equal((await alice.follow()).status, 200);
  for (let i = 0; i < 3; i++) { await alice.poll({ tokens: [bob.token] }); await wait(4000); }
  f.sched.notify(bob.id, 'duoCancelled', { name: 'Zoé', title: 'Shallow' });
  f.sched.notify(alice.id, 'duoCancelled', { name: 'Zoé', title: 'Shallow' });
  for (let i = 0; i < 2; i++) await alice.poll({ tokens: [bob.token] });
  assert.deepEqual((await wait(4000)).map(({ navigate }) => navigate), [two], 'Bob voit ses messages sur la page ; ceux d’Alice sonnent');

  // Endormi pendant deux déplacements, sa table fermée : cette page la suit encore.
  await staff('people/move', { from: '2', to: '3', personIds: [alice.id], closeSource: true });
  await staff('people/move', { from: '3', to: '4', personIds: [alice.id] });
  assert.deepEqual(await arrived(), [['Alice', two]]);
  const [, , table, access] = new URL(two).pathname.split('/');
  Object.assign(alice, { table, access });
  assert.equal((await alice.read()).body.tableClosed, true);
  assert.equal(SITE + (await alice.follow()).body.url, four);
  assert.deepEqual(await arrived(), [['Alice', four]]);
});

// « En solo », un téléphone n'a qu'un soliste, et sa page ne reconnaît que lui :
// l'ancienne page seule sait y suivre Alice, ou demander qui garder.
test('passées « En solo », table fermée : la notification ouvre la page qui les suit ; celle que le téléphone n’a pas gardée ne le fait plus sonner', async t => {
  const { f, http, staff, phone, wait } = harness(t);
  const alice = await phone('1', 'Alice'), bob = await phone('1', 'Bob');
  const tokens = [alice.token, bob.token];
  await alice.subscribe();
  await alice.poll({ tokens });
  await alice.minimize();
  await staff('people/move', { from: '1', to: 'Comptoir', personIds: [alice.id, bob.id], closeSource: true });
  // Un message à chacun, au titre de son prénom ; puis ceux qui arrivent, avec leur page.
  const tell = () => { for (const { id, name } of [alice, bob]) f.sched.notify(id, 'duoCancelled', { name: 'Zoé', title: name }); };
  const arrived = async () => (await wait(8000)).map(({ body, navigate }) => [/«\s(.+?)\s»/.exec(body)[1], navigate]);
  tell();
  assert.deepEqual(await arrived(), [['Alice', alice.path], ['Bob', alice.path]]);

  // Le lien de la table fermée rend la page, qui suit celle qu'on garde.
  const opened = await http('GET', new URL(alice.path).pathname);
  assert.deepEqual([opened.status, /<script src="\/alerts\.js">/.test(opened.body)], [403, true], 'la page, et non un message technique');
  const { body: { relocated, tableClosed } } = await alice.read({ tokens });
  assert.deepEqual([relocated.map(({ name }) => name), tableClosed], [['Alice', 'Bob'], true]);
  // iPhone : Safari, à côté de l'icône, suit Alice de son côté ; l'icône, elle, ne l'a pas fait.
  assert.equal((await alice.follow({ alerts: '' })).status, 200);
  tell();
  assert.deepEqual(await arrived(), [['Alice', alice.path], ['Bob', alice.path]]);
  // Alice gardée, sa page pas encore ouverte : ses messages y mènent, ceux de Bob s'arrêtent là.
  const followed = await alice.follow();
  assert.equal(followed.status, 200, JSON.stringify(followed.body));
  tell();
  assert.deepEqual(await arrived(), [['Alice', SITE + followed.body.url]]);
  await staff('person/leave', { personId: alice.id });
  tell();
  assert.deepEqual(await arrived(), [], 'Alice partie, Bob reste refusé');
});

test('déjà un soliste sur ce téléphone : la personne qu’il ne peut pas suivre cesse de le faire sonner', async t => {
  const { f, staff, phone, wait } = harness(t);
  const alice = await phone('1', 'Alice'), bob = await phone('1', 'Bob'), carol = await phone('1', 'Carol'), dan = await phone('1', 'Dan');
  await alice.subscribe();
  await alice.poll({ tokens: [alice.token, bob.token, carol.token, dan.token] });
  await alice.minimize();
  await staff('people/move', { from: '1', to: 'Comptoir', personIds: [alice.id] });
  Object.assign(bob, { cookie: `${alice.cookie}; ${(await alice.follow()).cookie}`, alerts: alice.alerts });
  await staff('people/move', { from: '1', to: 'Comptoir', personIds: [bob.id, dan.id] });
  const arrived = async () => {
    for (const { id, name } of [alice, bob, carol, dan]) f.sched.notify(id, 'duoCancelled', { name: 'Zoé', title: name });
    return (await wait(12000)).map(({ body }) => /«\s(.+?)\s»/.exec(body)[1]).sort();
  };
  assert.deepEqual(await arrived(), ['Alice', 'Bob', 'Carol', 'Dan'], 'la page n’a pas encore demandé qui garder');
  // Bob choisi, donc Dan écarté par la page ; Bob refusé à son tour.
  assert.equal((await bob.follow()).body.code, 'SOLO_DEVICE_USED');
  assert.deepEqual(await arrived(), ['Alice', 'Carol']);
});

test('fin de soirée : tous les abonnements sont oubliés', async t => {
  const { f, phone, wait } = harness(t);
  const alice = await phone('1', 'Alice');
  await alice.subscribe();
  assert.equal(f.phoneAlerts.size, 1);
  f.clearEvening();
  assert.equal(f.phoneAlerts.size, 0);
  assert.deepEqual(await wait(8000), []);
});

// L'icône posée sur l'écran d'accueil de l'iPhone ouvre une page neuve : le
// témoin du téléphone y est copié (iOS 17.2 et suivants), pas sa mémoire.
test('page sans mémoire, même téléphone : ses personnes lui sont rendues ; jamais à un autre', async t => {
  const { f, http, staff, phone } = harness(t);
  const alice = await phone('1', 'Alice'), bob = await phone('1', 'Bob');
  const fresh = await alice.poll({ tokens: [] });
  assert.deepEqual([fresh.restored, fresh.managedIds], [[{ id: alice.id, token: alice.token }], [alice.id]]);
  assert.equal(fresh.tablePeople.find(person => person.id === alice.id).inbox.length, 0, 'sa fiche complète, comme avec son jeton');
  assert.equal('restored' in await alice.poll(), false, 'page qui a sa mémoire : rien de plus');
  assert.equal('restored' in await alice.poll({ tokens: [], cookie: '' }), false, 'autre téléphone : rien');
  assert.equal('restored' in await alice.poll({ tokens: ['perime'] }), false, 'une page qui a géré quelqu’un d’autre se débrouille comme avant');
  // Reprise par un autre téléphone, ou partie : plus à lui.
  const { code } = await f.handlers['POST /api/table/person/share']({}, {}, { table: '1', access: bob.access, personId: bob.id, token: bob.token });
  await http('POST', '/api/table/person/claim', { body: { table: '1', access: bob.access, personId: bob.id, code } });
  assert.equal('restored' in await bob.poll({ tokens: [] }), false);
  await staff('person/leave', { personId: alice.id });
  assert.equal('restored' in await alice.poll({ tokens: [] }), false);
});

// Sur iPhone, Brave ne pose pas l'icône : sa page continue dans Safari, qui
// gère à son tour la personne au lieu de l'inscrire une seconde fois.
test('même téléphone, autre navigateur : le lien y amène ses personnes, une fois, pendant une demi-heure ; chacun garde ses témoins', async t => {
  const { f, http, staff, phone, clock } = harness(t);
  const alice = await phone('1', 'Alice'), bob = await phone('1', 'Bob');
  const ask = (tokens = [alice.token], access = alice.access) => http('POST', '/api/table/phone/link', { headers: { cookie: alice.cookie }, body: { table: '1', access, tokens } });
  const link = async () => (await ask()).body.code;
  // Ce que reçoit un navigateur neuf, ou celui qui a déjà ces témoins ou ces jetons.
  const open = async (suite, { cookie = '', tokens = [] } = {}) => {
    const { status, body, cookie: given } = await http('GET', `/api/state?${new URLSearchParams({ table: '1', access: alice.access, suite })}`,
      { headers: { cookie, 'x-person-tokens': JSON.stringify(tokens) } });
    assert.equal(status, 200, JSON.stringify(body));
    return { link: body.phoneLink, given: body.restored?.map(({ id, token }) => [id, token]), managed: body.managedIds, cookie: given, place: body.place };
  };
  const hers = [[alice.id, alice.token]], dead = { link: { lost: true }, given: undefined, managed: [], cookie: '', place: undefined };

  const code = await link();
  assert.match(code, /^[A-Za-z0-9_-]{22}$/);
  const safari = await open(code);
  assert.deepEqual([safari.link, safari.given, safari.managed], [{ names: ['Alice'] }, hers, [alice.id]]);
  assert.match(safari.cookie, /^karaoke_device=[^;]{32}; karaoke_solo_device=[^;]{32}$/);
  assert.ok(alice.cookie.split('; ').every(one => !safari.cookie.includes(one)), 'des témoins à lui');
  const icon = () => alice.poll({ tokens: [], cookie: safari.cookie });
  assert.deepEqual((await icon()).managedIds, [alice.id], 'l’icône posée depuis Safari la retrouve');
  assert.deepEqual([(await alice.poll()).managedIds, (await ask()).status], [[alice.id], 200], 'le premier navigateur garde la main, et peut redonner un lien');

  // Réponse perdue en route : la page redemande. Une minute plus tard, plus rien.
  const again = await link();
  await open(again);
  clock.at += 59000;
  assert.deepEqual((await open(again)).given, hers);
  clock.at += 1000;
  assert.deepEqual(await open(again), dead);

  // Navigateur qui a déjà quelqu'un ce soir : il gère les deux, avec ses témoins.
  const both = await open(await link(), { cookie: bob.cookie, tokens: [bob.token] });
  assert.deepEqual([both.link, both.given.map(([id]) => id).sort(), [...both.managed].sort(), both.cookie],
    [{ names: ['Alice'] }, [alice.id, bob.id].sort(), [alice.id, bob.id].sort(), bob.cookie]);
  // « Un prénom par téléphone » : refusé, comme une reprise. Le lien attend.
  f.sched.people.get(alice.id).deviceHash = 'autre';
  await staff('settings', { onePersonPerPhone: true });
  const waiting = await link();
  const refused = await open(waiting, { cookie: bob.cookie, tokens: [bob.token] });
  assert.deepEqual([refused.link, refused.managed, refused.cookie], [{ kept: ['Bob'] }, [bob.id], '']);
  await staff('person/leave', { personId: bob.id });
  const { given, managed } = await open(waiting, { cookie: bob.cookie, tokens: [bob.token] });
  assert.deepEqual([given, [...managed].sort()], [hers, [alice.id, bob.id].sort()], 'Bob, parti, garde son jeton : le bar peut le réactiver');

  // Un seul lien par personne, une demi-heure au plus, à qui la gère vraiment.
  const [first, second] = [await link(), await link()];
  assert.deepEqual(await open(first), dead);
  clock.at += 30 * 60000;
  assert.deepEqual(await open(second), dead);
  for (const wrong of ['', 'x', 'x'.repeat(22)]) assert.deepEqual(await open(wrong), dead);
  for (const tokens of [null, [], ['faux', 7], [bob.token]]) {
    const { status, body } = await ask(tokens);
    assert.deepEqual([status, body.code], [400, 'NO_PERSON']);
  }
  assert.equal((await ask([alice.token], 'faux')).body.code, 'TABLE_ACCESS');

  // Déplacée par le bar entre-temps : la page neuve apprend où elle est.
  // Reprise par un autre téléphone : le lien ne l'y suit pas.
  const moving = await link();
  f.sched.table('2').headcount = 6;
  const there = `/t/2/${f.access.issue('2')}`;
  await staff('people/move', { from: '1', to: '2', personIds: [alice.id] });
  const moved = await open(moving);
  assert.deepEqual([moved.given, moved.place], [undefined, there]);
  await staff('people/move', { from: '2', to: '1', personIds: [alice.id] });
  const stolen = await link();
  const { code: share } = await f.handlers['POST /api/table/person/share']({}, {}, { table: '1', access: alice.access, personId: alice.id, token: alice.token });
  assert.equal((await http('POST', '/api/table/person/claim', { body: { table: '1', access: alice.access, personId: alice.id, code: share } })).status, 200);
  assert.deepEqual(await open(stolen), dead);
});

// Relecture du 25 décembre 2026 : avec les mêmes témoins des deux côtés, le
// lien liait les deux navigateurs pour trois mois, et l'icône d'un autre soir,
// qui garde les anciens, ne retrouvait plus rien.
test('lien vers un autre navigateur : l’icône d’un autre soir retrouve la place ; la soirée finie, les deux ne se connaissent plus', async t => {
  const { f, http, phone } = harness(t);
  const before = await phone('1', 'Alice'); // dans Safari, dont l'icône garde les témoins
  f.clearEvening();
  const place = async cookie => (await before.read({ tokens: [], cookie })).body.place;
  const alice = await phone('1', 'Alice'); // dans Brave
  assert.equal(await place(before.cookie), undefined);
  const follow = async () => {
    const { body: { code } } = await http('POST', '/api/table/phone/link', { headers: { cookie: alice.cookie }, body: { table: '1', access: alice.access, tokens: [alice.token] } });
    return `/api/state?${new URLSearchParams({ table: '1', access: alice.access, suite: code })}`;
  };
  const { cookie } = await http('GET', await follow(), { headers: { cookie: before.cookie } });
  assert.deepEqual([cookie, await place(before.cookie)], [before.cookie, `/t/1/${alice.access}`]);

  const late = await follow();
  f.clearEvening();
  const tonight = await phone('1', 'Alice', alice.cookie);
  assert.deepEqual([await place(alice.cookie), await place(before.cookie)], [`/t/1/${tonight.access}`, undefined]);
  const { body } = await http('GET', late.replace(alice.access, tonight.access), {});
  assert.deepEqual([body.phoneLink, body.managedIds], [{ lost: true }, []]);
});

// L'application garde l'adresse du premier soir, morte dès le lendemain : elle
// mène à la table où son téléphone s'est inscrit depuis.
test('application d’une autre soirée : son lien mort la mène à sa place de ce soir ; un autre téléphone n’apprend rien', async t => {
  const { f, staff, phone, clock } = harness(t);
  const first = await phone('1', 'Alice');
  const opened = async cookie => {
    const { status, body, cookie: renewed } = await first.read({ tokens: [], cookie });
    assert.deepEqual([status, body.code], [403, 'TABLE_ACCESS']);
    return [body.place, renewed];
  };
  f.clearEvening();
  assert.deepEqual(await opened(first.cookie), [undefined, ''], 'pas encore inscrite ce soir');

  const alice = await phone('2', 'Alice', first.cookie);
  assert.equal(alice.cookie, first.cookie, 'même témoin, reparti pour trois mois');
  assert.deepEqual(await opened(first.cookie), [`/t/2/${alice.access}`, first.cookie], 'l’application garde le sien aussi longtemps');
  for (const cookie of ['', `karaoke_device=${'x'.repeat(32)}`]) assert.deepEqual(await opened(cookie), [undefined, '']);

  // Deux personnes sur ce téléphone : la table vue en dernier.
  clock.at += 61000;
  const bob = await phone('3', 'Bob', first.cookie);
  await bob.poll();
  assert.equal((await opened(first.cookie))[0], `/t/3/${bob.access}`);
  await staff('person/leave', { personId: bob.id });
  assert.equal((await opened(first.cookie))[0], `/t/2/${alice.access}`);
  await staff('person/leave', { personId: alice.id });
  assert.deepEqual(await opened(first.cookie), [undefined, '']);
});

// L'icône ouvre toujours la table où elle a été posée, encore ouverte quand le
// bar en a fait partir la personne : elle n'y trouverait qu'un formulaire.
test('application posée ce soir, personne déplacée depuis : son ancienne table donne l’adresse de sa place, à son téléphone seulement', async t => {
  const { f, http, staff, phone } = harness(t);
  const alice = await phone('1', 'Alice'), bob = await phone('1', 'Bob');
  f.sched.table('2').headcount = 6;
  const there = `/t/2/${f.access.issue('2')}`;
  await staff('people/move', { from: '1', to: '2', personIds: [alice.id] });
  const place = async (who, options) => (await who.poll({ tokens: [], ...options })).place;
  assert.equal(await place(alice), there);
  assert.equal(await place(alice, { cookie: '' }), undefined, 'un autre téléphone');
  assert.equal(await place(alice, { tokens: [alice.token] }), undefined, 'avec son jeton, la page l’y suit');
  assert.equal(await place(bob), undefined, 'Bob est resté');
  const scanned = await http('GET', `/api/state?${new URLSearchParams({ table: '1', access: alice.access, reprise: 'x' })}`, { headers: { cookie: alice.cookie } });
  assert.deepEqual([scanned.status, scanned.body.place], [200, undefined], 'un QR de reprise suit son chemin');
});
