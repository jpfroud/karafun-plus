'use strict';
// Service worker de la page des chanteurs (plan du 8 novembre, B3 et B4) :
// public/sw.js en bac à sable `vm`, sous le nom `sw.js` (test/coverage.js le
// ramène à public/sw.js). Il affiche les notifications envoyées par le serveur
// (`push`, 25 décembre 2026) ; touchée, il la ferme, puis rend l'onglet de la
// même page ou ouvre data.url, et rien pour une adresse d'une autre origine ou
// hors de /t/. Il n'écoute rien d'autre.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://chant.example.test';

// `renotify` : faux pour un navigateur qui ignore cette option (Firefox, Safari).
function worker({ windows = [], renotify = true } = {}) {
  const listeners = new Map();
  const calls = { matchAll: [], openWindow: [], focus: [], shown: [], closed: [], skipWaiting: 0 };
  const clients = {
    async matchAll(options) { calls.matchAll.push(options); return windows.map(url => ({ url, focus: async () => { calls.focus.push(url); return { url }; } })); },
    async openWindow(url) { calls.openWindow.push(url); return { url }; },
  };
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    clients,
    skipWaiting: async () => { calls.skipWaiting++; },
    registration: { async showNotification(title, options) { calls.shown.push({ title, ...options }); },
      async getNotifications({ tag }) { return [{ close() { calls.closed.push(tag); } }]; } },
    addEventListener(type, handler) { listeners.set(type, [...(listeners.get(type) || []), handler]); },
  };
  const touched = [];
  const Notification = class { };
  if (renotify) Notification.prototype.renotify = false;
  const context = vm.createContext({ self, URL, Promise, console, Notification,
    get caches() { touched.push('caches'); return undefined; },
    importScripts() { touched.push('importScripts'); } });
  vm.runInContext(source, context, { filename: 'sw.js' });
  async function click(data) {
    let closed = false;
    let waited = null;
    const event = { notification: { data, close() { closed = true; } }, waitUntil(promise) { waited = promise; } };
    for (const handler of listeners.get('notificationclick') || []) handler(event);
    await waited;
    return { closed, waited: !!waited };
  }
  // Message du serveur, tel que le navigateur le remet ; rend la notification affichée.
  async function push(data) {
    let waited = null;
    for (const handler of listeners.get('push') || []) handler({ data, waitUntil(promise) { waited = promise; } });
    await waited;
    return JSON.parse(JSON.stringify(calls.shown.splice(0)));
  }
  return { listeners, calls, click, push, touched };
}

test('B4 : seulement install, push et notificationclick, sans fetch, message, caches ni importScripts (code et exécution)', () => {
  const { listeners, calls, touched } = worker();
  assert.deepEqual([...listeners.keys()].sort(), ['install', 'notificationclick', 'push']);
  assert.deepEqual(touched, []);
  // Sans attendre la fermeture des pages ouvertes : la version d'avant ne sait pas afficher un message.
  listeners.get('install')[0]();
  assert.equal(calls.skipWaiting, 1);
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const word of ['fetch', 'caches', 'importScripts', "'message'", 'clients.claim']) {
    assert.ok(!code.includes(word), `${word} absent du code`);
  }
});

test('message du serveur : affiché tel quel, avec l’icône ; touché, il ouvre sa page sur cette origine', async () => {
  const sw = worker();
  const [shown] = await sw.push({ json: () => ({ web_push: 8030, notification: { title: 'Zoé propose un duo à Alice', body: 'Sur « Shallow ».',
    lang: 'fr', tag: 'invite:a:1-1', navigate: 'https://autre.test/t/1/AbCdEfGhIjKlMnOpQrStUv' } }) });
  assert.deepEqual(shown, { title: 'Zoé propose un duo à Alice', body: 'Sur « Shallow ».', lang: 'fr', tag: 'invite:a:1-1', renotify: true,
    icon: '/icon-192.png', badge: '/badge.png', data: { url: '/t/1/AbCdEfGhIjKlMnOpQrStUv' } });
  await sw.click(shown.data);
  assert.deepEqual(sw.calls.openWindow, [`${ORIGIN}/t/1/AbCdEfGhIjKlMnOpQrStUv`]);
  for (const icon of [shown.icon, shown.badge]) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', icon)), icon);
});

