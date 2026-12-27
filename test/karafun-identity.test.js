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
