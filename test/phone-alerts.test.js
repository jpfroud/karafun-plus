'use strict';
// Notifications des téléphones, le module seul (demande du gérant du
// 25 décembre 2026) : ce qui part, une fois et une seule, quand la page ne
// tourne plus. Horloge, envois et vues sont donnés par l'essai ; aucun service
// de notifications n'est joint. Serveur entier : phone-alerts-server.test.js.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { createPhoneAlerts, readHeader, digest } = require('../lib/phone-alerts');

const MINUTE = 60000;
const START = Date.UTC(2026, 11, 25, 21);
const FILE = 'data/phone-alerts.json';
const ecdh = crypto.createECDH('prime256v1');
ecdh.generateKeys();
const subscription = name => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
  keys: { p256dh: ecdh.getPublicKey('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') } });

// Disque en mémoire : ce que lib/durable-write.js écrit, et rien d'autre.
function memoryDisk() {
  const files = new Map();
  return { files, mkdirSync() {}, writeFileSync(file, text) { files.set(file, text); },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
    existsSync: file => files.has(file), readFileSync: file => files.get(file) };
}

// Une soirée réduite à ce que le module lit de l'état d'une page, pour Alice.
// `answers` : réponses du service de notifications, 201 ensuite ; `rows` : tout
// ce qui est parti.
function evening({ disk = memoryDisk(), clock = { at: START }, ...options } = {}) {
  const rows = [], logs = [], answers = [];
  const alice = { id: 'a', name: 'Alice', active: true, invites: [], joinRequests: [], inbox: [], songs: [] };
  const state = { managedIds: ['a'], tablePeople: [alice], openDuets: [], battle: {}, queue: [], stage: null, next: null, karafun: { ready: true } };
  const alerts = createPhoneAlerts({ file: FILE, disk, log: text => logs.push(text), site: () => 'https://chant.exemple.fr', now: () => clock.at,
    views: page => page.people.a ? [{ state, path: `/t/${page.table}/${page.access}` }] : [],
    send: async (phone, message, { ttl }) => {
      const { title, body, tag, navigate } = message.notification;
      rows.push({ at: clock.at, ttl, title: title.replace(/\u00a0/g, ' '), body, tag, navigate });
      return answers.length ? answers.shift() : 201;
    }, ...options });
  alerts.start();
  const subscribe = (name = 'tel', person = 'a') => {
    alerts.key();
    return alerts.add({ subscription: subscription(name), lang: 'fr', person });
  };
  // Une page : chaque relevé dit l'heure de la dernière vue affichée.
  function open(id, { table = '1', access = 'lien', people = { a: 'jeton' } } = {}) {
    const page = { got: 0, later: {} };
    page.poll = (visible = true) => {
      const answer = alerts.poll({ id, lang: 'fr', got: page.got, later: page.later }, { table, access, visible, people, state: { ...state, now: clock.at } });
      if (visible) page.got = clock.at;
      return answer;
    };
    // Réduite : la dernière vue affichée est confirmée, puis plus rien.
    page.minimize = () => { page.poll(); clock.at += 1000; page.poll(false); };
    return page;
  }
  // Le temps passe, une seconde à la fois ; rend les titres partis.
  async function wait(ms) {
    const before = rows.length;
    for (let left = ms; left > 0; left -= 1000) { clock.at += Math.min(left, 1000); await alerts.tick(); }
    return rows.slice(before).map(({ title }) => title);
  }
  const invite = (entryId = 1) => { alice.invites = [{ entryId, fromId: 'z', fromName: 'Zoé', song: { title: 'Shallow' } }]; };
  const call = (entryId, volunteerIds = ['a']) => {
    state.openDuets = [{ entryId, openedAt: clock.at, ownerId: 'z', ownerName: 'Zoé', song: { title: 'Shallow' }, volunteerIds }];
  };
  return { alerts, state, alice, clock, disk, rows, logs, answers, subscribe, open, wait, invite, call };
}
test('icône : celle du logo du bar, à son adresse entière ; sans logo, le message n’en porte pas', async () => {
  const sent = [];
  let icon = null;
  const { alerts, subscribe } = evening({ icon: () => icon, send: async (phone, message) => { sent.push(message.notification.icon); return 201; } });
  const id = subscribe();
  await alerts.hello(id, { table: '1', path: '/t/1/lien' });
  icon = '/bar-icon/0123456789abcdef-192.png';
  await alerts.hello(id, { table: '1', path: '/t/1/lien' });
  assert.deepEqual(sent, [undefined, `https://chant.exemple.fr${icon}`]);
});

const DUO = 'Zoé propose un duo à Alice', CALL = 'Karaoké : duo ouvert';