test('icône : le logo du bar, de ce serveur seulement ; sinon le micro', async () => {
  const own = `/bar-icon/${'ab12'.repeat(4)}-192.png`;
  for (const [icon, shown] of [[`https://autre.test${own}`, own], ['https://autre.test/x.png', '/icon-192.png'], ['data:image/png,x', '/icon-192.png'], [7, '/icon-192.png']]) {
    const [notice] = await worker().push({ json: () => ({ notification: { title: 'A', body: 'B', icon } }) });
    assert.equal(notice.icon, shown, String(icon));
  }
});

test('même étiquette : la nouvelle remplace l’ancienne en sonnant, aussi là où `renotify` est ignoré', async () => {
  for (const [renotify, closed] of [[true, []], [false, ['pick:alice:e1-1']]]) {
    const sw = worker({ renotify });
    await sw.push({ json: () => ({ notification: { title: 'Choisis', tag: 'pick:alice:e1-1' } }) });
    assert.deepEqual(sw.calls.closed, closed, String(renotify));
  }
});

test('message vide ou illisible : une notification quand même, sinon le téléphone retire l’autorisation', async () => {
  for (const data of [null, { json() { throw new SyntaxError('illisible'); } }, { json: () => null }, { json: () => ({}) }]) {
    const [shown, ...others] = await worker().push(data);
    assert.deepEqual([shown.title, shown.body, shown.data.url, others.length], ['Karaoké', 'Du nouveau sur ta page karaoké.', null, 0]);
  }
});

test('B4 : ferme la notification, rend l’onglet du même chemin (paramètres ignorés) sans second onglet', async () => {
  const sw = worker({ windows: [`${ORIGIN}/staff?key=x`, `${ORIGIN}/t/1/AbCdEfGhIjKlMnOpQrStUv?invitation=secret`] });
  const result = await sw.click({ url: '/t/1/AbCdEfGhIjKlMnOpQrStUv' });
  assert.deepEqual(result, { closed: true, waited: true });
  // Objet venu du bac à sable (autre royaume) : comparé par sa copie JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(sw.calls.matchAll)), [{ type: 'window', includeUncontrolled: true }]);
  assert.deepEqual(sw.calls.focus, [`${ORIGIN}/t/1/AbCdEfGhIjKlMnOpQrStUv?invitation=secret`]);
  assert.deepEqual(sw.calls.openWindow, []);
});

test('B4 : sans onglet de cette page, ouvre data.url de la même origine', async () => {
  const sw = worker({ windows: [`${ORIGIN}/t/2/ZZZZZZZZZZZZZZZZZZZZZZ`] });
  await sw.click({ url: '/t/1/AbCdEfGhIjKlMnOpQrStUv' });
  assert.deepEqual(sw.calls.openWindow, [`${ORIGIN}/t/1/AbCdEfGhIjKlMnOpQrStUv`]);
  assert.deepEqual(sw.calls.focus, []);
});

test('B4 : adresse d’une autre origine, hors de /t/ ou absente : rien n’est ouvert ni rendu, la notification se ferme', async () => {
  for (const url of ['//autre.test/t/1/x', 'https://autre.test/t/1/x', '/t/../staff', '/T/1/x', 'javascript:alert(1)',
    '/staff', 'http://chant.example.test/t/1/x', '', null, 42, { href: '/t/1/x' }]) {
    const sw = worker({ windows: [`${ORIGIN}/t/1/x`, `${ORIGIN}/staff`] });
    const result = await sw.click(url === undefined ? undefined : { url });
    assert.equal(result.closed, true, String(url));
    assert.deepEqual([sw.calls.openWindow, sw.calls.focus], [[], []], `${JSON.stringify(url)} : rien`);
  }
  const sw = worker();
  assert.equal((await sw.click(undefined)).closed, true, 'sans data');
  assert.deepEqual(sw.calls.openWindow, []);
});
