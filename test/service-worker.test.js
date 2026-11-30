'use strict';
// Service worker de la page des chanteurs (plan du 8 novembre, B3 et B4) :
// public/sw.js en bac à sable `vm`, sous le nom `sw.js` (test/coverage.js le
// ramène à public/sw.js). Il n'écoute que notificationclick ; il ferme la
// notification, puis rend l'onglet de la même page ou ouvre data.url, et
// rien pour une adresse d'une autre origine ou hors de /t/.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://chant.example.test';

function worker({ windows = [] } = {}) {
  const listeners = new Map();
  const calls = { matchAll: [], openWindow: [], focus: [] };
  const clients = {
    async matchAll(options) { calls.matchAll.push(options); return windows.map(url => ({ url, focus: async () => { calls.focus.push(url); return { url }; } })); },
    async openWindow(url) { calls.openWindow.push(url); return { url }; },
  };
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    clients,
    addEventListener(type, handler) { listeners.set(type, [...(listeners.get(type) || []), handler]); },
  };
  const touched = [];
  const context = vm.createContext({ self, URL, Promise, console,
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
  return { listeners, calls, click, touched };
}

test('B4 : seulement notificationclick, sans fetch, message, caches ni importScripts (code et exécution)', () => {
  const { listeners, touched } = worker();
  assert.deepEqual([...listeners.keys()].sort(), ['notificationclick']);
  assert.deepEqual(touched, []);
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const word of ['fetch', 'caches', 'importScripts', "'message'", 'clients.claim', 'skipWaiting']) {
    assert.ok(!code.includes(word), `${word} absent du code`);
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