test('demande vue puis page refermée sans réponse : un rappel après une minute, un seul ; disparue puis revenue, elle sonne', async () => {
  const { alice, open, subscribe, wait, invite } = evening();
  const page = open(subscribe());
  page.poll();
  invite();
  page.poll();
  page.minimize();
  assert.deepEqual(await wait(55000), [], 'elle vient de la voir');
  assert.deepEqual(await wait(10000), [DUO]);
  assert.deepEqual(await wait(20 * MINUTE), []);
  alice.invites = [];
  assert.deepEqual(await wait(10000), []);
  invite();
  assert.deepEqual(await wait(10000), [DUO]);
});

test('vue partie juste avant la mise en veille, jamais affichée : la demande sonne sans attendre', async () => {
  const { open, subscribe, wait, invite } = evening();
  const page = open(subscribe());
  page.poll();
  invite();
  page.poll();
  assert.deepEqual(await wait(12000), [DUO]);
});

test('« Plus tard » de la page : respecté, puis la demande sonne à son terme', async () => {
  const { clock, open, subscribe, wait, invite } = evening();
  const page = open(subscribe());
  invite();
  page.poll();
  page.later = { 'invite:a:1': clock.at + 5 * MINUTE };
  page.minimize();
  assert.deepEqual(await wait(4 * MINUTE), []);
  assert.deepEqual(await wait(2 * MINUTE), [DUO]);
});

test('page cachée qui tourne encore : relais au bout de cinq secondes ; un autre onglet à l’écran l’en dispense', async () => {
  const { alerts, alice, clock, open, subscribe, wait, invite } = evening();
  const page = open(subscribe());
  page.poll();
  clock.at += 1000;
  assert.equal(page.poll(false), true, 'elle se tait, le serveur notifie');
  invite();
  assert.deepEqual(await wait(4000), []);
  assert.deepEqual(await wait(2000), [DUO]);
  alice.invites = [];
  await wait(5000);
  // Deux onglets de la même page, relevés en alternance.
  page.poll();
  invite(2);
  for (let turn = 0; turn < 20; turn++) {
    page.poll(turn % 2 === 1);
    assert.deepEqual(await wait(2000), []);
  }
  assert.equal(alerts.size, 1);
});

test('« Je suis là » : chaque demande sonne, sous la même étiquette ; « Prépare-toi » une seule fois, jamais en même temps', async () => {
  const { state, alice, rows, open, subscribe, wait } = evening();
  const TURN = 'C’est bientôt au tour d’Alice !';
  open(subscribe()).minimize();
  const next = { ours: true, ids: ['a'], song: { entryId: 7 } };
  state.next = next;
  Object.assign(alice, { needConfirm: true, presenceAsk: '7:0' });
  assert.deepEqual(await wait(10000), [TURN]);
  alice.presenceAsk = '7:1';
  assert.deepEqual(await wait(5000), [TURN]);
  assert.deepEqual(rows.map(({ tag, ttl, navigate }) => [tag, ttl, navigate]),
    Array(2).fill(['presence:a-1', 300, 'https://chant.exemple.fr/t/1/lien']));
  alice.needConfirm = false;
  assert.deepEqual(await wait(5000), ['Prépare-toi, Alice !']);
  state.next = null;
  await wait(5000);
  state.next = next;
  assert.deepEqual(await wait(MINUTE), [], 'son passage recule puis revient : elle le sait déjà');
});

test('appels à toute la salle : une fois en cinq minutes par auteur, et plus rien après une heure sans rouvrir la page', async () => {
  const { state, open, subscribe, wait, invite, call } = evening();
  open(subscribe()).minimize();
  call(1);
  assert.deepEqual(await wait(10000), [CALL]);
  call(2);
  assert.deepEqual(await wait(10000), [], 'reproposé aussitôt');
  call(3, []);
  assert.deepEqual(await wait(5 * MINUTE), [], 'elle ne peut pas y répondre');
  call(4);
  assert.deepEqual(await wait(10000), [CALL]);
  await wait(60 * MINUTE);
  call(5);
  state.battle = { id: 9, phase: 'voting', eligiblePersonIds: ['a'], votedPersonIds: [], mode: 'songs' };
  invite();
  assert.deepEqual(await wait(10000), [DUO], 'sans doute rentrée : seulement ce qui s’adresse à elle');
});

