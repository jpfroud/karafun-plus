'use strict';
// Les droits d'administrateur KaraFun sont donnés à un participant nommé.
// Une reconnexion ne doit donc pas changer le nom « FileKaraoke-XXXX ».
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { test, mock, after } = require('node:test');

const transports = [];
class FakeTransport extends EventEmitter {
  constructor(url) { super(); this.url = url; this.sent = []; transports.push(this); }
  send(type, payload) { this.sent.push({ type, payload }); }
  close() { this.closed = true; }
  settle() { return false; }
}
require('../kcs-transport').KcsTransport = FakeTransport;
delete require.cache[require.resolve('../karafun')];
const { KaraFunBridge } = require('../karafun');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'karafun-identite-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
const file = path.join(tmp, 'karafun-login.json');

test('le nom de la file reste le même après reconnexion et redémarrage', () => {
  const bridge = new KaraFunBridge({ identityFile: file });
  const name = bridge.username;
  assert.match(name, /^FileKaraoke-\d{4}$/);
  bridge.code = '123456';
  bridge._openKcs('wss://exemple.invalid/kcs', () => true);
  bridge._openKcs('wss://exemple.invalid/kcs', () => true);
  assert.equal(bridge.username, name, 'deux connexions, un seul nom');
  const restarted = new KaraFunBridge({ identityFile: file });
  assert.equal(restarted.username, name, 'nom conservé après redémarrage de l’application');
});

test('nom encore occupé par l’ancienne connexion : on redemande le même nom, puis on prévient le bar', () => {
  // Le délai de deux minutes se mesure à l'horloge, plus au nombre de refus.
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const bridge = new KaraFunBridge({ identityFile: file });
    const name = bridge.username;
    bridge.code = '123456';
    transports.length = 0;
    bridge._openKcs('wss://exemple.invalid/kcs', () => true);
    const socket = transports[0];
    socket.emit('message', { type: 'core.AuthenticatedEvent', payload: {} });
    assert.equal(socket.sent.at(-1).payload.username, name);
    // Environ deux minutes d'essais : un redémarrage rapide ne change pas le nom.
    for (let attempt = 1; attempt <= 30; attempt++) {
      socket.emit('message', { type: 'Error', payload: { type: 4, message: 'Username is already used' } });
      assert.match(bridge.lastError, /ancienne connexion/);
      mock.timers.tick(4000);
      assert.equal(socket.sent.at(-1).payload.username, name, `essai ${attempt} avec le même nom`);
    }
    assert.equal(bridge.identityNotice, null);
    socket.emit('message', { type: 'Error', payload: { type: 4, message: 'Username is already used' } });
    mock.timers.tick(0);
    assert.notEqual(bridge.username, name, 'dernier recours : autre nom');
    assert.match(bridge.identityNotice, /redonne-lui les droits d’administrateur/);
    assert.equal(new KaraFunBridge({ identityFile: file }).username, bridge.username,
      'le nouveau nom devient le nom stable');
    bridge.dismissIdentityNotice();
    assert.equal(bridge.snapshot().identityNotice, null, 'le bar peut fermer l’avis');
  } finally { mock.timers.reset(); }
});

// Nom tenu par une autre connexion, qui ne le rendra pas de sitôt.
function conflict(rights) {
  const bridge = new KaraFunBridge({});
  bridge.code = '123456';
  transports.length = 0;
  bridge._openKcs('wss://exemple.invalid/kcs', () => true);
  const [socket] = transports, says = (type, payload = {}) => socket.emit('message', { type, payload });
  const refuse = () => says('Error', { type: 4, message: 'Username is already used' });
  says('core.AuthenticatedEvent');
  if (rights) says('remote.PermissionsUpdateEvent', { permissions: rights });
  return { bridge, socket, says, refuse, name: bridge.username, asked: () => socket.sent.at(-1).payload.username };
}
const ALL = { viewQueue: true, addToQueue: true, manageQueue: true, managePlayback: true, manageVolumes: true };

test('nom tenu, mais tout le monde a déjà ces droits : autre nom tout de suite, sans alerte', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const first = conflict(ALL);
    first.refuse();
    mock.timers.tick(0);
    assert.notEqual(first.asked(), first.name);
    first.says('remote.UsernameUpdateEvent', { username: first.asked() });
    assert.deepEqual([first.bridge.awaitingName, first.bridge.identityNotice], [false, null]);
    // Droits arrivés juste après le refus : même chose.
    const late = conflict();
    late.refuse();
    mock.timers.tick(4000);
    assert.equal(late.asked(), late.name);
    late.says('remote.PermissionsUpdateEvent', { permissions: ALL });
    mock.timers.tick(0);
    assert.notEqual(late.asked(), late.name);
    // Tous les noms refusés : une seule fois, jamais en boucle.
    const next = late.asked(), sent = late.socket.sent.length;
    late.refuse();
    mock.timers.tick(0);
    assert.deepEqual([late.asked(), late.socket.sent.length], [next, sent]);
  } finally { mock.timers.reset(); }
});