test('Battle : le vote, le départ puis la fin ; pas de fin pour une Battle qui n’a pas atteint la scène', async () => {
  const { state, open, subscribe, wait } = evening();
  const joinUrl = 'https://www.karafun.fr/rejoindre';
  open(subscribe()).minimize();
  state.battle = { id: 9, phase: 'voting', eligiblePersonIds: ['a'], votedPersonIds: [], mode: 'songs' };
  assert.deepEqual(await wait(10000), ['Vote Battle : toute la salle chante !']);
  state.battle = { id: 9, joinUrl };
  assert.deepEqual(await wait(10000), ['Karaoké : la Battle commence']);
  state.stage = { kind: 'battle' };
  await wait(5000);
  Object.assign(state, { battle: {}, stage: null, karafun: { ready: false } });
  assert.deepEqual(await wait(10000), [], 'KaraFun coupé : rien à conclure');
  state.karafun.ready = true;
  assert.deepEqual(await wait(10000), ['Battle terminée']);
  assert.deepEqual(await wait(MINUTE), []);
  state.battle = { id: 10, joinUrl };
  assert.deepEqual(await wait(10000), ['Karaoké : la Battle commence']);
  state.battle = {};
  assert.deepEqual(await wait(MINUTE), []);
});

test('service en panne : la page reprend la main, l’envoi repart après 15 s, 1 min puis 5 min, une ligne de journal par minute', async () => {
  const { alice, rows, logs, answers, open, subscribe, wait, invite } = evening();
  const page = open(subscribe());
  page.minimize();
  invite();
  alice.inbox = [{ id: 1, kind: 'duoCancelled', at: START + 1000, params: { name: 'Zoé', title: 'Shallow' } }];
  answers.push(500, 0, 503, 429, 500, 500); // deux messages, trois essais manqués
  await wait(8000);
  assert.equal(page.poll(false), false, 'elle notifie elle-même tant qu’elle tourne');
  await wait(10 * MINUTE);
  const times = [...new Set(rows.map(({ at }) => at))];
  assert.deepEqual([rows.length, times.slice(1).map((at, index) => (at - times[index]) / 1000)], [8, [15, 60, 300]]);
  assert.deepEqual(logs, Array(2).fill('Notifications : fcm.googleapis.com refuse (code 500), nouvel essai plus tard.'));
  assert.equal(page.poll(false), true, 'le service répond de nouveau');
});

test('envoi impossible ou page illisible : noté, et les autres téléphones reçoivent la leur', async () => {
  const views = page => { if (page.table === 'cassée') throw new Error('table perdue'); return [{ state, path: '/t/1/lien' }]; };
  const { state, rows, logs, open, subscribe, wait, invite } = evening({ views });
  open(subscribe('un'), { table: 'cassée' }).minimize();
  open(subscribe('deux')).minimize();
  invite();
  assert.deepEqual(await wait(10000), [DUO]);
  assert.deepEqual([rows.length, logs], [1, ['Notifications : page non regardée (table perdue).']]);

  const broken = evening({ send: async () => { throw new Error('Notification trop longue.'); } });
  broken.open(broken.subscribe()).minimize();
  broken.invite();
  await broken.wait(10000);
  assert.deepEqual(broken.logs, ['Notifications : envoi impossible (Notification trop longue.).']);
});

test('téléphone qui n’en veut plus (404, 410) : oublié ; sa page l’apprend', async () => {
  for (const status of [404, 410]) {
    const { alerts, answers, open, subscribe, wait, invite } = evening();
    const page = open(subscribe());
    page.minimize();
    invite();
    answers.push(status);
    assert.deepEqual(await wait(10000), [DUO]);
    assert.deepEqual([alerts.size, page.poll(false), await wait(MINUTE)], [0, null, []]);
  }
});

test('redémarrage : clés et abonnements gardés, jamais un jeton en clair ; un message d’avant ne repart pas', async () => {
  const first = evening();
  first.open(first.subscribe(), { people: { a: digest('secret-de-la-personne') } }).minimize();
  assert.doesNotMatch(first.disk.files.get(FILE), /secret-de-la-personne/);
  const second = evening({ disk: first.disk, clock: { at: START + 10 * MINUTE } });
  assert.deepEqual([second.alerts.size, second.alerts.key()], [1, first.alerts.key()]);
  second.alice.inbox = [{ id: 1, kind: 'duoCancelled', at: START, params: { name: 'Zoé', title: 'Shallow' } }];
  second.invite();
  assert.deepEqual(await second.wait(15000), [DUO], 'la demande qui attend encore, elle, sonne');
  second.alerts.clear();
  assert.equal(evening({ disk: first.disk }).alerts.size, 0, 'soirée finie : aucun abonnement ne la suit');
});

test('fichier abîmé, disque plein ou démo : les notifications continuent', async () => {
  const disk = memoryDisk();
  disk.files.set(FILE, '{ coupé');
  const broken = evening({ disk });
  assert.match(broken.logs[0], /^Notifications : data\/phone-alerts\.json illisible, refait/);
  assert.equal(Buffer.from(broken.alerts.key(), 'base64url').length, 65, 'de nouvelles clés, et chaque page se réabonne');

  const full = evening({ disk: { ...memoryDisk(), writeFileSync() { throw Object.assign(new Error('plein'), { code: 'ENOSPC' }); } } });
  full.open(full.subscribe()).minimize();
  full.invite();
  assert.deepEqual(await full.wait(10000), [DUO]);
  assert.deepEqual(full.logs, ['Notifications : data/phone-alerts.json non écrit (ENOSPC).']);

  const demo = evening({ persistent: false, disk: null });
  assert.equal(demo.subscribe(), digest(subscription('tel').endpoint));
});

test('un téléphone, deux pages : chaque personne n’est suivie que par la dernière qui la gère', async () => {
  const { rows, open, subscribe, wait, invite } = evening();
  const id = subscribe();
  open(id).minimize();
  open(id, { table: '2', access: 'autre' }).minimize();
  invite();
  assert.deepEqual(await wait(10000), [DUO]);
  assert.deepEqual(rows.map(({ tag, navigate }) => [tag, navigate]), [['invite:a:1-2', 'https://chant.exemple.fr/t/2/autre']]);
});

// Deux personnes sur un téléphone, le bar en déplace une : l'ancienne page reste
// à l'écran pour l'autre, et ne montrera plus rien de la première.
test('personne suivie à sa nouvelle table : la page de celle-ci sonne pour elle, même jamais ouverte ; rappel et « Plus tard » la suivent', async () => {
  const { alerts, clock, disk, rows, open, subscribe, wait, invite } = evening();
  const id = subscribe(), both = open(id, { people: { a: 'jeton', b: 'autre' } }), other = open(id, { people: { b: 'autre' } });
  const stay = async ms => { const titles = []; for (let left = ms; left > 0; left -= 4000) { other.poll(); titles.push(...await wait(4000)); } return titles; };
  const move = { table: '2', access: 'neuf' };
  invite();
  both.poll();
  both.later = { 'invite:a:1': clock.at + 2 * MINUTE };
  both.poll();
  alerts.follow('inconnu', 'a', move);
  alerts.follow(id, 'inconnue', move);
  assert.deepEqual(JSON.parse(disk.files.get(FILE)).phones[0].pages, [{ table: '1', access: 'lien', people: { a: 'jeton', b: 'autre' } }]);
  alerts.follow(id, 'a', move);
  assert.deepEqual(await stay(MINUTE), [], '« Plus tard » tient');
  assert.deepEqual(await stay(80000), [DUO]);
  invite(2);
  other.poll();
  assert.deepEqual(await stay(20000), [DUO], 'nouvelle demande : aucune page ne la montre');
  assert.deepEqual(rows.map(({ navigate }) => navigate), Array(2).fill('https://chant.exemple.fr/t/2/neuf'));
  // Un seul soliste par téléphone : celle qu'il ne garde pas ne sonne plus.
  alerts.forget(id, person => person === 'a');
  invite(3);
  assert.deepEqual(await stay(20000), []);
  assert.deepEqual(JSON.parse(disk.files.get(FILE)).phones[0].pages, [{ table: '1', access: 'lien', people: { b: 'autre' } }, { ...move, people: {} }]);
  // Téléphone sans notifications, le cas ordinaire : rien à écrire, pas même un fichier sans clés.
  const none = evening();
  none.alerts.follow(undefined, 'a', move);
  none.alerts.forget(undefined, () => true);
  assert.equal(none.disk.files.size, 0);
});

test('bornes : téléphones par personne, confirmations par minute ; en-tête de page mal formé ignoré', async () => {
  const { alerts, clock, subscribe } = evening();
  for (let n = 0; n < 8; n++) subscribe(`tel-${n}`);
  assert.equal(alerts.size, 5, 'les cinq derniers');
  const id = subscribe('tel-7'), page = { table: '1', path: '/t/1/lien' };
  let taken = 0;
  for (let n = 0; n < 70; n++) taken += await alerts.hello(id, page);
  assert.equal(taken, 60);
  clock.at += MINUTE;
  assert.deepEqual([await alerts.hello(id, page), await alerts.hello('inconnu', page)], [true, false]);
  for (const text of [undefined, '', 'pas du JSON', '7', 'null', '[]', '{}', '{"id":7}']) assert.equal(readHeader(text), null, String(text));
  assert.deepEqual(readHeader('{"id":"x","lang":"de","got":"hier","later":{"a":5,"b":"demain"}}'), { id: 'x', lang: 'fr', got: 0, later: { a: 5 } });
});