test('nom tenu, et les droits en dépendent : une ligne, un compte à rebours, et plus rien dès que les commandes repassent', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { bridge, says, refuse, name, asked } = conflict({ ...ALL, addToQueue: false, manageQueue: false, managePlayback: false, manageVolumes: false });
    refuse();
    mock.timers.tick(12000);
    assert.equal(asked(), name);
    assert.equal(bridge.connectionState().alert, 'KaraFun garde encore l’ancien nom de la file. Elle reprend seule dans 1 min 48 au plus tard.');
    assert.doesNotMatch(bridge.connectionState().label, /\d min/, 'un seul compte à rebours');
    mock.timers.tick(108000);
    refuse();
    mock.timers.tick(0);
    assert.match(bridge.identityNotice, /redonne-lui les droits/);
    says('remote.UsernameUpdateEvent', { username: asked() });
    mock.timers.tick(5000);
    assert.match(bridge.identityNotice, /redonne-lui les droits/, 'commandes encore refusées');
    says('remote.PermissionsUpdateEvent', { permissions: ALL });
    assert.equal(bridge.identityNotice, null);
  } finally { mock.timers.reset(); }
});

// Relevé sur le vrai KaraFun, le 27 décembre 2026 : après « Passer », le titre
// suivant est annoncé en lecture (état 4) un instant, puis se charge (2) et attend (3).
test('titre annoncé en lecture sans avoir été chargé : sur scène seulement s’il y reste', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { bridge, says, name } = conflict(ALL), item = id => ({ id, song: { id: { id: Number(id), type: 1 }, title: `T${id}`, artist: 'A', options: { singer: 'x' }, songTracks: [] } });
    const status = (state, id) => { says('remote.StatusEvent', { status: { state, current: item(id), tracks: [] } }); return [bridge.status.state, bridge.status.current.queueId]; };
    says('remote.UsernameUpdateEvent', { username: name });
    says('remote.QueueEvent', { queue: { items: [item('1'), item('2'), item('3')] } });
    assert.equal(status(4, '1')[0], 'playing', 'application relancée en pleine chanson : tout de suite');
    // « Passer ».
    assert.equal(status(4, '2')[0], 'loading');
    mock.timers.tick(200);
    assert.deepEqual([status(2, '2')[0], status(3, '2')[0]], ['loading', 'idle']);
    mock.timers.tick(10000);
    assert.equal(bridge.status.state, 'idle', 'l’annonce est oubliée');
    assert.equal(status(4, '2')[0], 'playing', 'chargé puis lancé : tout de suite, même pour une chanson courte');
    assert.equal(status(5, '2')[0], 'paused');
    assert.equal(status(4, '2')[0], 'playing');
    // Enchaîné sans être vu se charger : il compte quand il y reste.
    let changes = 0;
    bridge.on('change', () => changes++);
    assert.equal(status(4, '3')[0], 'loading');
    mock.timers.tick(1000);
    assert.equal(status(4, '3')[0], 'loading', 'un réglage entre-temps ne prolonge pas l’attente');
    const before = changes;
    mock.timers.tick(2000);
    assert.deepEqual([bridge.status.state, bridge.status.kcsState, changes > before], ['playing', 4, true]);
    assert.equal(status(4, '3')[0], 'playing');
    // Titre fini tout seul : états 1 et 4 ensemble, dans les deux ordres, puis 3.
    for (const [id, announced] of [['4', [1, 4]], ['5', [4, 1]]]) {
      const read = announced.map(state => status(state, id)[0]);
      assert.ok(!read.includes('playing'), `${announced} : ${read}`);
      mock.timers.tick(1000);
      assert.equal(status(3, id)[0], 'idle');
      mock.timers.tick(10000);
      assert.equal(bridge.status.state, 'idle', `${announced} : rien n’est parti`);
      assert.equal(status(4, id)[0], 'playing', 'son vrai départ : tout de suite');
    }
    // Connexion coupée pendant l'attente : rien d'ancien ne revient.
    assert.equal(status(4, '1')[0], 'loading');
    bridge.disconnect();
    mock.timers.tick(5000);
    assert.notEqual(bridge.status?.state, 'playing');
  } finally { mock.timers.reset(); }
});

test('perte des droits après une reconnexion : alerte explicite au bar', () => {
  const bridge = new KaraFunBridge({});
  bridge._accept('permissions', { addToQueue: true, managePlayback: true, shownTypes: { battle: true } });
  assert.equal(bridge.permissionWarning, null);
  bridge._accept('permissions', { addToQueue: false, managePlayback: false, shownTypes: { battle: false } });
  assert.match(bridge.permissionWarning, /ajout de titres, mode Battle, lecture/);
  assert.match(bridge.snapshot().permissionWarning, /droits d’administrateur/);
  bridge._accept('permissions', { addToQueue: true, managePlayback: true, shownTypes: { battle: true } });
  assert.equal(bridge.permissionWarning, null, 'alerte levée quand les droits reviennent');
});
