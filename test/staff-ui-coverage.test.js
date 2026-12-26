'use strict';
// Page du bar (public/staff.html) : ce que le gérant voit et ce que la page
// envoie au serveur, pour chaque commande de la soirée. Le balisage réel de la
// page est chargé dans un petit DOM simulé (sélecteurs, propagation des
// clics, listes déroulantes), puis son premier <script> est exécuté dans un
// bac à sable nommé « staff.html », comme les autres tests de la page, pour
// que test/coverage.js rattache la couverture à la page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'staff.html'), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0]?.[1];
assert.ok(script, 'script de la page du bar');
const bodyHtml = html.slice(html.indexOf('<body'), html.indexOf('<script>'));
const KEY = '123456'; // clé factice du bar
const hhmm = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const settle = () => new Promise(resolve => setImmediate(resolve));

// ------------------------------------------------------------------ DOM simulé
const VOID = new Set(['input', 'img', 'br', 'meta', 'link', 'hr', 'source']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0' };
const decode = text => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => ENTITIES[name]);
const camel = name => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const REFLECTED = ['id', 'src', 'href', 'title', 'placeholder', 'type', 'name'];

class El {
  constructor(doc, tag = 'div', attrs = {}) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this.style = {};
    // Comme le vrai DOM, dataset ne garde que des chaînes.
    this.dataset = new Proxy({}, { set(target, name, value) { target[name] = String(value); return true; } });
    for (const [name, value] of Object.entries(attrs)) if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = value;
    this.className = attrs.class || '';
    this.hidden = 'hidden' in attrs;
    this.disabled = 'disabled' in attrs;
    this.checked = 'checked' in attrs;
    this.selected = 'selected' in attrs;
    this.open = 'open' in attrs;
    for (const name of REFLECTED) if (name in attrs) this[name] = attrs[name];
    this._value = attrs.value ?? (this.tagName === 'OPTION' ? null : '');
  }
  get parentElement() { return this.parent; }
  get value() {
    if (this.tagName === 'SELECT') return this.selectedOptions[0]?.value ?? '';
    if (this.tagName === 'OPTION') return this._value ?? this.textContent;
    return this._value;
  }
  set value(value) {
    if (this.tagName !== 'SELECT') { this._value = value; return; }
    const options = this.options;
    for (const option of options) option.selected = option.value === String(value);
    this._noneSelected = !options.some(option => option.selected);
  }
  get options() { return this.querySelectorAll('option'); }
  get selectedOptions() {
    const options = this.options;
    const chosen = options.filter(option => option.selected);
    if (chosen.length) return [chosen.at(-1)];
    return this._noneSelected || !options.length ? [] : [options[0]];
  }
  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean);
    const add = (...names) => { this.className = [...new Set([...list(), ...names])].join(' '); };
    const remove = (...names) => { this.className = list().filter(name => !names.includes(name)).join(' '); };
    return { contains: name => list().includes(name), add, remove,
      toggle: (name, force) => { const on = force === undefined ? !list().includes(name) : !!force; (on ? add : remove)(name); return on; } };
  }
  get innerHTML() { return this._html ?? this.children.map(child => typeof child === 'string' ? child : child.outerHTML).join(''); }
  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = { ...this.attrs };
    for (const [name, value] of Object.entries(this.dataset)) attrs[`data-${name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`] = value;
    return `<${tag}${Object.entries(attrs).map(([name, value]) => ` ${name}="${value}"`).join('')}>${this.innerHTML}</${tag}>`;
  }
  // Comme dans un navigateur, les nœuds remplacés quittent le document (le
  // focus d'un bouton réécrit retombe sur le corps de la page).
  detachChildren() { for (const child of this.children) if (child instanceof El) child.parent = null; }
  set innerHTML(source) {
    this.detachChildren();
    this._html = String(source);
    this._text = undefined;
    this._noneSelected = false;
    this.children = parse(this.ownerDocument, this._html, this);
  }
  get textContent() {
    if (this._text !== undefined) return this._text;
    return this.children.map(child => typeof child === 'string' ? decode(child) : child.textContent).join('');
  }
  set textContent(text) { this.detachChildren(); this._text = String(text); this._html = undefined; this.children = []; }
  *descendants() {
    for (const child of this.children) if (child instanceof El) { yield child; yield* child.descendants(); }
  }
  querySelectorAll(selector) { return [...this.descendants()].filter(el => el.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  matches(selector) { return selector.split(',').some(part => matchChain(this, part.trim().split(/\s+/))); }
  closest(selector) { for (let el = this; el; el = el.parent) if (el.matches(selector)) return el; return null; }
  contains(other) { for (let el = other; el; el = el.parent) if (el === this) return true; return false; }
  getAttribute(name) {
    if (name.startsWith('data-')) return this.dataset[camel(name.slice(5))] ?? null;
    if (REFLECTED.includes(name)) return this[name] == null ? null : String(this[name]);
    return name in this.attrs ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = String(value);
    if (REFLECTED.includes(name)) this[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attrs[name];
    if (name.startsWith('data-')) delete this.dataset[camel(name.slice(5))];
    if (REFLECTED.includes(name)) delete this[name];
  }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  removeEventListener(type, listener) { this.listeners[type] = (this.listeners[type] || []).filter(fn => fn !== listener); }
  dispatchEvent(event) { dispatch(this, event.type, event); return true; }
  // Comme dans un navigateur, un bouton désactivé ne réagit pas.
  click() { return this.disabled ? null : dispatch(this, 'click'); }
  focus() { this.ownerDocument.activeElement = this; }
  // Défilement noté (lot D, D3) : chaque repli <details> qui contient l'élément
  // est-il ouvert au moment de l'appel ?
  scrollIntoView(options) {
    let foldsOpen = true;
    for (let up = this.parent; up; up = up.parent) if (up.tagName === 'DETAILS' && !up.open) foldsOpen = false;
    (this.ownerDocument.scrolled ||= []).push({ id: this.id, foldsOpen, options });
  }
  // Insertion et retrait d'un nœud, comme le vrai DOM (bande des alertes).
  insertBefore(node, ref) {
    // Comme un navigateur, un nœud déplacé perd le focus (lot D).
    for (let up = this.ownerDocument.activeElement; up; up = up.parent) if (up === node) { this.ownerDocument.activeElement = null; break; }
    node.remove();
    const at = ref ? this.children.indexOf(ref) : -1;
    this.children.splice(at < 0 ? this.children.length : at, 0, node);
    node.parent = this;
    this._html = undefined;
    return node;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent._html = undefined;
    this.parent = null;
  }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
  select() { this.selectedAll = true; }
  // Avec `doc.dialogFocus`, comme un navigateur : la fenêtre ouverte donne le
  // focus à son élément `autofocus`, sinon à son premier élément focalisable
  // (un élément quelconque l'est avec un attribut tabindex, comme un titre).
  showModal() {
    this.open = true;
    if (!this.ownerDocument.dialogFocus) return;
    const visible = el => { for (let up = el; up && up !== this; up = up.parent) if (up.hidden) return false; return true; };
    const focusable = el => !el.disabled && visible(el) && (/^(SELECT|TEXTAREA|BUTTON)$/.test(el.tagName) ||
      (el.tagName === 'INPUT' && el.type !== 'hidden') || (el.tagName === 'A' && el.getAttribute('href') !== null) || 'tabindex' in el.attrs);
    const all = [...this.descendants()];
    (all.find(el => 'autofocus' in el.attrs && focusable(el)) || all.find(focusable))?.focus();
  }
  close() { if (this.open) { this.open = false; dispatch(this, 'close', { bubbles: false }); } }
  setPointerCapture(id) { this.capture = id; }
  getBoundingClientRect() { return this.rect || { top: 0, height: 0 }; }
}

function matchSimple(el, simple) {
  const m = /^([a-zA-Z0-9]*)((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)$/.exec(simple);
  if (!m) throw new Error(`Sélecteur non géré par le DOM simulé : ${simple}`);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  const classes = el.classList;
  if (m[2] && !m[2].split('.').filter(Boolean).every(name => classes.contains(name))) return false;
  for (const [, name, value] of m[3].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
    const actual = el.getAttribute(name);
    if (actual === null || (value !== undefined && actual !== value)) return false;
  }
  return true;
}
function matchChain(el, parts) {
  if (!matchSimple(el, parts.at(-1))) return false;
  let rest = parts.length - 2;
  for (let up = el.parent; up && rest >= 0; up = up.parent) if (matchSimple(up, parts[rest])) rest--;
  return rest < 0;
}

// Propagation : gestionnaire « onX », écouteurs de chaque ancêtre, puis du document.
function dispatch(target, type, init = {}) {
  const event = { bubbles: true, ...init, type, target, defaultPrevented: false, stopped: false,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  const route = [];
  for (let el = target; el; el = el.parent) route.push(el);
  for (const node of event.bubbles === false ? [target] : route) {
    event.currentTarget = node;
    if (typeof node['on' + type] === 'function') node['on' + type](event);
    for (const listener of [...(node.listeners[type] || [])]) listener(event);
    if (event.stopped) return event;
  }
  if (event.bubbles !== false) for (const listener of target.ownerDocument.listeners[type] || []) listener(event);
  return event;
}

function parse(doc, source, container) {
  const root = [];
  const stack = [{ tag: null, el: container, children: root }];
  const tagPattern = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0;
  for (const m of source.matchAll(tagPattern)) {
    if (m.index > last) stack.at(-1).children.push(source.slice(last, m.index));
    last = m.index + m[0].length;
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const open = stack.findLastIndex(frame => frame.tag === tag);
      if (open > 0) stack.length = open;
      continue;
    }
    const attrs = {};
    for (const a of m[3].matchAll(/([^\s="'/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
    }
    const el = new El(doc, tag, attrs);
    el.parent = stack.at(-1).el;
    stack.at(-1).children.push(el);
    if (!VOID.has(tag)) stack.push({ tag, el, children: el.children });
  }
  if (last < source.length) stack.at(-1).children.push(source.slice(last));
  return root;
}

function makeDocument() {
  // Comme un navigateur, le focus d'un nœud qui quitte le document retombe
  // sur le corps de la page.
  const doc = { listeners: {}, focused: null, hidden: false, title: '', copyWorks: false,
    get activeElement() { return this.focused && !this.body.contains(this.focused) ? this.body : this.focused; },
    set activeElement(el) { this.focused = el; },
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
    createElement(tag) { return new El(this, tag); },
    execCommand() { return this.copyWorks; } };
  const body = new El(doc, 'div');
  body.innerHTML = bodyHtml;
  const byId = new Map();
  doc.getElementById = id => {
    const cached = byId.get(id);
    if (cached && cached.id === id && body.contains(cached)) return cached;
    const found = [...body.descendants()].find(el => el.id === id) || null;
    if (found) byId.set(id, found);
    return found;
  };
  doc.body = body;
  doc.contains = node => body.contains(node);
  return doc;
}

// ------------------------------------------------------------------ état servi
function baseWorld() {
  return {
    kf: { ready: true, connected: true, base: 'demo', code: KEY, queue: [{ queueId: 1, title: 'Titre' }], username: 'FileKaraoke',
      events: [{ t: '2026-10-02T21:15:30.000Z', dir: 'in', name: 'status', data: { state: 'playing' } }] },
    karafun: { demo: true }, code: KEY,
    settings: { gap: 4, cap: 2, requirePresence: false, pushDelaySec: 10, playDelaySec: 8, auto: false, autoPlay: false,
      tableRotation: false, weightedTables: false },
    spotify: null,
    tables: [
      { id: '1', name: 'Table 1', headcount: 4, activeCount: 2, count: 2, url: 'http://192.168.1.20:3000/t/1/abc', qrUrl: '/qr/1.png' },
      { id: '2', name: 'Table 2', headcount: 2, activeCount: 1, count: 1 },
      { id: 'Comptoir', name: 'En solo', individual: true, headcount: 40, activeCount: 1, count: 1 },
    ],
    people: [
      { id: 'alice', name: 'Alice', tableId: '1', active: true, songCount: 1, sung: 0, privateNote: 't-shirt rouge' },
      { id: 'bruno', name: 'Bruno', tableId: '1', active: true, songCount: 2, sung: 3 },
      { id: 'chloe', name: 'Chloé', tableId: '2', active: false, songCount: 0, sung: 1 },
      { id: 'dora', name: 'Dora', tableId: 'Comptoir', active: true, songCount: 1, sung: 0, photoUrl: '/photo/dora.jpg' },
    ],
    stage: null, next: null, tracked: [], ips: [{ address: '192.168.1.20' }], queue: [], blocked: [], log: [],
    manualChanges: [], soloInvitations: [], presencePending: [], bootId: 'boot-1', restarting: false, closing: null,
    phoneBase: 'http://192.168.1.20:3000', port: 3000, avgSlotMin: 4.5, battle: { phase: 'idle' },
    // « Nouvelle table » (C2) : numéro et limite donnés par le serveur.
    nextTableId: '3', tableLimit: 60,
  };
}

const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });

// Mémoire de l'onglet (sessionStorage), comme dans test/client-ui-coverage.test.js ;
// `throws` : mémoire bloquée, getItem et setItem lèvent.
function sessionMap(entries = {}, { throws = false } = {}) {
  const map = new Map(Object.entries(entries));
  const blocked = () => { if (throws) throw new Error('stockage bloqué'); };
  return { map, getItem: key => { blocked(); return map.has(key) ? map.get(key) : null; },
    setItem: (key, value) => { blocked(); map.set(key, String(value)); } };
}

// Ouvre la page du bar avec un faux serveur. `replies` donne la réponse d'un
// POST par chemin (objet, ou fonction du corps) ; { status, error } = refus.
// `session` : mémoire de l'onglet (sessionMap()), absente par défaut ; `origin` :
// location.origin ; page.assigned : adresses ouvertes dans le même onglet.
async function openPage({ search = `?key=${KEY}`, hostname = '127.0.0.1', hash = '', world = baseWorld(), storage = {},
  storageThrows = false, secure = true, permission = 'granted', audioThrows = false, notifyThrows = false, dialogFocus = false,
  session = null, origin = 'http://127.0.0.1:3000' } = {}) {
  const doc = makeDocument();
  doc.dialogFocus = dialogFocus;
  const page = { doc, world, posts: [], fetches: [], replies: {}, confirmAnswer: true, confirms: [], prompts: [],
    promptAnswer: null, opened: [], assigned: [], notifications: [], permissionRequests: 0, rings: 0, clipboard: [], clipboardWorks: true,
    stateStatus: 200, searches: [], stored: new Map(Object.entries(storage)) };
  page.$ = id => {
    const el = doc.getElementById(id);
    assert.ok(el, `élément #${id} présent dans la page`);
    return el;
  };
  page.search = q => q === 'Panne' ? { status: 503, error: 'Catalogue KaraFun indisponible.' }
    : q === 'Rien' ? [] : [{ songId: 42, title: 'Bohemian Rhapsody', artist: 'Queen' }, { songId: 7, title: 'Dancing Queen', artist: 'ABBA' }];
  const fetch = async (url, options = {}) => {
    page.fetches.push({ url, options });
    const [route] = url.split('?');
    if (route === '/api/staff/state') {
      if (page.stateStatus !== 200) return json({}, page.stateStatus);
      return json(JSON.parse(JSON.stringify(page.world)));
    }
    if (route === '/api/search') {
      const q = new URLSearchParams(url.split('?')[1]).get('q');
      page.searches.push(q);
      const result = page.search(q);
      return Array.isArray(result) ? json(result) : json({ error: result.error }, result.status);
    }
    assert.equal(options.method, 'POST', `requête inattendue : ${url}`);
    const body = JSON.parse(options.body);
    page.posts.push({ path: route, url, body, headers: options.headers });
    const reply = page.replies[route];
    const result = typeof reply === 'function' ? reply(body) : reply || { ok: true };
    // { throws: true } : la requête n'atteint pas le serveur (fetch lève).
    if (result.throws) throw new TypeError('Failed to fetch');
    return result.status ? json({ error: result.error, ...(result.code ? { code: result.code } : {}) }, result.status) : json(result);
  };
  const timers = new Map();
  let timerId = 0;
  // Minuteurs dus à cet instant seulement : un minuteur qui se reprogramme
  // (barre de lecture) attend l'appel suivant.
  page.runTimers = ms => { for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.fn(); } };
  class AudioContext {
    constructor() { if (audioThrows) throw new Error('audio bloqué'); this.currentTime = 0; this.destination = {}; }
    resume() {}
    createOscillator() { return { frequency: {}, connect() {}, start() { page.rings++; }, stop() {} }; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
  }
  class Notification {
    constructor(title, options) {
      if (notifyThrows) throw new TypeError('Illegal constructor');
      page.notifications.push({ title, ...options });
    }
    static requestPermission() { page.permissionRequests++; return Promise.resolve('granted'); }
  }
  Notification.permission = permission;
  const localStorage = {
    getItem: key => page.stored.get(key) ?? null,
    setItem: (key, value) => { if (storageThrows) throw new Error('stockage plein'); page.stored.set(key, String(value)); },
  };
  // Historique du navigateur : chaque onglet ajoute une étape ; page.back() la retire.
  const location = { search, hostname, hash, pathname: '/staff', origin, assign: url => page.assigned.push(url) };
  page.history = [];
  page.windowListeners = {};
  const history = {
    state: null,
    pushState(state, _title, url) { page.history.push({ state, url }); this.state = state; location.hash = url.slice(url.indexOf('#')); },
    replaceState(state, _title, url) { page.history[Math.max(0, page.history.length - 1)] = { state, url }; this.state = state; location.hash = url.slice(url.indexOf('#')); },
    back() { page.back(); },
  };
  page.back = async () => {
    page.history.pop();
    const previous = page.history.at(-1) || { state: null, url: '#' };
    history.state = previous.state;
    location.hash = previous.url.slice(previous.url.indexOf('#'));
    for (const listener of page.windowListeners.popstate || []) listener({ state: previous.state });
    await page.flush();
  };
  const context = { document: doc, fetch, location, URL, URLSearchParams, localStorage,
    window: { open: (...args) => page.opened.push(args), AudioContext, Notification, isSecureContext: secure, history,
      addEventListener: (type, listener) => (page.windowListeners[type] ||= []).push(listener), scrollTo() {},
      ...(session ? { sessionStorage: session } : {}) },
    Notification, navigator: page.navigator = { clipboard: { writeText: async text => {
      if (!page.clipboardWorks) throw new Error('presse-papiers refusé');
      page.clipboard.push(text);
    } } },
    CSS: { escape: value => String(value) }, Event: class { constructor(type, init) { Object.assign(this, init, { type }); } },
    setInterval: fn => { page.pollFn = fn; }, setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: id => timers.delete(id),
    prepareLogo: file => page.prepareLogo(file),
    confirm: message => { page.confirms.push(message); return page.confirmAnswer; },
    prompt: (message, value) => { page.prompts.push({ message, value }); return page.promptAnswer; },
    console, Date, Number, String, Set, Map, Array, JSON, Math, Promise, Object, Error };
  vm.runInNewContext(script, context, { filename: 'staff.html' });
  page.flush = async () => { for (let i = 0; i < 4; i++) await settle(); };
  page.poll = async () => { page.pollFn(); await page.flush(); };
  page.update = async patch => { Object.assign(page.world, patch); await page.poll(); };
  page.click = async el => { el.click(); await page.flush(); };
  page.change = async (el, value) => {
    if (value !== undefined) { if (typeof value === 'boolean') el.checked = value; else el.value = value; }
    dispatch(el, 'change');
    await page.flush();
  };
  page.type = async (el, value) => { el.value = value; dispatch(el, 'input'); await page.flush(); };
  page.key = async (el, key) => { const event = dispatch(el, 'keydown', { key }); await page.flush(); return event; };
  page.toast = () => ({ text: page.$('toast').textContent, bad: page.$('toast').className.includes('bad') });
  page.lastPost = route => (route ? page.posts.filter(post => post.path === route) : page.posts).at(-1);
  page.postsTo = route => page.posts.filter(post => post.path === route);
  page.in = (id, selector) => page.$(id).querySelector(selector);
  page.all = (id, selector) => page.$(id).querySelectorAll(selector);
  await page.flush();
  return page;
}
const texts = nodes => nodes.map(node => node.textContent.trim());

// ------------------------------------------------------------------ tests

test('accès du bar : la clé suit chaque requête, QR privé du bar et QR des tables', async () => {
  const page = await openPage();
  const first = page.fetches[0];
  assert.equal(first.url, `/api/staff/state?key=${KEY}`, 'l’état est demandé avec la clé du bar');
  assert.equal(first.options.headers['x-staff-key'], KEY);
  assert.equal(page.$('kfPill').textContent, 'KaraFun connecté (démo)');
  assert.equal(page.$('staffQr').src, `/qr/staff.svg?key=${KEY}`, 'le QR du bar transporte la clé');
  assert.equal(page.$('printLink').href, `/print?key=${KEY}`);
  // QR du bar introuvable : message à la place de l'image, puis retour.
  page.$('staffQr').onerror();
  assert.equal(page.$('staffQr').hidden, true);
  assert.equal(page.$('staffQrError').hidden, false, 'le bar sait que le QR est indisponible');
  page.$('staffQr').onload();
  assert.equal(page.$('staffQr').hidden, false);
  assert.equal(page.$('staffQrError').hidden, true);
  const src = page.$('staffQr').src;
  await page.poll();
  assert.equal(page.$('staffQr').src, src, 'le QR du bar n’est pas rechargé à chaque rafraîchissement');

  await page.click(page.$('connectBtn'));
  const connect = page.lastPost();
  assert.equal(connect.url, `/api/staff/connect?key=${KEY}`);
  assert.equal(connect.headers['x-staff-key'], KEY);
  assert.deepEqual(connect.body, { code: KEY });
  assert.equal(page.toast().text, 'Connexion…');
  await page.click(page.$('reconnectBtn'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'reconnect' });
  assert.equal(page.toast().text, 'Reconnexion…');

  // QR d'une table : affiché en grand dans la page, versionné par son adresse
  // (le cache ne garde pas l'ancien).
  const qrOf = async (target = page) => {
    await target.click(target.in('tBody', '[data-table-qr="1"]'));
    const src = target.$('tableQrImg').src;
    await target.click(target.$('tableQrClose'));
    return src;
  };
  assert.match(await qrOf(), new RegExp(`^/qr/1\\.png\\?v=[0-9a-f]+&key=${KEY}$`));
  const before = await qrOf();
  page.world.tables[0].url = 'http://192.168.1.20:3000/t/1/nouveau';
  await page.poll();
  assert.notEqual(await qrOf(), before, 'nouvelle adresse de table : nouveau QR');
  assert.equal(page.in('tBody', '[data-table-qr="2"]').disabled, true, 'seule la table avec adresse a un QR');
  assert.equal(page.$('phoneLabel').textContent, '1 QR code disponible · adresse utilisée');
  assert.equal(page.$('phoneBase').textContent, 'http://192.168.1.20:3000');
  assert.equal(page.$('statsLink').href, `/stats?key=${KEY}`, 'statistiques des soirées réservées au bar');
  // Sans clé : ni paramètre ni clé vide dans l'adresse.
  const anonymous = await openPage({ search: '' });
  assert.equal(anonymous.fetches[0].url, '/api/staff/state');
  assert.equal(anonymous.$('staffQr').src, '/qr/staff.svg');
  assert.match(await qrOf(anonymous), /^\/qr\/1\.png\?v=[0-9a-f]+$/);
});

// Demande du gérant du 24 décembre 2026. La préparation de l'image (marges,
// fond, taille) est essayée dans un vrai navigateur : bar-identity.test.js.
test('nom et logo du bar : aperçu avant l’envoi, saisie gardée malgré les relectures, rien d’envoyé sans changement', async () => {
  const page = await openPage({ world: { ...baseWorld(), bar: { name: 'Le Bar à Thym', logo: null }, barError: null } });
  const status = () => page.$('barStatus').textContent;
  assert.equal(page.$('barName').value, 'Le Bar à Thym');
  assert.equal(page.$('barPreviewName').textContent, 'Le Bar à Thym');
  assert.deepEqual([page.$('saveBar').disabled, page.$('barLogoRemove').hidden, page.$('barLogoTones').hidden, status()], [true, true, true, '']);

  await page.type(page.$('barName'), 'Le Comptoir');
  assert.deepEqual([page.$('barPreviewName').textContent, page.$('saveBar').disabled, status()], ['Le Comptoir', false, 'Pas encore enregistré']);
  await page.poll();
  assert.equal(page.$('barName').value, 'Le Comptoir', 'la relecture de l’état garde la saisie');

  // Logo transparent et sombre : fond clair proposé, que le bar peut changer.
  const asked = [];
  page.prepareLogo = async file => { asked.push(file.name); return { tone: 'light', image: (tone = 'light') => `data:image/webp;base64,${tone}` }; };
  page.$('barLogoFile').files = [{ name: 'logo.png' }];
  await page.change(page.$('barLogoFile'));
  assert.deepEqual(asked, ['logo.png']);
  const shown = () => page.$('barPreviewMark').querySelector('img').attrs.src;
  assert.equal(shown(), 'data:image/webp;base64,light');
  assert.deepEqual([page.$('barLogoPick').textContent, page.$('barLogoRemove').hidden, page.$('barLogoTones').hidden], ['Changer de logo', false, false]);
  await page.click(page.$('barLogoTones').querySelector('[data-logo-tone="dark"]'));
  assert.equal(shown(), 'data:image/webp;base64,dark');
  assert.equal(page.$('barLogoTones').querySelector('[data-logo-tone="dark"]').attrs['aria-pressed'], 'true');
  assert.equal(page.postsTo('/api/staff/bar').length, 0, 'rien d’envoyé avant « Enregistrer »');

  // Refus du serveur : le changement reste, à réessayer.
  page.replies['/api/staff/bar'] = { status: 400, error: 'Nom et logo non enregistrés : écriture impossible (ENOSPC).' };
  await page.click(page.$('saveBar'));
  assert.deepEqual(page.toast(), { text: 'Nom et logo non enregistrés : écriture impossible (ENOSPC).', bad: true });
  assert.deepEqual([shown(), status(), page.$('saveBar').disabled], ['data:image/webp;base64,dark', 'Pas encore enregistré', false]);

  page.replies['/api/staff/bar'] = () => { page.world.bar = { name: 'Le Comptoir', logo: '/logo/0123456789abcdef' }; return { ok: true, bar: page.world.bar }; };
  await page.click(page.$('saveBar'));
  assert.deepEqual(page.lastPost('/api/staff/bar').body, { name: 'Le Comptoir', logo: 'data:image/webp;base64,dark' });
  assert.deepEqual([shown(), status(), page.$('saveBar').disabled], ['/logo/0123456789abcdef', '', true]);

  await page.click(page.$('barLogoRemove'));
  assert.equal(page.$('barPreviewMark').textContent, '🎤');
  await page.click(page.$('saveBar'));
  assert.deepEqual(page.lastPost('/api/staff/bar').body, { logo: null }, 'le nom n’a pas changé : il n’est pas renvoyé');

  page.prepareLogo = async () => { throw new Error('Image illisible : choisis un fichier PNG, JPEG, WebP ou SVG.'); };
  page.$('barLogoFile').files = [{ name: 'notes.txt' }];
  await page.change(page.$('barLogoFile'));
  assert.deepEqual(page.toast(), { text: 'Image illisible : choisis un fichier PNG, JPEG, WebP ou SVG.', bad: true });
  await page.update({ barError: 'Nom et logo illisibles : enregistre-les de nouveau.' });
  assert.deepEqual([page.$('barError').hidden, page.$('barError').textContent], [false, 'Nom et logo illisibles : enregistre-les de nouveau.']);
});

test('adresse des QR : seule une adresse HTTPS publique sans chemin est acceptée', async () => {
  const page = await openPage();
  assert.match(page.$('accessMode').textContent, /^Mode Wi-Fi local/, 'adresse locale : avertissement Wi-Fi');
  assert.equal(page.$('accessMode').style.color, 'var(--warn, #a35b00)');
  assert.equal(page.$('customBase').value, '', 'une adresse locale n’est pas présentée comme publique');
  const save = async value => { page.$('customBase').value = value; await page.click(page.$('saveBase')); return page.toast(); };
  assert.deepEqual(await save('pas une adresse'), { text: 'Saisis une adresse HTTPS valide.', bad: true });
  for (const refused of ['http://chant.exemple.fr', 'https://192.168.1.5', 'https://10.0.0.2', 'https://127.0.0.1',
    'https://172.16.0.1', 'https://172.31.255.1', 'https://169.254.1.1', 'https://localhost', 'https://bar.local',
    'https://chant.localhost', 'https://[::1]', 'https://chant.exemple.fr/chemin', 'https://moi:secret@chant.exemple.fr',
    'https://chant.exemple.fr/?a=1', 'https://chant.exemple.fr/#ancre']) {
    assert.deepEqual(await save(refused), { text: 'Saisis une adresse HTTPS publique, sans chemin, identifiants ni paramètres.', bad: true }, refused);
  }
  assert.equal(page.postsTo('/api/staff/settings').length, 0, 'aucune adresse refusée n’est envoyée');
  for (const [typed, sent] of [['https://chant.exemple.fr/', 'https://chant.exemple.fr'],
    ['  https://172.32.0.1  ', 'https://172.32.0.1'], ['https://8.8.8.8', 'https://8.8.8.8']]) {
    await save(typed);
    assert.deepEqual(page.lastPost('/api/staff/settings').body, { baseUrl: sent }, typed);
  }
  assert.equal(page.toast().text, 'QR configurés pour l’adresse HTTPS');
  await page.update({ phoneBase: 'https://chant.exemple.fr' });
  assert.match(page.$('accessMode').textContent, /^Accès Internet actif/);
  assert.equal(page.$('accessMode').style.color, 'var(--ok, #167348)');
  assert.equal(page.$('customBase').value, 'https://chant.exemple.fr', 'l’adresse publique en service est rappelée');
  page.$('customBase').focus();
  page.$('customBase').value = 'https://autre.exemple.fr';
  await page.poll();
  assert.equal(page.$('customBase').value, 'https://autre.exemple.fr', 'la saisie en cours n’est pas écrasée');
  page.doc.activeElement = null;

  // Wi-Fi local : l'adresse choisie dans la liste.
  assert.deepEqual(texts(page.$('ipSel').options), ['http://192.168.1.20:3000']);
  await page.click(page.$('useLocal'));
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { baseUrl: 'http://192.168.1.20:3000' });
  assert.equal(page.toast().text, 'QR configurés pour le Wi-Fi local');
  const count = page.posts.length;
  await page.update({ ips: [] });
  assert.equal(page.$('ipSel').textContent, 'aucune adresse réseau détectée');
  await page.click(page.$('useLocal'));
  assert.equal(page.posts.length, count, 'sans adresse locale, rien n’est envoyé');
});

test('adresse des QR : le choix fait reste affiché jusqu’à « Utiliser », malgré le rafraîchissement', async () => {
  const world = baseWorld();
  world.ips = [{ address: '192.168.1.20' }, { address: '10.0.0.5' }];
  const page = await openPage({ world });
  await page.change(page.$('ipSel'), 'http://10.0.0.5:3000');
  await page.poll();
  assert.equal(page.$('ipSel').value, 'http://10.0.0.5:3000', 'liste refermée : le choix reste');
  await page.click(page.$('useLocal'));
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { baseUrl: 'http://10.0.0.5:3000' });
  await page.poll();
  assert.equal(page.$('ipSel').value, 'http://192.168.1.20:3000', 'ensuite, la liste suit le serveur');
  await page.type(page.$('customBase'), 'https://chant.exemple.fr');
  await page.poll();
  assert.equal(page.$('customBase').value, 'https://chant.exemple.fr', 'adresse tapée gardée après la fermeture du clavier');
  await page.click(page.$('saveBase'));
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { baseUrl: 'https://chant.exemple.fr' });
  await page.poll();
  assert.equal(page.$('customBase').value, '', 'le serveur garde l’adresse locale : le champ la suit');
});

// Regression: relecture (passe 5) — la page du bar garde sa copie des poids
// des bonus (BONUS_WEIGHT) pour écrire la phrase de chaque niveau, et aucun
// test ne la reliait à BONUS_WEIGHTS de lib/scheduler/common.js : un poids
// changé côté serveur laissait « Repères » et la fiche d'une table décrire un
// rythme que la rotation ne suit plus, tous les tests au vert.
test('page du bar : poids des bonus identiques à BONUS_WEIGHTS de l’ordonnanceur', () => {
  const literal = html.match(/const BONUS_WEIGHT = (\{[^}]+\});/)?.[1];
  assert.ok(literal, 'copie des poids des bonus dans staff.html');
  const copy = vm.runInNewContext(`(${literal})`);
  const { BONUS_WEIGHTS } = require('../lib/scheduler/common');
  assert.deepEqual({ ...copy }, { ...BONUS_WEIGHTS });
});

// File d'attente (v4.0.0) : la page du bar écrit un bonus en minutes avec sa
// copie de LINE_BONUS_MIN et borne le champ de l'avance comme le serveur.
test('page du bar : minutes d’un bonus et bornes de l’avance identiques à celles de l’ordonnanceur', () => {
  const { DEFAULTS, LINE_BONUS_MIN, LINE_HEAD_START_MAX } = require('../lib/scheduler/common');
  assert.equal(Number(html.match(/const LINE_BONUS_MIN = (\d+);/)?.[1]), LINE_BONUS_MIN);
  assert.ok(html.includes(`bonus et malus (${LINE_BONUS_MIN} minutes d’avance ou de retard par niveau)`));
  assert.ok(html.includes(`<input id="lineHeadStartMin" type="number" inputmode="numeric" min="0" max="${LINE_HEAD_START_MAX}">`));
  assert.ok(html.includes(`lineHeadStartMin: settingsField('lineHeadStartMin', 0, ${LINE_HEAD_START_MAX}, 'minutes', ${DEFAULTS.lineHeadStartMin}),`));
  assert.ok(html.includes(`Avance d’une première chanson (0 à ${LINE_HEAD_START_MAX} min)`));
});

// Les deux cases de la file d'attente annoncent leur réglage d'origine : la
// phrase suit DEFAULTS, pour qu'un défaut changé d'un côté ne mente pas de l'autre.
test('page du bar : les cases de la file d’attente annoncent le réglage d’origine de l’ordonnanceur', () => {
  const { DEFAULTS } = require('../lib/scheduler/common');
  const hint = id => html.match(new RegExp(`<label class="switch"><input id="${id}" type="checkbox"> [^<]+</label>\\s*<p class="small muted">([^<]+)</p>`))?.[1] || '';
  assert.deepEqual([DEFAULTS.lineTableTurn, DEFAULTS.lineFirstFirst], [true, false]);
  assert.match(hint('lineTableTurn'), /^Cochée par défaut\. /);
  assert.match(hint('lineTableTurn'), /Décochée : seule l’attente compte/);
  assert.match(hint('lineFirstFirst'), /^Décochée par défaut\. /);
  assert.ok(html.includes('<label class="switch"><input id="lineTableTurn" type="checkbox"> Alterner les tables</label>'));
  assert.ok(html.includes('<label class="switch"><input id="lineFirstFirst" type="checkbox"> Premiers passages d’abord</label>'));
});

// Dans la file d'attente, un niveau de bonus vaut des minutes d'avance ou de
// retard : les phrases « un tour sur deux », « deux fois plus souvent » des
// modes par tours n'y décrivent plus rien.
test('file d’attente : menu, étiquette et phrase d’un bonus en minutes d’avance ou de retard', async () => {
  const world = baseWorld();
  world.settings = { ...world.settings, waitLine: true, lineHeadStartMin: 45 };
  world.people[1].bonus = 3;
  const page = await openPage({ world });
  const row = id => page.in('identityBody', `[data-identity-person="${id}"]`);
  const help = id => row(id).querySelector('[data-person-bonus-help]');
  const tableHelp = () => page.$('identityBody').querySelectorAll('[data-table-bonus-help]').map(node => node.textContent);
  assert.deepEqual(row('bruno').querySelector('[data-person-bonus]').querySelectorAll('option').map(option => option.textContent),
    ['−3 : 30 min de retard', '−2 : 20 min de retard', '−1 : 10 min de retard', 'Aucun',
      '+1 : 10 min d’avance', '+2 : 20 min d’avance', '+3 : 30 min d’avance']);
  assert.equal(help('bruno').textContent, 'Bonus +3');
  assert.equal(help('bruno').title, '+3 : passe comme après 30 minutes d’attente de plus ; trois chansons au moins entre deux de ses passages.');
  // Les niveaux de la personne et de sa table s'ajoutent, bornés à ±3.
  page.world.tables[0].bonus = -3;
  await page.poll();
  assert.equal(help('bruno').title, '+3, avec le bonus de la table (−3) : passe à sa place dans la file, comme les autres.');
  assert.deepEqual(tableHelp(), ['Bonus de la table −3 : chaque personne de la table passe comme après 30 minutes d’attente de moins.']);
  page.world.people[1].bonus = 2;
  page.world.tables[0].bonus = 2;
  await page.poll();
  assert.equal(help('bruno').title, '+2, avec le bonus de la table (+2) : passe comme après 30 minutes d’attente de plus ; trois chansons au moins entre deux de ses passages.');
  assert.equal(row('alice').querySelector('[data-person-bonus]').title,
    'Bonus ou malus, réservé au bar. Aucun, avec le bonus de la table (+2) : passe comme après 20 minutes d’attente de plus ; trois chansons au moins entre deux de ses passages.');
  // Le bar repasse à un mode par tours : les phrases des tours reviennent.
  await page.update({ settings: { ...world.settings, waitLine: false } });
  assert.equal(row('bruno').querySelector('[data-person-bonus]').querySelectorAll('option')[0].textContent, '−3 : un tour sur deux');
});

test('repères chanteurs : recherche, filtre de table, bonus, départ et retour', async () => {
  const page = await openPage();
  assert.equal(page.$('identityCount').textContent, '4');
  const names = () => texts(page.all('identityBody', '.identity-who strong'));
  const groups = () => texts(page.all('identityBody', 'h4'));
  assert.deepEqual(names(), ['Alice', 'Bruno', 'Chloé', 'Dora'], 'tri par table puis par prénom');
  assert.deepEqual(groups(), ['Table 1 2 personnes', 'Table 2 1 personne', 'En solo 1 personne']);
  const row = id => page.in('identityBody', `[data-identity-person="${id}"]`);
  assert.equal(row('bruno').querySelector('.tiny').textContent, '2 titres · 3 passages');
  assert.equal(row('alice').querySelector('.tiny').textContent, '1 titre · 0 passage');
  assert.equal(row('chloe').querySelector('.tiny').textContent, 'parti, fiche conservée');
  assert.ok(row('chloe').classList.contains('gone'));
  assert.ok(row('chloe').querySelector('[data-identity-share]').disabled, 'une personne partie ne se transfère pas');
  assert.equal(row('dora').querySelector('img').src, '/photo/dora.jpg');
  assert.equal(row('alice').querySelector('.identity-avatar').textContent, 'A', 'initiale sans photo');

  // Recherche par repère, par nom de table, puis sans résultat.
  const field = page.$('identitySearch');
  const clear = field.parentElement.querySelector('[data-clear-for="identitySearch"]');
  assert.equal(clear.hidden, true);
  await page.type(field, 'ROUGE');
  assert.deepEqual(names(), ['Alice'], 'le repère privé sert à retrouver quelqu’un');
  assert.equal(clear.hidden, false, 'le × apparaît dès qu’on tape');
  await page.type(field, 'table 2');
  assert.deepEqual(names(), ['Chloé']);
  await page.type(field, 'zzz');
  assert.equal(page.$('identityBody').textContent, 'Aucun chanteur pour ce filtre.');
  await page.click(clear);
  assert.equal(field.value, '');
  assert.equal(clear.hidden, true);
  assert.equal(page.doc.activeElement, field, 'le × rend la main au champ');
  assert.deepEqual(names(), ['Alice', 'Bruno', 'Chloé', 'Dora'], 'champ vidé : toute la liste revient');
  page.doc.activeElement = null;

  // Filtre de table, conservé entre deux rafraîchissements.
  assert.deepEqual(texts(page.$('identityTable').options), ['Toutes les tables', 'Table 1', 'Table 2', 'En solo']);
  await page.change(page.$('identityTable'), '1');
  assert.deepEqual(names(), ['Alice', 'Bruno']);
  await page.poll();
  assert.equal(page.$('identityTable').value, '1', 'le filtre reste en place');
  assert.deepEqual(names(), ['Alice', 'Bruno']);
  page.world.tables = page.world.tables.filter(t => t.id !== '1');
  page.world.people = page.world.people.filter(p => p.tableId !== '1');
  await page.poll();
  assert.equal(page.$('identityTable').value, 'all', 'table supprimée : retour à toutes les tables');
  Object.assign(page.world, baseWorld());
  await page.poll();
  assert.deepEqual(names(), ['Alice', 'Bruno', 'Chloé', 'Dora']);
  // Saisie en cours dans un repère : la liste n'est pas redessinée sous les doigts.
  const html = page.$('identityBody').innerHTML;
  row('bruno').querySelector('[data-identity-note]').focus();
  page.world.people[1].privateNote = 'nouveau repère';
  await page.poll();
  assert.equal(page.$('identityBody').innerHTML, html, 'pas de rafraîchissement pendant la saisie');
  page.doc.activeElement = null;
  await page.poll();

  // Bonus réservé au bar.
  await page.change(row('bruno').querySelector('[data-person-bonus]'), '2');
  assert.deepEqual(page.lastPost('/api/staff/bonus').body, { personId: 'bruno', level: 2 });
  assert.equal(page.toast().text, 'Bonus enregistré (invisible des clients) ; l’ordre de la file est refait');
  await page.change(row('bruno').querySelector('[data-person-bonus]'), '0');
  assert.deepEqual(page.lastPost('/api/staff/bonus').body, { personId: 'bruno', level: 0 });
  assert.equal(page.toast().text, 'Bonus retiré');
  assert.equal(row('bruno').querySelector('[data-person-bonus-help]'), null, 'sans bonus, pas de phrase');
  page.world.people[1].bonus = -2;
  await page.poll();
  assert.equal(row('bruno').querySelector('[data-person-bonus]').value, '-2', 'le bonus enregistré est présélectionné');
  // Ce que fait le niveau choisi, sur la ligne (page du bar seulement) : une
  // étiquette courte, la phrase entière au survol et dans le menu du bonus.
  // Regression: relecture (passe 4) — la phrase entière sous chaque nom
  // rendait les lignes deux à trois fois plus hautes (staff-layout-bonus.test.js).
  const help = id => row(id).querySelector('[data-person-bonus-help]');
  const tableHelp = () => page.$('identityBody').querySelectorAll('[data-table-bonus-help]').map(node => node.textContent);
  assert.equal(help('bruno').textContent, 'Malus −2');
  assert.equal(help('bruno').title, '−2 : passe environ deux tours sur trois ; le premier passage de la soirée n’est pas retardé.');
  page.world.people[1].bonus = 3;
  await page.poll();
  assert.equal(help('bruno').textContent, 'Bonus +3');
  assert.equal(help('bruno').title,
    '+3 : passe environ deux fois plus souvent ; passages en plus répartis dans le tour, après les premiers passages des nouveaux.');
  assert.deepEqual(tableHelp(), [], 'sans bonus de table, pas de phrase sous la table');
  // Le bonus de la table se multiplie à celui de la personne : +3 à une table
  // à −3 revient à passer comme les autres. La phrase du bonus de la table
  // s'écrit une fois, sous son nom, pas sous chacun de ses chanteurs.
  page.world.tables[0].bonus = -3;
  await page.poll();
  assert.equal(help('bruno').textContent, 'Bonus +3 · table −3');
  assert.equal(help('bruno').title, '+3, avec le bonus de la table (−3) : passe une fois par tour, comme les autres.');
  assert.match(row('bruno').querySelector('[data-person-bonus]').title, /\(−3\) : passe une fois par tour/);
  assert.deepEqual(tableHelp(), ['Bonus de la table −3 : chaque personne de la table passe un tour sur deux ; le premier passage de la soirée n’est pas retardé.']);
  page.world.people[1].bonus = 1;
  page.world.tables[0].bonus = 2;
  await page.poll();
  assert.equal(help('bruno').textContent, 'Bonus +1 · table +2');
  assert.equal(help('bruno').title,
    '+1, avec le bonus de la table (+2) : passe environ 1,9 fois plus souvent ; passages en plus répartis dans le tour, après les premiers passages des nouveaux.');
  assert.equal(help('alice'), null, 'bonus de la table seul : rien de plus sur la ligne');
  assert.equal(row('alice').querySelector('[data-person-bonus]').title,
    'Bonus ou malus, réservé au bar. Aucun, avec le bonus de la table (+2) : passe environ une fois et demie plus souvent ; passages en plus répartis dans le tour, après les premiers passages des nouveaux.');
  assert.deepEqual(tableHelp(), ['Bonus de la table +2 : chaque personne de la table passe environ une fois et demie plus souvent ; passages en plus répartis dans le tour, après les premiers passages des nouveaux.']);
  delete page.world.tables[0].bonus;
  page.world.people[1].bonus = -2;
  await page.poll();
  assert.equal(help('alice'), null, 'ni bonus ni bonus de table, pas de phrase');
  assert.deepEqual(tableHelp(), []);
  // Repère enregistré tout seul : après la pause de frappe, sur Entrée ou en
  // quittant le champ. Seul le texte part.
  const note = id => row(id).querySelector('[data-identity-note]');
  const status = id => page.in('identityBody', `[data-save-status="note:${id}"]`).textContent;
  assert.equal(row('alice').querySelector('[data-identity-save]'), null, 'plus de bouton ✓ à ne pas oublier');
  await page.type(note('alice'), 'veste bleue');
  assert.equal(page.postsTo('/api/staff/person/identify').length, 0, 'pendant la frappe, rien ne part');
  assert.equal(status('alice'), 'Modifié…');
  page.runTimers(1000);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/person/identify').body, { personId: 'alice', note: 'veste bleue' });
  assert.equal(status('alice'), 'Enregistré ✓', 'confirmation visible à côté du champ');
  await page.type(note('bruno'), 'casquette');
  const enter = await page.key(note('bruno'), 'Enter');
  assert.equal(enter.defaultPrevented, true, 'Entrée ne soumet rien d’autre');
  assert.deepEqual(page.lastPost('/api/staff/person/identify').body, { personId: 'bruno', note: 'casquette' });
  await page.key(note('bruno'), 'a');
  await page.change(note('chloe'), 'lunettes');
  assert.deepEqual(page.lastPost('/api/staff/person/identify').body, { personId: 'chloe', note: 'lunettes' }, 'en quittant le champ');
  const sent = page.posts.length;
  await page.change(note('dora'), '');
  assert.equal(page.posts.length, sent, 'valeur inchangée : rien ne part');
  await page.type(note('dora'), 'x'.repeat(141));
  assert.equal(status('dora'), 'Non enregistré : au plus 140 caractères');
  assert.equal(note('dora').getAttribute('aria-invalid'), 'true');
  await page.poll();
  assert.equal(note('dora').value, 'x'.repeat(141), 'une valeur refusée n’est pas effacée par le rafraîchissement');
  page.replies['/api/staff/person/identify'] = { status: 500, error: 'Sauvegarde impossible.' };
  await page.change(note('dora'), 'chapeau');
  assert.equal(status('dora'), 'Non enregistré : Sauvegarde impossible. · Réessayer');
  page.replies['/api/staff/person/identify'] = { ok: true };
  await page.click(page.in('identityBody', '[data-retry="note:dora"]'));
  assert.deepEqual(page.lastPost('/api/staff/person/identify').body, { personId: 'dora', note: 'chapeau' });
  assert.equal(status('dora'), 'Enregistré ✓');
  // Le serveur a pris le nouveau repère : la confirmation disparaît, le champ suit le serveur.
  page.world.people[3].privateNote = 'chapeau';
  await page.poll();
  assert.equal(note('dora').value, 'chapeau');
  assert.equal(note('dora').getAttribute('aria-invalid'), null);

  // Départ confirmé seulement, puis retour.
  page.confirmAnswer = false;
  await page.click(row('bruno').querySelector('[data-identity-leave]'));
  assert.equal(page.postsTo('/api/staff/person/leave').length, 0, 'départ annulé : rien n’est envoyé');
  assert.equal(page.confirms.at(-1), 'Marquer Bruno comme parti ? 2 titres seront retirés de la file. Sa fiche restera inscrite.');
  page.confirmAnswer = true;
  page.replies['/api/staff/person/leave'] = { ok: true, songsDropped: 2 };
  // Regression: le bouton cliqué garde le focus (Chrome sur PC) ; la ligne ne
  // changeait pas et un deuxième clic renvoyait le départ.
  const leave = row('bruno').querySelector('[data-identity-leave]');
  leave.focus();
  page.world.people[1].active = false;
  await page.click(leave);
  assert.deepEqual(page.lastPost('/api/staff/person/leave').body, { personId: 'bruno' });
  assert.equal(page.toast().text, 'Personne marquée partie : 2 titres retirés de la file.');
  delete page.replies['/api/staff/person/leave'];
  assert.match(row('bruno').textContent, /parti, fiche conservée/, 'la ligne suit le départ malgré le focus');
  assert.equal(row('bruno').querySelector('[data-identity-leave]'), null, 'plus de bouton « Parti » à recliquer');
  const reactivate = row('chloe').querySelector('[data-identity-reactivate]');
  reactivate.focus();
  page.world.people[2].active = true;
  await page.click(reactivate);
  assert.deepEqual(page.lastPost('/api/staff/person/reactivate').body, { personId: 'chloe' });
  assert.equal(page.toast().text, 'Personne réactivée, historique conservé');
  assert.doesNotMatch(row('chloe').textContent, /parti, fiche conservée/, 'la ligne suit la réactivation malgré le focus');
  page.doc.activeElement = null;
  // Un clic hors d'une ligne ne fait rien.
  const total = page.posts.length;
  await page.click(page.$('identityBody'));
  assert.equal(page.posts.length, total);
});

// Regression: vérification de la troisième relecture — « Parti » sur une
// place « Solo N » de l'événement sans prénom ni titre la supprime, mais la
// confirmation disait encore « sa fiche restera inscrite » et le toast
// « marqué parti ».
test('repères chanteurs : « Parti » sur une place « Solo N » de l’événement dit qu’elle disparaît', async () => {
  const world = baseWorld();
  world.people.push({ id: 's1', name: 'Solo 1', tableId: 'Comptoir', active: true, nameRequired: true, viaEvent: true, songCount: 0, sung: 0 },
    { id: 's2', name: 'Solo 2', tableId: 'Comptoir', active: true, nameRequired: true, songCount: 0, sung: 0 });
  const page = await openPage({ world });
  assert.match(page.$('identityIntro').textContent, /Une place « Solo N » de l’événement, sans prénom ni titre, disparaît\./);
  const row = id => page.in('identityBody', `[data-identity-person="${id}"]`);
  const message = 'Place « Solo 1 » sans prénom retirée : s’il est encore là, il rescanne le QR de l’événement.';
  page.replies['/api/staff/person/leave'] = { ok: true, message };
  await page.click(row('s1').querySelector('[data-identity-leave]'));
  assert.equal(page.confirms.at(-1), 'Retirer la place « Solo 1 » ? Sans prénom ni titre, elle disparaît : il n’y aura rien à réactiver.');
  // Regression: quatrième relecture finale (ADV) — la page dit au serveur
  // qu'elle a confirmé le retrait d'une place sans prénom : si l'invitée a
  // donné son prénom entre-temps, le serveur refuse au lieu de la marquer partie.
  assert.deepEqual(page.lastPost('/api/staff/person/leave').body, { personId: 's1', expectPlaceholder: true });
  assert.equal(page.toast().text, message);
  const late = 'Cette place vient de recevoir un prénom : vérifie avant de la marquer partie.';
  page.replies['/api/staff/person/leave'] = { status: 400, error: late };
  await page.click(row('s1').querySelector('[data-identity-leave]'));
  assert.deepEqual(page.toast(), { text: late, bad: true }, 'le refus du serveur s’affiche');
  // Place sans prénom d'un QR individuel : marquée partie comme avant, sans le drapeau.
  page.replies['/api/staff/person/leave'] = { ok: true, songsDropped: 0 };
  await page.click(row('s2').querySelector('[data-identity-leave]'));
  assert.equal(page.confirms.at(-1), 'Marquer Solo 2 comme parti ? Aucun titre en attente. Sa fiche restera inscrite.');
  assert.deepEqual(page.lastPost('/api/staff/person/leave').body, { personId: 's2' });
  assert.equal(page.toast().text, 'Personne marquée partie, sans titre en attente.');
});

test('repères chanteurs : transfert vers un autre téléphone (lien, code, erreurs)', async () => {
  const page = await openPage();
  const row = id => page.in('identityBody', `[data-identity-person="${id}"]`);
  const linkExpiresAt = Date.now() + 10 * 60000, expiresAt = Date.now() + 20 * 60000;
  page.replies['/api/staff/person/share'] = { code: '4821', url: 'https://bar.example/t/1/x?transfer=abc',
    qr: 'data:image/png;base64,QQ', linkExpiresAt, expiresAt };
  await page.click(row('alice').querySelector('[data-identity-share]'));
  assert.deepEqual(page.lastPost('/api/staff/person/share').body, { personId: 'alice' });
  assert.equal(page.$('shareDialog').open, true);
  assert.equal(page.$('shareTitle').textContent, 'Accès à Alice');
  assert.equal(page.$('shareCode').textContent, '4821');
  assert.equal(page.$('shareQrBox').hidden, false);
  assert.equal(page.$('shareQr').src, 'data:image/png;base64,QQ');
  assert.equal(page.$('shareUrl').hidden, false);
  assert.equal(page.$('shareLinkActions').hidden, false);
  assert.equal(page.$('shareUrl').value, 'https://bar.example/t/1/x?transfer=abc');
  assert.match(page.$('shareHelp').textContent, /ou envoie-lui le lien/);
  assert.match(page.$('shareCodeHelp').textContent, /sur la page de la table, toucher « Voir toute la table », puis « C’est moi »/);
  assert.equal(page.$('shareExpires').textContent,
    `QR et lien valables jusqu’à ${hhmm(linkExpiresAt)}, code jusqu’à ${hhmm(expiresAt)} ; un seul usage.`);
  await page.click(page.$('shareCopy'));
  assert.deepEqual(page.clipboard, ['https://bar.example/t/1/x?transfer=abc']);
  assert.equal(page.toast().text, 'Lien copié');
  page.clipboardWorks = false;
  await page.click(page.$('shareCopy'));
  assert.equal(page.$('shareUrl').selectedAll, true, 'sans presse-papiers, le lien est sélectionné');
  assert.equal(page.toast().text, 'Sélectionne le lien pour le copier');
  page.doc.copyWorks = true;
  page.$('shareCopy').focus();
  await page.click(page.$('shareCopy'));
  assert.equal(page.toast().text, 'Lien copié', 'copie de secours du navigateur');
  // Regression: copié par le champ, le focus revient au bouton « Copier »
  // (pas perdu en haut de la page).
  assert.ok(page.doc.activeElement === page.$('shareCopy'), `focus rendu au bouton (${page.doc.activeElement?.id})`);
  await page.click(page.$('shareClose'));
  assert.equal(page.$('shareDialog').open, false);
  assert.equal(page.$('shareCode').textContent, '', 'le code ne reste pas affiché après fermeture');
  assert.equal(page.$('shareUrl').value, '');
  assert.equal(page.$('shareQr').getAttribute('src'), null);

  // Personne « En solo », code seul (pas de lien ni de QR).
  page.replies['/api/staff/person/share'] = { code: '1234', expiresAt };
  await page.click(row('dora').querySelector('[data-identity-share]'));
  assert.equal(page.$('shareTitle').textContent, 'Accès à Dora');
  assert.equal(page.$('shareQrBox').hidden, true);
  assert.equal(page.$('shareUrl').hidden, true);
  assert.equal(page.$('shareLinkActions').hidden, true);
  assert.match(page.$('shareHelp').textContent, /saisis ce code/);
  assert.match(page.$('shareCodeHelp').textContent, /ouvrir la page karaoké du bar \(si elle demande un prénom, toucher d’abord « Déjà inscrit \? J’ai un code »\), toucher « Je suis … »/);
  assert.doesNotMatch(page.$('shareCodeHelp').textContent, /En solo/, 'fenêtre montrée au client : le groupe n’est pas nommé');
  assert.equal(page.$('shareExpires').textContent, `code jusqu’à ${hhmm(expiresAt)} ; un seul usage.`);
  page.$('shareDialog').close();

  page.replies['/api/staff/person/share'] = { status: 409, error: 'Cette personne est partie.' };
  await page.click(row('alice').querySelector('[data-identity-share]'));
  assert.deepEqual(page.toast(), { text: 'Cette personne est partie.', bad: true });
  assert.equal(page.$('shareDialog').open, false, 'pas de fenêtre de transfert après un refus');
  page.replies['/api/staff/person/share'] = { status: 500 };
  await page.click(row('alice').querySelector('[data-identity-share]'));
  assert.deepEqual(page.toast(), { text: 'Erreur', bad: true }, 'refus sans raison : message générique');
});

function queueWorld() {
  const now = Date.now();
  const world = baseWorld();
  world.queue = [
    { source: 'karafun', ours: true, queueId: 'kf-1', pos: 1, singer: 'Alice', table: 'Table 1', ids: ['alice'],
      title: 'Titre KaraFun', artist: 'Artiste', eta: now, waitingPresence: true },
    { source: 'karafun', ours: true, queueId: 'kf-2', pos: 2, singer: 'Dora', table: 'En solo', ids: ['dora'],
      title: 'Prochain', eta: now + 240000, guaranteed: true },
    { source: 'envoi', pos: 3, singer: 'Bruno', title: 'En route' },
    { source: 'helper', id: 'bruno', pos: 4, name: 'Bruno', table: 'Table 1', ids: ['bruno'], placed: true,
      song: { title: 'Chanson A', artist: 'Groupe', entryId: 'e1' }, isNew: true, eta: now + 480000 },
    { source: 'helper', id: 'duo1', pos: 5, name: 'Alice & Dora', table: 'Table 1', ids: ['alice', 'dora'], kind: 'duo',
      presenceSkips: 2, repeat: { playedAt: now - 1800000 }, song: { title: 'Duo', artist: 'Deux', entryId: 'e2' }, eta: now + 720000 },
    { source: 'helper', id: 'chloe', pos: 6, name: 'Chloé', table: 'Table 2', ids: ['chloe'], waitingPresence: true,
      repeat: { earlier: [4], later: [9] }, song: { title: 'Chanson A', artist: 'Groupe' }, deferred: true, afterClosing: true },
    { source: 'helper', id: 'bruno', future: true, pos: 7, name: 'Bruno', ids: ['bruno'], afterClosing: true,
      song: { title: 'Plus tard', entryId: 'e3' }, repeat: { later: [8] } },
    { source: 'karafun', ours: false, pos: 8, singer: 'La salle', title: 'Manuel', eta: now + 1200000 },
  ];
  world.closing = { at: now + 3600000, passed: false, full: false, fitCount: 5, afterCount: 2 };
  return world;
}
const rows = page => page.all('qBody', '.queue-item');
const badges = row => texts(row.querySelectorAll('.queue-tags .badge'));

// Demande du 30 novembre 2026 : solos et duos déjà chantés par chaque
// chanteur de la ligne, le nombre sur la ligne et le détail (heure du
// dernier) au survol ; rien pour qui n'a encore rien chanté. Le 1er décembre :
// la durée écoulée depuis (« il y a 35 min »), et le même détail au téléphone,
// sans survol, en tête du menu ⋯ de la ligne.
test('file du bar : solos et duos déjà chantés, heure et durée du dernier, au survol et dans le menu ⋯', async () => {
  const world = queueWorld();
  // Horloge du serveur au début d'une minute : durées exactes.
  const now = Math.floor(Date.now() / 60000) * 60000;
  world.now = now;
  const soloAt = now - 3600000, duoAt = now - 1230000;
  world.people.find(p => p.id === 'alice').stages = { solo: 2, duo: 1, soloAt, duoAt };
  world.people.find(p => p.id === 'bruno').stages = { solo: 1, duo: 0, soloAt, duoAt: null };
  world.queue[2].ids = ['bruno']; // envoi en cours, sans action
  const page = await openPage({ world });
  const lines = rows(page);
  // Demande du 18 décembre 2026 : les badges ont leur propre case de la ligne,
  // sous le nom à partir de 651 px (app.css), et non plus le bout de la
  // cellule du nom, où ils étaient coupés (« Premier passage » réduit à « Pr »).
  for (const line of lines) {
    assert.equal(line.querySelector('.person-cell .queue-tags'), null, 'badges hors de la cellule du nom');
    assert.ok(line.children.includes(line.querySelector('.queue-tags')), 'badges dans une case de la ligne');
  }
  const stage = line => line.querySelector('.queue-tags .badge.stage-count');
  assert.equal(stage(lines[0]).textContent, 'S2 D1');
  assert.equal(stage(lines[0]).title,
    `Alice : 2 solos (dernier à ${hhmm(soloAt)}, il y a 1 h 00) · 1 duo (dernier à ${hhmm(duoAt)}, il y a 20 min)`);
  assert.equal(stage(lines[0]).getAttribute('aria-label'), null, 'le détail n’est lu qu’une fois (title)');
  // Le badge, en fin de ligne, peut être coupé : le prénom donne le même
  // détail au survol, bouton du repère (Alice) ou prénom seul (Bruno) ; la
  // bulle du repère garde sa taille.
  assert.equal(lines[0].querySelector('.person').getAttribute('title'), stage(lines[0]).title);
  assert.equal(lines[0].querySelector('.note-pop').textContent, 't-shirt rouge', 'bulle du repère inchangée');
  const bruno = lines.find(line => line.querySelector('.person')?.textContent === 'Bruno' && stage(line));
  assert.equal(bruno.querySelector('.person').getAttribute('title'), `Bruno\n${stage(bruno).title}`);
  assert.equal(stage(lines[4]).textContent, 'S2 D1 / S0 D0', 'un duo montre ses deux chanteurs');
  assert.equal(stage(lines[4]).title.split('\n')[1], 'Dora : 0 solo · 0 duo');
  assert.equal(stage(lines[1]), null, 'Dora seule n’a encore rien chanté : pas de repère');
  // Menu ⋯ (téléphone et tablette, sans survol) : le toucher ouvre le même
  // détail sous la ligne, sur toute sa largeur, une ligne par chanteur ; le
  // menu garde ses seules actions (relecture du 2 décembre 2026 : dans le
  // menu, le détail tenait dans 48 px et le menu passait sous les onglets).
  // Une ligne sans action a quand même son ⋯.
  const info = line => line.querySelector('.row-info');
  assert.ok(!info(lines[0]), 'menu fermé : pas de détail dans la ligne');
  const actionsOf = line => line.querySelector('.queue-actions').children.filter(child => typeof child !== 'string');
  assert.deepEqual(actionsOf(lines[0]).map(child => child.tagName), ['BUTTON'], 'le menu garde la seule action « Retirer »');
  await page.click(lines[0].querySelector('.row-menu-toggle'));
  let open = rows(page)[0];
  assert.ok(open.querySelector('.row-actions').classList.contains('open'), 'le menu ⋯ s’ouvre au toucher');
  assert.ok(info(open)?.parent === open, 'détail sous la ligne, hors du menu');
  assert.equal(info(open).textContent, stage(open).title);
  await page.click(rows(page)[4].querySelector('.row-menu-toggle'));
  assert.equal(info(rows(page)[4]).querySelectorAll('br').length, 1, 'un duo : une ligne par chanteur');
  assert.ok(!info(rows(page)[0]), 'un seul détail ouvert à la fois');
  assert.equal(rows(page)[1].querySelector('.row-menu-toggle')?.getAttribute('aria-label'), 'Actions pour Dora');
  assert.equal(rows(page)[2].querySelector('.row-menu-toggle').getAttribute('aria-label'), 'Solos et duos pour Bruno');
  await page.click(rows(page)[2].querySelector('.row-menu-toggle'));
  open = rows(page)[2];
  assert.match(info(open).textContent, /^Bruno : 1 solo \(dernier à \d\d:\d\d, il y a 1 h 00\) · 0 duo$/);
  assert.equal(actionsOf(open).length, 0, 'ligne sans action : menu vide, caché');
});

test('file du bar : statuts, badges, doublons, repères et séparateur de fermeture', async () => {
  const world = queueWorld();
  const closing = world.closing;
  const page = await openPage({ world });
  assert.equal(page.$('qn').textContent, '8');
  assert.equal(page.$('queueEmpty').hidden, true);
  const lines = rows(page);
  assert.equal(lines.length, 8);
  assert.deepEqual(badges(lines[0]), ['Dans KaraFun · Je suis là attendu']);
  assert.deepEqual(badges(lines[1]), ['Dans KaraFun', 'Prochain confirmé']);
  assert.deepEqual(badges(lines[2]), ['Envoi']);
  assert.deepEqual(badges(lines[3]), ['À venir', 'Placé par le bar', 'Premier passage']);
  assert.match(lines[3].querySelectorAll('.queue-tags .badge')[1].title, /ni un titre ajouté, ni une arrivée, ni le calcul ne passent devant/,
    'la ligne placée par le bar dit qu’elle garde sa place');
  assert.deepEqual(badges(lines[4]), ['À venir', 'Duo', 'Absent ×2']);
  assert.deepEqual(badges(lines[5]), ['Je suis là attendu', 'Pas prêt']);
  assert.deepEqual(badges(lines[6]), ['Titre suivant']);
  assert.deepEqual(badges(lines[7]), ['Ajouté dans KaraFun']);
  // Doublons : chanté récemment, déjà prévu plus haut, prévu plus bas.
  const repeat = line => line.querySelector('.badge.repeat');
  assert.equal(repeat(lines[3]), null);
  assert.equal(repeat(lines[4]).textContent, `⚠ Chanté ${hhmm(world.queue[4].repeat.playedAt)}`);
  assert.equal(repeat(lines[4]).title, `Titre en double : chanté à ${hhmm(world.queue[4].repeat.playedAt)}`);
  assert.equal(repeat(lines[5]).textContent, '⚠ Doublon n°4');
  assert.equal(repeat(lines[5]).title, 'Titre en double : déjà prévu en n°4 ; aussi prévu en n°9');
  assert.equal(repeat(lines[6]).textContent, '⚠ Aussi n°8');
  // Actions : priorité seulement à partir du deuxième titre prévu, rien pour un titre manuel.
  const actions = line => texts(line.querySelectorAll('.queue-actions button'));
  assert.deepEqual(actions(lines[0]), ['Retirer'], 'un titre de la file dans KaraFun se retire de KaraFun');
  assert.deepEqual(actions(lines[2]), []);
  assert.deepEqual(actions(lines[3]), ['Réglages', 'Retirer'], 'le premier prévu n’a pas besoin de priorité');
  assert.deepEqual(actions(lines[4]), ['Priorité', 'Réglages', 'Retirer']);
  assert.deepEqual(actions(lines[6]), ['Réglages', 'Retirer'], 'un titre supplémentaire n’est pas encore déplaçable, mais se règle et se retire déjà');
  assert.equal(lines[6].querySelector('.drag-handle').disabled, true);
  assert.equal(lines[7].querySelector('[data-pick]'), null, 'un titre ajouté à la main dans KaraFun ne se sélectionne pas');
  assert.equal(lines[2].querySelector('.eta').textContent, '—', 'heure inconnue');
  assert.equal(lines[0].querySelector('.eta').textContent, hhmm(world.queue[0].eta));
  assert.equal(lines[3].querySelector('.song-cell').title, 'Chanson A — Groupe');
  // Séparateur de fermeture : une seule fois, juste avant le premier titre d'après l'heure.
  const separators = page.all('qBody', '.queue-closing');
  assert.equal(separators.length, 1);
  assert.equal(separators[0].textContent,
    `— Fermeture à ${hhmm(world.closing.at)} : les titres ci-dessous ne passeront probablement pas —`);
  const order = page.$('qBody').children.filter(child => child instanceof El);
  assert.equal(order.indexOf(separators[0]) + 1, order.indexOf(lines[5]), 'le séparateur précède le premier titre trop tard');
  // Repère privé : seulement pour les chanteurs qui en ont un, préfixé par le prénom dans un duo.
  assert.equal(lines[0].querySelector('.note-pop').textContent, 't-shirt rouge');
  assert.equal(lines[4].querySelector('.note-pop').textContent, 'Alice : t-shirt rouge');
  assert.equal(lines[3].querySelector('.note-pop'), null);
  // Afficher le repère au toucher : reste ouvert au rafraîchissement, se ferme ailleurs.
  const toggle = lines[4].querySelector('[data-note-toggle]');
  await page.click(toggle);
  assert.ok(lines[4].querySelector('.person-cell').classList.contains('show-note'));
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  await page.poll();
  const reopened = rows(page)[4].querySelector('.person-cell');
  assert.ok(reopened.classList.contains('show-note'), 'le repère ouvert le reste au rafraîchissement');
  await page.click(rows(page)[0].querySelector('[data-note-toggle]'));
  assert.ok(!reopened.classList.contains('show-note'), 'un seul repère ouvert à la fois');
  assert.ok(rows(page)[0].querySelector('.person-cell').classList.contains('show-note'));
  await page.click(rows(page)[0].querySelector('[data-note-toggle]'));
  assert.ok(!rows(page)[0].querySelector('.person-cell').classList.contains('show-note'), 'second appui : refermé');
  await page.click(rows(page)[4].querySelector('[data-note-toggle]'));
  await page.click(page.$('queueHint'));
  assert.ok(!rows(page)[4].querySelector('.person-cell').classList.contains('show-note'), 'un appui ailleurs le referme');
  await page.poll();
  assert.ok(!rows(page)[4].querySelector('.person-cell').classList.contains('show-note'));

  // Fermeture : texte du bar selon la situation.
  assert.equal(page.$('closingPill').textContent, `Fermeture ${hhmm(world.closing.at)}`);
  assert.equal(page.$('closingPill').className, 'pill ok');
  assert.equal(page.$('closingText').textContent, `5 titres passeront avant ${hhmm(world.closing.at)}, 2 après : ils ne seront pas lancés (réordonne, ou décale l’heure). Il reste de la place avant la fermeture.`);
  const at = new Date(world.closing.at);
  assert.equal(page.$('closingTime').value, `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`);
  assert.equal(page.$('closingClear').disabled, false);
  await page.update({ closing: { ...closing, full: true, fitCount: 1, afterCount: 1 } });
  assert.equal(page.$('closingPill').className, 'pill warn');
  assert.equal(page.$('closingText').textContent, `1 titre passera avant ${hhmm(world.closing.at)}, 1 après : il ne sera pas lancé (réordonne, ou décale l’heure). File complète jusqu’à la fermeture : les clients peuvent encore ajouter des titres, la rotation décide qui passe avant l’heure.`);
  await page.update({ closing: { ...closing, passed: true, afterCount: 0 } });
  assert.equal(page.$('closingPill').textContent, 'Fermeture atteinte');
  assert.equal(page.$('closingText').textContent, `Heure de fermeture passée (${hhmm(world.closing.at)}) : plus aucun titre n’est envoyé ni lancé automatiquement. Décale l’heure pour une dernière chanson.`,
    'heure passée : pas de « passeront avant » une heure déjà dépassée');
  page.$('closingTime').focus();
  page.$('closingTime').value = '23:55';
  await page.update({ closing: null });
  assert.equal(page.$('closingTime').value, '23:55', 'l’heure en cours de saisie n’est pas écrasée');
  page.doc.activeElement = null;
  await page.poll();
  assert.equal(page.$('closingPill').textContent, 'Pas d’heure');
  assert.equal(page.$('closingText').textContent, 'Aucune heure annoncée : les clients ajoutent des titres librement.');
  assert.equal(page.$('closingTime').value, '');
  assert.equal(page.$('closingClear').disabled, true);
  assert.equal(page.all('qBody', '.queue-closing').length, 0, 'sans heure, pas de séparateur');
  await page.update({ queue: [] });
  assert.equal(page.$('queueEmpty').hidden, false);
  assert.equal(page.$('qn').textContent, '0');
});

// Une invitation de duo sans réponse ne retient plus le titre : il reste à
// sa place dans la file, marqué, et part en solo si personne n'a répondu.
test('file du bar : invitation de duo en attente marquée, plus de liste des duos sautés', async () => {
  const world = baseWorld();
  world.queue = [{ source: 'helper', id: 'alice', pos: 1, name: 'Alice', table: 'Table 1', ids: ['alice'],
    song: { title: 'Valse', artist: 'Strauss', entryId: 'e1', duet: { partnerName: 'Zoé', state: 'pending', kind: 'duo', seen: false } } },
  { source: 'helper', id: 'bruno', pos: 2, name: 'Bruno', table: 'Table 2', ids: ['bruno'], song: { title: 'Rock', entryId: 'e2' } }];
  world.next = world.queue[0];
  const page = await openPage({ world });
  assert.match(page.$('next').textContent, /Invitation en attente.*Valse/s, 'Scène : « Ensuite » porte le repère');
  const lines = rows(page);
  assert.deepEqual(badges(lines[0]), ['À venir', 'Invitation en attente']);
  assert.equal(lines[0].querySelector('.badge.invite').title,
    'Duo proposé à Zoé (pas encore vue) : sans réponse à son tour, le titre part en solo dans KaraFun.');
  assert.deepEqual(badges(lines[1]), ['À venir']);
  world.queue[0].song.duet.seen = true;
  await page.update({ queue: world.queue });
  assert.equal(rows(page)[0].querySelector('.badge.invite').title,
    'Duo proposé à Zoé : sans réponse à son tour, le titre part en solo dans KaraFun.');
  // En cours d'envoi : le titre part en solo, l'invitation expire à l'accusé.
  await page.update({ queue: [{ ...world.queue[0], source: 'envoi', id: undefined }] });
  assert.deepEqual(badges(rows(page)[0]), ['Envoi']);
  assert.ok(!/blockedBox|Duos en attente d’accord/.test(html), 'plus de liste « Duos en attente d’accord »');
});

// Décision du gérant du 26 octobre : un titre de la file déjà chargé dans
// KaraFun (pas sur scène) ; « Priorité » demande s'il faut faire passer la
// personne avant lui. Avant : il sort de KaraFun et repasse juste après elle.
// Juste après : comme avant, et la page le dit. Annuler : rien ne change.
test('file du bar : « Priorité » avec un titre déjà chargé dans KaraFun propose de passer avant lui', async () => {
  const world = baseWorld();
  world.queue = [
    { source: 'karafun', ours: true, queueId: 'kf-9', pos: 1, singer: 'Bruno', ids: ['bruno'], title: 'Titre chargé' },
    { source: 'helper', id: 'chloe', pos: 2, name: 'Chloé', table: 'Table 2', ids: ['chloe'], song: { title: 'Valse', entryId: 'e1' } },
    { source: 'helper', id: 'duo1', pos: 3, name: 'Alice & Bruno', table: 'Table 1', ids: ['alice', 'bruno'], kind: 'duo', song: { title: 'Duo', entryId: 'e2' } },
    { source: 'helper', id: 'dora', pos: 4, name: 'Dora', table: 'En solo', ids: ['dora'], song: { title: 'Rock', entryId: 'e3' } },
  ];
  // Bruno chante dans les deux passages : le serveur ne propose pas le retrait au duo.
  world.priorityPull = { queueId: 'kf-9', title: 'Titre chargé', name: 'Bruno', ids: ['bruno'], lineIds: ['chloe', 'dora'] };
  const page = await openPage({ world, dialogFocus: true });
  const line = index => rows(page)[index];
  const urgent = index => line(index).querySelector('[data-urgent]');
  const dialog = page.$('priorityDialog');
  assert.ok(urgent(1), 'le premier passage libre peut aussi passer avant le titre chargé');
  assert.equal(urgent(1).title, 'Faire passer dès que possible ; propose de passer avant « Titre chargé », déjà chargé dans KaraFun');

  // La question : trois choix, le focus sur son titre (rien n'est choisi d'avance).
  await page.click(urgent(3));
  assert.equal(dialog.open, true);
  assert.equal(page.doc.activeElement, page.$('priorityTitle'), 'le focus va au titre de la question, pas à un bouton');
  assert.equal(page.$('priorityTitle').textContent, 'Faire passer Dora avant « Titre chargé » ?');
  assert.equal(page.$('priorityHelp').textContent, '« Titre chargé » est déjà chargé dans KaraFun. Avant lui : il sort de KaraFun et repasse juste après Dora, ' +
    'sans perdre son tour. Juste après lui : rien ne sort de KaraFun.');
  assert.deepEqual(texts([page.$('priorityBefore'), page.$('priorityAfter'), page.$('priorityCancel')]),
    ['Avant « Titre chargé »', 'Juste après « Titre chargé »', 'Annuler']);
  assert.equal(page.$('priorityAfter').hidden, false);
  assert.deepEqual(page.confirms, [], 'plus de confirm() du navigateur');

  // Avant : le titre chargé sort de KaraFun.
  page.replies['/api/staff/move'] = { ok: true, message: '« Titre chargé » sort de KaraFun : Dora passe d’abord, « Titre chargé » juste après.' };
  await page.click(page.$('priorityBefore'));
  assert.equal(dialog.open, false);
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'dora', toIndex: 0, priority: true, pullLoaded: true, queueId: 'kf-9' });
  assert.equal(page.toast().text, '« Titre chargé » sort de KaraFun : Dora passe d’abord, « Titre chargé » juste après.');

  // Juste après : priorité juste après le titre chargé, comme avant.
  delete page.replies['/api/staff/move'];
  await page.click(urgent(3));
  await page.click(page.$('priorityAfter'));
  assert.equal(dialog.open, false);
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'dora', toIndex: 0, priority: true });
  assert.equal(page.toast().text, 'Dora passe juste après « Titre chargé », déjà chargé dans KaraFun');
  // Le premier passage libre y est déjà : seulement Avant ou Annuler.
  const posts = page.posts.length;
  await page.click(urgent(1));
  assert.equal(page.$('priorityHelp').textContent, '« Titre chargé » est déjà chargé dans KaraFun. Avant lui : il sort de KaraFun et repasse juste après Chloé, ' +
    'sans perdre son tour. Sans retrait, Chloé passe déjà juste après lui.');
  assert.equal(page.$('priorityAfter').hidden, true, 'rien à changer sans retrait');
  await page.click(page.$('priorityCancel'));
  assert.equal(page.posts.length, posts, 'rien n’est envoyé');
  await page.click(urgent(1));
  await page.click(page.$('priorityBefore'));
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'chloe', toIndex: 0, priority: true, pullLoaded: true, queueId: 'kf-9' });

  // Bruno chante dans les deux passages : pas de question, priorité ordinaire.
  await page.click(urgent(2));
  assert.equal(dialog.open, false);
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'duo1', toIndex: 0, priority: true });

  // Le titre a commencé pendant la question : le refus du serveur s'affiche.
  page.replies['/api/staff/move'] = { status: 400, error: '« Titre chargé » a commencé pendant ta confirmation : rien n’a été retiré de KaraFun ni avancé. Touche de nouveau « Priorité » pour faire passer Dora juste après.' };
  await page.click(urgent(3));
  await page.click(page.$('priorityBefore'));
  assert.deepEqual(page.toast(), { text: '« Titre chargé » a commencé pendant ta confirmation : rien n’a été retiré de KaraFun ni avancé. Touche de nouveau « Priorité » pour faire passer Dora juste après.', bad: true });

  // Dora chante le titre en cours : le serveur ne propose plus le retrait pour
  // elle (elle chanterait deux fois de suite) ; pas de question.
  delete page.replies['/api/staff/move'];
  await page.update({ priorityPull: { ...world.priorityPull, lineIds: ['chloe'] } });
  assert.equal(urgent(3).title, 'Faire passer dès que possible, après les titres déjà chargés dans KaraFun');
  await page.click(urgent(3));
  assert.equal(dialog.open, false);
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'dora', toIndex: 0, priority: true });

  // Pendant le retrait, puis titre revenu juste après la priorité.
  await page.update({ priorityPull: null, queue: [
    { ...world.queue[0], leaving: 'priority' },
    { source: 'helper', id: 'dora', pos: 2, name: 'Dora', ids: ['dora'], guaranteed: true, song: { title: 'Rock', entryId: 'e3' } },
    { source: 'helper', id: 'bruno', pos: 3, name: 'Bruno', ids: ['bruno'], afterPriority: true, song: { title: 'Titre chargé', entryId: 'e4' } },
  ] });
  assert.deepEqual(badges(line(0)), ['Sort de KaraFun']);
  assert.deepEqual(badges(line(2)), ['À venir', 'Après la priorité']);
  assert.equal(line(2).querySelector('.queue-tags .badge.wait').title,
    'Retiré de KaraFun pour une priorité donnée par le bar : ce titre passe juste après elle, sans perdre son tour ; si elle ne tient plus, il reprend sa place');
  assert.equal(urgent(1), null, 'plus de question une fois le titre sorti : le premier passage libre n’a plus de « Priorité »');
});

// Relecture (passe 13) : un duo à qui le retrait est proposé. La question et
// ses messages de repli disent « passent », comme le serveur.
test('file du bar : « Priorité » d’un duo avant un titre chargé, au pluriel', async () => {
  const world = baseWorld();
  world.queue = [
    { source: 'karafun', ours: true, queueId: 'kf-9', pos: 1, singer: 'Bruno', ids: ['bruno'], title: 'Titre chargé' },
    { source: 'helper', id: 'duo1', pos: 2, name: 'Alice & Chloé', table: 'Table 1', ids: ['alice', 'chloe'], kind: 'duo', song: { title: 'Duo', entryId: 'e2' } },
    { source: 'helper', id: 'dora', pos: 3, name: 'Dora', table: 'En solo', ids: ['dora'], song: { title: 'Rock', entryId: 'e3' } },
  ];
  world.priorityPull = { queueId: 'kf-9', title: 'Titre chargé', name: 'Bruno', ids: ['bruno'], lineIds: ['duo1', 'dora'] };
  const page = await openPage({ world, dialogFocus: true });
  const urgent = index => rows(page)[index].querySelector('[data-urgent]');
  await page.click(urgent(1));
  assert.equal(page.$('priorityHelp').textContent, '« Titre chargé » est déjà chargé dans KaraFun. Avant lui : il sort de KaraFun et repasse juste après Alice & Chloé, ' +
    'sans perdre son tour. Sans retrait, Alice & Chloé passent déjà juste après lui.');
  await page.click(page.$('priorityBefore'));
  assert.equal(page.toast().text, '« Titre chargé » sort de KaraFun : Alice & Chloé passent d’abord');
});

// Relecture : la question était un confirm() du navigateur dont « Annuler »
// (et Échap) faisait passer la personne juste après le titre chargé : le bar
// ne pouvait pas renoncer. Trois choix dans une fenêtre de la page ; Annuler,
// Échap et Retour n'envoient rien.
test('file du bar : « Priorité » avant un titre chargé, Annuler, Échap et Retour ne changent rien', async () => {
  const world = baseWorld();
  world.queue = [
    { source: 'karafun', ours: true, queueId: 'kf-9', pos: 1, singer: 'Bruno', ids: ['bruno'], title: 'Titre chargé' },
    { source: 'helper', id: 'chloe', pos: 2, name: 'Chloé', table: 'Table 2', ids: ['chloe'], song: { title: 'Valse', entryId: 'e1' } },
    { source: 'helper', id: 'dora', pos: 3, name: 'Dora', table: 'En solo', ids: ['dora'], song: { title: 'Rock', entryId: 'e3' } },
  ];
  world.priorityPull = { queueId: 'kf-9', title: 'Titre chargé', name: 'Bruno', ids: ['bruno'], lineIds: ['chloe', 'dora'] };
  const page = await openPage({ world });
  const urgent = index => rows(page)[index].querySelector('[data-urgent]');
  page.confirmAnswer = false; // l'ancienne question du navigateur : « Annuler »
  await page.click(urgent(2));
  const dialog = page.doc.getElementById('priorityDialog');
  if (dialog?.open) await page.click(page.$('priorityCancel'));
  assert.deepEqual(page.postsTo('/api/staff/move'), [], 'Annuler n’envoie aucun déplacement');
  assert.ok(dialog, 'la question est une fenêtre de la page');
  assert.equal(dialog.open, false, 'Annuler ferme la question');
  assert.deepEqual(page.confirms, [], 'plus de confirm() du navigateur');
  // Échap (la fenêtre se ferme d'elle-même) et Retour du téléphone : rien non plus.
  await page.click(urgent(2));
  assert.equal(dialog.open, true);
  dialog.close();
  await page.flush();
  await page.click(urgent(2));
  assert.equal(dialog.open, true);
  await page.back();
  assert.equal(dialog.open, false, 'Retour ferme la question');
  // Le premier passage libre aussi : Annuler ne change rien.
  await page.click(urgent(1));
  await page.click(page.$('priorityCancel'));
  assert.deepEqual(page.postsTo('/api/staff/move'), [], 'aucune priorité envoyée');
  // Une réponse donnée après Annuler ne repart pas : seul un nouveau « Priorité » compte.
  page.$('priorityBefore').click();
  await page.flush();
  assert.deepEqual(page.postsTo('/api/staff/move'), []);

  // Au téléphone, depuis le menu ⋯ : le menu se ferme, la question prend son
  // étape d'historique, et Retour la ferme sans quitter l'onglet File.
  await page.click(page.doc.body.querySelector('[data-tab-btn="file"]'));
  const steps = page.history.length;
  await page.click(rows(page)[2].querySelector('[data-row-menu]'));
  assert.equal(page.history.length, steps + 1);
  await page.click(urgent(2));
  assert.equal(dialog.open, true);
  assert.equal(page.all('qBody', '.row-actions.open').length, 0, 'le menu ⋯ se ferme');
  assert.equal(page.history.length, steps + 1, 'une seule étape : celle de la question');
  await page.back();
  assert.equal(dialog.open, false);
  assert.equal(page.doc.body.dataset.tab, 'file', 'Retour ne quitte pas l’onglet');
  assert.equal(page.history.length, steps);
  assert.deepEqual(page.postsTo('/api/staff/move'), [], 'toujours rien d’envoyé');
});

// Relecture : la page avait sa propre copie de la règle du retrait, sans deux
// refus du serveur (titre passé faute de « Je suis là », invitée du duo d'un
// autre repoussé par « Pas prêt ») ; elle proposait un retrait sûr d'être
// refusé. Elle suit maintenant la liste du serveur (priorityPull.lineIds).
test('file du bar : « Priorité » ne propose le retrait qu’aux lignes que le serveur accepte', async () => {
  const world = baseWorld();
  world.queue = [
    { source: 'karafun', ours: true, queueId: 'kf-9', pos: 1, singer: 'Bruno', ids: ['bruno'], title: 'Titre chargé' },
    { source: 'helper', id: 'chloe', pos: 2, name: 'Chloé', table: 'Table 2', ids: ['chloe'], song: { title: 'Valse', entryId: 'e1' } },
    { source: 'helper', id: 'dora', pos: 3, name: 'Dora', table: 'En solo', ids: ['dora'], presenceSkips: 1, song: { title: 'Rock', entryId: 'e3' } },
  ];
  // Dora a manqué « Je suis là » : le serveur refuserait le retrait pour elle.
  world.priorityPull = { queueId: 'kf-9', title: 'Titre chargé', name: 'Bruno', ids: ['bruno'], lineIds: ['chloe'] };
  const page = await openPage({ world });
  const urgent = index => rows(page)[index].querySelector('[data-urgent]');
  assert.equal(urgent(2).title, 'Faire passer dès que possible, après les titres déjà chargés dans KaraFun');
  await page.click(urgent(2));
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'dora', toIndex: 0, priority: true },
    'priorité sans retrait, sans question');
  assert.equal(page.confirms.length, 0);
  assert.equal(page.doc.getElementById('priorityDialog')?.open ?? false, false, 'aucune question à Dora');
  // Le premier passage libre refusé par le serveur : pas de « Priorité » du tout.
  assert.ok(urgent(1), 'Chloé peut passer avant le titre chargé');
  await page.update({ priorityPull: { ...world.priorityPull, lineIds: [] } });
  assert.equal(urgent(1), null, 'Chloé passe déjà juste après le titre chargé, rien d’autre à proposer');
  // Ancien serveur sans liste : aucune ligne ne se voit proposer le retrait.
  await page.update({ priorityPull: { queueId: 'kf-9', title: 'Titre chargé', name: 'Bruno', ids: ['bruno'] } });
  assert.equal(urgent(1), null);
});

test('file du bar : retirer, priorité, sélection multiple et retrait groupé', async () => {
  const page = await openPage({ world: queueWorld() });
  const line = index => rows(page)[index];
  page.confirmAnswer = false;
  await page.click(line(3).querySelector('[data-rm]'));
  await page.click(line(0).querySelector('[data-kfrm]'));
  assert.equal(page.posts.length, 0, 'retraits annulés : rien n’est envoyé');
  page.confirmAnswer = true;
  await page.click(line(3).querySelector('[data-rm]'));
  assert.deepEqual(page.lastPost('/api/staff/remove').body, { personId: 'bruno' });
  assert.equal(page.toast().text, 'Chanson retirée');
  await page.click(line(0).querySelector('[data-kfrm]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'remove', queueId: 'kf-1' });
  assert.equal(page.toast().text, 'Chanson retirée de KaraFun');
  await page.click(line(4).querySelector('[data-urgent]'));
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'duo1', toIndex: 0, priority: true });
  assert.equal(page.toast().text, 'Passage avancé au plus tôt après les titres déjà dans KaraFun');
  assert.ok(!page.confirms.some(text => /^Faire passer/.test(text)), 'sans titre à retirer, aucune question');

  // Sélection d'une ligne, puis de toutes.
  assert.equal(page.$('removeSelected').disabled, true);
  await page.change(line(3).querySelector('[data-pick]'), true);
  assert.equal(page.$('removeSelected').disabled, false);
  assert.equal(page.$('removeSelected').textContent, 'Retirer la sélection (1)');
  assert.ok(line(3).classList.contains('picked'));
  assert.equal(line(3).querySelector('[data-pick]').checked, true, 'la case reste cochée après rafraîchissement');
  assert.equal(page.$('selectAllQueue').checked, false);
  await page.change(line(3).querySelector('[data-pick]'), false);
  assert.equal(page.$('removeSelected').disabled, true);
  assert.equal(page.$('removeSelected').textContent, 'Retirer la sélection');
  await page.change(page.$('selectAllQueue'), true);
  assert.equal(page.$('removeSelected').textContent, 'Retirer la sélection (6)', 'titres de la file et titres envoyés par la file');
  assert.equal(page.$('selectAllQueue').checked, true);
  page.confirmAnswer = false;
  await page.click(page.$('removeSelected'));
  assert.equal(page.postsTo('/api/staff/remove-many').length, 0);
  assert.match(page.confirms.at(-1), /Retirer les 6 titres sélectionnés/);
  page.confirmAnswer = true;
  await page.click(page.$('removeSelected'));
  assert.deepEqual(page.lastPost('/api/staff/remove-many').body, {
    items: [{ personId: 'bruno', entryId: 'e1' }, { personId: 'duo1', entryId: 'e2' }, { personId: 'chloe', entryId: null },
      { personId: 'bruno', entryId: 'e3' }],
    queueIds: ['kf-1', 'kf-2'] });
  assert.equal(page.$('removeSelected').disabled, true, 'sélection vidée après l’envoi');
  const count = page.posts.length;
  await page.click(page.$('removeSelected'));
  assert.equal(page.posts.length, count, 'sans sélection, le bouton ne fait rien');
  await page.change(page.$('selectAllQueue'), true);
  await page.change(page.$('selectAllQueue'), false);
  assert.equal(page.$('removeSelected').disabled, true, 'décocher « Tout » vide la sélection');
  // Une ligne sélectionnée qui disparaît de la file sort de la sélection.
  await page.change(line(4).querySelector('[data-pick]'), true);
  page.world.queue = page.world.queue.filter(q => q.id !== 'duo1');
  await page.poll();
  assert.equal(page.$('removeSelected').disabled, true);
});

test('file du bar : déplacer une ligne au toucher, par glisser-déposer et au doigt', async () => {
  const page = await openPage({ world: queueWorld() });
  const row = id => page.in('qBody', `[data-drag-id="${id}"]`);
  assert.deepEqual(page.all('qBody', '[data-drag-id]').map(r => [r.dataset.dragId, r.dataset.visibleIndex]),
    [['bruno', '0'], ['duo1', '1'], ['chloe', '2']], 'seuls les titres prévus sont déplaçables');
  // Poignée puis destination.
  await page.click(page.in('qBody', '[data-handle="bruno"]'));
  assert.match(page.$('queueHint').textContent, /^Touche maintenant la ligne/);
  assert.ok(row('bruno').classList.contains('move-selected'));
  await page.click(page.in('qBody', '[data-handle="bruno"]'));
  assert.match(page.$('queueHint').textContent, /^Pour déplacer une chanson/, 'retoucher la poignée annule');
  await page.click(page.in('qBody', '[data-handle="bruno"]'));
  await page.click(row('bruno'));
  assert.equal(page.postsTo('/api/staff/move').length, 0, 'toucher la même ligne annule sans envoi');
  assert.match(page.$('queueHint').textContent, /^Pour déplacer/);
  await page.click(row('chloe'));
  assert.equal(page.postsTo('/api/staff/move').length, 0, 'sans poignée choisie, toucher une ligne ne déplace rien');
  await page.click(page.in('qBody', '[data-handle="bruno"]'));
  await page.click(row('chloe'));
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'bruno', toIndex: 2 });
  assert.equal(page.toast().text, 'File réordonnée');

  // Glisser-déposer à la souris.
  const transfer = { setData(type, value) { this.data = value; } };
  dispatch(page.in('qBody', '[data-handle="chloe"]'), 'dragstart', { dataTransfer: transfer });
  assert.equal(transfer.effectAllowed, 'move');
  assert.equal(transfer.data, 'chloe');
  assert.ok(row('chloe').classList.contains('dragging'));
  const over = dispatch(row('duo1'), 'dragover', { dataTransfer: transfer });
  assert.equal(over.defaultPrevented, true, 'la ligne accepte le dépôt');
  assert.equal(transfer.dropEffect, 'move');
  assert.ok(row('duo1').classList.contains('drag-target'));
  dispatch(row('duo1'), 'drop', { dataTransfer: transfer });
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'chloe', toIndex: 1 });
  // Lâché sur sa propre ligne, ou abandonné : rien n'est envoyé.
  const count = page.postsTo('/api/staff/move').length;
  dispatch(page.in('qBody', '[data-handle="duo1"]'), 'dragstart', { dataTransfer: transfer });
  dispatch(row('duo1'), 'drop', { dataTransfer: transfer });
  dispatch(page.in('qBody', '[data-handle="bruno"]'), 'dragstart', { dataTransfer: transfer });
  dispatch(row('chloe'), 'dragover', { dataTransfer: transfer });
  dispatch(page.in('qBody', '[data-handle="bruno"]'), 'dragend');
  assert.ok(!row('bruno').classList.contains('dragging'));
  assert.equal(page.all('qBody', '.drag-target').length, 0);
  dispatch(row('chloe'), 'dragover', { dataTransfer: transfer });
  dispatch(row('chloe'), 'drop', { dataTransfer: transfer });
  await page.flush();
  assert.equal(page.postsTo('/api/staff/move').length, count);

  // Au doigt : la ligne la plus proche du doigt reçoit le titre.
  page.all('qBody', '[data-drag-id]').forEach((r, i) => { r.rect = { top: i * 50, height: 50 }; });
  const handle = page.in('qBody', '[data-handle="bruno"]');
  dispatch(handle, 'pointerdown', { pointerType: 'mouse', clientY: 0, pointerId: 1 });
  assert.equal(handle.capture, undefined, 'à la souris, le glisser-déposer natif suffit');
  dispatch(handle, 'pointerdown', { pointerType: 'touch', clientY: 25, pointerId: 3 });
  assert.equal(handle.capture, 3);
  dispatch(handle, 'pointermove', { clientY: 28 });
  assert.ok(!row('bruno').classList.contains('dragging'), 'un tremblement ne déplace rien');
  dispatch(handle, 'pointermove', { clientY: 130 });
  assert.ok(row('bruno').classList.contains('dragging'));
  assert.ok(row('chloe').classList.contains('drag-target'));
  // Pendant le geste, un rafraîchissement ne redessine pas la file.
  const before = page.$('qBody').innerHTML;
  page.world.queue[3].name = 'Bruno modifié';
  await page.poll();
  assert.equal(page.$('qBody').innerHTML, before);
  dispatch(handle, 'pointerup', { type: 'pointerup', clientY: 130 });
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/move').body, { personId: 'bruno', toIndex: 2 });
  // Le clic qui suit le geste n'arme pas un déplacement.
  dispatch(handle, 'click');
  assert.match(page.$('queueHint').textContent, /^Pour déplacer/);
  // Geste interrompu : la file est rechargée, rien n'est envoyé.
  const moves = page.postsTo('/api/staff/move').length;
  const fetches = page.fetches.length;
  const second = page.in('qBody', '[data-handle="duo1"]');
  page.all('qBody', '[data-drag-id]').forEach((r, i) => { r.rect = { top: i * 50, height: 50 }; });
  dispatch(second, 'pointerdown', { pointerType: 'touch', clientY: 75, pointerId: 4 });
  dispatch(second, 'pointermove', { clientY: 10 });
  dispatch(second, 'pointercancel', { type: 'pointercancel' });
  await page.flush();
  assert.equal(page.postsTo('/api/staff/move').length, moves);
  assert.ok(page.fetches.length > fetches, 'la file est rechargée après un geste interrompu');
  // Appui sans mouvement : ni envoi ni rechargement.
  const third = page.in('qBody', '[data-handle="chloe"]');
  const quiet = page.fetches.length;
  dispatch(third, 'pointerdown', { pointerType: 'touch', clientY: 125, pointerId: 5 });
  dispatch(third, 'pointerup', { type: 'pointerup', clientY: 126 });
  await page.flush();
  assert.equal(page.fetches.length, quiet);
  assert.equal(page.postsTo('/api/staff/move').length, moves);
});

test('sur scène : derniers passages, repère, départ et vidage de l’historique', async () => {
  const world = baseWorld();
  const at = Date.now() - 600000;
  world.stageHistory = [
    { onStage: true, title: 'En cours', artist: 'Groupe', people: [
      { id: 'alice', name: 'Alice', table: 'Table 1', active: true, privateNote: 't-shirt rouge' }] },
    { onStage: false, at, title: 'Fini', people: [
      { id: 'chloe', name: 'Chloé', table: 'Table 2', active: false },
      { id: 'dora', name: 'Dora', table: 'En solo', individual: true, active: true, photoUrl: '/photo/dora.jpg' },
      { id: 'eve', name: 'Eve', table: 'En solo', individual: true, active: false }] },
  ];
  const history = world.stageHistory;
  const page = await openPage({ world });
  const items = page.all('stageHistory', '.stage-history-item');
  assert.equal(items.length, 2);
  assert.ok(items[0].classList.contains('on-stage'));
  assert.equal(items[0].querySelector('.stage-history-time').textContent, '🎤 En cours');
  assert.equal(items[1].querySelector('.stage-history-time').textContent, `${hhmm(at)}passé`);
  assert.match(items[0].textContent, /t-shirt rouge/);
  const person = id => page.in('stageHistory', `[data-history-person="${id}"]`);
  assert.match(person('chloe').textContent, /Table 2 · parti/);
  assert.equal(person('chloe').querySelector('[data-history-leave]'), null, 'une personne déjà partie ne se marque pas partie');
  assert.equal(person('dora').querySelector('img').src, '/photo/dora.jpg');
  assert.doesNotMatch(person('dora').textContent, /En solo/, 'un soliste : son prénom seul');
  assert.match(person('eve').textContent, /Eve\s*parti/, 'soliste parti : « parti » sans nom de groupe');
  assert.doesNotMatch(person('eve').textContent, /En solo|· parti/);
  assert.equal(page.$('clearStageHistory').disabled, false);

  // « Repère » ouvre l'écran Repères sur cette personne, prêt à écrire.
  await page.click(person('alice').querySelector('[data-history-note]'));
  assert.equal(page.doc.body.dataset.tab, 'reperes');
  assert.equal(page.$('identitySearch').value, 'Alice');
  assert.deepEqual(texts(page.all('identityBody', '.identity-who strong')), ['Alice']);
  assert.equal(page.doc.activeElement, page.in('identityBody', '[data-identity-person="alice"] [data-identity-note]'));
  page.doc.activeElement = null;
  const count = page.posts.length;
  page.confirmAnswer = false;
  await page.click(person('dora').querySelector('[data-history-leave]'));
  assert.equal(page.posts.length, count);
  assert.match(page.confirms.at(-1), /^Marquer Dora comme partie/);
  page.confirmAnswer = true;
  await page.click(person('dora').querySelector('[data-history-leave]'));
  assert.deepEqual(page.lastPost('/api/staff/person/leave').body, { personId: 'dora' });
  // Personne qui n'est plus inscrite : pas de fiche à ouvrir.
  page.world.stageHistory[1].people.push({ id: 'ancien', name: 'Ancien', table: 'Table 9', active: true });
  await page.poll();
  await page.click(person('ancien').querySelector('[data-history-note]'));
  assert.deepEqual(page.toast(), { text: 'Cette personne n’est plus inscrite.', bad: true });
  const total = page.posts.length;
  await page.click(page.$('stageHistory'));
  assert.equal(page.posts.length, total, 'un clic hors d’une personne ne fait rien');

  // Un bouton touché ne retient pas le rafraîchissement : seule une saisie le fait.
  person('alice').querySelector('[data-history-note]').focus();
  await page.update({ stageHistory: [] });
  assert.equal(page.$('stageHistory').textContent, 'Aucun passage pour le moment.');
  page.doc.activeElement = null;
  assert.equal(page.$('clearStageHistory').disabled, true, 'rien à vider');
  await page.update({ stageHistory: [history[0]] });
  assert.equal(page.$('clearStageHistory').disabled, true, 'le passage en cours ne se vide pas');
  await page.update({ stageHistory: history });
  page.confirmAnswer = false;
  await page.click(page.$('clearStageHistory'));
  assert.equal(page.postsTo('/api/staff/stage-history/clear').length, 0);
  page.confirmAnswer = true;
  await page.click(page.$('clearStageHistory'));
  assert.deepEqual(page.lastPost('/api/staff/stage-history/clear').body, {});
  assert.equal(page.toast().text, 'Derniers passages effacés');
});

test('en direct : duo noté, absent, relance, passer, lecture et envoi en cours', async () => {
  const world = baseWorld();
  world.stage = { ours: true, ids: ['alice'], queueId: 'q-live', kind: 'duo',
    singers: [{ name: 'Alice', table: 'Table 1' }, { name: 'Dora', individual: true }], song: { title: 'Ensemble' } };
  world.next = { ours: false, singer: 'Client', title: 'Manuel' };
  world.tracked = [{ queueId: 77, startedAt: Date.now() }, { queueId: 78, ids: ['bruno'], startedAt: null }];
  world.pending = { label: 'Bruno', title: 'Chanson A' };
  // QR ouvert sans prénom : jamais proposé comme partenaire (lot K).
  world.people.push({ id: 's9', name: 'Solo 9', tableId: 'Comptoir', active: true, nameRequired: true, songCount: 0, sung: 0 });
  const page = await openPage({ world });
  assert.match(page.$('stage').textContent, /Alice.*Table 1.*Dora.*Duo.*Ensemble.*Interprète inconnu/s);
  assert.doesNotMatch(page.$('stage').textContent, /En solo/, 'un soliste : son prénom, sans pastille');
  assert.equal(page.all('stage', '.live-table').length, 1, 'seule la table d’Alice a sa pastille');
  assert.match(page.$('next').textContent, /Client.*Ajouté dans KaraFun.*Manuel/s);
  assert.equal(page.$('pendingTxt').textContent, 'Envoi en cours à KaraFun : Bruno — Chanson A');

  // Duo improvisé : partenaire de la même table d'abord, personnes parties exclues.
  assert.equal(page.$('markDuoBox').hidden, false);
  assert.equal(page.$('markDuoBox').dataset.queueId, 'q-live');
  assert.deepEqual(page.all('markDuoPartner', 'optgroup').map(g => g.getAttribute('label')),
    ['Même table', 'Autres personnes']);
  assert.deepEqual(texts(page.$('markDuoPartner').options), ['Choisir…', 'Bruno — Table 1', 'Dora'], 'soliste : prénom seul ; « Solo 9 » exclu');
  assert.equal(page.$('markDuoPartner').value, '', 'personne n’est choisi d’avance');
  await page.click(page.$('markDuoBtn'));
  assert.equal(page.postsTo('/api/staff/duo-mark').length, 0, 'sans partenaire choisi, rien ne part');
  assert.deepEqual(page.toast(), { text: 'Choisis d’abord le second chanteur dans la liste.', bad: true });
  page.$('markDuoPartner').value = 'dora';
  page.confirmAnswer = false;
  await page.click(page.$('markDuoBtn'));
  assert.equal(page.postsTo('/api/staff/duo-mark').length, 0);
  assert.equal(page.confirms.at(-1), 'Noter Dora en duo avec Alice sur la chanson en cours ? Dora garde son tour.');
  page.confirmAnswer = true;
  await page.click(page.$('markDuoBtn'));
  assert.deepEqual(page.lastPost('/api/staff/duo-mark').body, { queueId: 'q-live', partnerId: 'dora' });
  assert.equal(page.toast().text, 'Duo comptabilisé');
  await page.update({ stage: { ...world.stage, ids: ['alice', 'dora'] } });
  assert.equal(page.$('markDuoBox').hidden, true, 'un duo déjà formé ne propose pas de second chanteur');
  await page.update({ stage: { ours: true, ids: ['bruno'], queueId: 'q2', title: 'Seul' }, people: [baseWorld().people[1]] });
  assert.equal(page.$('markDuoBox').hidden, true, 'personne d’autre : rien à noter');
  // Garde-fou : bouton atteint malgré tout (clavier, ancien affichage) sans titre ni partenaire.
  page.$('markDuoBox').dataset.queueId = '';
  page.$('markDuoPartner').innerHTML = '';
  const marks = page.postsTo('/api/staff/duo-mark').length;
  await page.click(page.$('markDuoBtn'));
  assert.equal(page.postsTo('/api/staff/duo-mark').length, marks, 'sans titre ni partenaire, rien n’est envoyé');
  page.world.people = baseWorld().people;

  // Absent : retire le prochain titre KaraFun pas encore commencé.
  assert.equal(page.$('absentBtn').hidden, false);
  assert.equal(page.$('absentBtn').dataset.qid, '78');
  await page.click(page.$('absentBtn'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'absent', queueId: 78 });
  assert.equal(page.toast().text, 'Retirée : la personne reprend la 4e place');
  page.$('absentBtn').dataset.qid = '999';
  const kf = page.postsTo('/api/staff/kf').length;
  await page.click(page.$('absentBtn'));
  assert.equal(page.postsTo('/api/staff/kf').length, kf, 'titre déjà parti : rien n’est envoyé');
  await page.update({ tracked: [{ queueId: 77, startedAt: Date.now() }] });
  assert.equal(page.$('absentBtn').hidden, true);

  // Relance, passer, lecture.
  assert.equal(page.$('restartBtn').disabled, false);
  page.confirmAnswer = false;
  await page.click(page.$('restartBtn'));
  await page.click(page.$('skipBtn'));
  assert.equal(page.postsTo('/api/staff/kf').length, kf, 'relance et passage annulés');
  page.confirmAnswer = true;
  await page.click(page.$('restartBtn'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'restart' });
  assert.equal(page.toast().text, 'Relance demandée à KaraFun');
  await page.click(page.$('skipBtn'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'next' });
  await page.click(page.$('playBtn'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'play' });
  await page.update({ restartRetryAt: Date.now() + 60000 });
  assert.equal(page.$('restartBtn').disabled, true);
  assert.equal(page.$('restartBtn').textContent, '⏮ Relance possible dans une minute');
  await page.update({ restartRetryAt: null, restarting: true });
  assert.equal(page.$('restartBtn').textContent, '⏮ Relance en cours…');
  await page.update({ restarting: false, stage: null, pending: null });
  assert.equal(page.$('restartBtn').disabled, true, 'rien sur scène : rien à relancer');
  assert.equal(page.$('stage').textContent, 'rien');
  assert.equal(page.$('pendingTxt').textContent, '');
});

test('fermeture du bar : rappel sur Scène, décaler et retirer l’heure', async () => {
  const page = await openPage();
  const field = page.$('closingTime');
  assert.equal(page.doc.getElementById('closingSave'), null, 'plus de bouton « Annoncer »');
  assert.equal(page.$('closingChip').hidden, true, 'sans heure, pas de rappel sur Scène');
  const at = new Date(); at.setHours(23, 30, 0, 0);
  await page.update({ closing: { at: at.getTime(), passed: false, full: false, fitCount: 3, afterCount: 0 } });
  assert.equal(field.value, '23:30');
  assert.equal(page.$('closingChip').hidden, false);
  assert.equal(page.$('closingChipText').textContent, 'Fermeture 23:30');
  const extend = page.doc.body.querySelector('[data-closing-extend="15"]');
  await page.click(extend);
  assert.deepEqual(page.lastPost('/api/staff/closing').body, { extendMin: 15 });
  assert.equal(page.toast().text, 'Fermeture décalée');
  await page.click(page.$('closingClear'));
  assert.deepEqual(page.lastPost('/api/staff/closing').body, { clear: true });
  assert.equal(page.toast().text, 'Heure de fermeture retirée');
  await page.update({ closing: null });
  assert.equal(field.value, '', 'heure retirée : le champ suit le serveur');
  assert.equal(page.$('closingClear').disabled, true, 'sans heure annoncée, rien à retirer');
});

test('fin de soirée : plus de bouton d’arrêt, suppression des tables et vidage de la file', async () => {
  const page = await openPage();
  // L'arrêt se fait depuis le PC (ARRETER.bat) : un téléphone ne peut plus couper la soirée.
  assert.equal(page.doc.getElementById('shutdownBtn'), null, 'plus de bouton « Arrêter la soirée »');
  assert.ok(!/Arrêter la soirée/.test(page.doc.body.textContent));

  // Suppression des tables.
  page.confirmAnswer = false;
  await page.click(page.$('clearTables'));
  assert.match(page.confirms.at(-1), /^Supprimer les 3 tables/);
  assert.equal(page.postsTo('/api/staff/tables-clear').length, 0);
  page.confirmAnswer = true;
  const loads = () => page.fetches.filter(f => f.url.startsWith('/api/staff/state')).length;
  let before = loads();
  await page.click(page.$('clearTables'));
  assert.deepEqual(page.lastPost('/api/staff/tables-clear').body, { confirmation: 'SUPPRIMER TOUTES LES TABLES' });
  assert.equal(page.toast().text, 'Toutes les tables sont effacées.');
  assert.ok(loads() > before, 'la page est rechargée après la suppression');
  // KaraFun absent : sa file n'a pas pu être vue, le bar la vérifie.
  for (const leftover of [{ karafunOffline: true }, { currentStillPlaying: true }, { otherKaraFunSongs: 2 }, { removalErrors: 1 }, { removalPending: 1 }]) {
    page.replies['/api/staff/tables-clear'] = leftover;
    await page.click(page.$('clearTables'));
    assert.equal(page.toast().text, 'Tables effacées. Vérifie et vide les titres restants dans KaraFun.', JSON.stringify(leftover));
  }
  page.replies['/api/staff/tables-clear'] = { status: 409, error: 'Envoi en cours, réessaie.' };
  await page.click(page.$('clearTables'));
  assert.deepEqual(page.toast(), { text: 'Envoi en cours, réessaie.', bad: true });
  const count = page.postsTo('/api/staff/tables-clear').length;
  await page.update({ tables: [] });
  await page.click(page.$('clearTables'));
  assert.deepEqual(page.toast(), { text: 'Aucune table à supprimer.', bad: false });
  assert.equal(page.postsTo('/api/staff/tables-clear').length, count);
  page.world.tables = baseWorld().tables;

  // Vidage de la file.
  page.confirmAnswer = false;
  await page.click(page.$('clearQueue'));
  assert.equal(page.postsTo('/api/staff/queue-clear').length, 0);
  page.confirmAnswer = true;
  before = loads();
  await page.click(page.$('clearQueue'));
  assert.deepEqual(page.lastPost('/api/staff/queue-clear').body, { confirmation: 'VIDER TOUTES LES CHANSONS' });
  assert.equal(page.toast().text, 'File vidée ; tables et chanteurs conservés.');
  assert.ok(loads() > before);
  page.replies['/api/staff/queue-clear'] = { awaitingKaraFun: true };
  await page.click(page.$('clearQueue'));
  assert.equal(page.toast().text, 'Retraits demandés. Vérifie que la file de KaraFun se vide avant de reprendre.');
  assert.doesNotMatch(page.confirms.at(-1), /n’est pas connecté/);
  // KaraFun déconnecté : la question et la réponse disent que rien n'y est encore retiré.
  await page.update({ kf: { ...page.world.kf, ready: false, connected: false } });
  page.replies['/api/staff/queue-clear'] = { awaitingKaraFun: true, karafunOffline: true };
  await page.click(page.$('clearQueue'));
  assert.match(page.confirms.at(-1), /KaraFun n’est pas connecté : sa file sera vidée dès sa connexion\.$/);
  assert.equal(page.toast().text, 'File vidée ici. KaraFun n’est pas connecté : sa file sera vidée dès sa connexion.');
  await page.update({ kf: baseWorld().kf });
  page.replies['/api/staff/queue-clear'] = { status: 500, error: 'KaraFun ne répond pas.' };
  await page.click(page.$('clearQueue'));
  assert.deepEqual(page.toast(), { text: 'KaraFun ne répond pas.', bad: true });

  // Envoi interrompu à vérifier.
  assert.equal(page.$('recoveryBox').hidden, true);
  await page.update({ recoveredPending: true });
  assert.equal(page.$('recoveryBox').hidden, false);
  await page.click(page.$('reconcilePending'));
  assert.deepEqual(page.lastPost('/api/staff/reconcile-pending').body, {});
  assert.equal(page.toast().text, 'File KaraFun vérifiée ; envoi repris');
});

test('changements manuels : annuler le dernier ou tous', async () => {
  const page = await openPage();
  const recalcs = () => page.postsTo('/api/staff/queue-recalculate').length;
  await page.click(page.$('recalculateQueue'));
  assert.equal(recalcs(), 0);
  assert.equal(page.confirms.length, 0, 'sans changement manuel, aucune question');
  await page.update({ manualChanges: [
    { id: 'second', kind: 'priority', name: 'Marine', from: 4, to: 1, at: Date.now(), canUndo: true },
    { id: 'first', kind: 'move', name: 'JP', from: 5, to: 2, at: Date.now(), canUndo: false }] });
  assert.match(page.$('manualHistoryList').textContent, /Annule d’abord le changement plus récent/);
  await page.click(page.in('manualHistoryList', '[data-manual-undo="second"]'));
  assert.deepEqual(page.lastPost('/api/staff/manual-change-undo').body, { id: 'second' });
  assert.equal(page.toast().text, 'Dernier changement annulé', 'sans message du serveur');
  // Le serveur dit ce que l'annulation a rendu : l'ordre d'avant, ou le
  // calcul pour cette ligne quand la file a changé depuis le geste.
  const rebased = 'Dernier changement annulé : la file a changé depuis, Marine retrouve sa place calculée';
  page.replies['/api/staff/manual-change-undo'] = { ok: true, exact: false, message: rebased };
  await page.click(page.in('manualHistoryList', '[data-manual-undo="second"]'));
  assert.equal(page.toast().text, rebased);
  page.confirmAnswer = false;
  await page.click(page.$('recalculateQueue'));
  assert.equal(page.confirms.at(-1), 'Annuler les 2 changements manuels ? Leurs lignes retrouvent le calcul ; les titres déjà dans KaraFun ne bougent pas.');
  assert.equal(recalcs(), 0);
  page.confirmAnswer = true;
  await page.click(page.$('recalculateQueue'));
  assert.deepEqual(page.lastPost('/api/staff/queue-recalculate').body, {});
  assert.equal(page.toast().text, 'Tous les changements manuels ont été annulés');
  // Le geste le plus récent s'annule toujours (retours du 23 octobre) :
  // plus de « La file a changé depuis : annulation indisponible ».
  await page.update({ manualChanges: [{ id: 'seul', kind: 'move', name: 'JP', from: 5, to: 2, at: Date.now(), canUndo: true }] });
  assert.ok(page.in('manualHistoryList', '[data-manual-undo="seul"]'));
  assert.doesNotMatch(page.$('manualHistoryList').textContent, /indisponible/);
  assert.equal(page.$('recalculateQueue').disabled, false);
  page.confirmAnswer = false;
  await page.click(page.$('recalculateQueue'));
  assert.equal(page.confirms.at(-1), 'Annuler le changement manuel ? Sa ligne retrouve le calcul ; les titres déjà dans KaraFun ne bougent pas.',
    'singulier pour un seul changement');
  assert.equal(recalcs(), 1);
  await page.update({ manualChanges: [] });
  assert.equal(page.$('recalculateQueue').disabled, true, 'rien à annuler');
});

test('tables : tuiles, QR en grand, création, détails enregistrés seuls, bonus et départ', async () => {
  const page = await openPage();
  const card = id => page.in('tBody', `[data-table-card="${id}"]`);
  assert.equal(page.$('tableName').placeholder, 'Table 3', 'prochain numéro libre proposé');
  assert.equal(card('1').querySelector('.occupancy').textContent, '2 actifs / 2 inscrits / 4 places');
  assert.equal(card('2').querySelector('.occupancy').textContent, '1 actif / 1 inscrit / 2 places');
  assert.equal(card('Comptoir').querySelector('.occupancy').textContent, '1 soliste');
  assert.ok(card('Comptoir').querySelector('[data-solo-invite]'), '« En solo » : QR individuel');
  assert.equal(card('2').querySelector('[data-table-qr]').disabled, true, 'table sans QR');
  assert.equal(card('2').querySelector('.table-tile-cta').textContent, 'QR indisponible');

  // QR en grand dans la page, pour le montrer aux clients.
  await page.click(card('1').querySelector('[data-table-qr]'));
  assert.equal(page.$('tableQrDialog').open, true);
  assert.equal(page.$('tableQrName').textContent, 'Table 1');
  assert.equal(page.$('tableQrImg').alt, 'QR code de Table 1');
  assert.equal(page.$('tableQrUrl').value, 'http://192.168.1.20:3000/t/1/abc');
  assert.equal(page.$('tableQrPage').href, 'http://192.168.1.20:3000/t/1/abc');
  await page.click(page.$('tableQrCopy'));
  assert.deepEqual(page.clipboard, ['http://192.168.1.20:3000/t/1/abc']);
  assert.equal(page.toast().text, 'Lien de la table copié');
  page.clipboardWorks = false;
  await page.click(page.$('tableQrCopy'));
  assert.equal(page.$('tableQrUrl').selectedAll, true);
  assert.deepEqual(page.toast(), { text: 'Sélectionne le lien pour le copier.', bad: true });
  page.clipboardWorks = true;
  page.world.tables[0].name = 'Terrasse';
  await page.poll();
  assert.equal(page.$('tableQrDialog').open, true, 'le rafraîchissement ne ferme pas le QR');
  assert.equal(page.$('tableQrName').textContent, 'Terrasse');
  page.world.tables[0].name = 'Table 1';
  await page.click(page.$('tableQrClose'));
  assert.equal(page.$('tableQrDialog').open, false);
  await page.click(card('1').querySelector('[data-table-qr]'));
  page.world.tables = baseWorld().tables.filter(t => t.id !== '1');
  await page.poll();
  assert.equal(page.$('tableQrDialog').open, false, 'table partie : son QR se ferme');
  page.world.tables = baseWorld().tables;
  await page.poll();

  // Création : numéro libre par défaut, validations locales.
  page.$('tableHeadcount').value = '4';
  await page.click(page.$('createTable'));
  assert.deepEqual(page.lastPost('/api/staff/table').body, { id: '3', headcount: 4 });
  assert.equal(page.toast().text, 'Table ajoutée');
  for (const [name, headcount, message] of [['1', '4', 'Cette table existe déjà.'], ['x'.repeat(21), '4', 'Le nom de table est trop long.'],
    ['Terrasse', '0', 'Indique entre 1 et 40 personnes.'], ['Terrasse', '41', 'Indique entre 1 et 40 personnes.'],
    ['Terrasse', '2.5', 'Indique entre 1 et 40 personnes.']]) {
    const count = page.posts.length;
    page.$('tableName').value = name; page.$('tableHeadcount').value = headcount;
    await page.click(page.$('createTable'));
    assert.deepEqual(page.toast(), { text: message, bad: true }, `${name} / ${headcount}`);
    assert.equal(page.posts.length, count);
  }
  page.$('tableName').value = ' Terrasse '; page.$('tableHeadcount').value = '6';
  await page.click(page.$('createTable'));
  assert.deepEqual(page.lastPost('/api/staff/table').body, { id: 'Terrasse', headcount: 6 });
  assert.equal(page.$('tableName').value, '', 'le champ est vidé après l’ajout');
  page.$('tableName').focus();
  await page.update({ tables: [...page.world.tables, { id: '3', name: 'Table 3', headcount: 4, activeCount: 0, count: 0 }], nextTableId: '4' });
  assert.equal(page.$('tableName').placeholder, 'Table 3', 'pendant la saisie, la suggestion ne bouge pas');
  page.doc.activeElement = null;
  await page.poll();
  assert.equal(page.$('tableName').placeholder, 'Table 4');
  page.world.tables = Array.from({ length: 60 }, (_, i) => ({ id: String(i + 1), name: `Table ${i + 1}`, headcount: 2, activeCount: 0, count: 0 }));
  page.world.nextTableId = '61';
  await page.poll();
  page.$('tableName').value = '';
  page.$('tableHeadcount').value = '4';
  await page.click(page.$('createTable'));
  assert.deepEqual(page.toast(), { text: 'La limite de 60 tables est atteinte : marque partie une table qui n\'est plus là (« Détails » → « Table partie »), puis réessaie.', bad: true });
  page.world.tables = baseWorld().tables;
  page.world.nextTableId = '3';
  await page.poll();

  // Détails : nom et places enregistrés seuls, avec confirmation à côté.
  await page.click(card('2').querySelector('[data-table-more]'));
  assert.equal(page.$('tableSheet').open, true);
  assert.equal(page.$('tableSheetTitle').textContent, 'Table 2');
  assert.equal(page.$('tableSheetInfo').textContent, '1 actif, 1 inscrit, 2 places.');
  const name = page.$('tableSheetName'), places = page.$('tableSheetHc');
  assert.equal(name.value, 'Table 2');
  assert.equal(String(places.value), '2');
  await page.type(name, '  Bar  ');
  page.runTimers(1000);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/table/rename').body, { tableId: '2', name: 'Bar' });
  assert.equal(page.$('tableSheetNameStatus').textContent, 'Enregistré ✓');
  // Places tapées puis clavier refermé : le rafraîchissement ne les remet pas à 2.
  places.focus();
  await page.type(places, '9');
  page.doc.activeElement = null;
  await page.poll();
  assert.equal(places.value, '9');
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/table').body, { id: '2', headcount: 9 });
  const tablePosts = page.postsTo('/api/staff/table').length;
  for (const value of ['41', '0', '', '2.5']) {
    await page.type(places, value);
    page.runTimers(800);
    await page.flush();
    assert.equal(page.$('tableSheetHcStatus').textContent, 'Non enregistré : entre 1 et 40 personnes', value);
  }
  assert.equal(page.postsTo('/api/staff/table').length, tablePosts, 'aucune valeur hors bornes envoyée');
  await page.type(name, '');
  assert.equal(page.$('tableSheetNameStatus').textContent, 'Non enregistré : entre 1 et 40 caractères');
  await page.type(name, 'Table 2');
  page.runTimers(1000);
  await page.flush();
  assert.equal(page.$('tableSheetNameStatus').textContent, 'Enregistré ✓', 'nom revenu à celui du serveur : rien à envoyer');
  // Bonus de table, avec ce que fait le niveau choisi.
  assert.equal(page.$('tableSheetBonusHelp').textContent, 'Aucun : passe une fois par tour, comme les autres.');
  await page.change(page.$('tableSheetBonus'), '-1');
  assert.deepEqual(page.lastPost('/api/staff/bonus').body, { tableId: '2', level: -1 });
  assert.equal(page.toast().text, 'Bonus de table enregistré (invisible des clients)');
  assert.equal(page.$('tableSheetBonusHelp').textContent,
    '−1 : chaque personne de la table passe un peu moins souvent (environ 4 passages pour 5) ; le premier passage de la soirée n’est pas retardé.');
  await page.change(page.$('tableSheetBonus'), '2');
  assert.equal(page.$('tableSheetBonusHelp').textContent,
    '+2 : chaque personne de la table passe environ une fois et demie plus souvent ; passages en plus répartis dans le tour, après les premiers passages des nouveaux.');
  await page.change(page.$('tableSheetBonus'), '0');
  assert.equal(page.toast().text, 'Bonus de table retiré');
  assert.equal(page.$('tableSheetBonusHelp').textContent, 'Aucun : passe une fois par tour, comme les autres.');
  // Table partie.
  page.confirmAnswer = false;
  await page.click(page.$('tableSheetLeft'));
  assert.equal(page.confirms.at(-1), 'Table 2 est partie ? Aucun titre en attente.');
  assert.equal(page.postsTo('/api/staff/table-left').length, 0);
  page.confirmAnswer = true;
  await page.click(page.$('tableSheetLeft'));
  assert.deepEqual(page.lastPost('/api/staff/table-left').body, { id: '2' });
  assert.equal(page.toast().text, 'Table 2 partie, sans titre en attente.');
  assert.equal(page.$('tableSheet').open, false);
  // « En solo » : ni places ni départ ; une table avec QR peut le montrer d'ici.
  await page.click(card('Comptoir').querySelector('[data-table-more]'));
  assert.equal(page.$('tableSheetHcRow').hidden, true);
  assert.equal(page.$('tableSheetLeft').hidden, true, '« En solo » ne part jamais');
  assert.equal(page.$('tableSheetQr').hidden, true);
  await page.click(page.$('tableSheetClose'));
  await page.click(card('1').querySelector('[data-table-more]'));
  assert.equal(page.$('tableSheetQr').hidden, false);
  await page.click(page.$('tableSheetQr'));
  assert.equal(page.$('tableSheet').open, false);
  assert.equal(page.$('tableQrDialog').open, true);
  assert.equal(page.$('tableQrName').textContent, 'Table 1');
  await page.click(page.$('tableQrClose'));
  // Table sans QR : rien à montrer.
  await page.click(card('2').querySelector('[data-table-more]'));
  await page.click(page.$('tableSheetQr'));
  assert.deepEqual(page.toast(), { text: 'Cette table n’a pas encore de QR.', bad: true });
  assert.equal(page.$('tableQrDialog').open, false);
  // Table supprimée pendant que ses détails sont ouverts : la fiche se ferme.
  await page.click(card('1').querySelector('[data-table-more]'));
  page.world.tables = baseWorld().tables.filter(t => t.id !== '1');
  await page.poll();
  assert.equal(page.$('tableSheet').open, false);
});

test('accueil en solo : QR individuel, copie, invitations en attente et erreurs', async () => {
  const expiresAt = Date.now() + 30 * 60000;
  const world = baseWorld();
  world.soloInvitations = [{ id: 'one', tableId: 'Comptoir', expiresAt }, { id: 'two', tableId: 'Comptoir', expiresAt },
    { id: 'autre', tableId: '1', expiresAt }];
  const page = await openPage({ world });
  assert.equal(page.$('issueSoloInvitation').disabled, false);
  assert.equal(page.$('soloInvitationStatus').textContent, '1 soliste présent · 2 invitations en attente');
  assert.deepEqual(texts(page.all('soloInvitationList', 'span')),
    [`QR 1 valable jusqu’à ${hhmm(expiresAt)} Annuler`, `QR 2 valable jusqu’à ${hhmm(expiresAt)} Annuler`]);
  page.confirmAnswer = false;
  await page.click(page.in('soloInvitationList', '[data-solo-revoke="two"]'));
  assert.equal(page.postsTo('/api/staff/solo-invite/revoke').length, 0);
  page.confirmAnswer = true;
  await page.click(page.in('soloInvitationList', '[data-solo-revoke="two"]'));
  assert.deepEqual(page.lastPost('/api/staff/solo-invite/revoke').body, { id: 'two' });
  assert.equal(page.toast().text, 'Invitation annulée');

  // Le bouton de la carte « En solo » ouvre le même QR individuel.
  page.replies['/api/staff/solo-invite'] = { id: 'three', url: 'https://bar.example/t/Comptoir/s?invitation=fausse',
    qr: 'data:image/png;base64,abc', expiresAt };
  await page.click(page.in('tBody', '[data-solo-invite]'));
  assert.deepEqual(page.lastPost('/api/staff/solo-invite').body, { tableId: 'Comptoir' });
  assert.equal(page.$('soloInviteDialog').open, true);
  assert.equal(page.$('soloInviteQr').src, 'data:image/png;base64,abc');
  assert.equal(page.$('soloInviteUrl').value, 'https://bar.example/t/Comptoir/s?invitation=fausse');
  assert.equal(page.$('soloInviteExpires').textContent, `Valable jusqu’à ${hhmm(expiresAt)} ; une seule inscription.`);
  await page.click(page.$('soloInviteCopy'));
  assert.deepEqual(page.clipboard, ['https://bar.example/t/Comptoir/s?invitation=fausse']);
  assert.equal(page.toast().text, 'Lien individuel copié');
  page.clipboardWorks = false;
  await page.click(page.$('soloInviteCopy'));
  assert.equal(page.$('soloInviteUrl').selectedAll, true);
  assert.deepEqual(page.toast(), { text: 'Sélectionne le lien pour le copier.', bad: true });
  // Regression: page du bar ouverte en http depuis un téléphone (contexte non
  // sécurisé, pas d'API presse-papiers) : « Copier le lien » ne copiait rien.
  // Signalé par le gérant le 8 octobre 2026 ; reproduit dans Chromium.
  page.doc.copyWorks = true;
  await page.click(page.$('soloInviteCopy'));
  assert.equal(page.toast().text, 'Lien individuel copié', 'copie de secours du navigateur');
  const clipboardApi = page.navigator.clipboard;
  delete page.navigator.clipboard;
  page.$('soloInviteUrl').selectedAll = false;
  page.$('soloInviteUrl').readOnly = true;
  await page.click(page.$('soloInviteCopy'));
  assert.equal(page.$('soloInviteUrl').selectedAll, true, 'le champ lui-même est sélectionné, dans la fenêtre ouverte');
  assert.equal(page.toast().text, 'Lien individuel copié', 'sans API presse-papiers, la copie de secours copie le lien');
  assert.equal(page.$('soloInviteUrl').readOnly, true, 'le champ redevient en lecture seule après la copie');
  page.navigator.clipboard = clipboardApi;
  page.doc.copyWorks = false;
  page.clipboardWorks = true;
  await page.click(page.$('soloInviteClose'));
  assert.equal(page.$('soloInviteDialog').open, false);
  page.replies['/api/staff/solo-invite'] = { status: 409, error: 'Trop d’invitations en attente.' };
  await page.click(page.$('issueSoloInvitation'));
  assert.deepEqual(page.toast(), { text: 'Trop d’invitations en attente.', bad: true });
  assert.equal(page.$('soloInviteDialog').open, false, 'pas de QR affiché après un refus');

  await page.update({ tables: baseWorld().tables.filter(t => !t.individual), soloInvitations: [] });
  assert.equal(page.$('issueSoloInvitation').disabled, true);
  assert.equal(page.$('soloInvitationStatus').textContent, 'Le groupe « En solo » est indisponible.');
  assert.equal(page.$('soloInvitationList').innerHTML, '');
});

test('optimisation de la file : état affiché et recalcul', async () => {
  const page = await openPage();
  const pill = () => page.$('solverPill');
  const text = () => page.$('solverText').textContent;
  const diag = () => page.$('diag').textContent;
  assert.equal(pill().textContent, 'Ordre calculé localement');
  assert.equal(text(), 'L’ordre suit les règles de la soirée.');
  assert.match(diag(), /OrdonnancementSimulation locale/);
  // File d'attente : l'ordre vient des places, avec ou sans optimiseur installé.
  for (const configured of [false, true]) {
    await page.update({ solver: { line: true, configured, available: configured } });
    assert.equal(pill().textContent, 'File d’attente');
    assert.equal(pill().className, 'pill ok');
    assert.equal(text(), 'Qui attend depuis le plus longtemps chante d’abord.');
    assert.equal(page.$('solverText').classList.contains('unavailable'), false);
  }
  await page.update({ solver: { line: true, plan: 'manual' } });
  assert.equal(pill().textContent, 'Ordre modifié par le bar');
  assert.equal(text(), 'Ordre du bar conservé ; les lignes placées gardent leur place jusqu’à leur envoi.');
  await page.update({ solver: { configured: true, available: false, fallbackLastError: 'Java absent.' } });
  assert.equal(pill().textContent, 'Optimisation indisponible');
  assert.equal(pill().className, 'pill warn');
  assert.equal(text(), 'Ordre calculé localement, mêmes règles. Java absent.');
  assert.match(diag(), /Rotation locale de secours : Java absent\./);
  await page.update({ solver: { configured: true, available: false } });
  assert.match(diag(), /Rotation locale de secours : solveur indisponible/);
  await page.update({ solver: { configured: true, available: true, pending: true, forced: true,
    pendingSince: Date.now() - 12000, budgetMs: 30000 } });
  assert.match(pill().textContent, /^⏳ Calcul de la file en cours \(1[23] s \/ 30 s\)$/);
  assert.equal(text(), 'La file affichée est déjà utilisable ; le calcul cherche un meilleur ordre.');
  assert.equal(page.$('optimizeQueue').disabled, true, 'un recalcul demandé est déjà en cours');
  assert.match(diag(), /Optimisation : calcul en cours/);
  await page.update({ solver: { configured: true, available: true, pending: true, pendingSince: Date.now() } });
  assert.equal(pill().textContent, '⏳ Calcul de la file en cours', 'calcul tout juste lancé : pas de durée');
  assert.equal(page.$('optimizeQueue').disabled, false, 'calcul automatique : le bar peut quand même forcer');
  await page.update({ solver: { configured: true, available: true, refining: true, refineSince: Date.now() - 5000 } });
  assert.match(pill().textContent, /^🔄 Optimisation continue \([56] s\)$/);
  assert.equal(pill().className, 'pill ok');
  assert.equal(text(), 'La file ne change pas : la recherche continue et n’affiche un nouvel ordre que s’il est meilleur.');
  assert.match(diag(), /Optimisation continue en cours/);
  const at = Date.now() - 60000;
  await page.update({ solver: { configured: true, available: true, plan: 'timefold', lastRun: { at, improved: true },
    refineImprovements: 2, nextRefineAt: Date.now() + 20000 } });
  assert.equal(pill().textContent, 'Ordre optimisé');
  assert.match(text(), new RegExp(`^Dernier calcul à ${hhmm(at)} : meilleur ordre trouvé\\. 2 améliorations depuis le dernier changement de la file\\. Prochaine recherche dans (19|20) s\\.$`));
  assert.match(diag(), /Optimisation prête/);
  await page.update({ solver: { configured: true, available: true, plan: 'manual', lastRun: { at, improved: false }, refineImprovements: 1 } });
  assert.equal(pill().textContent, 'Ordre modifié par le bar');
  assert.equal(text(), `Dernier calcul à ${hhmm(at)} : rien de mieux. 1 amélioration depuis le dernier changement de la file. Ordre du bar conservé ; les lignes placées gardent leur place jusqu’à leur envoi.`);
  assert.equal(page.$('optimizeQueue').textContent, 'Refaire l’ordre');
  // Recalcul : confirmation seulement si des choix du bar seraient perdus.
  page.confirmAnswer = false;
  await page.click(page.$('optimizeQueue'));
  assert.equal(page.postsTo('/api/staff/queue-optimize').length, 0);
  assert.match(page.confirms.at(-1), /^Refaire tout l’ordre de la file \?/);
  page.confirmAnswer = true;
  await page.click(page.$('optimizeQueue'));
  assert.deepEqual(page.lastPost('/api/staff/queue-optimize').body, {});
  // Avec des gestes du bar, le bouton dit qu'il les annule, et combien
  // (un gérant le touchait pour rafraîchir la file sans le savoir).
  await page.update({ manualChanges: [
    { id: 'b', kind: 'priority', name: 'Marine', from: 4, to: 1, at: Date.now(), canUndo: true },
    { id: 'a', kind: 'move', name: 'Ali', from: 7, to: 4, at: Date.now(), canUndo: false }] });
  // « changements » : une priorité et chaque redéplacement comptent, comme
  // dans « Changements manuels de la file ».
  assert.equal(page.$('optimizeQueue').textContent, 'Annuler mes 2 changements et refaire l’ordre');
  assert.match(page.$('optimizeQueue').title, /^Annule les déplacements et priorités donnés par le bar/);
  page.confirmAnswer = false;
  await page.click(page.$('optimizeQueue'));
  assert.equal(page.confirms.at(-1), 'Refaire tout l’ordre de la file ? Tes 2 changements manuels seront annulés (priorité de Marine, déplacement d’Ali) : ces lignes retrouvent le calcul. Les titres déjà dans KaraFun ne bougent pas.');
  assert.equal(page.postsTo('/api/staff/queue-optimize').length, 1);
  await page.update({ manualChanges: [{ id: 'a', kind: 'move', name: 'Ali', from: 7, to: 4, at: Date.now(), canUndo: true }] });
  assert.equal(page.$('optimizeQueue').textContent, 'Annuler mon changement et refaire l’ordre');
  await page.click(page.$('optimizeQueue'));
  assert.equal(page.confirms.at(-1), 'Refaire tout l’ordre de la file ? Ton changement manuel sera annulé (déplacement d’Ali) : cette ligne retrouve le calcul. Les titres déjà dans KaraFun ne bougent pas.');
  page.confirmAnswer = true;
  await page.update({ manualChanges: [] });
  await page.update({ solver: { configured: true, available: true, plan: 'mystere' } });
  assert.equal(pill().textContent, 'Ordre calculé localement');
  assert.equal(text(), '');
  const asked = page.confirms.length;
  await page.click(page.$('optimizeQueue'));
  assert.equal(page.confirms.length, asked, 'sans choix manuel, pas de question');
  assert.equal(page.postsTo('/api/staff/queue-optimize').length, 2);
});

test('Battle : vote en direct, clôture, demande, refus et étapes de l’ajout automatique', async () => {
  const page = await openPage({ storage: { 'bar-alerts': 'yes' } });
  const status = () => page.$('battleStatus').textContent;
  const pill = () => page.$('battlePill');
  await page.update({ battle: { id: 1, phase: 'voting', closesAt: Date.now() + 90000, proposalName: 'Alice', voters: 6, eligible: 10,
    threshold: 5, yesVotes: 4, noVotes: 2, songOptions: [{ title: 'Africa', artist: 'Toto', votes: 3 }, { title: 'Hello', votes: 1 }] } });
  assert.equal(pill().textContent, 'Vote en cours');
  assert.equal(pill().className, 'pill ok');
  assert.equal(status(), 'La salle vote pour une Battle (proposition de Alice). Résultats en direct ci-dessous ; tu peux clore le vote avant la fin.');
  assert.equal(page.$('battleVotes').hidden, false);
  const bars = page.all('battleVotes', '.vote-bar');
  assert.deepEqual(bars.map(bar => [bar.querySelector('span').textContent, bar.querySelector('b').textContent, bar.querySelector('i').attrs.style]),
    [['Africa — Toto', '3', 'width:100%'], ['Hello', '1', 'width:33%'], ['Pas de Battle', '2', 'width:67%']]);
  assert.match(page.in('battleVotes', 'p').textContent,
    /^6 votants sur 10 inscrits \(minimum 5\) · 4 pour une Battle, 2 contre · fin dans 1 min (29|30) s$/);
  assert.equal(page.$('battleVoteActions').hidden, false);
  page.confirmAnswer = false;
  await page.click(page.$('battleCloseVote'));
  assert.equal(page.postsTo('/api/staff/battle/close').length, 0, 'clôture annulée');
  page.confirmAnswer = true;
  await page.click(page.$('battleCloseVote'));
  assert.deepEqual(page.lastPost('/api/staff/battle/close').body, {});
  assert.equal(page.toast().text, 'Vote clos');
  assert.equal(page.rings, 0, 'un vote ne sonne pas');

  // Demande de Battle : titre de l'onglet, message, sonnerie et notification une seule fois.
  page.doc.hidden = true;
  await page.update({ battle: { id: 2, phase: 'requested', selectedSong: { title: 'Africa', artist: 'Toto' }, voters: 1, eligible: 1,
    threshold: 1, yesVotes: 1, songOptions: [{ title: 'Africa', votes: 1 }, { title: 'Hello', votes: 0 }] } });
  assert.equal(page.doc.title, '🎤 Battle demandée — File karaoké');
  assert.equal(page.toast().text, 'La salle demande une Battle : organise-la dans KaraFun.');
  assert.equal(page.rings, 1);
  assert.deepEqual(page.notifications, [{ title: 'Battle demandée par la salle',
    body: 'Ouvre la page du bar pour organiser la Battle dans KaraFun.', tag: 'battle-karaoke' }]);
  assert.equal(pill().textContent, 'À organiser');
  assert.equal(status(), 'Battle demandée : Africa — Toto. 1 votant sur 1 inscrit (minimum 1) · 1 pour une Battle, 0 contre. Prépare-la dans KaraFun et laisse les téléphones rejoindre.');
  assert.equal(page.$('battleVotes').hidden, false, 'plusieurs titres proposés : le décompte reste visible');
  assert.equal(page.$('battleActions').hidden, false);
  assert.match(page.$('staffAlerts').textContent, /La salle demande une Battle : une action du bar est nécessaire\./);
  await page.poll();
  assert.equal(page.rings, 1, 'la même demande ne resonne pas');
  assert.equal(page.notifications.length, 1);
  await page.click(page.$('battleDismiss'));
  assert.deepEqual(page.lastPost('/api/staff/battle/resolve').body, { outcome: 'dismissed' });
  // Notification refusée par le navigateur (Android) : la demande reste visible dans la page.
  const strict = await openPage({ storage: { 'bar-alerts': 'yes' }, notifyThrows: true });
  strict.doc.hidden = true;
  await strict.update({ battle: { id: 9, phase: 'requested', selectedSong: { title: 'Africa' } } });
  assert.equal(strict.rings, 1);
  assert.equal(strict.notifications.length, 0);
  assert.match(strict.$('staffAlerts').textContent, /La salle demande une Battle/);
  assert.equal(page.toast().text, 'Demande close ; pause entre votes démarrée');
  page.doc.hidden = false;

  // Étapes de l'ajout automatique.
  const song = { title: 'Africa', artist: 'Toto' };
  const step = async (status, extra = {}) => page.update({ battle: { id: 3, phase: 'requested', selectedSong: song, automation: { status }, ...extra } });
  await step('waiting');
  assert.equal(pill().textContent, 'En attente du passage promis');
  assert.match(status(), /^Battle demandée sur Africa — Toto\. Le prochain chanteur déjà annoncé garde sa place/);
  await step('sending');
  assert.equal(pill().textContent, 'Ajout en cours');
  assert.match(status(), /^Envoi de Africa — Toto à KaraFun\./);
  assert.equal(page.$('battleActions').hidden, true, 'pendant l’envoi, pas de décision du bar');
  // Copie normale (duo) passée en mode Battle par la page : la voix est dite.
  await step('sending', { automation: { status: 'sending', modeCaption: 'Angela Brambati' } });
  assert.equal(pill().textContent, 'Ajout en cours');
  assert.equal(status(), 'KaraFun a ajouté Africa — Toto sans le mode Battle : la page le passe en mode Battle sur la voix « Angela Brambati ». Attends sa confirmation.');
  assert.equal(page.$('battleActions').hidden, true);
  page.world.queue = [{ source: 'karafun', ours: true, queueId: 'b1', pos: 1, kind: 'battle', title: 'Africa' }];
  await step('queued');
  assert.equal(pill().textContent, 'Prête dans KaraFun');
  assert.match(status(), /^Battle prête dans KaraFun : Africa — Toto\. Montre son QR après avoir vérifié les permissions, laisse/,
    'démo : les téléphones n’ont pas le lien');
  // Hors démo, les téléphones ont « Rejoindre la Battle » une fois le titre
  // d'avant terminé, jamais pendant (battleJoinUrl, depuis cc571e5) : le bar
  // vérifie les permissions des invités avant.
  await page.update({ karafun: { demo: false } });
  assert.match(status(), /^Battle prête dans KaraFun : Africa — Toto\. Les téléphones voient « Rejoindre la Battle » \(la télécommande KaraFun\) une fois le titre d’avant terminé : vérifie d’abord les permissions des invités, montre son QR, laisse les téléphones rejoindre/);
  await page.update({ karafun: { demo: true } });
  assert.equal(page.$('playBtn').textContent, '▶ Lancer la Battle');
  await step('playing');
  assert.equal(pill().textContent, 'En cours');
  assert.equal(status(), 'Battle en cours. Après les résultats, le titre suivant attendra ton clic.');
  assert.equal(page.$('playBtn').textContent, '▶ Lecture');
  await step('manual');
  assert.equal(pill().textContent, 'Battle manuelle au bar');
  assert.equal(page.$('battleFinished').hidden, false);
  await page.click(page.$('battleFinished'));
  assert.deepEqual(page.lastPost('/api/staff/battle/resolve').body, { outcome: 'finished' });
  assert.equal(page.toast().text, 'Battle terminée ; lance la prochaine chanson quand le bar est prêt');
  await step('failed');
  assert.equal(pill().textContent, 'À vérifier');
  assert.equal(pill().className, 'pill bad');
  assert.equal(status(), 'Ajout automatique non confirmé : Vérifie KaraFun. Organise la Battle manuellement ou ferme la demande.');
  // Copie normale laissée au bar : une seule consigne, celle du serveur.
  const plainCopy = 'KaraFun a ajouté « Africa » en chanson normale, sans le mode Battle. ' +
    'Passe ce titre en mode Battle dans KaraFun (la page reconnaîtra la Battle), ou retire-le et touche « Ne pas lancer cette fois »';
  await step('failed', { automation: { status: 'failed', failure: plainCopy } });
  assert.equal(status(), `${plainCopy}.`);
  assert.equal(page.$('battleActions').hidden, false, '« Ne pas lancer cette fois » proposé');
  const onStage = 'KaraFun a lancé « Africa » en chanson normale, sans le mode Battle : laisse-le finir ou passe au titre suivant, puis touche « Ne pas lancer cette fois »';
  await step('failed', { automation: { status: 'failed', failure: onStage } });
  assert.equal(status(), `${onStage}.`);
  await step('failed');
  assert.equal(page.$('battleDone').hidden, false);
  await page.click(page.$('battleDone'));
  assert.deepEqual(page.lastPost('/api/staff/battle/resolve').body, { outcome: 'done' });
  page.world.queue = [];
  await page.update({ battle: { id: 3, phase: 'cooldown', cooldownUntil: Date.now() + 125000, automation: { status: 'after' } } });
  assert.equal(pill().textContent, 'Pause après Battle');
  assert.match(status(), /^Battle terminée\. Félicite les gagnants.*Prochaine Battle possible dans 2 min 0[45] s\.$/);
  assert.equal(page.$('playBtn').textContent, '▶ Lancer le prochain titre');
  await page.update({ battle: { id: 3, phase: 'cooldown', automation: { status: 'after' } } });
  // Regression: ISSUE-012 — le texte renvoyait au « panneau En direct », qui n'existe pas (QA du 2026-10-03)
  assert.match(status(), /« ▶ Lancer le prochain titre » dans « Sur scène »\.$/);
  assert.ok(!/En direct/.test(status()));
  await page.update({ battle: { id: 3, phase: 'cooldown', automation: { status: 'resuming' } } });
  assert.equal(pill().textContent, 'Reprise demandée');
  assert.match(status(), /^Reprise demandée par le bar\./);
  await page.update({ battle: { id: 3, phase: 'cooldown' } });
  assert.equal(pill().textContent, 'Pause entre votes');
  assert.equal(status(), 'La pause entre Battles démarrera à la fin de la Battle.');
  await page.update({ battle: { phase: 'idle', registered: 2, minVoters: 5 } });
  assert.equal(status(), 'Aucun vote en cours. Les clients pourront proposer une Battle à partir de 5 personnes inscrites (2 pour l’instant) ; tu peux en lancer une toi-même ci-dessous.');
  await page.update({ battle: { phase: 'idle', registered: 8, minVoters: 5 } });
  assert.equal(status(), 'Aucun vote en cours. Les clients peuvent proposer une Battle depuis leur table.');
  assert.equal(page.doc.title, 'File karaoké — page du bar');

  // Réglages Battle : chaque champ s'enregistre seul ; seule sa valeur part.
  assert.match(page.$('battleVoteMin').closest('label').textContent, /^Durée du vote \(1 à 120 min\)/, 'plage visible');
  const saved = id => page.doc.body.querySelector(`[data-save-status="${id}"]`).textContent;
  await page.type(page.$('battleCooldownMin'), '20');
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { battleCooldownMin: 20 });
  assert.equal(saved('battleCooldownMin'), 'Enregistré ✓');
  // Durée du vote hors bornes : rien ne part, la plage est rappelée et la saisie reste.
  const sent = page.postsTo('/api/staff/settings').length;
  await page.type(page.$('battleVoteMin'), '200');
  page.runTimers(800);
  await page.flush();
  assert.equal(page.postsTo('/api/staff/settings').length, sent);
  assert.equal(saved('battleVoteMin'), 'Non enregistré : entre 1 et 120 minutes');
  assert.equal(page.$('battleVoteMin').getAttribute('aria-invalid'), 'true');
  await page.poll();
  assert.equal(page.$('battleVoteMin').value, '200');
  // Refus du serveur : raison, puis nouvel essai.
  page.replies['/api/staff/settings'] = { status: 400, error: 'Le nombre minimal de votants doit être de 1 à 100.' };
  await page.type(page.$('battleMinVoters'), '8');
  await page.key(page.$('battleMinVoters'), 'Enter');
  assert.equal(saved('battleMinVoters'), 'Non enregistré : Le nombre minimal de votants doit être de 1 à 100. · Réessayer');
  page.replies['/api/staff/settings'] = { ok: true };
  await page.click(page.doc.body.querySelector('[data-retry="battleMinVoters"]'));
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { battleMinVoters: 8 });
  // Relu sur le serveur après l'enregistrement : le champ suit de nouveau le serveur.
  await page.update({ settings: { ...page.world.settings, battleMinVoters: 9 } });
  assert.equal(page.$('battleMinVoters').value, 9);
});

test('Battle : lancement par le bar depuis la recherche de titres', async () => {
  const page = await openPage();
  const field = page.$('battleLaunchSearch');
  field.value = 'Queen';
  await page.key(field, 'Enter');
  assert.equal(page.fetches.find(request => request.url.startsWith('/api/search?')).options.headers['x-staff-key'], KEY,
    'la recherche de Battle garde la clé du bar');
  const buttons = page.all('battleLaunchResults', '[data-battle-launch]');
  assert.deepEqual(texts(page.all('battleLaunchResults', 'b')), ['Bohemian Rhapsody', 'Dancing Queen']);
  page.confirmAnswer = false;
  await page.click(buttons[1]);
  assert.equal(page.postsTo('/api/staff/battle/launch').length, 0, 'lancement annulé');
  assert.equal(page.confirms.at(-1), 'Lancer une Battle sur « Dancing Queen » ? Elle sera ajoutée après le prochain passage annoncé.');
  page.confirmAnswer = true;
  await page.click(buttons[1]);
  assert.deepEqual(page.lastPost('/api/staff/battle/launch').body, { song: { songId: 7, title: 'Dancing Queen', artist: 'ABBA' } });
  assert.equal(page.toast().text, 'Battle programmée : elle passera après le prochain chanteur annoncé');
  assert.equal(page.$('battleLaunchResults').innerHTML, '', 'les résultats disparaissent une fois la Battle programmée');
  // À la frappe : recherche après une courte pause.
  await page.type(field, 'Abba');
  assert.equal(page.$('battleLaunchResults').textContent, '');
  assert.deepEqual(page.searches, ['Queen'], 'pas de recherche pendant la frappe');
  page.runTimers(300);
  await page.flush();
  assert.deepEqual(page.searches, ['Queen', 'Abba']);
  assert.equal(page.all('battleLaunchResults', '[data-battle-launch]').length, 2);
  field.value = 'Rien';
  await page.key(field, 'Enter');
  assert.equal(page.$('battleLaunchResults').textContent, 'Aucun résultat');
  field.value = 'Panne';
  await page.key(field, 'Enter');
  assert.equal(page.$('battleLaunchResults').textContent, 'Catalogue KaraFun indisponible.');
  // Le × de la recherche Battle vide le champ et les résultats.
  field.value = 'Queen';
  await page.key(field, 'Enter');
  await page.click(field.parentElement.querySelector('[data-clear-for="battleLaunchSearch"]'));
  assert.equal(field.value, '');
  assert.equal(page.$('battleLaunchResults').innerHTML, '');
  page.doc.activeElement = null;
});

// Relecture 3 de la PR #64, passe 3 (contradictoire, interface) : avant le filet de la
// synchronisation, une erreur de sync() arrêtait le serveur ; avec lui, la file cesse de piloter
// KaraFun, et le bar ne le voyait qu'à une ligne du journal. L'alerte reste en haut de la page tant
// que la mise à jour échoue, et part avec le retour à la normale.
test('alerte du bar : la mise à jour avec KaraFun échoue, la file ne pilote plus KaraFun', async () => {
  const page = await openPage();
  await page.update({ syncFailing: true });
  assert.match(page.$('staffAlerts').textContent, /La mise à jour avec KaraFun échoue : la file ne pilote plus KaraFun et réessaie seule\. Pilote dans KaraFun en attendant\./);
  await page.update({ syncFailing: false });
  assert.doesNotMatch(page.$('staffAlerts').textContent, /La mise à jour avec KaraFun échoue/);
});

test('alertes et notifications du bar : sonnerie, personnes parties, avis KaraFun, mémoire', async () => {
  const page = await openPage({ secure: true, permission: 'default' });
  assert.equal(page.$('enableStaffAlerts').textContent, 'Activer les notifications');
  await page.click(page.$('enableStaffAlerts'));
  assert.equal(page.stored.get('bar-alerts'), 'yes');
  assert.equal(page.rings, 1, 'activer fait entendre la sonnerie');
  assert.equal(page.permissionRequests, 1, 'le navigateur demande l’autorisation des notifications');
  assert.equal(page.$('enableStaffAlerts').textContent, 'Désactiver les notifications');
  await page.click(page.$('enableStaffAlerts'));
  assert.equal(page.stored.get('bar-alerts'), 'no');
  assert.equal(page.rings, 1);
  assert.equal(page.$('enableStaffAlerts').textContent, 'Activer les notifications');
  // Son bloqué par le navigateur : l'alerte reste à l'écran, sans erreur.
  const muted = await openPage({ audioThrows: true, secure: false });
  await muted.click(muted.$('enableStaffAlerts'));
  assert.equal(muted.$('enableStaffAlerts').textContent, 'Désactiver les notifications');
  assert.equal(muted.permissionRequests, 0, 'sans HTTPS, pas de demande de notification');

  // Personne peut-être partie.
  await page.update({ maybeGone: [{ id: 'bruno', name: 'Bruno', table: 'Table 1', skips: 3, title: 'Chanson A' }, { id: 'x', name: 'X', skips: 1, title: 'T' }] });
  const gone = page.in('staffAlerts', '[data-gone="bruno"]');
  assert.equal(gone.querySelector('span').textContent,
    'Bruno (Table 1) n’a pas répondu à « Je suis là » 3 fois : « Chanson A » a été retiré de sa liste. Cette personne est-elle encore là ?');
  assert.match(page.in('staffAlerts', '[data-gone="x"]').textContent, /^X n’a pas répondu/);
  const message = 'Alerte fermée pour Bruno (Table 1). Aucun passage prévu : un titre à rechoisir sur son téléphone.';
  page.replies['/api/staff/person/present'] = { ok: true, message };
  // Double appui avant la réponse : un seul envoi.
  const present = gone.querySelector('[data-gone-present]');
  present.click(); present.click();
  await page.flush();
  assert.equal(page.postsTo('/api/staff/person/present').length, 1, 'un seul envoi pour un double appui');
  assert.deepEqual(page.lastPost('/api/staff/person/present').body, { personId: 'bruno' });
  assert.equal(page.toast().text, message, 'le message du serveur dit la suite');
  delete page.replies['/api/staff/person/present'];
  page.confirmAnswer = false;
  await page.click(page.in('staffAlerts', '[data-gone="bruno"] [data-gone-leave]'));
  assert.equal(page.postsTo('/api/staff/person/leave').length, 0);
  page.confirmAnswer = true;
  await page.click(page.in('staffAlerts', '[data-gone="bruno"] [data-gone-leave]'));
  assert.deepEqual(page.lastPost('/api/staff/person/leave').body, { personId: 'bruno' });
  assert.equal(page.toast().text, 'Personne marquée partie, sans titre en attente.');
  const count = page.posts.length;
  await page.click(page.$('staffAlerts'));
  assert.equal(page.posts.length, count, 'un clic hors des boutons ne fait rien');

  // Chaque alerte d'état est lisible par le bar.
  const world = { maybeGone: [], persistenceError: 'disque plein', recoveredPending: true, queueClearPending: true,
    removalPending: 2, presencePending: ['Zoé', 'Yann'],
    kf: { ...page.world.kf, identityNotice: 'KaraFun affiche maintenant « FileKaraoke ».', permissionWarning: 'Droits KaraFun incomplets.',
      settingsIssues: [] } };
  await page.update(world);
  const shown = texts(page.all('staffAlerts', '.staff-alert span'));
  assert.deepEqual(shown, [
    'Sauvegarde impossible : disque plein. Envoi automatique suspendu.',
    'Envoi interrompu à vérifier dans KaraFun avant de reprendre la file.',
    'Vidage de la file en cours : vérifie KaraFun. Les nouveaux titres attendent la confirmation des retraits.',
    'Arrêter le vidage',
    'En attente de « Je suis là » pour Zoé et Yann. Sans réponse 30 s après la fin du titre en cours, le passage suivant chante d’abord.',
    '2 retraits en attente de confirmation dans KaraFun. Vérifie sa file.',
    'KaraFun affiche maintenant « FileKaraoke ».',
    'Droits KaraFun incomplets.', 'Voir où']);
  // Le vidage a toujours une sortie, même quand KaraFun ne retire rien, et
  // elle ne se cache pas : pas de croix sur la bannière qui la porte.
  const clearAlert = () => page.in('staffAlerts', '[data-alert-stop-clear]')?.closest('.staff-alert');
  assert.equal(clearAlert().querySelector('[data-dismiss-alert]'), null, 'la seule sortie ne peut pas être masquée');
  const stops = () => page.postsTo('/api/staff/queue-clear-stop').length;
  page.confirmAnswer = false;
  await page.click(page.in('staffAlerts', '[data-alert-stop-clear]'));
  assert.match(page.confirms.at(-1), /^Arrêter le vidage \? La file ne retirera plus les titres ajoutés directement dans KaraFun/);
  assert.equal(stops(), 0, 'rien ne part sans confirmation');
  page.confirmAnswer = true;
  page.replies['/api/staff/queue-clear-stop'] = { ok: true, wasPending: true };
  await page.click(page.in('staffAlerts', '[data-alert-stop-clear]'));
  assert.deepEqual(page.lastPost('/api/staff/queue-clear-stop').body, {});
  assert.equal(page.toast().text, 'Vidage arrêté : la file ne retire plus les titres ajoutés directement dans KaraFun.');
  // Page en retard : le vidage avait déjà pris fin (terminé, arrêté ailleurs ou
  // nouvelle soirée). Rien ne dit que KaraFun a été vidé : le bar vérifie.
  page.replies['/api/staff/queue-clear-stop'] = { ok: true, wasPending: false };
  await page.click(page.in('staffAlerts', '[data-alert-stop-clear]'));
  assert.equal(page.toast().text, 'Le vidage n’était plus en cours. Vérifie la file de KaraFun.');
  page.replies['/api/staff/queue-clear-stop'] = { status: 500, error: 'Sauvegarde impossible.' };
  await page.click(page.in('staffAlerts', '[data-alert-stop-clear]'));
  assert.deepEqual(page.toast(), { text: 'Sauvegarde impossible.', bad: true });
  // KaraFun déconnecté : rien n'a pu être retiré ni vérifié, la bannière le dit,
  // une seule fois (pas de seconde alerte pour les mêmes retraits).
  await page.update({ kf: { ...world.kf, ready: false, connected: false } });
  const offline = texts(page.all('staffAlerts', '.staff-alert span'));
  assert.ok(offline.includes('File vidée ici, mais KaraFun n’est pas connecté : ses titres en attente seront retirés dès sa connexion, avant tout nouvel envoi.'));
  assert.ok(!offline.some(text => /retrait|titres? envoyés? à KaraFun/.test(text) && !/^File vidée ici/.test(text)), 'pas de seconde alerte de retraits');
  assert.ok(!offline.some(text => /vérifie KaraFun|Vérifie sa file/.test(text)), 'pas de « vérifie KaraFun » quand KaraFun est absent');
  assert.ok(page.in('staffAlerts', '[data-alert-stop-clear]'), 'la sortie reste proposée sans KaraFun');
  assert.equal(clearAlert().querySelector('[data-dismiss-alert]'), null);
  // Vidage arrêté, KaraFun toujours absent : nos titres envoyés partiront à sa connexion.
  await page.update({ queueClearPending: false });
  assert.equal(page.in('staffAlerts', '[data-alert-stop-clear]'), null, 'plus de bouton une fois le vidage fini');
  assert.ok(texts(page.all('staffAlerts', '.staff-alert span')).includes('2 titres envoyés à KaraFun seront retirés dès sa connexion.'));
  await page.update({ removalPending: 1 });
  assert.ok(texts(page.all('staffAlerts', '.staff-alert span')).includes('1 titre envoyé à KaraFun sera retiré dès sa connexion.'));
  await page.update({ queueClearPending: true, removalPending: 2, kf: world.kf });
  // Fermer l'avis de nom KaraFun l'efface aussi côté serveur, et s'en souvient.
  await page.click(page.in('staffAlerts', '[data-dismiss-alert="identity"]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'dismiss-notice' });
  assert.doesNotMatch(page.$('staffAlerts').textContent, /KaraFun affiche maintenant/);
  const saved = JSON.parse(page.stored.get('bar-dismissed-alerts'));
  assert.deepEqual(saved, { boot: 'boot-1', alerts: { identity: 'KaraFun affiche maintenant « FileKaraoke ».' } });
  // Page rouverte sur le même démarrage : l'alerte fermée reste fermée.
  const reopened = await openPage({ world: { ...baseWorld(), ...world, kf: world.kf },
    storage: { 'bar-dismissed-alerts': page.stored.get('bar-dismissed-alerts') } });
  assert.doesNotMatch(reopened.$('staffAlerts').textContent, /KaraFun affiche maintenant/);
  assert.match(reopened.$('staffAlerts').textContent, /Droits KaraFun incomplets/);
  // Mémoire illisible ou pleine : les alertes s'affichent quand même.
  const broken = await openPage({ world: { ...baseWorld(), ...world, kf: world.kf }, storage: { 'bar-dismissed-alerts': '{oups' },
    storageThrows: true });
  assert.match(broken.$('staffAlerts').textContent, /KaraFun affiche maintenant/);
  await broken.click(broken.in('staffAlerts', '[data-dismiss-alert="permission"]'));
  assert.doesNotMatch(broken.$('staffAlerts').textContent, /Droits KaraFun incomplets/, 'fermeture effective même sans mémoire');
  // Serveur injoignable ou accès refusé.
  page.stateStatus = 403;
  await page.poll();
  assert.equal(page.$('kfPill').textContent, 'Programme arrêté ?');
  assert.equal(page.$('kfPill').className, 'pill bad');
});

// Fiche de réglages de KaraFun (GUIDE-BAR.md) : ce que la page du bar en dit.
const SETTINGS = {
  rotation: 'La « Rotation des chanteurs » est activée dans KaraFun : elle entre en conflit avec l’ordre de la file, et KaraFun refuse de retirer un titre. ' +
    'Au-dessus de la file de KaraFun, ouvre la liste et choisis « Désactiver la rotation des chanteurs », puis « Confirmer ».',
  admin: 'FileKaraoke-1234 n’est pas administrateur dans KaraFun : il ne peut ni ajouter des titres, ni commander la lecture. ' +
    'Dans KaraFun, clique sur « Télécommande », ouvre « Participants » et coche FileKaraoke-1234.',
  guests: 'Les invités de la télécommande KaraFun peuvent encore ajouter des titres et envoyer des photos, sans passer par la file (vu à 21:05). ' +
    'Dans KaraFun, clique sur « Télécommande », ouvre « Permissions » et ne laisse coché que « Voir la file d’attente ».',
  askOptions: 'L’option « Demander les options » est décochée dans KaraFun : quand tu y ajoutes un titre, KaraFun ne demande ni le chanteur ni les réglages. ' +
    'Coche-la : dernière ligne du menu « Options » de KaraFun (« Lecture » sur Mac).',
};

test('réglages de KaraFun à corriger : une seule alerte, la plus grave, les autres rappelées dessous', async () => {
  const page = await openPage();
  const seenAt = new Date(2026, 11, 17, 21, 5).getTime();
  const all = [{ key: 'rotation' }, { key: 'admin', refused: ['ajouter des titres', 'commander la lecture'] },
    { key: 'guests', rights: ['ajouter des titres', 'envoyer des photos'], seenAt, hidden: false }, { key: 'askOptions' }];
  const kf = settingsIssues => ({ kf: { ...page.world.kf, username: 'FileKaraoke-1234', settingsIssues } });
  const lines = () => page.all('staffAlerts', '[data-alert]').filter(line => line.dataset.alert.startsWith('kf:')).map(line =>
    [line.dataset.alert, line.querySelector('span').textContent, line.querySelector('.alert-more')?.textContent ?? null]);
  const close = key => page.click(page.in('staffAlerts', `[data-dismiss-alert="kf:${key}"]`));
  const see = key => page.in('staffAlerts', `[data-alert="${key}"] [data-see]`)?.dataset.see;
  // « Voir où » : chaque réglage ouvre les images de son propre geste.
  for (const [key, gesture] of [['rotation', 'rotation'], ['admin', 'admin'], ['guests', 'guests'], ['askOptions', 'options']]) {
    await page.update(kf(all.filter(issue => issue.key === key)));
    assert.equal(see(`kf:${key}`), gesture);
  }
  await page.update(kf(all));
  const then = { admin: 'coche FileKaraoke-1234 dans « Participants »', guests: 'ne laisse que « Voir la file d’attente » dans « Permissions »',
    askOptions: 'coche « Demander les options » dans le menu « Options » (« Lecture » sur Mac)' };
  assert.deepEqual(lines(), [['kf:rotation', SETTINGS.rotation, `Ensuite : ${then.admin}, ${then.guests} et ${then.askOptions}.`]]);
  assert.match(page.in('staffAlerts', '[data-alert="kf:rotation"] .staff-alert').className, /\brights-alert\b/);
  // Chaque réglage corrigé laisse la place au suivant, sans rien toucher.
  await page.update(kf(all.slice(1)));
  assert.deepEqual(lines(), [['kf:admin', SETTINGS.admin, `Ensuite : ${then.guests} et ${then.askOptions}.`]]);
  await page.update(kf(all.slice(2)));
  assert.deepEqual(lines(), [['kf:guests', SETTINGS.guests, `Ensuite : ${then.askOptions}.`]]);
  // File administrateur : KaraFun ne montre plus les droits des invités, le bar ferme l'alerte lui-même.
  await page.update(kf([{ ...all[2], hidden: true }]));
  assert.deepEqual(lines(), [['kf:guests', SETTINGS.guests, 'Déjà fait ? Ferme ce message : KaraFun ne montre plus ces droits à la file.']]);
  await page.update(kf(all.slice(3)));
  assert.deepEqual(lines(), [['kf:askOptions', SETTINGS.askOptions, null]]);
  assert.doesNotMatch(page.in('staffAlerts', '[data-alert="kf:askOptions"] .staff-alert').className, /rights-alert/, 'moins grave : pas en rouge');
  await page.update(kf([]));
  assert.deepEqual(lines(), [], 'tout est corrigé : plus d’alerte');

  // Un seul droit refusé : « il ne peut pas ».
  await page.update(kf([{ key: 'admin', refused: ['régler les volumes'] }]));
  assert.match(lines()[0][1], /^FileKaraoke-1234 n’est pas administrateur dans KaraFun : il ne peut pas régler les volumes\. /);

  // Fermée, elle laisse voir la suivante, et le reste pendant une coupure de KaraFun ; corrigée puis refaite, elle revient.
  await page.update(kf([all[0], all[3]]));
  await close('rotation');
  assert.deepEqual(lines(), [['kf:askOptions', SETTINGS.askOptions, null]], 'la ligne « Ensuite » ne fait pas partie du message fermé');
  await close('askOptions');
  assert.deepEqual(lines(), []);
  await page.update({ kf: { ...page.world.kf, ready: false, connected: false, settingsIssues: null } });
  assert.deepEqual(lines(), [], 'réglages inconnus : aucune alerte');
  await page.update(kf([all[0], all[3]]));
  assert.deepEqual(lines(), [], 'même situation après la coupure : toujours fermées');
  await page.update(kf([all[3]]));
  await page.update(kf([all[0], all[3]]));
  assert.deepEqual(lines().map(([key]) => key), ['kf:rotation'], 'rotation réactivée : signalée de nouveau');
});

test('droits perdus : dits par l’alerte « administrateur », sauf le mode Battle ; rien sans réglages reçus', async () => {
  const page = await openPage();
  const permissionWarning = 'KaraFun ne donne plus à FileKaraoke : mode Battle.';
  const shown = async settingsIssues => {
    await page.update({ kf: { ...page.world.kf, permissionWarning, settingsIssues } });
    return page.all('staffAlerts', '[data-alert]').map(line => line.dataset.alert);
  };
  assert.deepEqual(await shown([]), ['permission']);
  assert.deepEqual(await shown([{ key: 'admin', refused: ['ajouter des titres'] }]), ['kf:admin']);
  assert.deepEqual(await shown(null), []);
});

test('retraits que KaraFun refuse : l’alerte dit pourquoi, et qu’ils partiront seuls', async () => {
  const page = await openPage();
  const why = 'la « Rotation des chanteurs » est activée';
  const alert = key => page.in('staffAlerts', `[data-alert="${key}"] .staff-alert span`)?.textContent;
  const kf = queueRefusal => ({ ...page.world.kf, queueRefusal });
  await page.update({ removalPending: 1, kf: kf({ why, fix: '' }) });
  assert.equal(alert('removal'), `KaraFun refuse de retirer 1 titre de sa file : ${why}. Corrige ce réglage, il partira seul.`);
  const see = key => page.in('staffAlerts', `[data-alert="${key}"] [data-see]`)?.dataset.see;
  assert.equal(see('removal'), 'rotation');
  await page.update({ removalPending: 2 });
  assert.equal(alert('removal'), `KaraFun refuse de retirer 2 titres de sa file : ${why}. Corrige ce réglage, ils partiront seuls.`);
  await page.update({ queueClearPending: true });
  assert.equal(alert('clear'), `Vidage de la file bloqué : KaraFun refuse de retirer ses titres, car ${why}. Corrige ce réglage, ou vide sa file dans KaraFun. Les nouveaux titres attendent.`);
  assert.equal(see('clear'), 'rotation');
  await page.update({ queueClearPending: false, kf: kf(null) });
  assert.equal(alert('removal'), '2 retraits en attente de confirmation dans KaraFun. Vérifie sa file.');
  assert.equal(see('removal'), undefined, 'rien à régler');
});

test('titres ajoutés dans KaraFun sans passer par la file : alerte rouge, rouverte par un nouveau titre', async () => {
  const page = await openPage();
  const at = (h, m) => new Date(2026, 11, 17, h, m).getTime();
  const viewOnly = 'Dans KaraFun, clique sur « Télécommande », ouvre « Permissions » et ne laisse coché que « Voir la file d’attente ».';
  await page.update({ persistenceError: 'disque plein', removalPending: 1,
    kf: { ...page.world.kf, settingsIssues: [{ key: 'guests', rights: ['ajouter des titres'], seenAt: at(21, 5), hidden: false }] },
    foreignSongs: [{ queueId: 'q-1', title: 'Toxic', artist: 'Britney Spears', singer: 'Invité', at: at(21, 34) }] });
  assert.deepEqual(texts(page.all('staffAlerts', '.staff-alert span')), [
    'Sauvegarde impossible : disque plein. Envoi automatique suspendu.',
    `Les invités de la télécommande KaraFun peuvent encore ajouter des titres, sans passer par la file (vu à 21:05). ${viewOnly}`, 'Voir où',
    `Attention, titre ajouté dans KaraFun sans passer par la file : « Toxic » (Invité, 21:34). Si ce n’est pas le bar, les invités peuvent encore ajouter des titres. ${viewOnly}`, 'Voir où',
    '1 retrait en attente de confirmation dans KaraFun. Vérifie sa file.']);
  for (const key of ['kf:guests', 'foreign']) {
    assert.match(page.in('staffAlerts', `[data-alert="${key}"] .staff-alert`).className, /\brights-alert\b/, `${key} : alerte rouge`);
  }
  assert.doesNotMatch(page.in('staffAlerts', '[data-alert="removal"] .staff-alert').className, /rights-alert/);
  // Fermée : elle ne revient pas tant que la liste ne change pas ; un nouveau titre la rouvre.
  await page.click(page.in('staffAlerts', '[data-dismiss-alert="foreign"]'));
  assert.equal(page.in('staffAlerts', '[data-alert="foreign"]'), null);
  await page.poll();
  assert.equal(page.in('staffAlerts', '[data-alert="foreign"]'), null, 'même titre : reste fermée');
  await page.update({ foreignSongs: [...page.world.foreignSongs, { queueId: 'q-2', title: 'Wannabe', artist: 'Spice Girls', singer: '', at: at(21, 40) }] });
  assert.equal(page.in('staffAlerts', '[data-alert="foreign"] .staff-alert span').textContent,
    `Attention, titres ajoutés dans KaraFun sans passer par la file : « Toxic » (Invité, 21:34) et « Wannabe » (21:40). Si ce n’est pas le bar, les invités peuvent encore ajouter des titres. ${viewOnly}`);
  // Plus rien d'ouvert : plus d'alerte.
  await page.update({ foreignSongs: [], kf: { ...page.world.kf, settingsIssues: [] } });
  assert.doesNotMatch(page.$('staffAlerts').textContent, /Attention|invités/);
});

test('Spotify : configuration, connexion, appareils et commandes', async () => {
  const world = baseWorld();
  world.spotify = { configured: false, connected: false, redirectUri: 'http://127.0.0.1:3000/spotify/callback', clientId: '' };
  const page = await openPage({ world });
  assert.equal(page.$('spotifyPill').textContent, 'Non configuré');
  assert.equal(page.$('spotifyPill').className, 'pill');
  assert.equal(page.$('spotifyChip').hidden, true, 'pas de pastille Spotify sur Scène sans Spotify');
  assert.equal(page.$('spotifyReconnectRow').hidden, true);
  assert.equal(page.$('spotifyLogin').disabled, true, 'sans Client ID, pas de connexion possible');
  assert.equal(page.$('spotifyConnected').hidden, true);
  assert.equal(page.$('spotifyRedirect').textContent, 'http://127.0.0.1:3000/spotify/callback');
  // Client ID : enregistré en quittant le champ, jamais pendant la frappe ou le collage.
  const clientId = page.$('spotifyClientId');
  const status = id => page.doc.body.querySelector(`[data-save-status="${id}"]`).textContent;
  await page.type(clientId, 'court');
  await page.change(clientId);
  assert.equal(page.postsTo('/api/staff/spotify').length, 0, 'identifiant invalide : rien ne part');
  assert.match(status('spotifyClientId'), /^Non enregistré : colle le « Client ID »/);
  await page.type(clientId, '  0123456789abcdef  ');
  assert.equal(page.postsTo('/api/staff/spotify').length, 0, 'pas d’envoi pendant la frappe');
  await page.change(clientId);
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'client', clientId: '0123456789abcdef' });
  assert.equal(status('spotifyClientId'), 'Enregistré ✓');
  await page.update({ spotify: { ...world.spotify, configured: true, clientId: '0123456789abcdef',
    health: { state: 'disconnected', device: null, checkedAt: 0, retryAt: 0 } } });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify non connecté');
  assert.equal(page.$('spotifyPill').className, 'pill bad');
  assert.equal(page.$('spotifyChip').hidden, false, 'Spotify configuré : pastille sur Scène');
  assert.equal(page.$('spotifyChip').textContent, 'Spotify non connecté');
  assert.equal(page.$('spotifyChip').className, 'pill bad');
  assert.equal(page.$('spotifyReconnectRow').hidden, false, 'bouton « Reconnecter Spotify »');
  assert.equal(page.$('spotifyReconnect').textContent, 'Reconnecter Spotify');
  assert.equal(page.$('spotifyText').textContent, '', 'pas d’heure de vérification sans connexion');
  assert.equal(page.$('spotifyLogin').disabled, false);
  assert.equal(page.$('spotifyClientId').value, '0123456789abcdef');

  // Connexion depuis le PC du bar : la page Spotify s'ouvre, sans avertissement.
  page.replies['/api/staff/spotify'] = body => body.action === 'auth-url' ? { url: 'https://accounts.spotify.com/authorize?client_id=fake' } : { ok: true };
  await page.click(page.$('spotifyLogin'));
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'auth-url' });
  assert.deepEqual(page.opened, [['https://accounts.spotify.com/authorize?client_id=fake', '_blank', 'noopener']]);
  assert.notEqual(page.toast().text, 'Fais cette connexion depuis le PC du bar : Spotify revient sur son adresse locale.');
  // « Reconnecter Spotify » : même parcours que la première connexion.
  await page.click(page.$('spotifyReconnect'));
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'auth-url' });
  assert.equal(page.opened.length, 2);
  // Depuis un téléphone : la page s'ouvre aussi, avec l'avertissement.
  const phone = await openPage({ world, hostname: '192.168.1.20' });
  phone.replies['/api/staff/spotify'] = { url: 'https://accounts.spotify.com/authorize?client_id=fake' };
  await phone.click(phone.$('spotifyLogin'));
  assert.deepEqual(phone.toast(), { text: 'Fais cette connexion depuis le PC du bar : Spotify revient sur son adresse locale.', bad: true });
  assert.equal(phone.opened.length, 1);
  phone.replies['/api/staff/spotify'] = { status: 400, error: 'Client ID Spotify manquant.' };
  await phone.click(phone.$('spotifyLogin'));
  assert.deepEqual(phone.toast(), { text: 'Client ID Spotify manquant.', bad: true });
  assert.equal(phone.opened.length, 1, 'pas de page Spotify après un refus');

  // Connecté, pas encore vérifié : pastille neutre.
  const at = Date.now() - 60000;
  const ready = { state: 'ready', device: { id: 'dev-2', name: 'Enceinte', active: true }, checkedAt: at, retryAt: 0, message: null };
  const connected = { configured: true, connected: true, clientId: '0123456789abcdef', autoResume: true, autoPause: false,
    deviceId: 'dev-2', deviceName: 'Enceinte', player: { isPlaying: true, at, track: { title: 'Get Lucky', artist: 'Daft Punk' },
      device: { name: 'Enceinte' } }, lastAction: { at, kind: 'resume', ok: true }, lastError: null,
    devices: [{ id: 'dev-1', name: 'PC du bar', type: 'Computer', active: false }, { id: 'dev-2', name: 'Enceinte', type: 'Speaker', active: true }] };
  await page.update({ spotify: { ...connected, health: { state: 'unknown', device: null, checkedAt: 0 } } });
  assert.equal(page.$('spotifyConnected').hidden, false);
  assert.equal(page.$('spotifyReconnectRow').hidden, true);
  assert.equal(page.$('spotifyPill').textContent, 'Spotify : vérification…');
  assert.equal(page.$('spotifyPill').className, 'pill');
  assert.equal(page.$('spotifyChip').textContent, 'Spotify : vérification…');
  assert.equal(page.$('spotifyChip').className, 'pill');
  // Prêt : lecture en cours, appareil choisi, dernière action, heure de vérification.
  await page.update({ spotify: { ...connected, health: ready } });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify · Enceinte');
  assert.equal(page.$('spotifyPill').className, 'pill ok');
  assert.equal(page.$('spotifyChip').textContent, 'Spotify · Enceinte');
  assert.equal(page.$('spotifyChip').className, 'pill ok');
  assert.equal(page.$('tabDotPlus').hidden, true, 'tout va bien : pas de point sur « Plus »');
  // Regression: U3 (seconde relecture) — la ligne du titre ne disait plus si
  // Spotify jouait ou était en pause, ni de quand datait la lecture.
  assert.equal(page.$('spotifyText').textContent, `En lecture à ${hhmm(at)} : Get Lucky — Daft Punk sur Enceinte. Dernière action à ${hhmm(at)} : relance. Vérifié à ${hhmm(at)}.`);
  const readAt = at - 240000;
  await page.update({ spotify: { ...connected, player: { isPlaying: false, at: readAt, track: { title: 'Get Lucky' } }, health: ready } });
  assert.match(page.$('spotifyText').textContent, new RegExp(`^En pause à ${hhmm(readAt)} : Get Lucky\\. Dernière action`), 'pause et heure de la lecture');
  await page.update({ spotify: { ...connected, player: { isPlaying: true, track: { title: 'Get Lucky' } }, health: ready } });
  assert.match(page.$('spotifyText').textContent, /^En lecture : Get Lucky\. /, 'heure inconnue : pas d’« Invalid Date »');
  await page.update({ spotify: { ...connected, health: ready } });
  assert.equal(page.$('spotifyAutoResume').checked, true);
  assert.equal(page.$('spotifyAutoPause').checked, false);
  assert.equal(page.$('spotifyDelay').value, 3, 'délai par défaut');
  assert.deepEqual(texts(page.$('spotifyDevice').options), ['Appareil actif de Spotify', 'PC du bar', 'Enceinte (actif)'],
    'liste gardée par le serveur : elle survit au rechargement de la page');
  assert.equal(page.$('spotifyDevice').value, 'dev-2');
  // Aucun appareil (204) : orange, plus vert ; le nom de l'appareil choisi est donné.
  await page.update({ spotify: { ...connected, player: { isPlaying: false, track: { title: 'Get Lucky' } }, deviceId: 'dev-3', deviceName: '',
    lastAction: { at, kind: 'pause', ok: true, result: 'already' }, lastError: 'Spotify : appareil introuvable.',
    health: { state: 'no-device', device: { id: 'dev-3', name: 'Tablette', active: false }, checkedAt: at } } });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify : aucun appareil');
  assert.equal(page.$('spotifyPill').className, 'pill warn');
  assert.equal(page.$('spotifyChip').textContent, 'Spotify : aucun appareil');
  assert.equal(page.$('spotifyChip').className, 'pill warn');
  assert.equal(page.$('tabDotPlus').hidden, false);
  // Aucun appareil : le dernier titre lu contredirait la phrase, il n'est pas affiché.
  assert.equal(page.$('spotifyText').textContent, `Spotify connecté, aucun appareil : ouvre Spotify sur Tablette. Spotify : appareil introuvable. Dernière action à ${hhmm(at)} : pause (rien à faire). Vérifié à ${hhmm(at)}.`);
  assert.deepEqual(texts(page.$('spotifyDevice').options), ['Appareil actif de Spotify', 'PC du bar', 'Enceinte (actif)', 'Appareil choisi (introuvable)'],
    'l’appareil choisi reste affiché, même absent');
  assert.equal(page.$('spotifyDevice').value, 'dev-3', 'et sélectionné : pas de bascule silencieuse');
  await page.update({ spotify: { ...connected, deviceId: '', deviceName: '', health: { state: 'no-device', device: null, checkedAt: at } } });
  assert.match(page.$('spotifyText').textContent, /^Spotify connecté, aucun appareil : ouvre Spotify sur l’appareil voulu\./);
  // Injoignable : rouge, heure du nouvel essai.
  const retryAt = Date.now() + 120000;
  await page.update({ spotify: { ...connected, player: null, deviceId: '', devices: [], lastAction: { at, kind: 'resume', ok: false },
    lastError: 'Spotify ne répond pas correctement (réseau).', health: { state: 'error', device: null, checkedAt: at, retryAt, message: 'réseau' } } });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify injoignable');
  assert.equal(page.$('spotifyPill').className, 'pill bad');
  assert.equal(page.$('spotifyChip').textContent, 'Spotify injoignable');
  assert.equal(page.$('spotifyText').textContent, `Spotify injoignable, nouvel essai à ${hhmm(retryAt)}. Spotify ne répond pas correctement (réseau). Dernière action à ${hhmm(at)} : relance en échec. Vérifié à ${hhmm(at)}.`);
  assert.deepEqual(texts(page.$('spotifyDevice').options), ['Appareil actif de Spotify']);
  await page.update({ spotify: { ...connected, lastError: null, health: { state: 'error', device: null, checkedAt: at, retryAt } } });
  assert.equal(page.$('spotifyText').textContent, `Spotify injoignable, nouvel essai à ${hhmm(retryAt)}. Dernière action à ${hhmm(at)} : relance. Vérifié à ${hhmm(at)}.`,
    'injoignable : pas de titre « en lecture » d’une lecture ancienne');
  assert.equal(page.$('tabDotPlus').hidden, false, 'injoignable : point sur « Plus » même sans erreur d’action');
  // Regression: U3 (vérification de la seconde relecture) — jeton refusé par
  // Spotify : « Spotify non connecté » à côté de « En lecture à … sur Enceinte ».
  // Le titre n'est affiché que pour un Spotify vérifié et prêt.
  await page.update({ spotify: { ...connected, connected: false, lastAction: null, lastError: 'Connexion Spotify refusée ou expirée : reconnecte Spotify.',
    health: { state: 'disconnected', device: null, checkedAt: at, retryAt: 0 } } });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify non connecté');
  assert.equal(page.$('spotifyText').textContent, 'Connexion Spotify refusée ou expirée : reconnecte Spotify.', 'non connecté : pas de titre « en lecture »');
  await page.update({ spotify: { ...connected, lastAction: null, health: { state: 'unknown', device: null, checkedAt: 0 } } });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify : vérification…');
  assert.equal(page.$('spotifyText').textContent, '', 'vérification en cours : pas de titre « en lecture »');

  // Pastille de la Scène : mène au panneau Spotify.
  await page.click(page.$('spotifyChip'));
  assert.equal(page.doc.body.dataset.tab, 'plus');

  // Appareil enregistré absent : affiché « (introuvable) », sélectionné, rien n'est envoyé.
  await page.update({ spotify: { ...connected, deviceId: 'pc-OLD', deviceName: 'PC du bar', health: { state: 'no-device', device: { id: 'pc-OLD', name: 'PC du bar' }, checkedAt: at },
    devices: [{ id: 'dev-2', name: 'Enceinte', active: false }] } });
  const before = page.postsTo('/api/staff/spotify').length;
  await page.poll();
  assert.deepEqual(texts(page.$('spotifyDevice').options), ['Appareil actif de Spotify', 'Enceinte', 'PC du bar (introuvable)']);
  assert.equal(page.$('spotifyDevice').value, 'pc-OLD');
  assert.equal(page.postsTo('/api/staff/spotify').length, before, 'aucun choix d’appareil envoyé sans geste du bar');
  // Liste ouverte (focus) : pas reconstruite sous le doigt.
  page.$('spotifyDevice').focus();
  await page.update({ spotify: { ...page.world.spotify, devices: [{ id: 'autre', name: 'Autre' }] } });
  assert.deepEqual(texts(page.$('spotifyDevice').options), ['Appareil actif de Spotify', 'Enceinte', 'PC du bar (introuvable)']);
  page.doc.activeElement = null;
  // Rechoisir l'appareil introuvable : le nom part sans « (introuvable) ».
  await page.update({ spotify: { ...page.world.spotify, devices: [{ id: 'dev-2', name: 'Enceinte' }] } });
  page.replies['/api/staff/spotify'] = { ok: true };
  await page.change(page.$('spotifyDevice'), 'pc-OLD');
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'device', deviceId: 'pc-OLD', deviceName: 'PC du bar' });

  // « Vérifier Spotify » (ancien « Actualiser la liste ») : vérification sur le serveur.
  assert.equal(page.$('spotifyCheck').textContent, 'Vérifier Spotify');
  page.replies['/api/staff/spotify'] = body => body.action === 'refresh'
    ? { ok: true, health: { state: 'ready', device: { id: 'pc-NEW', name: 'PC du bar', active: true }, checkedAt: Date.now(), adopted: true } } : { ok: true };
  await page.update({ spotify: { ...connected, health: ready } });
  await page.click(page.$('spotifyCheck'));
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'refresh' });
  assert.deepEqual(page.toast(), { text: 'Spotify connecté · PC du bar', bad: false });
  await page.change(page.$('spotifyDevice'), 'dev-1');
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'device', deviceId: 'dev-1', deviceName: 'PC du bar' });
  assert.equal(page.toast().text, 'Appareil Spotify enregistré');
  await page.change(page.$('spotifyDevice'), 'dev-2');
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'device', deviceId: 'dev-2', deviceName: 'Enceinte' },
    'le nom enregistré ne garde pas « (actif) »');
  await page.change(page.$('spotifyDevice'), '');
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'device', deviceId: '', deviceName: '' });
  page.replies['/api/staff/spotify'] = { ok: true, health: { state: 'no-device', device: { id: 'dev-2', name: 'Enceinte' } } };
  await page.click(page.$('spotifyCheck'));
  assert.deepEqual(page.toast(), { text: 'Spotify connecté, aucun appareil : ouvre Spotify sur Enceinte', bad: true });
  page.replies['/api/staff/spotify'] = { ok: true, health: { state: 'disconnected', device: null } };
  await page.click(page.$('spotifyCheck'));
  assert.deepEqual(page.toast(), { text: 'Spotify non connecté', bad: true });
  page.replies['/api/staff/spotify'] = { status: 401, error: 'Connexion Spotify expirée.' };
  await page.click(page.$('spotifyCheck'));
  assert.deepEqual(page.toast(), { text: 'Connexion Spotify expirée.', bad: true });
  page.replies['/api/staff/spotify'] = { ok: true };

  // Réglages de relance et de coupure : chacun s'enregistre seul.
  page.replies['/api/staff/spotify'] = body => { if (body.action === 'options') Object.assign(page.world.spotify, body); return { ok: true }; };
  await page.change(page.$('spotifyAutoResume'), false);
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'options', autoResume: false });
  assert.equal(status('spotifyAutoResume'), 'Enregistré ✓');
  await page.poll();
  assert.equal(page.$('spotifyAutoResume').checked, false, 'relu sur le serveur, la case suit le serveur');
  await page.change(page.$('spotifyAutoPause'), true);
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'options', autoPause: true });
  await page.type(page.$('spotifyDelay'), '0');
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'options', resumeDelaySec: 0 }, '0 s permis');
  const sent = page.postsTo('/api/staff/spotify').length;
  for (const value of ['', '  ', '11']) {
    await page.type(page.$('spotifyLead'), value);
    page.runTimers(800);
    await page.flush();
    assert.equal(status('spotifyLead'), 'Non enregistré : entre 0 et 10 secondes', `silence « ${value} »`);
  }
  assert.equal(page.postsTo('/api/staff/spotify').length, sent, 'un champ vidé n’enregistre pas 0 s en silence');
  await page.type(page.$('spotifyLead'), '4');
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'options', pauseLeadSec: 4 });
  // Spotify connecté : changer de Client ID le déconnecte, le bar confirme.
  page.confirmAnswer = false;
  await page.type(clientId, 'fedcba98765432100');
  await page.change(clientId);
  assert.match(page.confirms.at(-1), /^Changer le Client ID déconnecte Spotify/);
  assert.equal(clientId.value, '0123456789abcdef', 'changement refusé : l’ancien identifiant revient');
  page.confirmAnswer = true;

  // Commandes manuelles.
  await page.click(page.$('spotifyPlay'));
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'play' });
  assert.equal(page.toast().text, 'Spotify relancé');
  await page.click(page.$('spotifyPause'));
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'pause' });
  assert.equal(page.toast().text, 'Spotify en pause');
  page.confirmAnswer = false;
  const count = page.posts.length;
  await page.click(page.$('spotifyDisconnect'));
  assert.equal(page.posts.length, count, 'déconnexion annulée');
  page.confirmAnswer = true;
  await page.click(page.$('spotifyDisconnect'));
  assert.deepEqual(page.lastPost('/api/staff/spotify').body, { action: 'disconnect' });
  assert.equal(page.toast().text, 'Spotify déconnecté');
  // Champs en cours de saisie : pas écrasés par le rafraîchissement.
  page.$('spotifyDelay').focus();
  page.$('spotifyDelay').value = '7';
  await page.poll();
  assert.equal(page.$('spotifyDelay').value, '7');
  page.doc.activeElement = null;
});

// ------------------------------------------------------------------ mode serveur (#27)
// Sur le serveur, /staff s'ouvre aussi sans clé (retour de Spotify) : la page
// garde la clé de l'adresse pour l'onglet et la relit. Jamais en mode PC.
const serverWorld = (extra = {}) => ({ ...baseWorld(), app: { version: '1.0.0', mode: 'server' }, ...extra });

test('SP8 clé gardée pour l’onglet : mode serveur seulement, mémoire bloquée sans dommage', async () => {
  const session = sessionMap();
  await openPage({ world: serverWorld(), session });
  assert.equal(session.map.get('bar-key'), KEY, 'clé de l’adresse gardée pour l’onglet');
  for (const [label, world] of [['mode PC', { ...baseWorld(), app: { version: '1.0.0', mode: 'pc' } }], ['sans app', baseWorld()]]) {
    const kept = sessionMap();
    await openPage({ world, session: kept });
    assert.equal(kept.map.size, 0, `${label} : rien n’est gardé`);
  }
  // Mémoire de l'onglet bloquée : aucune exception, la page marche comme avant.
  const blocked = await openPage({ world: serverWorld(), session: sessionMap({}, { throws: true }) });
  assert.equal(blocked.fetches[0].url, `/api/staff/state?key=${KEY}`);
  assert.equal(blocked.fetches[0].options.headers['x-staff-key'], KEY);
  const normal = await openPage({ world: serverWorld(), session: sessionMap() });
  assert.equal(blocked.$('kfPill').textContent, normal.$('kfPill').textContent);
  assert.equal(blocked.$('kfPill').className, normal.$('kfPill').className);
  assert.equal(normal.$('kfPill').textContent, 'KaraFun connecté (démo)');
});

test('SP9 relecture sans ?key= : la clé gardée sert, celle de l’adresse l’emporte, pastille sans clé', async () => {
  const kept = await openPage({ search: '', world: serverWorld(), session: sessionMap({ 'bar-key': KEY }) });
  assert.equal(kept.fetches[0].url, `/api/staff/state?key=${KEY}`, 'clé relue dans la mémoire de l’onglet');
  assert.equal(kept.fetches[0].options.headers['x-staff-key'], KEY);
  assert.equal(kept.$('printLink').href, `/print?key=${KEY}`);
  assert.equal(kept.$('statsLink').href, `/stats?key=${KEY}`);
  assert.equal(kept.$('staffQr').src, `/qr/staff.svg?key=${KEY}`);
  // La clé de l'adresse l'emporte, puis remplace celle de l'onglet.
  const session = sessionMap({ 'bar-key': KEY });
  const other = await openPage({ search: '?key=654321', world: serverWorld(), session });
  assert.equal(other.fetches[0].url, '/api/staff/state?key=654321');
  assert.equal(other.fetches[0].options.headers['x-staff-key'], '654321');
  assert.equal(other.$('printLink').href, '/print?key=654321');
  assert.equal(session.map.get('bar-key'), '654321');
  // Sans clé ni mémoire : la pastille dit ce qui manque.
  for (const [label, memory] of [['sans mémoire', null], ['mémoire vide', sessionMap()]]) {
    const anonymous = await openPage({ search: '', world: serverWorld(), session: memory });
    assert.equal(anonymous.fetches[0].url, '/api/staff/state', label);
    anonymous.stateStatus = 403;
    await anonymous.poll();
    assert.equal(anonymous.$('kfPill').textContent, 'Clé du bar manquante', label);
    assert.equal(anonymous.$('kfPill').className, 'pill bad', label);
  }
  // Avec une clé refusée : le message d'avant.
  kept.stateStatus = 403;
  await kept.poll();
  assert.equal(kept.$('kfPill').textContent, 'Programme arrêté ?');
  assert.equal(kept.$('kfPill').className, 'pill bad');
});

test('SP10 connexion Spotify du mode serveur : même onglet, origine du retour, textes du tunnel SSH', async () => {
  const redirectUri = 'http://127.0.0.1:3000/spotify/callback';
  const spotify = { configured: true, connected: false, redirectUri, clientId: '0123456789abcdef',
    health: { state: 'disconnected', device: null, checkedAt: 0, retryAt: 0 } };
  const url = 'https://accounts.spotify.com/authorize?client_id=fake';
  const open = async (options = {}) => {
    const page = await openPage({ world: serverWorld({ spotify: { ...spotify, ...options.spotify } }), session: sessionMap(), ...options });
    page.replies['/api/staff/spotify'] = body => body.action === 'auth-url' ? { url } : { ok: true };
    return page;
  };
  const pcWarning = 'Fais cette connexion depuis le PC du bar : Spotify revient sur son adresse locale.';
  const tunnel = 'depuis un PC relié au serveur par un tunnel SSH (voir DEPLOIEMENT-SERVEUR.md)';

  // Page ouverte par le tunnel, sur l'origine du retour : Spotify dans le même onglet.
  const page = await open();
  await page.click(page.$('spotifyLogin'));
  assert.deepEqual(page.postsTo('/api/staff/spotify').map(post => post.body), [{ action: 'auth-url' }]);
  assert.deepEqual(page.assigned, [url], 'même onglet : le retour retrouve la clé de l’onglet');
  assert.deepEqual(page.opened, [], 'aucun nouvel onglet');
  assert.notEqual(page.toast().text, pcWarning, 'pas d’avertissement du mode PC');
  await page.click(page.$('spotifyReconnect'));
  assert.deepEqual(page.assigned, [url, url], '« Reconnecter Spotify » : même parcours');
  assert.deepEqual(page.opened, []);
  // Relecture sans ?key= : même onglet aussi.
  const reread = await open({ search: '', session: sessionMap({ 'bar-key': KEY }) });
  await reread.click(reread.$('spotifyLogin'));
  assert.deepEqual(reread.assigned, [url]);

  // Page ouverte par une autre origine : le retour ne l'atteindrait pas.
  // 127.0.0.1:3001 : tunnel ouvert sur un autre port local (kit Windows sur 3000).
  for (const [origin, hostname] of [['https://bar.exemple.fr', 'bar.exemple.fr'], ['http://localhost:3000', 'localhost'],
    ['http://127.0.0.1:3001', '127.0.0.1']]) {
    const elsewhere = await open({ origin, hostname });
    await elsewhere.click(elsewhere.$('spotifyLogin'));
    assert.deepEqual(elsewhere.toast(), { text: `Connecte Spotify ${tunnel} : ouvre la page du bar par http://127.0.0.1:3000.`, bad: true }, origin);
    assert.equal(elsewhere.postsTo('/api/staff/spotify').length, 0, `${origin} : aucune demande`);
    assert.deepEqual(elsewhere.assigned, [], origin);
    assert.deepEqual(elsewhere.opened, [], origin);
  }
  // Adresse de retour illisible : texte court.
  const unknown = await open({ spotify: { redirectUri: '' } });
  await unknown.click(unknown.$('spotifyLogin'));
  assert.deepEqual(unknown.toast(), { text: `Connecte Spotify ${tunnel}.`, bad: true });
  assert.equal(unknown.postsTo('/api/staff/spotify').length, 0);
  assert.deepEqual([unknown.assigned, unknown.opened], [[], []]);
  // Mémoire de l'onglet bloquée : le retour ne retrouverait pas la clé, nouvel onglet.
  const blocked = await open({ session: sessionMap({}, { throws: true }) });
  await blocked.click(blocked.$('spotifyLogin'));
  assert.deepEqual(blocked.opened, [[url, '_blank', 'noopener']]);
  assert.deepEqual(blocked.assigned, []);
  assert.deepEqual(blocked.toast(), { text: 'Spotify s’ouvre dans un nouvel onglet : une fois connecté, ferme-le et reviens sur cette page.', bad: false });
  // Refus du serveur : message rouge, rien d'ouvert.
  const refused = await open();
  refused.replies['/api/staff/spotify'] = { status: 400, error: 'Client ID Spotify manquant.' };
  await refused.click(refused.$('spotifyLogin'));
  assert.deepEqual(refused.toast(), { text: 'Client ID Spotify manquant.', bad: true });
  assert.deepEqual([refused.assigned, refused.opened], [[], []]);

  // Textes du mode serveur.
  assert.equal(page.$('spotifyDevicesHint').textContent, 'le PC de KaraFun, un téléphone, une enceinte');
  assert.equal(page.$('spotifyReconnectHint').textContent, `${tunnel}.`);
  assert.equal(page.$('spotifyLoginWhere').textContent, tunnel);
  const connected = await open({ spotify: { connected: true, health: { state: 'unknown', device: null, checkedAt: 0 } } });
  connected.confirmAnswer = false;
  await connected.type(connected.$('spotifyClientId'), 'fedcba98765432100');
  await connected.change(connected.$('spotifyClientId'));
  assert.equal(connected.confirms.at(-1), `Changer le Client ID déconnecte Spotify : il faudra se reconnecter ${tunnel}. Continuer ?`);
  // Mode PC : textes inchangés, jamais touchés par le script.
  const pc = await openPage({ world: { ...baseWorld(), app: { version: '1.0.0', mode: 'pc' }, spotify: { ...spotify, connected: true,
    health: { state: 'unknown', device: null, checkedAt: 0 } } } });
  assert.equal(pc.$('spotifyDevicesHint').textContent, 'ce PC, celui de KaraFun, une enceinte');
  assert.equal(pc.$('spotifyReconnectHint').textContent, 'depuis ce PC : Spotify revient sur son adresse locale.');
  assert.equal(pc.$('spotifyLoginWhere').textContent, 'depuis ce PC');
  pc.confirmAnswer = false;
  await pc.type(pc.$('spotifyClientId'), 'fedcba98765432100');
  await pc.change(pc.$('spotifyClientId'));
  assert.equal(pc.confirms.at(-1), 'Changer le Client ID déconnecte Spotify : il faudra se reconnecter depuis ce PC. Continuer ?');
});

test('diagnostic KaraFun : recherche de test et ajout d’essai', async () => {
  const page = await openPage();
  assert.match(page.$('diag').textContent, /ServeurdemoCode123456ConnectéouiDonnées reçuesoui/);
  assert.match(page.$('diag').textContent, /Durée moyenne mesurée4,5 min/);
  // Deux réglages de la fiche : la valeur reçue, sinon un tiret.
  const settings = async preferences => {
    await page.update({ kf: { ...page.world.kf, preferences } });
    return page.$('diag').textContent.match(/Demander les options(.*?)Rotation des chanteurs(.*?)Droits reçus/).slice(1);
  };
  assert.deepEqual(await settings(null), ['—', '—']);
  assert.deepEqual(await settings({ askSingerName: false }), ['—', '—'], 'non reçus');
  assert.deepEqual(await settings({ askOptions: true, singerRotation: false }), ['coché', 'coupée']);
  assert.deepEqual(await settings({ askOptions: false, singerRotation: true }), ['décoché : dernière ligne du menu « Options » de KaraFun (« Lecture » sur Mac)',
    'activée : choisis « Désactiver la rotation des chanteurs » dans KaraFun']);
  assert.match(page.$('kfEvents').textContent, /^21:15:30 ← status \{"state":"playing"\}$/);
  const field = page.$('testQ');
  field.value = 'Q';
  await page.click(page.$('testSearch'));
  assert.deepEqual(page.searches, [], 'une lettre ne lance pas de recherche');
  assert.equal(page.$('testRes').innerHTML, '');
  field.value = ' Queen ';
  await page.key(field, 'Enter');
  assert.deepEqual(page.searches, ['Queen'], 'Entrée lance la recherche, texte nettoyé');
  assert.equal(page.fetches.find(request => request.url.startsWith('/api/search?')).options.headers['x-staff-key'], KEY,
    'le diagnostic garde la clé du bar en mode serveur');
  assert.deepEqual(texts(page.all('testRes', 'li .muted')), ['Queen · id 42', 'ABBA · id 7']);
  await page.click(page.in('testRes', '[data-add="42"]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'test-add', songId: 42 }, 'l’identifiant part en nombre');
  assert.equal(page.toast().text, 'Envoyé à KaraFun : regarde sa file');
  await page.key(field, 'a');
  assert.deepEqual(page.searches, ['Queen'], 'seule Entrée déclenche la recherche');
  field.value = 'Rien';
  await page.click(page.$('testSearch'));
  assert.equal(page.$('testRes').textContent, 'Aucun résultat');
  field.value = 'Panne';
  await page.click(page.$('testSearch'));
  assert.equal(page.$('testRes').textContent, 'Catalogue KaraFun indisponible.', 'la raison de l’échec est affichée');
  // Temps entre deux titres compté dans les heures estimées : mesuré, ou valeur par défaut.
  assert.match(page.$('diag').textContent, /Temps entre deux titres—/);
  await page.update({ songGapSec: 10, songGapMeasured: false });
  assert.match(page.$('diag').textContent, /Temps entre deux titres10 s \(par défaut, pas encore mesuré\)/);
  await page.update({ songGapSec: 9, songGapMeasured: true });
  assert.match(page.$('diag').textContent, /Temps entre deux titres9 s \(mesuré\)/);
  // Sans connexion KaraFun : invitation à saisir le code.
  await page.update({ kf: null });
  assert.equal(page.$('kfPill').textContent, 'KaraFun : pas de code');
  assert.equal(page.$('diag').textContent, 'ÉtatSaisis le code KaraFun ci-dessus.');
  assert.match(page.$('staffAlerts').textContent, /KaraFun n’a pas de code/, 'alerte visible sur tous les écrans');
  await page.click(page.in('staffAlerts', '[data-alert-goto]'));
  assert.equal(page.doc.body.dataset.tab, 'plus');
  assert.equal(page.doc.activeElement, page.$('code'));
  assert.equal(page.$('kfQueue').textContent, '');
});

test('règles de la soirée, envoi et lecture automatiques, rotation et version', async () => {
  const world = baseWorld();
  world.app = { version: '0.4.0', commit: 'abc1234', builtAt: '2026-10-01T12:00:00.000Z' };
  world.settings = { ...world.settings, repeatWarnMin: 30, presenceGraceSec: 45, presenceMaxSkips: 2, interleaveArrivals: false,
    guestIsTurn: true };
  const page = await openPage({ world });
  assert.equal(page.$('appVersion').textContent, '0.4.0 · abc1234');
  assert.match(page.$('appVersion').title, /^Version installée, construite le /);
  assert.equal(page.$('repeatWarnMin').value, 30);
  assert.equal(page.$('interleaveArrivals').checked, false);
  assert.equal(page.$('guestKeepsFirst').checked, false, 'duo invité compté comme le premier titre');
  assert.equal(page.$('rotationPeople').checked, true);
  assert.equal(page.$('rotationLine').checked, false, 'état sans `waitLine` : un mode par tours');
  assert.deepEqual(['lineRules', 'lineChecks', 'turnChecks', 'turnFields', 'fairnessLineNote'].map(id => page.$(id).hidden), [true, true, false, false, true]);
  assert.equal(page.doc.getElementById('saveRules'), null, 'plus de bouton « Enregistrer les règles »');
  page.$('requirePresence').checked = true;
  dispatch(page.$('requirePresence'), 'input');
  await page.change(page.$('requirePresence'));
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { requirePresence: true });
  assert.equal(page.postsTo('/api/staff/settings').length, 1, 'une case cochée part une seule fois');
  for (const [id, value, body] of [['gap', '3', { gap: 3 }], ['cap', '5', { cap: 5 }], ['firstRunMax', '2', { firstRunMax: 2 }],
    ['playDelaySec', '6', { playDelaySec: 6 }],
    ['pushDelaySec', '20', { pushDelaySec: 20 }], ['repeatWarnMin', '0', { repeatWarnMin: 0 }],
    ['presenceGraceSec', '60', { presenceGraceSec: 60 }], ['presenceMaxSkips', '4', { presenceMaxSkips: 4 }]]) {
    await page.type(page.$(id), value);
    page.runTimers(800);
    await page.flush();
    assert.deepEqual(page.lastPost('/api/staff/settings').body, body, id);
  }
  // Champ vidé : rien n'est envoyé (0 serait une vraie valeur), et la saisie reste.
  const sent = page.postsTo('/api/staff/settings').length;
  await page.type(page.$('pushDelaySec'), '');
  page.runTimers(800);
  await page.flush();
  assert.equal(page.postsTo('/api/staff/settings').length, sent);
  assert.equal(page.doc.body.querySelector('[data-save-status="pushDelaySec"]').textContent, 'Non enregistré : entre 0 et 180 secondes');
  // Une règle changée ailleurs s'affiche dès que le champ n'est plus modifié.
  await page.update({ settings: { ...world.settings, presenceGraceSec: 90, gap: 3 } });
  assert.equal(page.$('presenceGraceSec').value, 90);
  assert.equal(page.$('pushDelaySec').value, '', 'la saisie refusée reste à corriger');
  // Pendant la frappe, un rafraîchissement ne remet pas l'ancienne valeur.
  page.$('cap').focus();
  await page.type(page.$('cap'), '7');
  page.doc.activeElement = null;
  await page.poll();
  assert.equal(page.$('cap').value, '7');
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { cap: 7 });
  // Page passée en arrière-plan : la saisie en attente part tout de suite.
  await page.type(page.$('gap'), '5');
  page.doc.hidden = true;
  for (const listener of page.doc.listeners.visibilitychange) listener({});
  await page.flush();
  page.doc.hidden = false;
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { gap: 5 });
  await page.change(page.$('auto'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { auto: true });
  await page.change(page.$('autoPlay'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { autoPlay: true });
  // Un mode par tours choisi coupe la file d'attente dans le même envoi.
  await page.change(page.$('rotationTables'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { waitLine: false, tableRotation: true, weightedTables: false });
  assert.equal(page.toast().text, 'Mode de rotation enregistré ; l’ordre de la file est refait');
  await page.change(page.$('rotationCompromise'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { waitLine: false, tableRotation: true, weightedTables: true });
  await page.change(page.$('rotationPeople'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { waitLine: false, tableRotation: false, weightedTables: false });
  await page.change(page.$('rotationLine'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { waitLine: true }, 'le mode par tours réglé reste en réserve');
  assert.equal(page.toast().text, 'Mode de rotation enregistré ; l’ordre de la file est refait');
  const count = page.posts.length;
  await page.change(page.$('rotationTables'), false);
  await page.change(page.$('rotationLine'), false);
  assert.equal(page.posts.length, count, 'un bouton radio décoché n’envoie rien');
  await page.change(page.$('interleaveArrivals'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { interleaveArrivals: true });
  await page.change(page.$('guestKeepsFirst'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { guestIsTurn: false });
  await page.update({ settings: { ...world.settings, tableRotation: true, weightedTables: true }, app: {} });
  assert.equal(page.$('rotationCompromise').checked, true);
  assert.equal(page.$('rotationTables').checked, false);
  // File d'attente en service (réglage d'origine) : son choix est coché même
  // si un mode par tours reste réglé en réserve, l'avance apparaît, et les
  // réglages propres aux tours sont repliés.
  await page.update({ settings: { ...world.settings, waitLine: true, lineHeadStartMin: 45, tableRotation: true, weightedTables: true } });
  assert.deepEqual(['rotationLine', 'rotationPeople', 'rotationTables', 'rotationCompromise'].map(id => page.$(id).checked), [true, false, false, false]);
  assert.deepEqual(['lineRules', 'lineChecks', 'turnChecks', 'turnFields', 'fairnessLineNote'].map(id => page.$(id).hidden), [false, false, true, true, false]);
  assert.equal(page.$('lineHeadStartMin').value, 45);
  await page.type(page.$('lineHeadStartMin'), '30');
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { lineHeadStartMin: 30 });
  const kept = page.postsTo('/api/staff/settings').length;
  await page.type(page.$('lineHeadStartMin'), '121');
  page.runTimers(800);
  await page.flush();
  assert.equal(page.postsTo('/api/staff/settings').length, kept, 'au-delà de 120 minutes, rien ne part');
  assert.equal(page.doc.body.querySelector('[data-save-status="lineHeadStartMin"]').textContent, 'Non enregistré : entre 0 et 120 minutes');
  // Les deux cases de la file : état reçu sans elles (serveur d'avant) =
  // réglage d'origine, tables qui alternent et pas de premiers passages d'abord.
  assert.deepEqual(['lineTableTurn', 'lineFirstFirst'].map(id => page.$(id).checked), [true, false]);
  await page.change(page.$('lineTableTurn'), false);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { lineTableTurn: false });
  assert.equal(page.toast().text, 'Réglage enregistré ; l’ordre de la file est refait');
  await page.change(page.$('lineFirstFirst'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { lineFirstFirst: true });
  assert.equal(page.toast().text, 'Réglage enregistré ; l’ordre de la file est refait');
  await page.update({ settings: { ...world.settings, waitLine: true, lineHeadStartMin: 45, lineTableTurn: true, lineFirstFirst: false } });
  assert.deepEqual(['lineTableTurn', 'lineFirstFirst'].map(id => page.$(id).checked), [true, false], 'l’état du serveur l’emporte');
  await page.update({ settings: { ...world.settings, waitLine: true, lineHeadStartMin: 45, lineTableTurn: false, lineFirstFirst: true } });
  assert.deepEqual(['lineTableTurn', 'lineFirstFirst'].map(id => page.$(id).checked), [false, true]);
  assert.equal(page.$('appVersion').textContent, '');
  assert.equal(page.$('appVersion').title, 'Version installée sur ce PC');
});

// ------------------------------------------------------------------ v1.4 : retours du bar
test('duo improvisé : le partenaire choisi reste choisi pendant les rafraîchissements', async () => {
  const world = baseWorld();
  world.stage = { ours: true, ids: ['alice'], queueId: 'q-live', title: 'Seul', singers: [{ id: 'alice', name: 'Alice', table: 'Table 1' }] };
  const page = await openPage({ world });
  const select = page.$('markDuoPartner');
  select.focus();
  select.value = 'dora';
  await page.poll();
  assert.equal(select.value, 'dora', 'choix gardé pendant que la liste a le focus');
  page.doc.activeElement = null; // liste native refermée sur le téléphone
  await page.poll();
  assert.equal(page.$('markDuoPartner').value, 'dora', 'choix gardé après la fermeture de la liste');
  await page.click(page.$('markDuoBtn'));
  assert.match(page.confirms.at(-1), /Dora/, 'la confirmation nomme le partenaire');
  assert.deepEqual(page.lastPost('/api/staff/duo-mark').body, { queueId: 'q-live', partnerId: 'dora' });
});

test('réglage Battle tapé puis champ quitté : le rafraîchissement ne remet pas l’ancienne valeur', async () => {
  const world = baseWorld();
  world.settings = { ...world.settings, battleCooldownMin: 10, battleRejectedCooldownMin: 5, battleVoteMin: 5, battleMinVoters: 5 };
  const page = await openPage({ world });
  const field = page.$('battleCooldownMin');
  assert.equal(String(field.value), '10');
  field.focus();
  await page.type(field, '20');
  page.doc.activeElement = null; // clavier du téléphone refermé
  await page.poll();
  assert.equal(page.$('battleCooldownMin').value, '20');
});

test('repère tapé puis champ quitté : le rafraîchissement ne l’efface pas', async () => {
  const page = await openPage();
  const note = () => page.in('identityBody', '[data-identity-person="alice"] [data-identity-note]');
  note().focus();
  await page.type(note(), 'casquette');
  page.doc.activeElement = null;
  await page.poll();
  assert.equal(note().value, 'casquette');
});

test('enregistrement automatique : une réponse en retard n’écrase pas la saisie suivante', async () => {
  const page = await openPage();
  const field = page.$('gap');
  const status = () => page.doc.body.querySelector('[data-save-status="gap"]').textContent;
  let release;
  page.replies['/api/staff/settings'] = () => new Promise(resolve => { release = resolve; });
  await page.type(field, '6');
  page.runTimers(800);
  await page.flush();
  assert.equal(status(), 'Enregistrement…');
  await page.type(field, '7');
  release({ ok: true });
  await page.flush();
  assert.equal(status(), 'Modifié…', 'la réponse pour 6 ne marque pas 7 comme enregistré');
  assert.equal(field.value, '7');
  page.replies['/api/staff/settings'] = { ok: true };
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.postsTo('/api/staff/settings').map(post => post.body), [{ gap: 6 }, { gap: 7 }]);
  assert.equal(status(), 'Enregistré ✓');
  // Refus pendant qu'une nouvelle saisie attend : la nouvelle saisie prime.
  page.replies['/api/staff/settings'] = () => new Promise(resolve => { release = resolve; });
  await page.type(field, '8');
  page.runTimers(800);
  await page.flush();
  await page.type(field, '9');
  release({ status: 400, error: 'Refusé.' });
  await page.flush();
  assert.equal(status(), 'Modifié…');
  // Valeur remise à celle du serveur avant l'envoi : rien ne part.
  const sent = page.postsTo('/api/staff/settings').length;
  await page.type(field, '4');
  page.runTimers(800);
  await page.flush();
  assert.equal(page.postsTo('/api/staff/settings').length, sent);
  // La confirmation s'efface après quelques secondes.
  page.runTimers(2600);
});

test('téléphone : cinq onglets, onglet gardé dans l’adresse, Retour d’Android et badges', async () => {
  const world = queueWorld();
  world.soloInvitations = [{ id: 'one', tableId: 'Comptoir', expiresAt: Date.now() + 60000 }];
  const page = await openPage({ world, hash: '#file' });
  const body = page.doc.body;
  const tab = name => body.querySelector(`[data-tab-btn="${name}"]`);
  assert.equal(body.dataset.tab, 'file', 'onglet repris de l’adresse');
  assert.equal(tab('file').getAttribute('aria-current'), 'page');
  assert.ok(tab('file').classList.contains('on'));
  assert.deepEqual([...new Set(body.querySelectorAll('section.card').map(section => section.dataset.tab))],
    ['scene', 'file', 'accueil', 'reperes', 'plus'], 'chaque carte appartient à un onglet, dans l’ordre');
  assert.equal(page.$('tabBadgeFile').textContent, '8');
  assert.equal(page.$('tabBadgeFile').hidden, false);
  assert.equal(page.$('tabBadgeAccueil').textContent, '1', 'invitations individuelles en attente');
  assert.equal(page.$('tabDotPlus').hidden, true);
  await page.click(tab('accueil'));
  assert.equal(body.dataset.tab, 'accueil');
  assert.equal(page.history.at(-1).url, `/staff?key=${KEY}#accueil`);
  assert.equal(page.stored.get('bar-tab'), 'accueil');
  await page.poll();
  assert.equal(body.dataset.tab, 'accueil', 'le rafraîchissement ne change jamais d’onglet');
  const steps = page.history.length;
  await page.click(tab('accueil'));
  assert.equal(page.history.length, steps, 'retoucher l’onglet ouvert n’ajoute pas d’étape');
  await page.click(tab('plus'));
  await page.back();
  assert.equal(body.dataset.tab, 'accueil', 'Retour revient à l’onglet précédent');
  // Une fenêtre ouverte a sa propre étape : Retour la ferme sans changer d'onglet.
  await page.click(tab('accueil'));
  const before = page.history.length;
  await page.click(page.in('tBody', '[data-table-more="1"]'));
  assert.equal(page.history.length, before + 1);
  await page.click(page.$('tableSheetQr'));
  assert.equal(page.history.length, before + 1, 'le QR reprend l’étape de la fiche');
  assert.equal(page.history.at(-1).state.dialog, 'tableQrDialog');
  await page.back();
  assert.equal(page.$('tableQrDialog').open, false, 'Retour ferme d’abord une fenêtre ouverte');
  assert.equal(body.dataset.tab, 'accueil', 'sans changer d’onglet');
  await page.click(page.in('tBody', '[data-table-qr="1"]'));
  await page.click(page.$('tableQrClose'));
  assert.equal(page.history.length, before, 'fermée d’un bouton : son étape est retirée');
  // Fenêtre ouverte autrement (ancienne étape) : Retour la ferme aussi.
  page.$('shareDialog').showModal();
  await page.back();
  assert.equal(page.$('shareDialog').open, false);
  assert.equal(body.dataset.tab, 'file');
  await page.click(page.$('staffTabs'));
  assert.equal(body.dataset.tab, 'file', 'un appui hors des boutons ne change rien');
  // Point sur « Plus » : Battle demandée, KaraFun perdu ou Spotify en erreur.
  await page.update({ battle: { id: 5, phase: 'requested', selectedSong: { title: 'Africa' } } });
  assert.equal(page.$('tabDotPlus').hidden, false);
  await page.update({ battle: { phase: 'idle' }, spotify: { configured: true, connected: false, lastError: 'Spotify : erreur.' } });
  assert.equal(page.$('tabDotPlus').hidden, false);
  await page.update({ spotify: null, kf: { ...baseWorld().kf, ready: false, connected: false } });
  assert.equal(page.$('tabDotPlus').hidden, false);
  await page.update({ kf: baseWorld().kf, queue: [], soloInvitations: [] });
  assert.equal(page.$('tabDotPlus').hidden, true);
  assert.equal(page.$('tabBadgeFile').hidden, true, 'file vide : pas de badge');
  assert.equal(page.$('tabBadgeAccueil').hidden, true);
  // Sans onglet dans l'adresse : le dernier ouvert ; mémoire indisponible : Scène.
  const again = await openPage({ storage: { 'bar-tab': 'reperes' } });
  assert.equal(again.doc.body.dataset.tab, 'reperes');
  const strict = await openPage({ storageThrows: true, storage: { 'bar-tab': 'inconnu' } });
  assert.equal(strict.doc.body.dataset.tab, 'scene');
  await strict.click(strict.doc.body.querySelector('[data-tab-btn="plus"]'));
  assert.equal(strict.doc.body.dataset.tab, 'plus', 'fonctionne sans mémoire du navigateur');
  await strict.back();
  assert.equal(strict.doc.body.dataset.tab, 'scene');
});

test('barre du haut : état KaraFun du pont, alerte impossible à manquer, reconnexion et avertissements', async () => {
  const world = baseWorld();
  world.kf = { ...world.kf, connection: { phase: 'ready', level: 'ok', label: 'KaraFun connecté au bar', since: Date.now(), attempt: 0 } };
  const page = await openPage({ world });
  const pill = page.$('kfPill');
  assert.equal(pill.textContent, 'KaraFun connecté au bar');
  assert.equal(pill.className, 'pill ok');
  await page.update({ kf: { ...world.kf, ready: false, connection: { phase: 'retry', level: 'wait', label: 'Reconnexion à KaraFun…', since: Date.now(), attempt: 2 } } });
  assert.equal(pill.className, 'pill warn');
  assert.equal(page.in('staffAlerts', '.kf-alert'), null, 'une reconnexion en cours n’alarme pas');
  await page.update({ kf: { ...world.kf, ready: false, connection: { phase: 'failed', level: 'error', label: 'KaraFun injoignable', since: Date.now(), attempt: 5 } } });
  assert.equal(pill.className, 'pill bad');
  assert.equal(page.in('staffAlerts', '.kf-alert span').textContent, 'KaraFun injoignable : les titres ne partent plus.');
  await page.click(page.in('staffAlerts', '[data-alert-reconnect]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'reconnect' });
  assert.equal(page.toast().text, 'Reconnexion…');
  // Reconnecter garde une connexion qui marche : la réponse du serveur le dit.
  page.replies['/api/staff/kf'] = { ok: true, kept: true, message: 'KaraFun est déjà connecté : connexion gardée.' };
  await page.click(page.in('staffAlerts', '[data-alert-reconnect]'));
  assert.equal(page.toast().text, 'KaraFun est déjà connecté : connexion gardée.');
  delete page.replies['/api/staff/kf'];
  // Nom encore tenu par l'ancienne connexion : alerte impossible à fermer,
  // avec le changement de nom immédiat.
  const alert = 'KaraFun garde encore l’ancienne connexion de FileKaraoke : un autre nom sera pris dans 1 min 20.';
  await page.update({ kf: { ...world.kf, ready: false, connection: { phase: 'waiting-name', level: 'wait', label: 'KaraFun garde encore l’ancienne connexion de FileKaraoke', since: Date.now(), attempt: 1, canRename: true, alert } } });
  assert.equal(page.in('staffAlerts', '.kf-alert span').textContent, alert);
  assert.equal(page.in('staffAlerts', '.kf-alert [data-dismiss-alert]'), null, 'cette alerte ne se ferme pas');
  await page.click(page.in('staffAlerts', '[data-alert-rename]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'new-name' });
  assert.match(page.toast().text, /redonne-lui les droits/);
  await page.update({ kf: { ...world.kf, ready: false, connection: { phase: 'waiting-name', level: 'wait', label: 'Nom en cours', since: Date.now(), attempt: 1, canRename: false, alert } } });
  assert.equal(page.in('staffAlerts', '[data-alert-rename]'), null, 'pas de bouton quand le changement de nom n’est plus possible');
  // Conflit de nom pendant une attente de relance (KaraFun relancé puis
  // reparti) : KaraFun est absent, le nom n'est pas redemandé. L'alerte
  // « Reconnecter » passe avant celle du conflit, comme avant la limite.
  await page.update({ kf: { ...world.kf, ready: false, connection: { phase: 'retry', level: 'error',
    label: 'KaraFun fermé ou télécommande désactivée : nouvel essai dans 6 s', since: Date.now(), attempt: 2, canRename: true, alert,
    nameConflict: { holder: 'FileKaraoke', since: Date.now(), tries: 1, switchAt: Date.now() + 80000 } } } });
  assert.equal(page.in('staffAlerts', '.kf-alert span').textContent, 'KaraFun fermé ou télécommande désactivée : nouvel essai dans 6 s : les titres ne partent plus.');
  assert.ok(page.in('staffAlerts', '[data-alert-reconnect]'), 'Reconnecter à portée de doigt');
  assert.equal(page.in('staffAlerts', '[data-alert-rename]'), null, 'pas de changement de nom pendant que KaraFun est absent');
  // KaraFun limite les essais depuis ce PC : alerte impossible à fermer, sans
  // bouton « Reconnecter » (inutile de cliquer) ; un clic reçoit une erreur.
  const limit = 'KaraFun limite les essais depuis cette connexion jusqu’à 20:00 : inutile de cliquer, la file réessaiera seule. Un téléphone sur un autre réseau (4G/5G) n’est pas concerné.';
  await page.update({ kf: { ...world.kf, ready: false, connection: { phase: 'retry', level: 'error', label: 'KaraFun limite les essais jusqu’à 20:00',
    since: Date.now(), attempt: 1, canRename: false, alert: limit, discovery: { used: 1, limit: 12, hourEndsAt: Date.now(), limitedUntil: Date.now() } } } });
  assert.equal(pill.textContent, 'KaraFun limite les essais jusqu’à 20:00');
  assert.equal(pill.className, 'pill bad');
  assert.equal(page.in('staffAlerts', '.kf-alert span').textContent, limit);
  assert.equal(page.in('staffAlerts', '[data-alert-reconnect]'), null, 'pas de Reconnecter : la file réessaiera seule');
  assert.equal(page.in('staffAlerts', '[data-alert-rename]'), null);
  assert.equal(page.in('staffAlerts', '.kf-alert [data-dismiss-alert]'), null, 'cette alerte ne se ferme pas');
  page.replies['/api/staff/kf'] = { ok: false, kept: false, message: limit };
  await page.click(page.$('reconnectBtn'));
  assert.deepEqual(page.toast(), { text: limit, bad: true });
  page.replies['/api/staff/kf'] = { ok: false };
  await page.click(page.$('reconnectBtn'));
  assert.deepEqual(page.toast(), { text: 'Action refusée', bad: true });
  delete page.replies['/api/staff/kf'];
  // Message de KaraFun illisible, KaraFun connecté (pont prêt) : la même
  // alerte à part, impossible à fermer, avec « Reconnecter » (relecture 2,
  // tour 2) : le pont rouvre alors la connexion, KaraFun renvoie sa file et
  // son état. Sans ce bouton, l'alerte restait tant que KaraFun était à l'arrêt.
  const unreadable = 'Message de KaraFun illisible (remote.QueueEvent) : la file ne voit plus ces changements de KaraFun ' +
    'et ne lui envoie plus rien d’elle-même ; Spotify, s’il est relié, n’est plus coupé ni relancé d’office. Pilote dans ' +
    'KaraFun en attendant, ou clique sur « Reconnecter » pour qu’il les renvoie.';
  const unreadableLabel = 'Message de KaraFun illisible (remote.QueueEvent)';
  await page.update({ kf: { ...world.kf, connection: { phase: 'ready', level: 'error', label: unreadableLabel, since: Date.now(), attempt: 1,
    canRename: false, nameConflict: null, alert: unreadable, canReconnect: true } } });
  assert.equal(pill.className, 'pill bad');
  assert.equal(pill.textContent, unreadableLabel, 'pastille courte, la phrase entière dans le bandeau');
  assert.equal(page.in('staffAlerts', '.kf-alert span').textContent, unreadable);
  // Relecture gstack-review de la branche finale (design) : texte et bouton passent à la
  // ligne sur un téléphone, comme les autres alertes avec actions.
  assert.match(page.in('staffAlerts', '.kf-alert').className, /\bwith-actions\b/);
  assert.equal(page.in('staffAlerts', '.kf-alert [data-dismiss-alert]'), null, 'cette alerte ne se ferme pas');
  await page.click(page.in('staffAlerts', '[data-alert-reconnect]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'reconnect' });
  assert.equal(page.toast().text, 'Reconnexion…');
  // Code vide : le refus du serveur s'affiche en erreur.
  page.replies['/api/staff/connect'] = { status: 400, error: 'Saisis le code affiché par KaraFun.' };
  page.$('code').value = '';
  await page.click(page.$('connectBtn'));
  assert.deepEqual(page.toast(), { text: 'Saisis le code affiché par KaraFun.', bad: true });
  delete page.replies['/api/staff/connect'];
  // Sans phrase du pont : état déduit comme avant.
  await page.update({ kf: { ...baseWorld().kf, ready: false, connected: false } });
  assert.equal(pill.textContent, 'KaraFun déconnecté');
  assert.match(page.$('staffAlerts').textContent, /KaraFun déconnecté : les titres ne partent plus\./);
  await page.update({ kf: { ...baseWorld().kf, ready: false, connected: true } });
  assert.equal(pill.textContent, 'Connexion…');
  assert.equal(page.in('staffAlerts', '.kf-alert'), null);
  await page.update({ kf: { ...baseWorld().kf, ready: false, connected: true, unreachable: true } });
  assert.equal(pill.textContent, 'KaraFun injoignable');
  await page.click(pill);
  assert.equal(page.doc.body.dataset.tab, 'plus', 'toucher l’état ouvre les réglages KaraFun');
  // Envoi ou lecture automatique coupés : avertissement sur Scène.
  const warn = page.$('autoWarn');
  assert.equal(warn.textContent, 'Envoi et lecture automatiques coupés');
  await page.update({ settings: { ...world.settings, auto: true } });
  assert.equal(warn.textContent, 'Lecture automatique coupée');
  await page.update({ settings: { ...world.settings, auto: false, autoPlay: true } });
  assert.equal(warn.textContent, 'Envoi automatique coupé');
  await page.click(page.doc.body.querySelector('[data-tab-btn="scene"]'));
  await page.click(warn);
  assert.equal(page.doc.body.dataset.tab, 'plus');
  await page.update({ settings: { ...world.settings, auto: true, autoPlay: true } });
  assert.equal(warn.hidden, true);
});

// KaraFun fermé ou code changé après les relances rapides : la file n'essaie
// plus seule. Le bar clique « Reconnecter » à l'ouverture, ou saisit le
// nouveau code ; pendant les relances rapides, l'alerte reste celle d'avant.
test('barre du haut : essais KaraFun arrêtés, alerte avec Reconnecter et Saisir le code', async () => {
  const world = baseWorld();
  const page = await openPage({ world });
  const pill = page.$('kfPill');
  const retrying = 'KaraFun fermé ou code changé : prochain essai à 17:40';
  await page.update({ kf: { ...world.kf, ready: false, connected: false, unreachable: true,
    connection: { phase: 'retry', level: 'error', label: retrying, since: Date.now(), attempt: 2, retryAt: Date.now() + 5000, alert: null } } });
  assert.equal(pill.textContent, retrying);
  assert.equal(page.in('staffAlerts', '.kf-alert span').textContent, `${retrying} : les titres ne partent plus.`, 'relances rapides : alerte inchangée');
  assert.deepEqual(texts(page.all('staffAlerts', '.kf-alert button')), ['Reconnecter']);
  // KaraFun fermé, ou sa télécommande coupée par erreur : où la rallumer.
  await page.update({ kf: { ...world.kf, ready: false, connected: false, unreachable: true,
    connection: { phase: 'retry', level: 'error', label: retrying, remoteOff: true, alert: null } } });
  assert.equal(page.in('staffAlerts', '.kf-alert span').textContent, `${retrying} : les titres ne partent plus. ` +
    'Si KaraFun est ouvert, clique sur « Télécommande », en haut : l’interrupteur doit être activé.');
  await page.update({ kf: { ...world.kf, ready: false, connected: false, unreachable: true,
    connection: { phase: 'stopped', level: 'error', label: 'KaraFun fermé ou code changé : essais arrêtés', since: Date.now(), attempt: 0,
      retryAt: null, alert: null, canRename: false, nameConflict: null } } });
  assert.equal(pill.textContent, 'KaraFun fermé ou code changé : essais arrêtés');
  assert.equal(pill.className, 'pill bad');
  assert.equal(page.all('staffAlerts', '.kf-alert').length, 1);
  assert.equal(page.in('staffAlerts', '.kf-alert span').textContent,
    'KaraFun fermé ou code changé : la file n’essaie plus seule, les titres ne partent plus. Ouvre KaraFun et clique sur « Télécommande », en haut : l’interrupteur doit être activé. Puis clique sur « Reconnecter » ; si le code a changé, utilise « Saisir le code ».');
  assert.deepEqual(texts(page.all('staffAlerts', '.kf-alert button')), ['Reconnecter', 'Saisir le code', 'Voir où']);
  assert.equal(page.in('staffAlerts', '.kf-alert [data-dismiss-alert]'), null, 'cette alerte ne se ferme pas');
  assert.ok(page.in('staffAlerts', '[data-alert-reconnect]').className.includes('primary'));
  await page.click(page.in('staffAlerts', '[data-alert-reconnect]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'reconnect' });
  assert.equal(page.toast().text, 'Reconnexion…');
  await page.click(page.in('staffAlerts', '[data-alert-goto]'));
  assert.equal(page.doc.body.dataset.tab, 'plus', 'Saisir le code ouvre les réglages KaraFun');
  assert.equal(page.doc.activeElement, page.$('code'));
});

// Premier branchement : rien n'est en panne tant qu'aucun code n'a marché.
test('code KaraFun : première ouverture calme, code qui n’a jamais répondu dit sous le champ', async () => {
  const world = baseWorld();
  world.kf = null;
  world.kfCode = { answered: false, ever: false };
  const page = await openPage({ world });
  const band = () => page.in('staffAlerts', '.kf-alert');
  assert.equal(band().className, 'staff-alert kf-alert info', 'invitation calme');
  assert.match(band().textContent, /^Pour commencer, relie KaraFun/);
  assert.deepEqual([page.$('kfPill').textContent, page.$('kfPill').className.trim()], ['KaraFun à relier', 'pill']);
  assert.equal(page.$('codeProblem').hidden, true);
  // Code faux.
  const down = (phase, extra) => ({ ...baseWorld().kf, ready: false, connected: false, unreachable: true,
    connection: { phase, level: phase === 'discovering' ? 'wait' : 'error', label: 'KaraFun fermé ou code changé : prochain essai à 00:19', remoteOff: true, alert: null, ...extra } });
  await page.update({ kf: down('retry') });
  assert.equal(page.$('codeProblem').hidden, false);
  assert.match(page.$('codeProblem').textContent, /^Ce code ne répond pas\. Vérifie les chiffres affichés par KaraFun/);
  assert.match(band().textContent, /^Ce code KaraFun ne répond pas/);
  assert.equal(band().className.includes(' info'), true, 'aucun code n’a encore marché');
  assert.equal(page.$('kfPill').textContent, 'Code KaraFun sans réponse');
  await page.update({ kf: down('discovering', { remoteOff: false, label: 'Recherche de la télécommande KaraFun (essai 2)…' }) });
  assert.equal(page.$('codeProblem').hidden, false, 'ne clignote pas pendant un nouvel essai');
  await page.click(page.$('connectBtn'));
  assert.equal(page.$('codeProblem').hidden, true, 'nouvel essai du bar');
  // Autre panne : ce n'est pas le code.
  await page.update({ kf: down('retry', { remoteOff: false, label: 'Réseau coupé : nouvel essai dans 5 s' }) });
  assert.equal(page.$('codeProblem').hidden, true);
  assert.match(band().textContent, /^Réseau coupé/);
  // Un autre code a déjà marché : alerte rouge.
  await page.update({ kf: down('stopped'), kfCode: { answered: false, ever: true } });
  assert.equal(band().className.includes(' info'), false);
  assert.match(band().textContent, /^Ce code KaraFun ne répond pas/);
  assert.deepEqual(texts(page.all('staffAlerts', '.kf-alert button')), ['Saisir le code', 'Reconnecter', 'Voir où']);
  // Ce code a déjà marché : KaraFun fermé, comme avant.
  await page.update({ kfCode: { answered: true, ever: true } });
  assert.match(band().textContent, /^KaraFun fermé ou code changé : la file n’essaie plus seule/);
  assert.equal(page.$('codeProblem').hidden, true);
  await page.update({ kf: null });
  assert.match(band().textContent, /^KaraFun n’a pas de code/);
  assert.equal(band().className, 'staff-alert kf-alert');
});

// Page restée ouverte après l'arrêt de l'exemplaire par l'hébergeur.
test('mode hébergé : application injoignable, la page le dit et ramène vers l’hébergeur', async () => {
  const backLink = { text: 'Mon espace', url: 'https://exemple.fr/espace' };
  const hosted = { appName: null, message: null, backLink, serviceEndsAt: null };
  const page = await openPage({ world: { ...baseWorld(), app: { version: 'v4.1.0', mode: 'server' }, phoneBase: 'https://clients.exemple.fr', hosted } });
  const line = () => page.in('staffAlerts', '.offline-alert');
  assert.doesNotMatch(page.$('stopHint').textContent, /serveur/);
  assert.doesNotMatch(page.$('accessMode').textContent, /ce serveur/);
  page.stateStatus = 502;
  await page.poll();
  assert.equal(page.$('kfPill').textContent, 'Service injoignable');
  assert.equal(line(), null, 'un seul essai manqué : pas de bandeau');
  await page.poll();
  assert.match(line().textContent, /^L’application ne répond plus/);
  assert.equal(page.in('staffAlerts', '.offline-alert a').href, backLink.url);
  page.stateStatus = 200;
  await page.poll();
  assert.equal(line(), null, 'revenue seule');
  await page.update({ now: Date.now(), hosted: { ...hosted, serviceEndsAt: Date.now() - 1000 } });
  page.stateStatus = 502;
  await page.poll(); await page.poll();
  assert.equal(page.$('kfPill').textContent, 'Service terminé');
  assert.match(line().textContent, /^Le service est terminé/);
  assert.equal(page.in('staffAlerts', '[data-alert="service"]'), null, 'une seule ligne sur la fin');
  // Hors mode hébergé : comme avant.
  const plain = await openPage();
  plain.stateStatus = 502;
  await plain.poll(); await plain.poll();
  assert.equal(plain.$('kfPill').textContent, 'Programme arrêté ?');
  assert.equal(plain.in('staffAlerts', '.offline-alert'), null);
});

test('soliste sur scène : prénom seul (carte, Repères, partenaires), autres solistes hors « Même table » (lot K)', async () => {
  const world = baseWorld();
  world.stage = { ours: true, ids: ['dora'], queueId: 'q-solo', singers: [{ id: 'dora', name: 'Dora', table: 'En solo', individual: true }], title: 'Solo' };
  world.people.push({ id: 'sam', name: 'Sam', tableId: 'Comptoir', active: true, songCount: 0, sung: 0 },
    { id: 's9', name: 'Solo 9', tableId: 'Comptoir', active: true, nameRequired: true, songCount: 0, sung: 0 });
  const page = await openPage({ world });
  assert.equal(page.in('stage', '[data-stage-person="dora"]').querySelector('.live-table'), null, 'pas de pastille « En solo »');
  assert.doesNotMatch(page.$('stage').textContent, /En solo/);
  assert.doesNotMatch(page.$('identityStage').textContent, /En solo/, 'Repères : prénom seul');
  assert.deepEqual(page.all('markDuoPartner', 'optgroup').map(g => g.getAttribute('label')), ['Autres personnes'],
    'les autres solistes ne sont pas « Même table »');
  const options = texts(page.$('markDuoPartner').options);
  assert.ok(options.includes('Sam') && options.includes('Alice — Table 1'), options.join(' | '));
  assert.ok(!options.some(text => /Solo 9|En solo/.test(text)), 'ni prénom provisoire ni nom de groupe');
});

test('sur scène : photo, repère de la personne et titre KaraFun sans fiche', async () => {
  const world = baseWorld();
  world.stage = { ours: true, ids: ['alice'], queueId: 'q1', singers: [{ id: 'alice', name: 'Alice', table: 'Table 1' }], title: 'Titre' };
  world.next = { ours: true, ids: ['dora'], singers: [{ id: 'dora', name: 'Dora', table: 'En solo', individual: true }], title: 'Suivant' };
  const page = await openPage({ world });
  const card = () => page.in('stage', '[data-stage-person="alice"]');
  assert.equal(card().querySelector('.marker-label').textContent, 'Repère');
  assert.equal(card().querySelector('[data-autosave="note"]').value, 't-shirt rouge');
  assert.equal(card().querySelector('.identity-avatar').textContent, 'A', 'initiale sans photo');
  const next = page.in('next', '[data-stage-person="dora"]');
  assert.equal(next.querySelector('img').src, '/photo/dora.jpg');
  assert.equal(next.querySelector('[data-autosave="note"]').value, '', 'sans repère, champ vide à remplir');
  assert.equal(next.querySelector('[data-autosave="note"]').placeholder, 'ex. t-shirt rouge');
  assert.equal(next.querySelector('.live-table'), null, 'Ensuite : soliste sans pastille de groupe');
  assert.equal(page.$('identityStageBox').hidden, false, 'Repères : la personne sur scène en tête');
  assert.ok(page.in('identityStage', '[data-identity-stage="alice"]'));
  // Repère modifié sur la carte : enregistré seul, recopié dans l'écran Repères.
  const input = card().querySelector('[data-autosave="note"]');
  input.focus();
  await page.type(input, 'veste verte');
  assert.equal(page.in('identityBody', '[data-identity-person="alice"] [data-identity-note]').value, 'veste verte');
  assert.equal(page.in('stage', '[data-save-status="note:alice"]').textContent, 'Modifié…');
  page.world.people[0] = { ...page.world.people[0], photoUrl: '/photo/alice.jpg' };
  await page.poll();
  assert.equal(card().querySelector('[data-autosave="note"]'), input, 'carte non redessinée pendant la saisie');
  page.doc.activeElement = null;
  await page.poll();
  assert.equal(card().querySelector('[data-autosave="note"]').value, 'veste verte', 'saisie gardée après la mise à jour');
  assert.equal(card().querySelector('img').src, '/photo/alice.jpg', 'photo affichée une fois la saisie finie');
  page.runTimers(1000);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/person/identify').body, { personId: 'alice', note: 'veste verte' });
  // Titre ajouté directement dans KaraFun : pas de fiche à montrer.
  await page.update({ stage: { ours: false, singer: 'Client', title: 'Manuel' } });
  assert.match(page.$('stage').textContent, /Client.*Ajouté dans KaraFun : pas de fiche.*Manuel/s);
  assert.equal(page.$('identityStageBox').hidden, true);
  // Titre de la file sans liste de chanteurs : retrouvée par les fiches.
  await page.update({ stage: { ours: true, ids: ['bruno'], title: 'Seul' } });
  assert.match(page.$('stage').textContent, /Bruno.*Table 1.*Repère/s);
  await page.update({ stage: { ours: true, ids: ['inconnu'], singer: 'Quelqu’un', title: 'Seul' } });
  assert.match(page.$('stage').textContent, /Quelqu’un.*Seul/s);
});

// Lot F : barre de lecture du titre sur scène, avancée seule chaque seconde
// (minuteur de 1100 ms), horloge du serveur corrigée par S.now.
test('barre de lecture sur scène : temps, reste, tempo, pause, durée inconnue, Battle, jamais sur « Ensuite »', async () => {
  const realNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  try {
    const world = baseWorld();
    const progress = (fields = {}) => ({ elapsedSec: 102, durationSec: 237, paused: false, rate: 1, ...fields });
    world.now = now - 2000; // horloge du serveur 2 s en retard sur ce PC
    const stage = { ours: false, singer: 'Client', title: 'Manuel' };
    world.stage = { ...stage, progress: progress() };
    world.next = { ours: false, singer: 'Suivant', title: 'Après', progress: progress() };
    const page = await openPage({ world });
    const text = () => page.in('stageProgress', '.stage-progress-text')?.textContent;
    const width = () => page.in('stageProgress', '.stage-progress-fill')?.getAttribute('style');
    assert.equal(page.$('stageProgress').hidden, false);
    assert.equal(text(), '1:42 / 3:57 · reste 2:15');
    assert.equal(width(), 'width:43.0%');
    assert.equal(page.$('next').querySelector('.stage-progress-fill'), null, 'pas de barre sur le titre suivant');
    now += 1000;
    page.runTimers(1100);
    assert.equal(text(), '1:43 / 3:57 · reste 2:14', 'avance seule entre deux lectures');
    // Tempo +20 en direct : le titre avance plus vite, le reste raccourcit.
    await page.update({ now, stage: { ...stage, progress: progress({ elapsedSec: 120, durationSec: 240, rate: 1.2 }) } });
    assert.equal(text(), '2:00 / 4:00 · reste 1:40');
    now += 5000;
    page.runTimers(1100);
    assert.equal(text(), '2:06 / 4:00 · reste 1:35');
    // Pause : figée, plus de minuteur.
    await page.update({ now, stage: { ...stage, progress: progress({ elapsedSec: 60, durationSec: 200, paused: true }) } });
    assert.equal(text(), 'En pause · 1:00 / 3:20 · reste 2:20');
    now += 10000;
    page.runTimers(1100);
    page.runTimers(1100);
    assert.equal(text(), 'En pause · 1:00 / 3:20 · reste 2:20');
    // Titre plus long que prévu : barre pleine, jamais au-delà.
    await page.update({ now, stage: { ...stage, progress: progress({ elapsedSec: 250 }) } });
    assert.equal(text(), '3:57 / 3:57 · reste 0:00');
    assert.equal(width(), 'width:100.0%');
    // Durée inconnue, puis Battle (même avec une durée) : temps écoulé seul.
    await page.update({ now, stage: { ...stage, progress: progress({ elapsedSec: 75, durationSec: null }) } });
    assert.equal(text(), '1:15 écoulées');
    assert.equal(width(), undefined, 'pas de barre sans durée');
    await page.update({ now, stage: { ...stage, kind: 'battle', progress: progress({ elapsedSec: 75 }) } });
    assert.equal(text(), '1:15 écoulées');
    // État sans heure du serveur : valeur reçue montrée telle quelle.
    await page.update({ now: undefined, stage: { ...stage, progress: progress() } });
    now += 30000;
    page.runTimers(1100);
    assert.equal(text(), '1:42 / 3:57 · reste 2:15');
    await page.update({ stage: { ...stage, progress: null } });
    assert.equal(page.$('stageProgress').hidden, true);
    await page.update({ stage: null });
    assert.equal(page.$('stageProgress').hidden, true);
  } finally { Date.now = realNow; }
});

test('duo improvisé noté : changer de partenaire ou annuler, sur scène puis dans les derniers passages', async () => {
  const world = baseWorld();
  const markedAt = Date.now() - 120000;
  const alice = { id: 'alice', name: 'Alice', table: 'Table 1' }, dora = { id: 'dora', name: 'Dora', table: 'En solo', individual: true };
  world.stage = { ours: true, ids: ['alice', 'dora'], queueId: 'q-live', kind: 'duo', title: 'Ensemble', singers: [alice, dora],
    staffDuo: { partnerId: 'dora', partnerName: 'Dora', at: markedAt, canUndo: true, reason: null } };
  const page = await openPage({ world });
  assert.equal(page.$('markDuoBox').hidden, false);
  assert.equal(page.$('markDuoState').textContent, `Duo noté avec Dora à ${hhmm(markedAt)}.`);
  assert.equal(page.$('markDuoDoneActions').hidden, false);
  assert.equal(page.$('markDuoForm').hidden, true);
  page.confirmAnswer = false;
  await page.click(page.$('markDuoCancel'));
  assert.equal(page.confirms.at(-1), 'Annuler le duo noté avec Dora ? Alice chante seul ce titre ; Dora retrouve son tour.');
  assert.equal(page.postsTo('/api/staff/duo-unmark').length, 0);
  page.confirmAnswer = true;
  page.replies['/api/staff/duo-unmark'] = { ok: true, message: 'Duo avec Dora annulé : Alice chante seul ce titre.' };
  await page.click(page.$('markDuoCancel'));
  assert.deepEqual(page.lastPost('/api/staff/duo-unmark').body, { queueId: 'q-live' });
  assert.equal(page.toast().text, 'Duo avec Dora annulé : Alice chante seul ce titre.');
  // Changer de partenaire : la liste exclut le chanteur et l'ancien partenaire.
  await page.click(page.$('markDuoChange'));
  assert.equal(page.$('markDuoForm').hidden, false);
  assert.equal(page.$('markDuoDoneActions').hidden, true);
  assert.equal(page.$('markDuoBtn').textContent, 'Remplacer');
  assert.equal(page.$('markDuoLabel').textContent, 'Qui chante vraiment avec Alice ? Dora retrouvera son tour.');
  assert.deepEqual(texts(page.$('markDuoPartner').options), ['Choisir…', 'Bruno — Table 1']);
  await page.poll();
  assert.equal(page.$('markDuoForm').hidden, false, 'le rafraîchissement garde le changement ouvert');
  await page.click(page.$('markDuoKeep'));
  assert.equal(page.$('markDuoForm').hidden, true);
  await page.click(page.$('markDuoChange'));
  page.$('markDuoPartner').value = 'bruno';
  await page.click(page.$('markDuoBtn'));
  assert.equal(page.confirms.at(-1), 'Remplacer Dora par Bruno dans le duo avec Alice ? Dora retrouve son tour ; Bruno garde le sien.');
  assert.deepEqual(page.lastPost('/api/staff/duo-mark').body, { queueId: 'q-live', partnerId: 'bruno', replace: true });
  page.confirmAnswer = false;
  await page.click(page.$('markDuoBtn'));
  assert.equal(page.postsTo('/api/staff/duo-mark').length, 1, 'remplacement refusé : rien ne part');
  page.confirmAnswer = true;
  // Trop tard : plus d'annulation possible.
  await page.update({ stage: { ...world.stage, staffDuo: { ...world.stage.staffDuo, canUndo: false, reason: 'Trop tard : Dora a déjà rechanté' } } });
  assert.equal(page.$('markDuoState').textContent, `Duo noté avec Dora à ${hhmm(markedAt)}. Trop tard : Dora a déjà rechanté.`);
  assert.equal(page.$('markDuoDoneActions').hidden, true);
  assert.equal(page.$('markDuoForm').hidden, true);
  // Nouvelle chanson : la liste repart sur « Choisir… ».
  await page.update({ stage: { ours: true, ids: ['alice'], queueId: 'q-2', title: 'Seul', singers: [alice] } });
  page.$('markDuoPartner').value = 'bruno';
  await page.poll();
  assert.equal(page.$('markDuoPartner').value, 'bruno');
  await page.update({ stage: { ours: true, ids: ['alice'], queueId: 'q-3', title: 'Autre', singers: [alice] } });
  assert.equal(page.$('markDuoPartner').value, '', 'autre chanteur sur scène : choix remis à zéro');
  page.$('markDuoCancel').onclick();
  assert.equal(page.postsTo('/api/staff/duo-unmark').length, 1, 'sans duo noté, rien à annuler');

  // Derniers passages : annuler ou changer un duo noté après la chanson.
  const at = Date.now() - 600000;
  await page.update({ stageHistory: [
    { id: 'h1', at, endedAt: at + 1000, onStage: false, title: 'Fini', people: [{ ...alice, active: true }, { ...dora, active: true }],
      staffDuo: { partnerId: 'dora', partnerName: 'Dora', at, canUndo: true, reason: null } },
    { id: 'h2', at, endedAt: at + 1000, onStage: false, title: 'Plus ancien', people: [{ ...alice, active: true }],
      staffDuo: { partnerId: 'bruno', partnerName: 'Bruno', at, canUndo: false, reason: 'Trop tard : Bruno a déjà rechanté' } }] });
  assert.match(page.$('stageHistoryCount').textContent, /^2$/);
  assert.match(page.$('stageHistory').textContent, /Duo noté au bar avec Dora/);
  assert.match(page.$('stageHistory').textContent, /Trop tard : Bruno a déjà rechanté/);
  assert.equal(page.in('stageHistory', '[data-history-unmark="h2"]'), null);
  page.confirmAnswer = false;
  await page.click(page.in('stageHistory', '[data-history-unmark="h1"]'));
  assert.equal(page.confirms.at(-1), 'Annuler le duo noté avec Dora sur « Fini » ? Dora retrouve son tour.');
  page.confirmAnswer = true;
  await page.click(page.in('stageHistory', '[data-history-unmark="h1"]'));
  assert.deepEqual(page.lastPost('/api/staff/duo-unmark').body, { stageEntryId: 'h1' });
  await page.click(page.in('stageHistory', '[data-history-change="h1"]'));
  const select = page.in('stageHistory', '[data-history-partner]');
  assert.deepEqual(texts(select.options), ['Choisir…', 'Bruno — Table 1']);
  await page.click(page.in('stageHistory', '[data-history-replace="h1"]'));
  assert.deepEqual(page.toast(), { text: 'Choisis d’abord le second chanteur dans la liste.', bad: true });
  page.in('stageHistory', '[data-history-partner]').value = 'bruno';
  page.confirmAnswer = false;
  await page.click(page.in('stageHistory', '[data-history-replace="h1"]'));
  assert.equal(page.postsTo('/api/staff/duo-mark').length, 1);
  page.confirmAnswer = true;
  await page.click(page.in('stageHistory', '[data-history-replace="h1"]'));
  assert.deepEqual(page.lastPost('/api/staff/duo-mark').body, { stageEntryId: 'h1', partnerId: 'bruno', replace: true });
  assert.equal(page.in('stageHistory', '[data-history-partner]'), null, 'liste refermée après le remplacement');
  await page.click(page.in('stageHistory', '[data-history-change="h1"]'));
  await page.click(page.in('stageHistory', '[data-history-change="h1"]'));
  assert.equal(page.in('stageHistory', '[data-history-partner]'), null, 'second appui : liste refermée');
  await page.click(page.in('stageHistory', '[data-history-change="h1"]'));
  await page.update({ stageHistory: [] });
  assert.equal(page.$('stageHistory').textContent, 'Aucun passage pour le moment.');
});

test('file au téléphone : menu ⋯ par ligne et mode sélection', async () => {
  const page = await openPage({ world: queueWorld() });
  const line = index => rows(page)[index];
  assert.equal(line(2).querySelector('[data-row-menu]'), null, 'sans action, pas de menu');
  await page.click(line(4).querySelector('[data-row-menu]'));
  assert.ok(line(4).querySelector('.row-actions').classList.contains('open'));
  assert.equal(line(4).querySelector('[data-row-menu]').getAttribute('aria-expanded'), 'true');
  await page.poll();
  assert.ok(line(4).querySelector('.row-actions').classList.contains('open'), 'menu gardé ouvert au rafraîchissement');
  await page.click(line(4).querySelector('[data-row-menu]'));
  assert.ok(!line(4).querySelector('.row-actions').classList.contains('open'));
  await page.click(line(4).querySelector('[data-row-menu]'));
  page.world.queue = page.world.queue.filter(q => q.id !== 'duo1');
  await page.poll();
  assert.equal(page.all('qBody', '.row-actions.open').length, 0, 'ligne disparue : menu refermé');
  // Mode sélection : les cases n'apparaissent qu'à la demande.
  await page.click(page.$('selectMode'));
  assert.equal(page.$('selectMode').getAttribute('aria-pressed'), 'true');
  assert.ok(page.$('selectMode').closest('.queue-panel').classList.contains('selecting'));
  assert.equal(page.$('selectMode').textContent, 'Terminer la sélection');
  await page.change(line(3).querySelector('[data-pick]'), true);
  assert.equal(page.$('removeSelected').disabled, false);
  await page.click(page.$('selectMode'));
  assert.equal(page.$('removeSelected').disabled, true, 'quitter le mode vide la sélection');
  assert.equal(page.$('selectMode').textContent, 'Sélectionner');
  await page.click(page.$('selectMode'));
  await page.click(page.$('selectMode'));
  assert.equal(page.$('selectMode').getAttribute('aria-pressed'), 'false');
});

test('accueil : donner un chanteur à un autre téléphone depuis une recherche par prénom', async () => {
  const page = await openPage();
  const results = () => texts(page.all('transferResults', '[data-transfer-person]'));
  await page.type(page.$('transferSearch'), 'table 1');
  assert.deepEqual(results(), ['Alice Table 1', 'Bruno Table 1'], 'personnes présentes seulement');
  await page.type(page.$('transferSearch'), 'zzz');
  assert.equal(page.$('transferResults').textContent, 'Aucun chanteur présent à ce nom.');
  await page.type(page.$('transferSearch'), '');
  assert.equal(page.$('transferResults').innerHTML, '');
  await page.type(page.$('transferSearch'), 'DOR');
  assert.deepEqual(results(), ['Dora'], 'un soliste : son prénom seul');
  page.replies['/api/staff/person/share'] = { code: '1234', expiresAt: Date.now() + 600000 };
  await page.click(page.in('transferResults', '[data-transfer-person="dora"]'));
  assert.deepEqual(page.lastPost('/api/staff/person/share').body, { personId: 'dora' });
  assert.equal(page.$('shareDialog').open, true);
  assert.equal(page.$('shareTitle').textContent, 'Accès à Dora');
  assert.match(page.$('shareHelp').textContent, /perdra seulement ce chanteur/);
  await page.click(page.$('transferResults'));
  assert.equal(page.postsTo('/api/staff/person/share').length, 1, 'un appui hors d’un prénom ne fait rien');
});

test('scène : demandes de duo en attente et Battle à décider sans quitter l’écran', async () => {
  const world = baseWorld();
  const at = Date.now() - 30000;
  world.joinRequests = [{ ownerId: 'alice', ownerName: 'Alice', requesterId: 'bruno', requesterName: 'Bruno', entryId: 'e1', title: 'Africa', at, seenAt: null },
    { ownerId: 'dora', ownerName: 'Dora', requesterId: 'alice', requesterName: 'Alice', entryId: 'e2', title: 'Hello', seenAt: at }];
  const page = await openPage({ world });
  assert.equal(page.$('joinRequestsBox').hidden, false);
  // Le bar sait qui n'a pas encore vu sa demande, pour aller le lui dire.
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request')),
    [`Bruno demande à chanter « Africa » avec Alice · ${hhmm(at)} · pas encore vue par Alice`, 'Alice demande à chanter « Hello » avec Dora · vue']);
  // Candidatures à un duo ouvert : « postule », avec ce que la personne
  // connaît de la chanson, en étoiles comme sur les téléphones (retours
  // d'essai du 7 décembre 2026), lues en mots.
  await page.update({ joinRequests: [{ ...world.joinRequests[0], open: true, level: 3 },
    { ownerId: 'alice', ownerName: 'Alice', requesterId: 'dora', requesterName: 'Dora', entryId: 'e1', title: 'Africa', seenAt: at, open: true, level: 1 },
    { ownerId: 'alice', ownerName: 'Alice', requesterId: 'eve', requesterName: 'Eve', entryId: 'e1', title: 'Africa', seenAt: at, open: true }] });
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request')),
    [`Bruno ★★★ postule pour chanter « Africa » avec Alice · ${hhmm(at)} · pas encore vue par Alice`, 'Dora ★☆☆ postule pour chanter « Africa » avec Alice · vue',
      'Eve postule pour chanter « Africa » avec Alice · vue']);
  assert.deepEqual(page.all('joinRequestsList', '.join-request .stars').map(stars => [stars.getAttribute('role'), stars.getAttribute('aria-label')]),
    [['img', 'connaît : beaucoup'], ['img', 'connaît : un peu']]);
  await page.update({ joinRequests: [] });
  assert.equal(page.$('joinRequestsBox').hidden, true);
  assert.equal(page.$('battleStrip').hidden, true, 'rien à décider : pas de Battle sur Scène');
  await page.update({ battle: { id: 4, phase: 'requested', selectedSong: { title: 'Africa' }, voters: 3, eligible: 5, threshold: 3, yesVotes: 3 } });
  assert.equal(page.$('battleStrip').hidden, false);
  assert.equal(page.$('battleStripText').textContent, page.$('battleStatus').textContent);
  assert.equal(page.$('battleActions').hidden, false);
  await page.update({ battle: { phase: 'idle' } });
  assert.equal(page.$('battleStrip').hidden, true);
  assert.equal(page.$('battleStripText').textContent, '');
});

// ------------------------------------------------------------------ réglages de titre
// Tonalité, tempo, voix guide et chœurs : le bar règle le titre en cours en
// direct (Scène), tous les titres à venir (File, menu ⋯) et décide si les
// chanteurs peuvent régler les leurs (Plus).
const unknownSupport = () => ({ pitch: 'unknown', tempo: 'unknown', trackVolume: 'unknown', queueItemOptions: 'unknown', addOptions: 'unknown' });
function tuneWorld() {
  const world = baseWorld();
  world.settings.singerSongSettings = true;
  world.stage = { ours: true, kind: null, queueId: 7, ids: ['alice'], song: { title: 'Tube', artist: 'Star', entryId: 'st1' } };
  world.songSettings = { enabled: true, ranges: { pitch: { min: -6, max: 6, step: 1 }, tempo: { min: -50, max: 50, step: 5 },
    volume: { min: 0, max: 100, step: 25 } }, defaults: { pitch: 0, tempo: 0, guide: 0, backing: 53 },
  permissions: { manageVolumes: true, manageQueue: true }, support: unknownSupport(), notice: null,
  live: { queueId: 7, pitch: 0, tempo: 0, guide: 0, backing: 53, voices: { 5: 0 }, tracks: [4, 5], entryId: 'st1', title: 'Tube', settings: null } };
  world.queue = [
    { source: 'karafun', ours: true, queueId: 9, pos: 1, name: 'Alice', singer: 'Alice', ids: ['alice'], tracks: [5],
      song: { entryId: 'k1', title: 'Déjà chargé', artist: 'A', settings: { pitch: 2, tempo: -10 } } },
    { source: 'envoi', ours: true, pos: 2, name: 'Dora', ids: ['dora'], song: { entryId: 's1', title: 'En route', settings: null } },
    { source: 'helper', id: 'bruno', pos: 3, name: 'Bruno', ids: ['bruno'], song: { entryId: 'b1', title: 'Rock', artist: 'R', settings: null } },
    { source: 'helper', id: 'duo1', pos: 4, name: 'Alice & Dora', ids: ['alice', 'dora'], kind: 'duo',
      song: { entryId: 'd1', title: 'Duo', settings: { guide: 50 } } },
  ];
  return world;
}
// Les valeurs affichées sont lues dans leur conteneur redessiné (le DOM simulé
// garde en cache les éléments remplacés par innerHTML).
const sheetPressed = (page, field) => page.all('songSheetBody', `[data-tune="${field}"]`).filter(node => node.getAttribute('aria-pressed') === 'true')
  .map(node => node.dataset.value);

test('réglages de titre : interrupteur des chanteurs dans « Plus », enregistré tout seul, état de KaraFun', async () => {
  const page = await openPage({ world: tuneWorld() });
  const status = () => page.doc.body.querySelector('[data-save-status="singerSongSettings"]').textContent;
  assert.equal(page.$('singerSongSettings').checked, true, 'activé par défaut');
  assert.equal(page.$('singerSongSettings').closest('section').dataset.tab, 'plus', 'dans l’onglet « Plus »');
  assert.match(page.$('songSettingsInfo').textContent, /Pas encore essayé avec ce KaraFun/);
  let release;
  page.replies['/api/staff/settings'] = body => new Promise(resolve => { release = () => { page.world.settings.singerSongSettings = body.singerSongSettings; resolve({ ok: true }); }; });
  await page.change(page.$('singerSongSettings'), false);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { singerSongSettings: false });
  assert.equal(status(), 'Enregistrement…');
  await page.poll();
  assert.equal(page.$('singerSongSettings').checked, false, 'le rafraîchissement ne remet pas l’ancienne valeur');
  release();
  await page.flush();
  assert.equal(status(), 'Enregistré ✓');
  await page.poll();
  assert.equal(page.$('singerSongSettings').checked, false);
  // Réponses de KaraFun : réglages acceptés, refusés, droits retirés.
  page.world.songSettings.support = { ...unknownSupport(), pitch: 'ok', addOptions: 'ok' };
  await page.poll();
  assert.match(page.$('songSettingsInfo').textContent, /KaraFun a accepté : tonalité, réglages à l’ajout\./);
  page.world.songSettings.support.tempo = 'refused';
  page.world.songSettings.notices = { tempo: 'KaraFun refuse de régler le tempo : Not allowed' };
  page.world.songSettings.notice = 'KaraFun refuse de régler le tempo : Not allowed';
  page.world.songSettings.permissions = { manageVolumes: false, manageQueue: false };
  await page.poll();
  const info = page.$('songSettingsInfo').textContent;
  assert.match(info, /KaraFun refuse de régler le tempo : Not allowed/);
  assert.match(info, /Titre en cours : KaraFun refuse de le régler, car FileKaraoke n’est pas administrateur\./);
  assert.match(info, /Titres déjà chargés : KaraFun refuse de les modifier, car FileKaraoke n’est pas administrateur\. Leurs réglages sont appliqués au début du titre\./);
  page.world.songSettings.permissions = { manageVolumes: true, manageQueue: false };
  page.world.kf.queueRefusal = { why: 'la « Rotation des chanteurs » est activée', fix: '' };
  await page.poll();
  assert.match(page.$('songSettingsInfo').textContent, /refuse de les modifier, car la « Rotation des chanteurs » est activée\./);
  assert.doesNotMatch(page.$('songSettingsInfo').textContent, /administrateur/);
  page.world.kf.ready = false;
  await page.poll();
  assert.equal(page.$('songSettingsInfo').textContent, '', 'KaraFun déconnecté : rien à dire');
});

test('réglages de titre : la carte « Sur scène » règle le titre en cours en direct, valeurs lues dans KaraFun', async () => {
  const page = await openPage({ world: tuneWorld() });
  const live = page.world.songSettings.live;
  assert.equal(page.$('liveTuneBox').hidden, false);
  assert.equal(page.in('liveTune', '[id="livePitch"]').textContent, '0');
  assert.equal(page.in('liveTune', '[id="liveTempo"]').textContent, '0 %');
  assert.equal(page.$('liveTuneSummary').textContent, 'Réglages en direct · réglages d’origine');
  await page.click(page.in('liveTune', '[data-live="pitch"][data-step="1"]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'pitch', value: 1, queueId: 7 }, 'le titre affiché est visé');
  assert.equal(page.in('liveTune', '[id="livePitch"]').textContent, '+1', 'valeur envoyée affichée en attendant KaraFun');
  assert.equal(page.$('liveTuneStatus').textContent, 'Envoyé à KaraFun…');
  await page.poll();
  assert.equal(page.in('liveTune', '[id="livePitch"]').textContent, '+1', 'le rafraîchissement ne remet pas l’ancienne valeur tout de suite');
  live.pitch = 1;
  await page.poll();
  assert.equal(page.$('liveTuneStatus').textContent, 'Appliqué par KaraFun ✓');
  assert.equal(page.$('liveTuneSummary').textContent, 'Réglages en direct · ♯ +1');
  // Titre suivant : l'avis du titre précédent disparaît.
  live.queueId = 8;
  await page.poll();
  assert.equal(page.$('liveTuneStatus').textContent, '', 'nouveau titre : pas d’ancien avis');
  live.tracks = [4];
  await page.poll();
  assert.match(page.$('liveTune').textContent, /Ce titre n’a pas de voix guide\./);
  assert.equal(page.in('liveTune', '[data-live="guide"]'), null);
  live.tracks = [4, 5];
  await page.click(page.in('liveTune', '[data-live="tempo"][data-step="-5"]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'tempo', value: -5, queueId: 8 });
  await page.click(page.in('liveTune', '[data-live="guide"][data-value="50"]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'track', track: 'guide', value: 50, queueId: 8 });
  await page.click(page.in('liveTune', '[data-live="backing"][data-value="0"]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'track', track: 'backing', value: 0, queueId: 8 });
  // KaraFun n'applique pas : au bout de quelques secondes, la valeur de KaraFun revient.
  page.runTimers(8000);
  await page.poll();
  assert.equal(page.in('liveTune', '[id="liveTempo"]').textContent, '0 %');
  assert.equal(page.$('liveTuneStatus').textContent, 'KaraFun n’a pas confirmé ce réglage : vérifie dans KaraFun.');
  // Voix guide restée à 25 d'un titre à l'autre : le résumé la montre (coupée par défaut).
  live.guide = 25;
  await page.poll();
  assert.match(page.$('liveTuneSummary').textContent, /guide 25/);
  live.guide = 0;
  // Titre changé entre-temps : le refus du serveur est affiché.
  page.replies['/api/staff/kf'] = { status: 400, error: 'Le titre a changé : réglage non envoyé.' };
  await page.click(page.in('liveTune', '[data-live="pitch"][data-step="1"]'));
  assert.equal(page.$('liveTuneStatus').textContent, 'Non appliqué : Le titre a changé : réglage non envoyé.');
  page.replies['/api/staff/kf'] = { ok: true };
  // Refus du serveur.
  page.replies['/api/staff/kf'] = { status: 400, error: 'Ce titre n’a pas de chœurs.' };
  await page.click(page.in('liveTune', '[data-live="backing"][data-value="100"]'));
  assert.equal(page.$('liveTuneStatus').textContent, 'Non appliqué : Ce titre n’a pas de chœurs.');
  assert.equal(page.in('liveTune', '[id="liveBacking"]').textContent.includes('100'), true, 'les choix restent affichés');
  page.replies['/api/staff/kf'] = { ok: true };
  // Pistes du titre : pas de chœurs.
  live.tracks = [5];
  await page.poll();
  assert.equal(page.in('liveTune', '[data-live="backing"]'), null, 'titre sans chœurs');
  assert.match(page.$('liveTune').textContent, /Ce titre n’a pas de chœurs\./);
  // Droit « Personnaliser la chanson en cours » refusé : tout est désactivé, avec l'explication.
  page.world.songSettings.permissions.manageVolumes = false;
  await page.poll();
  assert.equal(page.in('liveTune', '[data-live="pitch"][data-step="1"]').disabled, true);
  assert.equal(page.$('liveTuneReason').textContent, 'KaraFun ne laisse pas FileKaraoke personnaliser la chanson en cours : FileKaraoke n’est pas administrateur. ' +
    'Dans KaraFun, clique sur « Télécommande », ouvre « Participants » et coche FileKaraoke.');
  page.world.songSettings.permissions.manageVolumes = true;
  // Tonalité refusée par KaraFun : seule la tonalité est désactivée.
  page.world.songSettings.support = { ...unknownSupport(), pitch: 'refused' };
  page.world.songSettings.notices = { pitch: 'KaraFun refuse de régler la tonalité : non pris en charge' };
  page.world.songSettings.notice = 'KaraFun refuse de régler la tonalité : non pris en charge';
  await page.poll();
  assert.equal(page.in('liveTune', '[data-live="pitch"][data-step="1"]').disabled, true);
  assert.equal(page.in('liveTune', '[data-live="tempo"][data-step="5"]').disabled, false);
  assert.match(page.$('liveTuneReason').textContent, /KaraFun refuse de régler la tonalité/);
  // Battle ou rien en cours : pas de réglage en direct.
  await page.update({ stage: { ...page.world.stage, kind: 'battle' } });
  assert.equal(page.$('liveTuneBox').hidden, true);
  page.world.songSettings.live = null;
  await page.update({ stage: null });
  assert.equal(page.$('liveTuneBox').hidden, true);
});

test('réglages de titre : « File », menu ⋯ → Réglages, fiche enregistrée toute seule sans écrasement au rafraîchissement', async () => {
  const page = await openPage({ world: tuneWorld() });
  const row = entryId => page.in('qBody', `[data-song-settings="${entryId}"]`).closest('.queue-item');
  assert.equal(row('k1').querySelector('.badge.tune').textContent, '♯ +2 · tempo −10 %', 'badge des réglages dans la file');
  assert.ok(page.in('qBody', '[data-song-settings="s1"]'), 'titre en cours d’envoi : réglable');
  let release;
  page.replies['/api/staff/song/settings'] = body => new Promise(resolve => {
    release = () => { page.world.queue.find(q => q.song.entryId === body.entryId).song.settings = body.settings; resolve({ ok: true, applied: 'list' }); };
  });
  await page.click(page.in('qBody', '[data-song-settings="b1"]'));
  assert.equal(page.$('songSheet').open, true);
  assert.equal(page.$('songSheetTitle').textContent, 'Réglages · Rock');
  assert.match(page.$('songSheetInfo').textContent, /Bruno/);
  assert.match(page.$('songSheetBody').textContent, /Si le titre en a\./);
  assert.deepEqual(sheetPressed(page, 'backing'), [], 'chœurs à 53 par défaut');
  assert.match(page.$('songSheetBody').textContent, /Réglage de KaraFun : 53/);
  await page.click(page.in('songSheetBody', '[data-tune="tempo"][data-step="-5"]'));
  assert.equal(page.in('songSheetBody', '[id="sheetTempo"]').textContent, '−5 %');
  assert.equal(page.$('songSheetStatus').textContent, 'Modifié…');
  page.runTimers(700);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/song/settings').body, { personId: 'bruno', entryId: 'b1', settings: { tempo: -5, guideVoices: {} } });
  assert.equal(page.$('songSheetStatus').textContent, 'Enregistrement…');
  await page.poll();
  assert.equal(page.in('songSheetBody', '[id="sheetTempo"]').textContent, '−5 %', 'le rafraîchissement de 2 s n’écrase pas le réglage en cours d’envoi');
  release();
  await page.flush();
  assert.equal(page.$('songSheetStatus').textContent, 'Enregistré ✓');
  await page.poll();
  assert.equal(page.in('songSheetBody', '[id="sheetTempo"]').textContent, '−5 %');
  assert.equal(row('b1').querySelector('.badge.tune').textContent, 'tempo −5 %');
  await page.click(page.in('songSheetBody', '[data-tune="guide"][data-value="75"]'));
  await page.click(page.$('songSheetReset'));
  assert.equal(page.in('songSheetBody', '[id="sheetTempo"]').textContent, '0 %');
  page.runTimers(700);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/song/settings').body.settings, { guideVoices: {} }, 'réinitialiser : réglages de KaraFun (clé des autres voix toujours envoyée)');
  release();
  await page.flush();
  // Fermer la fiche : un changement en attente part tout de suite.
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  await page.click(page.$('songSheetClose'));
  assert.equal(page.$('songSheet').open, false);
  assert.deepEqual(page.lastPost('/api/staff/song/settings').body.settings, { pitch: 1, guideVoices: {} });
  release();
  await page.flush();

  // Titre déjà dans KaraFun, sans chœurs, droit « Éditer la file » refusé.
  page.world.songSettings.permissions.manageQueue = false;
  page.replies['/api/staff/song/settings'] = { ok: true, applied: 'start' };
  await page.poll();
  await page.click(page.in('qBody', '[data-song-settings="k1"]'));
  assert.equal(page.in('songSheetBody', '[id="sheetPitch"]').textContent, '+2');
  assert.equal(page.in('songSheetBody', '[data-tune="backing"]'), null, 'titre sans chœurs');
  assert.match(page.$('songSheetNote').textContent, /appliqués au début du titre/);
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="-1"]'));
  page.runTimers(700);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/song/settings').body, { personId: 'alice', entryId: 'k1', settings: { pitch: 1, tempo: -10, guideVoices: {} } });
  assert.equal(page.$('songSheetStatus').textContent, 'Enregistré ✓ · appliqué au début du titre');
  // Le titre monte sur scène pendant que la fiche est ouverte.
  page.world.queue = page.world.queue.filter(q => q.song.entryId !== 'k1');
  page.world.stage = { ...page.world.stage, song: { title: 'Déjà chargé', entryId: 'k1' } };
  page.world.songSettings.live.entryId = 'k1';
  await page.poll();
  assert.match(page.$('songSheetNote').textContent, /Ce titre est sur scène : règle-le en direct sur l’écran Scène\./);
  assert.equal(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]').disabled, true);
  // Duo, pistes pas encore connues : « Voix 1 » et « Voix 2 », chacune la sienne ; refus du serveur.
  await page.click(page.$('songSheetClose'));
  page.replies['/api/staff/song/settings'] = { status: 409, error: 'Ce titre n’est plus prévu : il a peut-être déjà été chanté ou retiré.' };
  await page.click(page.in('qBody', '[data-song-settings="d1"]'));
  assert.equal(page.$('songSheetBody').textContent.includes('Duo : les deux voix guides'), false, 'plus de voix 2 qui suit la voix 1');
  assert.match(page.$('songSheetBody').textContent, /Voix 1[\s\S]*Voix 2Si le titre en a deux\./);
  assert.deepEqual(sheetPressed(page, 'guide'), ['50']);
  assert.deepEqual(sheetPressed(page, 'voice:6'), ['0'], 'voix 2 sans réglage : coupée');
  await page.click(page.in('songSheetBody', '[data-tune="guide"][data-value="0"]'));
  await page.click(page.in('songSheetBody', '[data-tune="voice:6"][data-value="25"]'));
  assert.deepEqual(sheetPressed(page, 'voice:6'), ['25']);
  page.runTimers(700);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/song/settings').body.settings, { guide: 0, guideVoices: { 6: 25 } });
  assert.equal(page.$('songSheetStatus').textContent, 'Non enregistré : Ce titre n’est plus prévu : il a peut-être déjà été chanté ou retiré. · Réessayer');
  // Retirée de la file : la fiche le dit.
  page.world.queue = page.world.queue.filter(q => q.song.entryId !== 'd1');
  await page.poll();
  assert.match(page.$('songSheetNote').textContent, /Ce titre n’est plus dans la file\./);
  // Bouton Retour d'Android : la fiche se ferme sans changer d'onglet.
  await page.back();
  assert.equal(page.$('songSheet').open, false);
});

test('réglages de titre : silence de KaraFun, avis par fonction et ancienne télécommande expliqués au bar', async () => {
  const page = await openPage({ world: tuneWorld() });
  const tune = page.world.songSettings;
  const pitchUp = () => page.in('liveTune', '[data-live="pitch"][data-step="1"]');
  // KaraFun n'a pas répondu en 8 s : avis affiché, le bar peut réessayer.
  const silent = 'KaraFun n’a pas répondu aux réglages de tonalité en 8 s : vérifie dans KaraFun ; un nouvel essai reste possible.';
  tune.support = { ...unknownSupport(), pitch: 'silent' };
  tune.notices = { pitch: silent };
  tune.notice = silent;
  await page.poll();
  assert.equal(pitchUp().disabled, false, 'boutons actifs malgré le silence');
  assert.equal(page.$('liveTuneReason').hidden, false);
  assert.equal(page.$('liveTuneReason').textContent, silent);
  assert.match(page.$('songSettingsInfo').textContent, /n’a pas répondu aux réglages de tonalité/);
  assert.doesNotMatch(page.$('songSettingsInfo').textContent, /Pas encore essayé/);
  // Tonalité refusée, puis un titre de la file : sous les boutons, seul l'avis de la tonalité.
  tune.support = { ...unknownSupport(), pitch: 'refused', queueItemOptions: 'refused' };
  tune.notices = { pitch: 'KaraFun refuse de régler la tonalité : Not allowed',
    queueItemOptions: 'KaraFun refuse de régler un titre de la file : Not supported' };
  tune.notice = tune.notices.queueItemOptions;
  await page.poll();
  assert.equal(pitchUp().disabled, true);
  assert.equal(page.$('liveTuneReason').textContent, 'KaraFun refuse de régler la tonalité : Not allowed');
  const info = page.$('songSettingsInfo').textContent;
  assert.match(info, /refuse de régler la tonalité : Not allowed/);
  assert.match(info, /refuse de régler un titre de la file : Not supported/);
  // Ancienne télécommande d'un vrai KaraFun : rien n'est possible, c'est dit avant l'appui.
  tune.support = unknownSupport();
  tune.notices = {};
  tune.notice = null;
  tune.available = false;
  await page.poll();
  assert.equal(pitchUp().disabled, true);
  assert.equal(page.in('liveTune', '[data-live="guide"][data-value="50"]').disabled, true);
  assert.match(page.$('liveTuneReason').textContent, /^Cette ancienne télécommande KaraFun ne connaît pas les réglages de titre/);
  assert.match(page.$('songSettingsInfo').textContent, /ancienne télécommande KaraFun/);
  assert.match(page.$('songSettingsInfo').textContent, /les téléphones n’affichent pas le bouton « Réglages »/);
  assert.doesNotMatch(page.$('songSettingsInfo').textContent, /Pas encore essayé/);
  await page.click(page.in('qBody', '[data-song-settings="b1"]'));
  assert.match(page.$('songSheetNote').textContent, /ancienne télécommande KaraFun/);
  assert.equal(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]').disabled, true);
  assert.equal(page.$('songSheetReset').disabled, true);
});

// Lot G2 (décision D6) : un réglage par voix guide, sans curseur commun.
test('réglages de titre : une voix guide par curseur en direct et dans la fiche, résumé voix par voix', async () => {
  const world = tuneWorld();
  Object.assign(world.songSettings.live, { guide: 50, voices: { 5: 50, 6: 25 }, tracks: [4, 5, 6] });
  world.queue[0].tracks = [4, 5, 6];
  world.queue[0].song.settings = { guide: 50, guideVoices: { 6: 25 } };
  const page = await openPage({ world });
  const pressed = field => page.all('liveTune', `[data-live="${field}"]`).filter(node => node.getAttribute('aria-pressed') === 'true')
    .map(node => node.dataset.value);
  const labels = container => page.all(container, '.tune-label').map(node => node.textContent);
  assert.deepEqual(labels('liveTune'), ['Tonalité', 'Tempo', 'Voix 1', 'Voix 2', 'Chœurs'], 'pas de curseur commun');
  assert.equal(page.$('liveTuneSummary').textContent, 'Réglages en direct · voix 1 50 · voix 2 25');
  assert.deepEqual([pressed('guide'), pressed('voice:6')], [['50'], ['25']]);
  assert.ok(page.in('liveTune', '[id="liveVoice6"]'));
  // La voix 2 seule : envoyée par sa piste, affichée en attendant KaraFun.
  await page.click(page.in('liveTune', '[data-live="voice:6"][data-value="75"]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'track', track: 6, value: 75, queueId: 7 });
  assert.deepEqual([pressed('guide'), pressed('voice:6')], [['50'], ['75']]);
  page.world.songSettings.live.voices = { 5: 50, 6: 75 };
  await page.poll();
  assert.equal(page.$('liveTuneStatus').textContent, 'Appliqué par KaraFun ✓');
  assert.equal(page.$('liveTuneSummary').textContent, 'Réglages en direct · voix 1 50 · voix 2 75');
  // Troisième voix annoncée par KaraFun : « Voix 3 », sans valeur connue encore.
  page.world.songSettings.live.tracks = [4, 5, 6, 7];
  await page.poll();
  assert.deepEqual(labels('liveTune'), ['Tonalité', 'Tempo', 'Voix 1', 'Voix 2', 'Voix 3', 'Chœurs']);
  assert.deepEqual(pressed('voice:7'), ['0']);
  await page.click(page.in('liveTune', '[data-live="voice:7"][data-value="100"]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'track', track: 7, value: 100, queueId: 7 });
  // Une seule voix : « Voix guide ». Pistes inconnues : voix 1, et voix 2 si le titre en a deux.
  page.world.songSettings.live.tracks = [4, 5];
  await page.poll();
  assert.deepEqual(labels('liveTune'), ['Tonalité', 'Tempo', 'Voix guide', 'Chœurs']);
  page.world.songSettings.live.tracks = null;
  await page.poll();
  assert.deepEqual(labels('liveTune'), ['Tonalité', 'Tempo', 'Voix 1', 'Voix 2', 'Chœurs']);
  assert.match(page.$('liveTune').textContent, /Si le titre en a deux\./);
  // File : badge voix par voix, d'après les pistes du titre.
  const row = entryId => page.in('qBody', `[data-song-settings="${entryId}"]`).closest('.queue-item');
  assert.equal(row('k1').querySelector('.badge.tune').textContent, 'voix 1 50 · voix 2 25');
  page.world.queue[0].tracks = [5];
  page.world.queue[0].song.settings = { guide: 50 };
  await page.poll();
  assert.equal(row('k1').querySelector('.badge.tune').textContent, 'guide 50', 'une seule voix : « guide »');
  page.world.queue[0].song.settings = { guideVoices: { 6: 0 } };
  page.world.songSettings.defaults.guide = 25;
  await page.poll();
  assert.equal(row('k1').querySelector('.badge.tune').textContent, 'voix 2 coupée', 'voix 2 réglée : nommée même si le titre n’en annonce qu’une');
  page.world.songSettings.defaults.guide = 0;
  // Fiche d'un titre chargé à deux voix : chaque voix enregistrée pour elle-même.
  page.world.queue[0].tracks = [4, 5, 6];
  page.world.queue[0].song.settings = { guide: 50, guideVoices: { 6: 25 } };
  page.replies['/api/staff/song/settings'] = { ok: true, applied: 'karafun' };
  await page.poll();
  await page.click(page.in('qBody', '[data-song-settings="k1"]'));
  assert.deepEqual(labels('songSheetBody'), ['Tonalité', 'Tempo', 'Voix 1', 'Voix 2', 'Chœurs']);
  assert.deepEqual(sheetPressed(page, 'voice:6'), ['25']);
  await page.click(page.in('songSheetBody', '[data-tune="voice:6"][data-value="100"]'));
  page.runTimers(700);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/song/settings').body.settings, { guide: 50, guideVoices: { 6: 100 } });
  assert.equal(page.$('songSheetStatus').textContent, 'Enregistré ✓ · envoyé à KaraFun');
  // Relecture 2, tour 4 : message de KaraFun illisible, le réglage n'est pas
  // encore parti (réponse « unreadable ») : la fiche le dit. Le serveur ne
  // répond ainsi que pendant l'alerte, que l'état de la page montre aussi.
  page.world.kf = { ...page.world.kf, connection: { phase: 'ready', level: 'error', label: 'Message de KaraFun illisible (remote.QueueEvent)',
    since: Date.now(), attempt: 1, canRename: false, nameConflict: null, alert: 'Message de KaraFun illisible (remote.QueueEvent)', canReconnect: true } };
  page.replies['/api/staff/song/settings'] = { ok: true, applied: 'unreadable' };
  await page.click(page.in('songSheetBody', '[data-tune="voice:6"][data-value="50"]'));
  page.runTimers(700);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/song/settings').body.settings, { guide: 50, guideVoices: { 6: 50 } });
  assert.equal(page.$('songSheetStatus').textContent,
    'Enregistré ✓ · pas encore envoyé : message de KaraFun illisible, règle-le dans KaraFun');
});

// Suite 5 de la PR 64 — l'avis « pas encore envoyé » de la fiche prenait la teinte du succès et
// s'effaçait au bout de 2,5 s, comme « Enregistré ✓ ». C'est un avertissement, qui reste tant que
// dure l'alerte du message illisible, jusqu'au changement suivant : à la fin de l'alerte, le
// réglage part vers KaraFun si le titre n'a pas commencé.
test('réglages de titre : l’avis « pas encore envoyé » de la fiche est un avertissement qui reste pendant l’alerte', async t => {
  // La page compare l'heure (Date.now) à la fin de l'affichage : l'essai l'avance lui-même.
  const realNow = Date.now;
  let shift = 0;
  Date.now = () => realNow() + shift;
  t.after(() => { Date.now = realNow; });
  const world = tuneWorld();
  const alert = { phase: 'ready', level: 'error', label: 'Message de KaraFun illisible (remote.QueueEvent)', since: Date.now(), attempt: 1,
    canRename: false, nameConflict: null, alert: 'Message de KaraFun illisible (remote.QueueEvent)', canReconnect: true };
  world.kf = { ...world.kf, connection: alert };
  const page = await openPage({ world });
  const unsent = 'Enregistré ✓ · pas encore envoyé : message de KaraFun illisible, règle-le dans KaraFun';
  page.replies['/api/staff/song/settings'] = { ok: true, applied: 'unreadable' };
  await page.click(page.in('qBody', '[data-song-settings="k1"]'));
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  page.runTimers(700);
  await page.flush();
  assert.equal(page.$('songSheetStatus').textContent, unsent);
  assert.equal(page.$('songSheetStatus').className, 'save-status warn', 'teinte d’avertissement, pas celle du succès');
  shift += 3000;
  page.runTimers(2600);
  await page.poll();
  assert.equal(page.$('songSheetStatus').textContent, unsent, 'toujours affiché après 2,5 s, l’alerte dure');
  // Fin de l'alerte : le réglage part vers KaraFun, l'avis n'a plus lieu d'être.
  page.world.kf = { ...page.world.kf, connection: { phase: 'ready', level: 'ok', label: 'KaraFun connecté au bar', since: Date.now(), attempt: 0 } };
  await page.poll();
  assert.equal(page.$('songSheetStatus').textContent, '', 'alerte finie : plus l’avis');
  // Pendant une nouvelle alerte, un changement suivant envoyé quand même : succès ordinaire.
  page.world.kf = { ...page.world.kf, connection: alert };
  await page.poll();
  page.replies['/api/staff/song/settings'] = { ok: true, applied: 'karafun' };
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  page.runTimers(700);
  await page.flush();
  assert.equal(page.$('songSheetStatus').textContent, 'Enregistré ✓ · envoyé à KaraFun');
  assert.equal(page.$('songSheetStatus').className, 'save-status ok');
  shift += 3000;
  page.runTimers(2600);
  await page.poll();
  assert.equal(page.$('songSheetStatus').textContent, '', 'succès effacé au bout de 2,5 s');
});

// Même suite : l'alerte commence entre le dernier rafraîchissement de la page et la réponse
// « unreadable ». L'état affiché ne la montre pas encore ; l'avis attend l'état relu après la
// réponse, qui la montre, au lieu de disparaître aussitôt.
test('réglages de titre : alerte commencée juste avant la réponse « pas encore envoyé » : l’avis attend l’état suivant', async () => {
  const page = await openPage({ world: tuneWorld() });
  page.replies['/api/staff/song/settings'] = () => {
    page.world.kf = { ...page.world.kf, connection: { phase: 'ready', level: 'error', label: 'Message de KaraFun illisible (remote.QueueEvent)',
      since: Date.now(), attempt: 1, canRename: false, nameConflict: null, alert: 'Message de KaraFun illisible (remote.QueueEvent)', canReconnect: true } };
    return { ok: true, applied: 'unreadable' };
  };
  await page.click(page.in('qBody', '[data-song-settings="k1"]'));
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  page.runTimers(700);
  await page.flush();
  assert.equal(page.$('songSheetStatus').textContent, 'Enregistré ✓ · pas encore envoyé : message de KaraFun illisible, règle-le dans KaraFun');
  assert.equal(page.$('songSheetStatus').className, 'save-status warn');
});

// Relecture de la branche (adversaire, mainteneur) — l'avis ne tenait qu'à l'alerte affichée
// (canReconnect) : « Reconnecter » ou KaraFun perdu l'effaçaient, alors que rien n'était parti ; et une
// entrée gardée fiche fermée restait jusqu'à sa réouverture, où une alerte suivante la ressortait, le
// réglage pourtant parti entre-temps. Il reste tant que KaraFun n'est pas prêt et lisible, et chaque
// état relu retire les avis qui n'ont plus lieu d'être, fiche ouverte ou non.
const unreadableKf = () => ({ phase: 'ready', level: 'error', label: 'Message de KaraFun illisible (remote.QueueEvent)', since: Date.now(),
  attempt: 1, canRename: false, nameConflict: null, alert: 'Message de KaraFun illisible (remote.QueueEvent)', canReconnect: true });
const readyKf = () => ({ phase: 'ready', level: 'ok', label: 'KaraFun connecté au bar', since: Date.now(), attempt: 0 });
test('réglages de titre : l’avis « pas encore envoyé » reste pendant « Reconnecter », jusqu’à KaraFun prêt et lisible', async () => {
  const world = tuneWorld();
  world.kf = { ...world.kf, connection: unreadableKf() };
  const page = await openPage({ world });
  const unsent = 'Enregistré ✓ · pas encore envoyé : message de KaraFun illisible, règle-le dans KaraFun';
  page.replies['/api/staff/song/settings'] = { ok: true, applied: 'unreadable' };
  await page.click(page.in('qBody', '[data-song-settings="k1"]'));
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  page.runTimers(700);
  await page.flush();
  assert.equal(page.$('songSheetStatus').textContent, unsent);
  // « Reconnecter » : la connexion se rouvre, KaraFun n'est pas encore prêt.
  page.world.kf = { ...page.world.kf, ready: false, connection: { phase: 'opening', level: 'wait', label: 'Ouverture de la connexion à KaraFun…', since: Date.now(), attempt: 1 } };
  await page.poll();
  assert.equal(page.$('songSheetStatus').textContent, unsent, 'reconnexion : toujours pas envoyé');
  page.world.kf = { ...page.world.kf, ready: true, connection: readyKf() };
  await page.poll();
  assert.equal(page.$('songSheetStatus').textContent, '', 'KaraFun prêt et lisible : le réglage part, plus d’avis');
});

// Relecture : nom de la file refusé par KaraFun, le réglage attend de même. L'avis en donne la
// raison (aucun message n'est illisible) et reste tant que dure le refus.
test('réglages de titre : nom de la file refusé, l’avis dit pourquoi et reste jusqu’à ce que KaraFun l’accepte', async () => {
  const world = tuneWorld();
  world.kf = { ...world.kf, ready: true, connection: { phase: 'waiting-name', level: 'wait', label: 'KaraFun garde encore l’ancienne connexion…',
    since: Date.now(), attempt: 1, canRename: true, canReconnect: false, alert: 'KaraFun garde encore l’ancienne connexion',
    nameConflict: { holder: 'FileKaraoke-1234', since: Date.now(), tries: 1, switchAt: Date.now() + 80000 } } };
  const page = await openPage({ world });
  page.replies['/api/staff/song/settings'] = { ok: true, applied: 'unreadable' };
  await page.click(page.in('qBody', '[data-song-settings="k1"]'));
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  page.runTimers(700);
  await page.flush();
  const unsent = 'Enregistré ✓ · pas encore envoyé : KaraFun refuse encore les commandes de la file, règle-le dans KaraFun';
  assert.deepEqual([page.$('songSheetStatus').textContent, page.$('songSheetStatus').className], [unsent, 'save-status warn']);
  await page.poll();
  assert.equal(page.$('songSheetStatus').textContent, unsent, 'le refus dure');
  page.world.kf = { ...page.world.kf, connection: readyKf() };
  await page.poll();
  assert.equal(page.$('songSheetStatus').textContent, '', 'nom accepté : le réglage part, plus d’avis');
});

test('réglages de titre : fiche du bar fermée à la fin de l’alerte : l’ancien avis ne revient pas à l’alerte suivante', async () => {
  const world = tuneWorld();
  world.kf = { ...world.kf, connection: unreadableKf() };
  const page = await openPage({ world });
  page.replies['/api/staff/song/settings'] = { ok: true, applied: 'unreadable' };
  await page.click(page.in('qBody', '[data-song-settings="k1"]'));
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  page.runTimers(700);
  await page.flush();
  assert.equal(page.$('songSheetStatus').className, 'save-status warn', 'avis affiché');
  await page.click(page.$('songSheetClose'));
  page.world.kf = { ...page.world.kf, connection: readyKf() };
  await page.poll(); // fin de l'alerte, fiche fermée : le réglage part
  page.world.kf = { ...page.world.kf, connection: unreadableKf() };
  await page.poll(); // nouvelle alerte
  await page.click(page.in('qBody', '[data-song-settings="k1"]'));
  assert.equal(page.$('songSheetStatus').textContent, '', 'fiche rouverte : pas l’ancien avis');
});

test('réglages de titre : file au téléphone, nom du titre avant le badge des réglages', async () => {
  const page = await openPage({ world: tuneWorld() });
  const cell = page.in('qBody', '[data-song-settings="k1"]').closest('.queue-item').querySelector('.song-cell');
  // Cellule sur une ligne coupée à droite : le titre doit passer en premier, le badge ensuite.
  // Le titre et son badge forment .song-main, puis l'interprète, sur sa ligne
  // à partir de 651 px (demande du 18 décembre 2026, app.css).
  const kids = node => node.children.filter(child => typeof child !== 'string').map(child => child.className);
  assert.deepEqual(kids(cell), ['song-main', 'song-artist']);
  assert.deepEqual(kids(cell.querySelector('.song-main')), ['song-title', 'badge tune']);
  // « · » à part, caché quand l'interprète a sa ligne : au téléphone, il suit le titre.
  assert.equal(cell.querySelector('.song-artist .song-sep').textContent, ' · ');
});

test('réglages de titre : refus arrivé fiche fermée, signalé au bar par un message et sur la ligne de la file', async () => {
  const page = await openPage({ world: tuneWorld() });
  const row = entryId => page.in('qBody', `[data-song-settings="${entryId}"]`).closest('.queue-item');
  page.replies['/api/staff/song/settings'] = { status: 409, error: 'Ce titre est sur scène : règle-le en direct.' };
  await page.click(page.in('qBody', '[data-song-settings="b1"]'));
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  await page.click(page.$('songSheetClose'));
  await page.flush();
  assert.equal(page.$('songSheet').open, false);
  assert.deepEqual(page.toast(), { text: 'Réglages de « Rock » non enregistrés : Ce titre est sur scène : règle-le en direct.', bad: true });
  assert.equal(row('b1').querySelector('.badge.bad').textContent, 'réglages non enregistrés', 'le refus reste visible dans la file');
  await page.poll();
  assert.equal(row('b1').querySelector('.badge.bad').textContent, 'réglages non enregistrés');
  // La fiche rouverte : l'erreur et « Réessayer », qui enregistre.
  await page.click(page.in('qBody', '[data-song-settings="b1"]'));
  assert.match(page.$('songSheetStatus').textContent, /^Non enregistré : Ce titre est sur scène/);
  page.replies['/api/staff/song/settings'] = body => { page.world.queue.find(q => q.song.entryId === body.entryId).song.settings = body.settings; return { ok: true, applied: 'list' }; };
  await page.click(page.in('songSheetStatus', '[data-retry]'));
  await page.flush();
  assert.equal(page.$('songSheetStatus').textContent, 'Enregistré ✓');
  await page.poll();
  assert.equal(row('b1').querySelector('.badge.bad'), null);
  // Fiche ouverte sur ce titre : le refus reste dans la fiche, sans message en plus.
  page.replies['/api/staff/song/settings'] = { status: 409, error: 'Ce titre n’est plus prévu : il a peut-être déjà été chanté ou retiré.' };
  page.$('toast').hidden = true;
  page.$('toast').textContent = '';
  await page.click(page.in('songSheetBody', '[data-tune="tempo"][data-step="5"]'));
  page.runTimers(700);
  await page.flush();
  assert.match(page.$('songSheetStatus').textContent, /^Non enregistré/);
  assert.equal(page.toast().text, '', 'pas de message en double');
});

// ------------------------------------------------------------------ QA navigateur du 2026-10-03
// Found by /qa on 2026-10-03
// Report: .gstack/qa-reports/run-20261003T140104Z/qa-report-127.0.0.1-2026-10-03.md

// Regression: ISSUE-001 — le menu ⋯ des dernières lignes de la File ne doit pas finir sous la barre d'onglets
test('file au téléphone : le menu ⋯ des deux dernières lignes s’ouvre vers le haut', async () => {
  const world = queueWorld();
  world.queue.pop(); // dernière ligne : un titre de la salle, sans menu
  const page = await openPage({ world });
  const line = index => rows(page)[index];
  const last = rows(page).length - 1;
  await page.click(line(last).querySelector('[data-row-menu]'));
  assert.ok(line(last).querySelector('.row-actions').classList.contains('up'), 'dernière ligne : menu au-dessus');
  await page.click(line(last - 1).querySelector('[data-row-menu]'));
  assert.ok(line(last - 1).querySelector('.row-actions').classList.contains('up'), 'avant-dernière ligne : menu au-dessus');
  await page.click(line(3).querySelector('[data-row-menu]'));
  assert.ok(!line(3).querySelector('.row-actions').classList.contains('up'), 'plus haut : menu en dessous');
});

// Regression: ISSUE-002 — la fiche « Détails » affichait dans « Nom affiché » le nom d'une autre table
test('tables : la fiche « Détails » montre le nom de la table ouverte même si le champ a le focus', async () => {
  const page = await openPage({ dialogFocus: true });
  const card = id => page.in('tBody', `[data-table-card="${id}"]`);
  await page.click(card('1').querySelector('[data-table-more]'));
  // La fenêtre donne le focus à son titre (C4) ; le champ du nom le reçoit
  // d'un toucher, comme sur un téléphone.
  assert.ok(page.doc.activeElement === page.$('tableSheetTitle'), 'focus au titre');
  page.$('tableSheetName').focus();
  assert.equal(page.$('tableSheetName').value, 'Table 1');
  await page.click(page.$('tableSheetClose'));
  page.doc.activeElement = null;
  await page.click(card('2').querySelector('[data-table-more]'));
  assert.equal(page.$('tableSheetTitle').textContent, 'Table 2');
  assert.equal(page.$('tableSheetName').value, 'Table 2', 'le champ suit la table ouverte, pas la précédente');
  assert.equal(page.$('tableSheetHc').value, 2, 'places de la table ouverte');
  await page.poll();
  assert.equal(page.$('tableSheetName').value, 'Table 2', 'et le reste aux rafraîchissements');
  await page.click(page.$('tableSheetClose'));
  page.doc.activeElement = null; // le navigateur rend le focus au bouton « Détails »
  page.world.tables[1].name = 'Grande';
  await page.poll();
  await page.click(card('Comptoir').querySelector('[data-table-more]'));
  assert.equal(page.$('tableSheetName').value, 'En solo');
  assert.equal(page.postsTo('/api/staff/table/rename').length, 0, 'ouvrir une fiche n’enregistre rien');
});

// Regression: ISSUE-006 — « Nouvelle table » envoyait un renommage refusé et restait en rouge
test('tables : quitter le champ « Nouvelle table » n’envoie aucun renommage', async () => {
  const page = await openPage();
  const field = page.$('tableName');
  field.focus();
  await page.type(field, 'Zinc2');
  dispatch(field, 'blur', { bubbles: false });
  await page.flush();
  page.runTimers(1000);
  await page.flush();
  assert.equal(page.postsTo('/api/staff/table/rename').length, 0, 'aucun renommage pour une table qui n’existe pas');
  assert.equal(field.getAttribute('aria-invalid'), null, 'pas de bordure d’erreur');
  page.$('tableHeadcount').value = '4';
  page.doc.activeElement = null;
  await page.click(page.$('createTable'));
  assert.deepEqual(page.lastPost('/api/staff/table').body, { id: 'Zinc2', headcount: 4 });
  assert.equal(field.getAttribute('aria-invalid'), null);
  // Le nom affiché d'une table s'enregistre toujours depuis sa fiche.
  await page.click(page.in('tBody', '[data-table-more="2"]'));
  await page.type(page.$('tableSheetName'), 'Grande');
  page.runTimers(1000);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/table/rename').body, { tableId: '2', name: 'Grande' });
});

// Regression: ISSUE-007 — « Comptoir » refusé avec « Cette table existe déjà » alors qu'aucune table visible ne porte ce nom
test('tables : « Comptoir » est réservé au groupe En solo, et un nom affiché déjà pris est refusé', async () => {
  const page = await openPage();
  page.world.tables[1].name = 'Grande';
  await page.poll();
  for (const [name, message] of [['Comptoir', '« Comptoir » est réservé au groupe « En solo » : choisis un autre nom de table.'],
    ['comptoir 2', '« Comptoir » est réservé au groupe « En solo » : choisis un autre nom de table.'],
    ['grande', 'Une table s’appelle déjà « Grande ».'], ['En solo', 'Une table s’appelle déjà « En solo ».'],
    ['Table 1', 'Une table s’appelle déjà « Table 1 ».'], ['2', 'Cette table existe déjà.']]) {
    const count = page.posts.length;
    page.$('tableName').value = name; page.$('tableHeadcount').value = '4';
    await page.click(page.$('createTable'));
    assert.deepEqual(page.toast(), { text: message, bad: true }, name);
    assert.equal(page.posts.length, count, name);
  }
});

// Regression: ISSUE-003 — « Supprimer toutes les tables » coupait l'envoi automatique sans l'annoncer
test('fin de soirée : la confirmation annonce ce qui sera coupé et le message le rappelle', async () => {
  const world = baseWorld();
  world.settings.auto = true;
  world.settings.autoPlay = true;
  world.closing = { at: Date.now() + 3600000, passed: false, full: false, fitCount: 3, afterCount: 0 };
  world.stage = { ours: true, queueId: 3, ids: ['alice'], song: { title: 'Tube' } };
  world.tracked = [{ queueId: 3, startedAt: Date.now() }, { queueId: 4 }];
  const page = await openPage({ world });
  page.confirmAnswer = false;
  await page.click(page.$('clearTables'));
  const message = page.confirms.at(-1);
  assert.match(message, /^Supprimer les 3 tables/);
  assert.match(message, /L’envoi automatique sera coupé : titres encore dans KaraFun à vérifier\. Réactive-le dans « Plus » ensuite\./);
  assert.match(message, /La lecture automatique sera coupée et l’heure de fermeture retirée\. Cette action ne peut pas être annulée\.$/);
  page.confirmAnswer = true;
  page.replies['/api/staff/tables-clear'] = { ok: true, autoStopped: true, removalPending: 1 };
  await page.click(page.$('clearTables'));
  assert.equal(page.toast().text, 'Tables effacées. Vérifie et vide les titres restants dans KaraFun, puis réactive l’envoi automatique dans « Plus ».');
  // Rien dans KaraFun ni en envoi : l'envoi automatique reste actif, la confirmation ne l'annonce pas.
  const calm = baseWorld();
  calm.settings.auto = true;
  const quiet = await openPage({ world: calm });
  quiet.confirmAnswer = false;
  await quiet.click(quiet.$('clearTables'));
  assert.ok(!/envoi automatique sera coupé/.test(quiet.confirms.at(-1)), quiet.confirms.at(-1));
  assert.ok(!/lecture automatique/.test(quiet.confirms.at(-1)), 'lecture automatique déjà coupée : rien à annoncer');
});

// Regression: ISSUE-005 — Retour d'Android avec le menu ⋯ ouvert quittait l'onglet File
test('file au téléphone : Retour et Échap ferment d’abord le menu ⋯ ouvert', async () => {
  const page = await openPage({ world: queueWorld(), hash: '#plus' });
  await page.click(page.doc.body.querySelector('[data-tab-btn="file"]'));
  const line = index => rows(page)[index];
  const steps = page.history.length;
  await page.click(line(3).querySelector('[data-row-menu]'));
  assert.equal(page.history.length, steps + 1, 'le menu ouvert a sa propre étape');
  await page.back();
  assert.equal(page.doc.body.dataset.tab, 'file', 'Retour ne quitte pas l’onglet');
  assert.ok(!line(3).querySelector('.row-actions').classList.contains('open'), 'Retour ferme le menu');
  assert.equal(line(3).querySelector('[data-row-menu]').getAttribute('aria-expanded'), 'false');
  // Fermé d'un appui sur ⋯ : son étape est retirée, l'onglet précédent reste à un Retour.
  await page.click(line(3).querySelector('[data-row-menu]'));
  await page.click(line(3).querySelector('[data-row-menu]'));
  assert.equal(page.history.length, steps);
  // Un menu ouvert puis un autre : une seule étape.
  await page.click(line(3).querySelector('[data-row-menu]'));
  await page.click(line(4).querySelector('[data-row-menu]'));
  assert.equal(page.history.length, steps + 1);
  // Échap ferme le menu.
  dispatch(page.doc.body, 'keydown', { key: 'Escape' });
  await page.flush();
  assert.equal(page.all('qBody', '.row-actions.open').length, 0, 'Échap ferme le menu');
  assert.equal(page.history.length, steps, 'et retire son étape');
  await page.back();
  assert.equal(page.doc.body.dataset.tab, 'plus', 'Retour suivant : onglet précédent');
});

// Regression: ISSUE-009 — les lignes « Titre suivant » n'avaient pas « Retirer » dans le menu ⋯
test('file du bar : « Retirer » sur une ligne « Titre suivant » retire ce titre-là seulement', async () => {
  const page = await openPage({ world: queueWorld() });
  const future = rows(page)[6];
  assert.deepEqual(badges(future), ['Titre suivant']);
  const remove = future.querySelector('[data-rm-entry]');
  assert.ok(remove, 'le menu ⋯ propose « Retirer »');
  assert.equal(remove.textContent, 'Retirer');
  assert.equal(remove.getAttribute('aria-label'), 'Retirer « Plus tard » de Bruno');
  page.confirmAnswer = false;
  await page.click(remove);
  assert.equal(page.postsTo('/api/staff/remove-many').length, 0);
  page.confirmAnswer = true;
  page.replies['/api/staff/remove-many'] = { ok: true, removed: 1, message: '1 titre retiré.' };
  await page.click(rows(page)[6].querySelector('[data-rm-entry]'));
  assert.match(page.confirms.at(-1), /^Retirer « Plus tard » de la liste de Bruno \?/);
  assert.deepEqual(page.lastPost('/api/staff/remove-many').body, { items: [{ personId: 'bruno', entryId: 'e3' }] });
  assert.equal(page.toast().text, '1 titre retiré.');
});

// Regression: ISSUE-008 — une invitation de duo en attente n'apparaissait nulle part sur la page du bar
test('scène : les invitations de duo en attente sont listées avec leur état vu / pas encore vue', async () => {
  const world = baseWorld();
  world.duoInvites = [{ ownerId: 'chloe', ownerName: 'Chloé', partnerId: 'dora', partnerName: 'Dora', entryId: 'h1', title: 'Hotel California', seenAt: null },
    { ownerId: 'alice', ownerName: 'Alice', partnerId: 'bruno', partnerName: 'Bruno', entryId: 'h2', title: 'Mamma Mia', seenAt: Date.now() }];
  const page = await openPage({ world });
  assert.equal(page.$('joinRequestsBox').hidden, false, 'une invitation suffit à montrer l’encadré');
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request')),
    ['Chloé invite Dora à chanter « Hotel California » en duo · pas encore vue par Dora', 'Alice invite Bruno à chanter « Mamma Mia » en duo · vue']);
  await page.update({ duoInvites: [] });
  assert.equal(page.$('joinRequestsBox').hidden, true);
});

// Duo ouvert (« Qui veut chanter en duo avec moi ? », spec du 26 octobre 2026) :
// la ligne porte « Duo ouvert » tant que personne ne l'a rejoint ; en « Duos
// uniquement », le titre attend hors de la file et l'encadré le dit.
test('file du bar : duo ouvert repéré sur sa ligne et dans les demandes de duo, « Duos uniquement » expliqué', async () => {
  const world = baseWorld();
  world.queue = [{ source: 'helper', id: 'alice', pos: 1, name: 'Alice', table: 'Table 1', ids: ['alice'],
    song: { title: 'Valse', artist: 'Strauss', entryId: 'e1', duet: { state: 'open', kind: 'duo' } } },
  { source: 'helper', id: 'bruno', pos: 2, name: 'Bruno', table: 'Table 2', ids: ['bruno'], song: { title: 'Rock', entryId: 'e2' } }];
  world.next = world.queue[0];
  const openedAt = new Date(2026, 9, 26, 21, 5).getTime();
  world.openDuets = [{ ownerId: 'alice', ownerName: 'Alice', table: 'Table 1', entryId: 'e1', title: 'Valse', openedAt, held: false }];
  const page = await openPage({ world });
  assert.deepEqual(badges(rows(page)[0]), ['À venir', 'Duo ouvert']);
  assert.equal(rows(page)[0].querySelector('.badge.open-duo').title,
    'Cherche un partenaire dans toute la salle : sans volontaire à son tour, le titre part en solo dans KaraFun.');
  assert.deepEqual(badges(rows(page)[1]), ['À venir']);
  assert.match(page.$('next').textContent, /Duo ouvert.*Valse/s, 'Scène : « Ensuite » porte le repère');
  assert.equal(page.$('joinRequestsBox').hidden, false, 'un duo ouvert suffit à montrer l’encadré');
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request')), ['Duo ouvert Alice (Table 1) cherche un partenaire pour « Valse » · 21:05']);
  // « Duos uniquement » : hors de la file, l'encadré dit pourquoi.
  await page.update({ queue: [world.queue[1]], next: world.queue[1], openDuets: [{ ...world.openDuets[0], held: true }] });
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request .grow')),
    ['Duo ouvert Alice (Table 1) cherche un partenaire pour « Valse » · 21:05 · Duos uniquement : le titre attend un volontaire hors de la file']);
  assert.ok(page.$('joinRequestsList').querySelector('[data-rm-entry="e1"]'), 'et « Retirer » (test suivant)');
  // Rejoint : un duo comme les autres, plus de repère.
  await page.update({ queue: [{ ...world.queue[0], kind: 'duo', ids: ['alice', 'bruno'],
    song: { ...world.queue[0].song, duet: { partnerName: 'Bruno', state: 'accepted', kind: 'duo' } } }], openDuets: [] });
  assert.deepEqual(badges(rows(page)[0]), ['À venir', 'Duo']);
  assert.equal(page.$('joinRequestsBox').hidden, true);
});

// Demande du 20 décembre 2026 : deux titres peuvent porter le même nom, et
// l'auteur d'un appel peut dire ce qu'il cherche. L'encadré donne l'artiste
// et la note, que toute la salle lit : le bar la voit donc aussi. Une note
// reste du texte, jamais du balisage.
test('demandes de duo : un duo ouvert donne l’artiste du titre et la note de son auteur, en texte', async () => {
  const world = baseWorld();
  const openedAt = new Date(2026, 11, 20, 21, 5).getTime();
  const call = { ownerId: 'alice', ownerName: 'Alice', table: 'Table 1', entryId: 'e1', title: 'Valse', artist: 'Strauss', openedAt, held: false };
  world.openDuets = [{ ...call, note: 'cherche <b>une voix</b> aiguë' }];
  const page = await openPage({ world });
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request')),
    ['Duo ouvert Alice (Table 1) cherche un partenaire pour « Valse » (Strauss) · 21:05 · note : « cherche <b>une voix</b> aiguë »']);
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request b')), ['Alice'], 'la note n’ajoute aucune balise');
  // Sans note : rien de plus que l'artiste ; retenu en « Duos uniquement » : la note avant l'explication.
  await page.update({ openDuets: [call] });
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request')), ['Duo ouvert Alice (Table 1) cherche un partenaire pour « Valse » (Strauss) · 21:05']);
  await page.update({ openDuets: [{ ...call, held: true, note: 'voix grave' }] });
  assert.deepEqual(texts(page.all('joinRequestsList', '.join-request .grow')),
    ['Duo ouvert Alice (Table 1) cherche un partenaire pour « Valse » (Strauss) · 21:05 · note : « voix grave » · Duos uniquement : le titre attend un volontaire hors de la file']);
});

// Regression: relecture (passe 6) — en « Duos uniquement », le duo ouvert
// retenu hors de la file n'était qu'un texte dans « Demandes de duo en
// attente », sans bouton, et les titres suivants de son auteur, qui
// attendent derrière lui (duos acceptés compris), n'apparaissaient nulle
// part : le bar ne pouvait ni les retirer ni libérer le titre suivant. La
// ligne porte « Retirer » (même question et même route que « Retirer » d'un
// titre suivant dans la file), liste les titres en attente avec le leur, et
// dit que retirer le duo ouvert remet le titre suivant dans la file.
test('demandes de duo : un duo ouvert retenu en « Duos uniquement » se retire, et les titres qui attendent derrière lui aussi', async () => {
  const world = baseWorld();
  const openedAt = new Date(2026, 9, 28, 21, 5).getTime();
  world.openDuets = [{ ownerId: 'zoe', ownerName: 'Zoé', table: 'Table 1', entryId: 'z1', title: 'Valse', openedAt, held: true,
    waiting: [{ entryId: 'z2', title: 'Tango', artist: 'Piazzolla', duo: 'accepted', partnerName: 'Inès' },
      { entryId: 'z3', title: 'Rock', artist: 'Groupe', duo: 'pending', partnerName: 'Gil' },
      { entryId: 'z4', title: 'Slow', artist: '', duo: null, partnerName: '' }] },
  { ownerId: 'gus', ownerName: 'Gus', table: 'Table 2', entryId: 'g1', title: 'Tube', openedAt, held: true, waiting: [] }];
  const page = await openPage({ world });
  const [held, alone] = page.all('joinRequestsList', '.join-request');
  const remove = held.querySelector('.open-head [data-rm-entry]');
  assert.ok(remove, 'le duo ouvert retenu porte « Retirer »');
  assert.equal(remove.textContent, 'Retirer');
  assert.equal(remove.getAttribute('aria-label'), 'Retirer « Valse » de Zoé');
  assert.deepEqual(texts(held.querySelectorAll('.open-waiting-item .grow')),
    ['« Tango » · duo avec Inès', '« Rock » · invitation à Gil', '« Slow »']);
  assert.deepEqual(held.querySelectorAll('.open-waiting-item [data-rm-entry]').map(button => button.getAttribute('aria-label')),
    ['Retirer « Tango » de Zoé', 'Retirer « Rock » de Zoé', 'Retirer « Slow » de Zoé']);
  assert.match(held.textContent, /Attendent derrière lui, hors de la file :/);
  assert.match(held.textContent, /Retirer « Valse » remet le titre suivant de Zoé dans la file, où « Priorité » et les déplacements s’appliquent\./);
  assert.ok(alone.querySelector('.open-head [data-rm-entry="g1"]'), 'sans titre derrière lui, il se retire aussi');
  assert.equal(alone.querySelector('.open-waiting-item'), null);
  assert.doesNotMatch(alone.textContent, /remet le titre suivant/, 'rien à remettre dans la file');
  // Même question que « Retirer » d'un titre suivant dans la file ; « Annuler » n'envoie rien.
  page.confirmAnswer = false;
  await page.click(remove);
  assert.match(page.confirms.at(-1), /^Retirer « Valse » de la liste de Zoé \? Ses autres titres et sa place restent\./);
  assert.equal(page.postsTo('/api/staff/remove-many').length, 0);
  page.confirmAnswer = true;
  page.replies['/api/staff/remove-many'] = { ok: true, removed: 1, message: '1 titre retiré.' };
  await page.click(remove);
  assert.deepEqual(page.lastPost('/api/staff/remove-many').body, { items: [{ personId: 'zoe', entryId: 'z1' }] });
  assert.equal(page.toast().text, '1 titre retiré.');
  await page.click(page.all('joinRequestsList', '.open-waiting-item')[0].querySelector('[data-rm-entry]'));
  assert.match(page.confirms.at(-1), /^Retirer « Tango » de la liste de Zoé \?/);
  assert.deepEqual(page.lastPost('/api/staff/remove-many').body, { items: [{ personId: 'zoe', entryId: 'z2' }] });
  // Hors « Duos uniquement », le duo ouvert est une ligne de la file, qui a déjà « Retirer » : rien de plus ici.
  const { waiting, ...free } = world.openDuets[0];
  assert.equal(waiting.length, 3);
  await page.update({ openDuets: [{ ...free, held: false }] });
  assert.equal(page.$('joinRequestsList').querySelector('[data-rm-entry]'), null);
});

// Regression: relecture PR #11 — deux envois du même champ pouvaient être en
// route ensemble : arrivés dans le désordre, la dernière valeur était perdue.
test('enregistrement automatique : un envoi à la fois par champ, le suivant part après la réponse avec la dernière valeur', async () => {
  const page = await openPage({ world: tuneWorld() });
  const held = [];
  page.replies['/api/staff/song/settings'] = body => new Promise(resolve => held.push(() => {
    page.world.queue.find(q => q.song.entryId === body.entryId).song.settings = body.settings;
    resolve({ ok: true, applied: 'list' });
  }));
  const sent = () => page.posts.filter(post => post.path === '/api/staff/song/settings').map(post => post.body.settings);
  await page.click(page.in('qBody', '[data-song-settings="b1"]'));
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  page.runTimers(700);
  await page.flush();
  assert.deepEqual(sent(), [{ pitch: 1, guideVoices: {} }]);
  // Le premier envoi traîne (Wi-Fi) : un second « + » attend sa réponse.
  await page.click(page.in('songSheetBody', '[data-tune="pitch"][data-step="1"]'));
  page.runTimers(700);
  await page.flush();
  assert.deepEqual(sent(), [{ pitch: 1, guideVoices: {} }], 'pas de second envoi en parallèle');
  assert.equal(page.$('songSheetStatus').textContent, 'Modifié…');
  held.shift()();
  await page.flush();
  assert.deepEqual(sent(), [{ pitch: 1, guideVoices: {} }, { pitch: 2, guideVoices: {} }], 'la dernière valeur part après la réponse');
  held.shift()();
  await page.flush();
  await page.poll();
  assert.equal(page.$('songSheetStatus').textContent, 'Enregistré ✓');
  assert.deepEqual(page.world.queue.find(q => q.song.entryId === 'b1').song.settings, { pitch: 2, guideVoices: {} });

  // Case à cocher : deux appuis rapides, un seul envoi à la fois, la dernière valeur gagne.
  let release;
  page.replies['/api/staff/settings'] = body => new Promise(resolve => { release = () => {
    page.world.settings.singerSongSettings = body.singerSongSettings; resolve({ ok: true }); }; });
  const toggles = () => page.posts.filter(post => post.path === '/api/staff/settings').map(post => post.body.singerSongSettings);
  await page.change(page.$('singerSongSettings'), false);
  await page.change(page.$('singerSongSettings'), true);
  assert.deepEqual(toggles(), [false]);
  release();
  await page.flush();
  assert.deepEqual(toggles(), [false, true]);
  release();
  await page.flush();
  await page.poll();
  assert.equal(page.world.settings.singerSongSettings, true, 'le serveur garde le dernier choix');
  assert.equal(page.$('singerSongSettings').checked, true);
});

// ------------------------------------------------------------------ retours du test du 4 octobre
// Position d'un élément dans la page, pour comparer l'ordre d'affichage.
const order = (page, el) => [...page.doc.body.descendants()].indexOf(el);

test('Scène : l’interrupteur « Lecture automatique » est sur l’écran Scène, une seule fois, enregistré tout seul', async () => {
  const page = await openPage();
  const toggle = page.$('autoPlay');
  assert.equal(toggle.closest('section[data-tab]').dataset.tab, 'scene', 'lecture automatique sur l’écran Scène');
  assert.ok(order(page, toggle) > order(page, page.$('skipBtn')), 'sous Lecture / Passer');
  assert.ok(order(page, toggle) < order(page, page.$('next')), 'avant « Ensuite »');
  assert.equal(page.doc.body.querySelectorAll('input[type="checkbox"]').filter(el => /lecture/i.test(el.parent?.textContent || '')).length, 1,
    'un seul interrupteur de lecture automatique');
  assert.equal(page.$('auto').closest('section[data-tab]').dataset.tab, 'plus', 'l’envoi automatique reste dans « Plus »');
  await page.change(toggle, true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { autoPlay: true });
  // Avertissement « Lecture automatique coupée » : il mène à l'interrupteur de Scène.
  await page.update({ settings: { ...page.world.settings, auto: true, autoPlay: false } });
  assert.equal(page.$('autoWarn').textContent, 'Lecture automatique coupée');
  await page.click(page.in('staffTabs', '[data-tab-btn="file"]'));
  assert.equal(page.doc.body.dataset.tab, 'file');
  await page.click(page.$('autoWarn'));
  assert.equal(page.doc.body.dataset.tab, 'scene', 'lecture automatique seule coupée : direction Scène');
  await page.update({ settings: { ...page.world.settings, auto: false, autoPlay: true } });
  await page.click(page.$('autoWarn'));
  assert.equal(page.history.at(-1).state.barTab, 'plus', 'envoi automatique coupé : direction « Plus »');
});

test('Accueil : le formulaire « Nouvelle table » vient avant la liste des tables existantes', async () => {
  const page = await openPage();
  const form = page.$('createTable').closest('.new-table');
  assert.equal(form.closest('section[data-tab]').dataset.tab, 'accueil');
  assert.ok(order(page, form) < order(page, page.$('tBody')), 'ajouter une table avant de voir les tables');
  assert.ok(order(page, page.$('tableName')) < order(page, page.in('tBody', '[data-table-card="1"]')));
});

test('QR d’une table au téléphone : aucun champ de saisie ne prend le focus à l’ouverture (zoom de l’iPhone)', async () => {
  // iOS zoome sur un champ de saisie focalisé de moins de 16 px quand le focus
  // vient d'un toucher : la fenêtre du QR ne donne le focus à aucun champ.
  // Elle le donne à son titre, en haut : un élément focalisé plus bas (« Fermer »,
  // le lien) fait défiler la fenêtre à l'ouverture et sort le titre et le haut du
  // QR de l'écran d'un téléphone (test/staff-qr-layout.test.js le mesure).
  const page = await openPage({ dialogFocus: true });
  const field = () => /^(INPUT|SELECT|TEXTAREA)$/.test(page.doc.activeElement?.tagName || '');
  const atTop = (dialog, title, qr) => {
    assert.equal(field(), false, `${dialog} : focus à l’ouverture sur #${page.doc.activeElement?.id}`);
    assert.equal(page.doc.activeElement?.id, page.$(title).id, `${dialog} : le focus va au titre, en haut de la fenêtre`);
    assert.ok(order(page, page.doc.activeElement) < order(page, page.$(qr)), `${dialog} : rien sous le QR ne prend le focus`);
  };
  await page.click(page.in('tBody', '[data-table-qr="1"]'));
  assert.equal(page.$('tableQrDialog').open, true);
  atTop('QR de la table', 'tableQrName', 'tableQrImg');
  assert.equal(page.$('tableQrName').textContent, 'Table 1', 'le titre dit de quelle table il s’agit');
  await page.click(page.$('tableQrClose'));
  page.doc.activeElement = null;
  // Même QR ouvert depuis « Détails » › « Montrer le QR ».
  await page.click(page.in('tBody', '[data-table-more="1"]'));
  page.doc.activeElement = null;
  await page.click(page.$('tableSheetQr'));
  assert.equal(page.$('tableQrDialog').open, true);
  atTop('QR ouvert depuis Détails', 'tableQrName', 'tableQrImg');
  await page.click(page.$('tableQrClose'));
  // Les autres fenêtres de QR (personne seule, transfert) suivent la même règle.
  page.replies['/api/staff/solo-invite'] = { qr: 'data:image/png;base64,QR', url: 'http://192.168.1.20:3000/i/abc', expiresAt: Date.now() + 1800000 };
  await page.click(page.$('issueSoloInvitation'));
  assert.equal(page.$('soloInviteDialog').open, true);
  atTop('QR individuel', 'soloInviteTitle', 'soloInviteQr');
  await page.click(page.$('soloInviteClose'));
  page.replies['/api/staff/person/share'] = { code: '123456', qr: 'data:image/png;base64,QR', url: 'http://192.168.1.20:3000/t/1/abc#transfert', expiresAt: Date.now() + 600000 };
  await page.type(page.$('transferSearch'), 'Ali');
  await page.click(page.in('transferResults', '[data-transfer-person="alice"]'));
  assert.equal(page.$('shareDialog').open, true);
  atTop('QR de transfert', 'shareTitle', 'shareQr');
  assert.equal(page.$('shareTitle').textContent, 'Accès à Alice');
  // Un titre focalisé n'a pas de cadre de focus : ce n'est pas une commande.
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');
  assert.match(css, /\.staff-dialog \[tabindex="-1"\]:focus\s*\{\s*outline:\s*none;?\s*\}/);
  for (const id of ['tableQrName', 'soloInviteTitle', 'shareTitle']) {
    assert.equal(page.$(id).getAttribute('tabindex'), '-1', `#${id} focalisable sans entrer dans l’ordre de tabulation`);
  }
});

test('page du bar au téléphone : champs de saisie d’au moins 16 px, QR entier dans la largeur, zoom laissé libre', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // Règles de chaque bloc @media (un seul niveau d'imbrication dans app.css).
  const media = [];
  for (const m of css.matchAll(/@media([^{]+)\{/g)) {
    let depth = 1, i = m.index + m[0].length;
    for (; depth && i < css.length; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
    const inner = css.slice(m.index + m[0].length, i - 1);
    media.push({ condition: m[1].trim(), rules: [...inner.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(r => ({ selectors: r[1].split(',').map(x => x.trim()), body: r[2] })) });
  }
  const phone = media.filter(block => /max-width:\s*899px/.test(block.condition));
  const sized = phone.flatMap(block => block.rules).filter(rule => {
    const size = /font-size:\s*(\d+)px/.exec(rule.body);
    return size && Number(size[1]) >= 16;
  });
  for (const tag of ['input', 'select', 'textarea']) {
    assert.ok(sized.some(rule => rule.selectors.some(sel => new RegExp(`^body\\.staff ${tag}\\b`).test(sel))),
      `au téléphone, les ${tag} de la page du bar ont au moins 16 px`);
  }
  const qr = /\.staff-qr\.big-qr\s*\{([^}]*)\}/.exec(css);
  assert.ok(qr && /width:\s*min\([^)]*100%[^)]*\)/.test(qr[1]), 'le grand QR ne dépasse jamais la largeur de sa fenêtre');
  const viewport = /<meta name="viewport" content="([^"]*)"/.exec(html)?.[1] || '';
  assert.ok(viewport && !/maximum-scale|user-scalable/.test(viewport), `zoom de l’utilisateur laissé libre : ${viewport}`);
});

// Regression: ISSUE-001 — fiche « Détails » d'une table coupée sur iPhone : son bas
// (« Fermer », « Table partie », barre « Déplacer » collée) passait sous la barre du
// navigateur, et le défilement partait vers la page derrière la fiche.
// Found by /qa on 2026-12-03
// Report: .gstack/qa-reports/run-20261203T203134Z/qa-report-fiche-table-2026-12-03.md (rapport local)
test('fenêtres du bar au téléphone : hauteur bornée par la zone visible, jamais par vh, défilement gardé dans la fenêtre', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // Sur iPhone, 100vh vaut l'écran barres du navigateur repliées : barres affichées, une
  // fenêtre de 100vh - 24 px dépasse la zone visible et son bas passe sous la barre. Une
  // fenêtre modale est fixe : son bloc conteneur est la zone visible, et un % la suit
  // (c'est ce que fait la règle par défaut du navigateur). Chromium, sans barres
  // dynamiques, ne montre pas la différence : la règle se vérifie ici.
  const body = [...css.matchAll(/^\s*\.staff-dialog\s*\{([^}]*)\}/gm)].map(m => m[1]).join(';');
  const heights = [...body.matchAll(/max-height:\s*([^;]+)/g)].map(m => m[1].trim());
  assert.ok(heights.length > 0 && heights.every(value => value.includes('%') && !/\d(?:[sld]?v(?:h|w|b|i|min|max))\b/.test(value)),
    `hauteur des fenêtres du bar en % de la zone visible, sans unité vh : ${JSON.stringify(heights)}`);
  assert.match(body, /overflow:\s*auto/, 'la fenêtre défile');
  assert.match(body, /overscroll-behavior:\s*contain/, 'au bout de la fenêtre, le défilement ne passe pas à la page derrière');
});

test('repère : un simple indice noté sur la personne, consultable sur Scène, dans Repères et la file, sans vérification', async () => {
  const world = baseWorld();
  world.stage = { ours: true, ids: ['alice'], queueId: 'q1', singers: [{ id: 'alice', name: 'Alice', table: 'Table 1' }], title: 'Titre' };
  world.queue = [{ ids: ['bruno'], name: 'Bruno', table: 'Table 1', source: 'helper', song: { entryId: 'e2', title: 'Suivant' } }];
  world.people[1] = { ...world.people[1], privateNote: 'casquette' };
  const page = await openPage({ world });
  const text = page.doc.body.textContent;
  for (const word of ['À vérifier', 'C’est bien', 'vérifié', 'Vérifié', 'reconnu']) {
    assert.ok(!page.$('stage').textContent.includes(word) && !page.$('identityBody').textContent.includes(word) && !page.$('identityStage').textContent.includes(word),
      `aucune notion de vérification : « ${word} »`);
  }
  assert.equal(page.doc.body.querySelector('[data-marker-verify]'), null, 'plus de bouton « C’est bien lui/elle »');
  assert.ok(!/marker-verify|verifyMarker|verified/.test(script), 'plus de code de vérification dans la page');
  // Le repère lui-même reste visible et modifiable : Scène, Repères et file.
  assert.equal(page.in('stage', '[data-stage-person="alice"] [data-autosave="note"]').value, 't-shirt rouge');
  assert.equal(page.in('identityStage', '[data-autosave="note"]').value, 't-shirt rouge');
  assert.equal(page.in('identityBody', '[data-identity-person="alice"] [data-identity-note]').value, 't-shirt rouge');
  assert.match(page.in('qBody', '.note-pop').textContent, /casquette/, 'repère consultable depuis la file');
  const input = page.in('identityBody', '[data-identity-person="bruno"] [data-identity-note]');
  input.focus();
  await page.type(input, 'casquette bleue');
  page.runTimers(1000);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/person/identify').body, { personId: 'bruno', note: 'casquette bleue' }, 'seul le texte part');
  assert.ok(text.includes('Repère'), 'le mot « Repère » reste');
});

test('fermeture du bar : changer l’heure fait un brouillon, seule « Valider l’heure » l’enregistre', async () => {
  const page = await openPage();
  const field = page.$('closingTime');
  const status = () => page.doc.body.querySelector('[data-save-status="closingTime"]').textContent;
  const sent = () => page.postsTo('/api/staff/closing').map(post => post.body);
  const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
  assert.equal(page.$('closingDraftActions').hidden, true, 'sans changement, rien à valider');
  assert.equal(page.$('closingConfirm').textContent, 'Valider l’heure');
  assert.equal(page.$('closingCancel').textContent, 'Annuler');
  // La roue de l'iPhone tourne : chaque cran émet « input » ; rien ne part.
  for (const value of ['22:00', '23:00', '23:30']) await page.type(field, value);
  for (const ms of [800, 1000, 1500, 2600]) page.runTimers(ms);
  await page.flush();
  assert.deepEqual(sent(), [], 'pas d’enregistrement pendant que l’heure change');
  assert.equal(status(), 'Heure pas encore validée');
  assert.equal(page.$('closingDraftActions').hidden, false, '« Valider l’heure » et « Annuler » proposés');
  // Fermeture du sélecteur (change, puis perte du focus) et Entrée : rien ne part.
  dispatch(field, 'change');
  dispatch(field, 'blur');
  dispatch(field, 'focusout');
  await page.key(field, 'Enter');
  for (const ms of [800, 1000, 1500, 2600]) page.runTimers(ms);
  await page.flush();
  assert.deepEqual(sent(), [], 'fermer le sélecteur n’enregistre rien');
  // Le rafraîchissement de 2 s n'écrase pas le brouillon.
  await page.update({ closing: { at: at(1, 0), passed: false, full: false, fitCount: 9, afterCount: 0 } });
  assert.equal(field.value, '23:30', 'brouillon gardé au rafraîchissement');
  assert.equal(status(), 'Heure pas encore validée');
  // « Annuler » : l'heure enregistrée revient, sans rien envoyer.
  await page.click(page.$('closingCancel'));
  assert.equal(field.value, '01:00');
  assert.equal(page.$('closingDraftActions').hidden, true);
  assert.deepEqual(sent(), []);
  // Revenir à l'heure enregistrée : plus rien à valider.
  await page.type(field, '01:15');
  await page.type(field, '01:00');
  assert.equal(page.$('closingDraftActions').hidden, true, 'même heure que celle annoncée : pas de brouillon');
  // Sélecteur vidé puis refermé : l'heure enregistrée revient.
  await page.type(field, '');
  dispatch(field, 'blur');
  await page.flush();
  assert.equal(field.value, '01:00');
  assert.equal(page.$('closingDraftActions').hidden, true);
  // « Valider l'heure » : seul enregistrement. Le serveur annonce l'heure.
  page.replies['/api/staff/closing'] = body => {
    if (body.time) page.world.closing = { at: at(...body.time.split(':').map(Number)), passed: false, full: false, fitCount: 9, afterCount: 0 };
    return { ok: true };
  };
  await page.type(field, '01:30');
  await page.click(page.$('closingConfirm'));
  assert.deepEqual(sent(), [{ time: '01:30' }]);
  assert.equal(status(), 'Annoncée aux clients : 01:30 ✓');
  assert.equal(page.$('closingDraftActions').hidden, true);
  assert.equal(field.value, '01:30');
  assert.equal(page.$('closingChipText').textContent, 'Fermeture 01:30');
  // Refus du serveur : raison affichée, brouillon gardé, nouvel essai possible.
  page.replies['/api/staff/closing'] = { status: 400, error: 'Heure de fermeture invalide.' };
  await page.type(field, '01:45');
  await page.click(page.$('closingConfirm'));
  assert.equal(status(), 'Non enregistré : Heure de fermeture invalide.');
  assert.equal(page.$('closingDraftActions').hidden, false);
  assert.equal(field.value, '01:45');
  // Pendant l'envoi : « Enregistrement… », un seul envoi, l'heure reste affichée.
  let release;
  page.replies['/api/staff/closing'] = () => new Promise(resolve => { release = () => resolve({ ok: true, message: 'Fermeture à 01:45 ; 4 titres passeront.' }); });
  await page.click(page.$('closingConfirm'));
  assert.equal(status(), 'Enregistrement…');
  assert.equal(page.$('closingConfirm').disabled, true, 'un seul envoi à la fois');
  assert.equal(field.disabled, true, 'heure figée pendant l’envoi');
  // L'heure est déjà partie : « Annuler » ne peut plus la reprendre, et rien
  // d'autre ne change la fermeture avant la réponse (+10 / +15 / +30, Retirer).
  const others = () => [page.$('closingCancel'), page.$('closingClear'), ...page.doc.body.querySelectorAll('[data-closing-extend]')];
  page.world.closing = { at: at(1, 0), passed: false, full: false, fitCount: 9, afterCount: 0 };
  await page.poll();
  for (const button of others()) assert.equal(button.disabled, true, `« ${button.textContent} » indisponible pendant l’envoi`);
  page.$('closingCancel').onclick();
  await page.click(page.doc.body.querySelector('.closing-actions [data-closing-extend="10"]'));
  assert.equal(field.value, '01:45', 'le rafraîchissement ne remet pas l’ancienne heure, « Annuler » non plus');
  assert.equal(status(), 'Enregistrement…', 'l’envoi en cours reste annoncé');
  assert.equal(sent().length, 3, 'aucun autre envoi pendant celui de l’heure');
  page.world.closing = { at: at(1, 45), passed: false, full: false, fitCount: 4, afterCount: 0 };
  release();
  await page.flush();
  assert.deepEqual(sent().at(-1), { time: '01:45' });
  assert.equal(status(), 'Fermeture à 01:45 ; 4 titres passeront.', 'le message du serveur prime');
  assert.equal(field.disabled, false);
  for (const button of others()) assert.equal(button.disabled, false, `« ${button.textContent} » de nouveau disponible`);
  // Heure incomplète validée : refusée sur place.
  await page.type(field, '');
  await page.click(page.$('closingConfirm'));
  assert.equal(status(), 'Non enregistré : choisis une heure ; « Retirer » enlève l’heure annoncée');
  assert.deepEqual(sent().at(-1), { time: '01:45' }, 'rien d’envoyé');
  // +10 / +15 / +30 min et « Retirer » restent immédiats, et remplacent le brouillon.
  await page.type(field, '02:00');
  await page.click(page.doc.body.querySelector('.closing-actions [data-closing-extend="30"]'));
  assert.deepEqual(sent().at(-1), { extendMin: 30 });
  assert.equal(page.$('closingDraftActions').hidden, true);
  await page.update({ closing: { at: at(2, 15), passed: false, full: false, fitCount: 9, afterCount: 0 } });
  assert.equal(field.value, '02:15', 'le champ suit l’heure décalée');
  await page.type(field, '03:00');
  await page.click(page.$('closingClear'));
  assert.deepEqual(sent().at(-1), { clear: true });
  assert.equal(page.$('closingDraftActions').hidden, true);
  await page.update({ closing: null });
  assert.equal(field.value, '');
  page.runTimers(2600);
});

// Regression: relecture des retours du 4 octobre — sans heure annoncée,
// « +30 min » jetait l'heure choisie (brouillon) puis échouait ; le message
// « Annoncée aux clients » restait après un décalage ; un brouillon devenu
// l'heure du serveur (autre téléphone, réponse perdue) restait « à valider ».
test('fermeture du bar (relecture) : décalages sans heure annoncée, message effacé, brouillon rejoint par le serveur', async () => {
  const page = await openPage();
  const field = page.$('closingTime');
  const status = () => page.$('closingStatus').textContent;
  const extends_ = () => page.doc.body.querySelectorAll('.closing-actions [data-closing-extend]');
  const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
  const closing = (h, m) => ({ at: at(h, m), passed: false, full: false, fitCount: 3, afterCount: 0 });
  // Aucune heure annoncée : rien à décaler, l'heure choisie reste en brouillon.
  for (const button of extends_()) assert.equal(button.disabled, true, `« ${button.textContent} » sans heure annoncée`);
  await page.type(field, '01:00');
  await page.click(extends_()[2]);
  assert.equal(field.value, '01:00', 'heure choisie gardée');
  assert.equal(status(), 'Heure pas encore validée');
  assert.deepEqual(page.postsTo('/api/staff/closing'), [], 'rien d’envoyé');
  // Validée puis décalée tout de suite : l'ancien message disparaît.
  page.replies['/api/staff/closing'] = body => {
    page.world.closing = body.time ? closing(...body.time.split(':').map(Number)) : body.extendMin ? closing(1, 30) : null;
    return { ok: true };
  };
  await page.click(page.$('closingConfirm'));
  assert.equal(status(), 'Annoncée aux clients : 01:00 ✓');
  for (const button of extends_()) assert.equal(button.disabled, false, 'heure annoncée : décalage possible');
  await page.click(extends_()[2]);
  assert.deepEqual(page.lastPost('/api/staff/closing').body, { extendMin: 30 });
  await page.poll();
  assert.equal(field.value, '01:30');
  assert.equal(status(), '', 'plus d’« Annoncée aux clients : 01:00 »');
  // Brouillon rejoint par le serveur (un autre téléphone valide la même heure) : plus rien à valider.
  await page.type(field, '02:00');
  dispatch(field, 'blur');
  page.doc.activeElement = null;
  await page.update({ closing: closing(2, 0) });
  assert.equal(page.$('closingDraftActions').hidden, true, 'brouillon devenu l’heure annoncée');
  assert.equal(status(), '');
  // Réponse perdue alors que le serveur a bien pris l'heure : l'erreur s'efface au rafraîchissement.
  page.replies['/api/staff/closing'] = { status: 500, error: 'Failed to fetch' };
  await page.type(field, '02:15');
  await page.click(page.$('closingConfirm'));
  assert.equal(status(), 'Non enregistré : Failed to fetch');
  page.doc.activeElement = null;
  await page.update({ closing: closing(2, 15) });
  assert.equal(status(), '', 'l’heure est annoncée : plus d’erreur');
  assert.equal(page.$('closingDraftActions').hidden, true);
  assert.equal(field.value, '02:15');
  page.runTimers(2600);
});

test('Battle : durée du vote de 1 à 120 min (plus de limite de 10), repli à 15 min de vote et 30 min entre Battles', async () => {
  const world = baseWorld();
  delete world.settings.battleVoteMin; delete world.settings.battleCooldownMin;
  const page = await openPage({ world });
  assert.equal(String(page.$('battleVoteMin').value), '15', 'durée du vote par défaut');
  assert.equal(String(page.$('battleCooldownMin').value), '30', 'délai entre Battles par défaut');
  assert.equal(String(page.$('battleRejectedCooldownMin').value), '5', 'délai après un refus inchangé');
  assert.match(page.$('battleVoteMin').closest('label').textContent, /^Durée du vote \(1 à 120 min\)/);
  assert.equal(page.$('battleVoteMin').getAttribute('max'), '120');
  await page.type(page.$('battleVoteMin'), '45');
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { battleVoteMin: 45 }, '45 minutes acceptées');
  await page.type(page.$('battleVoteMin'), '121');
  page.runTimers(800);
  await page.flush();
  assert.equal(page.doc.body.querySelector('[data-save-status="battleVoteMin"]').textContent, 'Non enregistré : entre 1 et 120 minutes');
  assert.ok(!/1 à 10 min/.test(html), 'plus de mention « 1 à 10 min »');
});

// ------------------------------------------------------------------ retours du 4 octobre : accès solo, événement privé, activité
// Solos à des moments différents de leur dernière activité, comptée à l'heure
// du serveur (`now`), jamais à celle de l'appareil du bar.
const MIN = 60000;
function soloWorld() {
  const world = baseWorld();
  const now = Date.parse('2026-10-04T21:00:00');
  world.now = now;
  world.tables[2].activeCount = 5; world.tables[2].count = 7; // « Solo 3 » sans prénom : pas compté (countsAsPresent)
  world.people[0].lastActiveAt = now - 80 * MIN; // table ordinaire : jamais d'indication
  world.people.push(
    { id: 'eva', name: 'Eva', tableId: 'Comptoir', active: true, songCount: 1, sung: 0, joinedAt: now - 90 * MIN, lastActiveAt: now - 30000 },
    { id: 'farid', name: 'Farid', tableId: 'Comptoir', active: true, songCount: 0, sung: 1, joinedAt: now - 90 * MIN, lastActiveAt: now - 12 * MIN - 20000, privateNote: 'casquette' },
    { id: 'gael', name: 'Gaël', tableId: 'Comptoir', active: true, songCount: 1, sung: 0, joinedAt: now - 90 * MIN, lastActiveAt: now - 25 * MIN },
    { id: 'hana', name: 'Hana', tableId: 'Comptoir', active: true, songCount: 1, sung: 2, joinedAt: now - 120 * MIN, lastActiveAt: now - 65 * MIN - 5000 },
    { id: 'solo3', name: 'Solo 3', tableId: 'Comptoir', active: true, songCount: 0, sung: 0, nameRequired: true, joinedAt: now - 50 * MIN, lastActiveAt: now - 50 * MIN },
    { id: 'ines', name: 'Inès', tableId: 'Comptoir', active: false, songCount: 0, sung: 1, joinedAt: now - 150 * MIN, lastActiveAt: now - 100 * MIN });
  return world;
}

test('activité des solos : libellés, seuils 20 et 45 min, info-bulle, rien pour les tables ni les partis (Repères)', async () => {
  const world = soloWorld();
  const page = await openPage({ world });
  const row = id => page.in('identityBody', `[data-identity-person="${id}"]`);
  const activity = id => row(id).querySelector('.activity');
  assert.equal(activity('eva').textContent, 'Actif à l’instant');
  assert.equal(activity('eva').className, 'activity');
  // Regression: U5 (quatrième relecture) — sans l'heure, qu'un relevé de page
  // visible avance chaque minute à sa propre seconde.
  assert.equal(activity('eva').title, 'Dernière activité sur son téléphone il y a moins de 3 min');
  assert.equal(activity('farid').textContent, 'Actif il y a 12 min');
  assert.equal(activity('gael').textContent, 'Sans nouvelles depuis 25 min');
  assert.equal(activity('gael').className, 'activity warn', 'orange dès 20 min');
  assert.equal(activity('hana').textContent, 'Sans nouvelles depuis 1 h 05', 'au-delà d’une heure');
  assert.equal(activity('hana').className, 'activity late', 'rouge dès 45 min');
  assert.equal(activity('hana').title, `Dernière activité sur son téléphone à ${hhmm(world.now - 65 * MIN - 5000)}`);
  assert.equal(activity('solo3').textContent, `Pas revenu depuis l’ouverture du QR (${hhmm(world.now - 50 * MIN)})`);
  assert.equal(activity('solo3').className, 'activity late');
  assert.equal(activity('alice'), null, 'table ordinaire : un téléphone gère aussi des amis sans téléphone');
  assert.equal(activity('ines'), null, 'personne partie : rien');
  assert.equal(activity('dora'), null, 'activité inconnue (ancienne sauvegarde) : rien');
  // La ligne « N titres · N passages » reste un élément à part.
  assert.equal(row('hana').querySelector('.tiny').textContent, '1 titre · 2 passages');
  assert.equal(row('solo3').querySelector('.badge.name-missing').textContent, 'prénom à saisir', 'prénom provisoire signalé');
  assert.equal(row('solo3').querySelector('strong').textContent, 'Solo 3');
  assert.equal(row('eva').querySelector('.badge.name-missing'), null);

  // Le libellé ne change qu'à la minute : pas de redessin toutes les 2 s.
  const before = row('eva');
  await page.update({ now: world.now + 20000 });
  assert.equal(row('eva'), before, 'même minute : la liste n’est pas réécrite');
  await page.update({ now: world.now + 100000 });
  assert.notEqual(row('eva'), before);
  assert.equal(activity('eva').textContent, 'Actif il y a 2 min');
  // La page redevenue visible : l'activité repart à « Actif à l'instant ».
  page.world.people.find(p => p.id === 'gael').lastActiveAt = page.world.now - 10000;
  await page.poll();
  assert.equal(activity('gael').textContent, 'Actif à l’instant');
});

test('activité des solos : sans heure du serveur, l’heure de l’appareil sert de repli', async () => {
  // Horloge de l'appareil au début d'une minute (U5 : minutes comptées au
  // début de la minute en cours, le test ne dépend pas de la seconde).
  const realNow = Date.now;
  const now = Date.parse('2026-10-04T21:00:00');
  Date.now = () => now;
  try {
    const world = baseWorld();
    world.people[3].lastActiveAt = now - 3 * MIN - 1000;
    const page = await openPage({ world });
    assert.equal(page.in('identityBody', '[data-identity-person="dora"] .activity').textContent, 'Actif il y a 3 min');
  } finally { Date.now = realNow; }
});

// Regression: U6 (quatrième relecture) — seuils de la dernière activité
// (spécification C3) vérifiés à leurs bords : « Actif à l'instant » sous
// 2 min, orange dès 20 min, rouge dès 45 min, « Pas revenu depuis l'ouverture
// du QR » quand la dernière activité suit l'ouverture de moins d'une seconde.
// À 21:00:00 pile, le début de la minute de l'horloge du serveur (U5).
test('activité des solos : seuils de 2, 20 et 45 min et ouverture du QR, à leurs bords', async () => {
  const world = baseWorld();
  const now = Date.parse('2026-10-04T21:00:00');
  world.now = now;
  const solo = (id, ago, joinedAgo = 90 * MIN) => ({ id, name: id, tableId: 'Comptoir', active: true, songCount: 1, sung: 0,
    joinedAt: now - joinedAgo, lastActiveAt: now - ago });
  world.people.push(solo('s1m30', 90000), solo('s2m', 2 * MIN), solo('s19m59', 20 * MIN - 1000), solo('s20m', 20 * MIN),
    solo('s44m59', 45 * MIN - 1000), solo('s45m', 45 * MIN), solo('qr900', 50 * MIN - 900, 50 * MIN), solo('qr1000', 50 * MIN - 1000, 50 * MIN));
  const page = await openPage({ world });
  const shown = id => { const a = page.in('identityBody', `[data-identity-person="${id}"] .activity`); return [a.textContent, a.className]; };
  assert.deepEqual(shown('s1m30'), ['Actif à l’instant', 'activity'], '1 min 30');
  assert.deepEqual(shown('s2m'), ['Actif il y a 2 min', 'activity']);
  assert.deepEqual(shown('s19m59'), ['Actif il y a 19 min', 'activity'], '19:59 : pas encore orange');
  assert.deepEqual(shown('s20m'), ['Sans nouvelles depuis 20 min', 'activity warn'], 'orange dès 20 min');
  assert.deepEqual(shown('s44m59'), ['Sans nouvelles depuis 44 min', 'activity warn'], '44:59 : encore orange');
  assert.deepEqual(shown('s45m'), ['Sans nouvelles depuis 45 min', 'activity late'], 'rouge dès 45 min');
  // QR ouvert à 20:10:00 : un relevé 900 ms plus tard est celui de l'ouverture ;
  // une seconde plus tard, c'est une vraie visite.
  assert.deepEqual(shown('qr900'), [`Pas revenu depuis l’ouverture du QR (${hhmm(now - 50 * MIN)})`, 'activity late']);
  assert.deepEqual(shown('qr1000'), ['Sans nouvelles depuis 49 min', 'activity late']);
  // Toute la minute de 21:00 garde ces libellés ; à 21:01:00, tous avancent ensemble.
  await page.update({ now: now + MIN - 1 });
  assert.deepEqual(['s1m30', 's19m59', 's44m59'].map(shown), [['Actif à l’instant', 'activity'], ['Actif il y a 19 min', 'activity'],
    ['Sans nouvelles depuis 44 min', 'activity warn']], '21:00:59.999 : même minute, mêmes libellés');
  await page.update({ now: now + MIN });
  assert.deepEqual(['s1m30', 's19m59', 's44m59'].map(shown), [['Actif il y a 2 min', 'activity'], ['Sans nouvelles depuis 20 min', 'activity warn'],
    ['Sans nouvelles depuis 45 min', 'activity late']], '21:01:00 : chacun passe le seuil suivant');
});

// Regression: vérification de la quatrième relecture — minutes comptées au
// début de la minute en cours (U5) : en cours de minute, le libellé retarde
// jusqu'à 59 s sur le temps écoulé. « Actif à l'instant » dure jusqu'à
// 2 min 59 s, mais son info-bulle disait « il y a moins de 2 min » ; l'orange
// arrive 20 à 21 min après la dernière activité, le rouge 45 à 46 min après.
test('activité des solos : en cours de minute, « Actif à l’instant » sous 3 min, orange et rouge à la minute suivante', async () => {
  const world = baseWorld();
  const at = clock => Date.parse(`2026-10-04T${clock}`);
  world.now = at('21:00:50');
  const solo = (id, last) => ({ id, name: id, tableId: 'Comptoir', active: true, songCount: 1, sung: 0,
    joinedAt: at('19:00:00'), lastActiveAt: at(last) });
  world.people.push(solo('a2m40', '20:58:10'), solo('a2m49', '20:58:00.001'), solo('a2m50', '20:58:00'),
    solo('w20m49', '20:40:00.001'), solo('w20m50', '20:40:00'), solo('l45m49', '20:15:00.001'), solo('l45m50', '20:15:00'));
  const page = await openPage({ world });
  const shown = id => { const a = page.in('identityBody', `[data-identity-person="${id}"] .activity`); return [a.textContent, a.className, a.title]; };
  const instant = ['Actif à l’instant', 'activity', 'Dernière activité sur son téléphone il y a moins de 3 min'];
  assert.deepEqual(shown('a2m40'), instant, '2 min 40 s');
  assert.deepEqual(shown('a2m49'), instant, '2 min 49,999 s');
  assert.deepEqual(shown('a2m50'), ['Actif il y a 2 min', 'activity', `Dernière activité sur son téléphone à ${hhmm(at('20:58:00'))}`], '2 min 50 s');
  assert.deepEqual(shown('w20m49').slice(0, 2), ['Actif il y a 19 min', 'activity'], '20 min 49,999 s : pas encore orange');
  assert.deepEqual(shown('w20m50').slice(0, 2), ['Sans nouvelles depuis 20 min', 'activity warn'], '20 min 50 s : orange');
  assert.deepEqual(shown('l45m49').slice(0, 2), ['Sans nouvelles depuis 44 min', 'activity warn'], '45 min 49,999 s : encore orange');
  assert.deepEqual(shown('l45m50').slice(0, 2), ['Sans nouvelles depuis 45 min', 'activity late'], '45 min 50 s : rouge');
  // Fin de la minute : toujours sous 3 min ; à 21:01:00, la minute change.
  await page.update({ now: at('21:00:59.999') });
  assert.deepEqual(shown('a2m49'), instant, '2 min 59,998 s');
  await page.update({ now: at('21:01:00') });
  assert.deepEqual(shown('a2m49').slice(0, 2), ['Actif il y a 2 min', 'activity'], '2 min 59,999 s');
});

// Regression: U5 (quatrième relecture) — les minutes d'activité étaient
// comptées depuis l'heure de chacun : chaque libellé changeait à sa propre
// seconde, et les listes « Solistes » et Repères étaient réécrites à presque
// chaque relevé de 2 s (60 solistes : ~140 ms par relevé, boutons remplacés
// sous le doigt). Une page visible (relevé du serveur au plus une fois par
// minute, chacun à sa seconde) faisait aussi remonter sa ligne de « Solistes ».
test('activité des solos : 40 solistes, listes « Solistes » et Repères réécrites une fois par minute au plus', async () => {
  const world = baseWorld();
  const start = Date.parse('2026-10-04T21:00:07');
  world.now = start;
  world.tables[2].activeCount = world.tables[2].count = 41;
  // Dernières activités étalées sur une minute (1,5 s d'écart), de « à
  // l'instant » à plus d'une heure ; les dix premiers gardent leur page visible.
  for (let i = 0; i < 40; i++) {
    world.people.push({ id: `s${i}`, name: `Soliste ${String(i).padStart(2, '0')}`, tableId: 'Comptoir', active: true, songCount: 1, sung: 0,
      joinedAt: start - 120 * MIN, lastActiveAt: start - (i < 10 ? 0 : (i - 10) * 2 * MIN) - i * 1500 });
  }
  const page = await openPage({ world });
  const writes = {};
  for (const id of ['soloistList', 'identityBody']) {
    const el = page.$(id), setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'innerHTML');
    writes[id] = 0;
    Object.defineProperty(el, 'innerHTML', { configurable: true, get() { return setter.get.call(this); }, set(value) { writes[id]++; setter.set.call(this, value); } });
  }
  const order = () => texts(page.all('soloistList', '.soloist-row strong'));
  const first = order();
  // Trois minutes de relevés toutes les 2 s, de 21:00:09 à 21:03:07.
  for (let at = start + 2000; at <= start + 3 * MIN; at += 2000) {
    page.world.now = at;
    // Page visible : le serveur note un relevé au plus une fois par minute.
    for (const p of page.world.people.filter(p => /^s\d$/.test(p.id))) if (at - p.lastActiveAt >= MIN) p.lastActiveAt = at;
    await page.poll();
  }
  // Trois changements de minute (21:01, 21:02, 21:03) : au plus trois réécritures.
  assert.ok(writes.soloistList <= 3 && writes.identityBody <= 3, `listes réécrites ${JSON.stringify(writes)} fois en 3 minutes`);
  assert.deepEqual(order().slice(0, 10), first.slice(0, 10), '« Actif à l’instant » : les pages visibles ne changent pas l’ordre');
  assert.deepEqual(order().slice(0, 10), [...Array(10).keys()].map(i => `Soliste 0${i}`), '« Actif à l’instant » par prénom');
});

// Regression: vérification de la quatrième relecture — « Actif à l'instant »
// couvre les minutes 0 et 1 comptées au début de la minute : un seul groupe,
// par prénom. Rangé à la minute, un soliste de la minute 1 passait après un
// autre de la minute 0 (le relevé d'une page visible, toutes les 60 à 64 s,
// atteint la minute 1 quelques secondes) ; le test précédent ne l'atteint pas.
test('activité des solos : « Actif à l’instant » forme un seul groupe, par prénom, dans « Solistes »', async () => {
  const world = baseWorld();
  const now = Date.parse('2026-10-04T21:00:20'), minuteStart = Date.parse('2026-10-04T21:00:00');
  world.now = now;
  const solo = (id, name, last) => ({ id, name, tableId: 'Comptoir', active: true, songCount: 1, sung: 0, joinedAt: now - 90 * MIN, lastActiveAt: last });
  // Zoé : 5 s, minute 0 ; Aline et Basile : 1 min 50 s et 1 min 30 s, minute 1.
  world.people.push(solo('zoe', 'Zoé', now - 5000), solo('aline', 'Aline', minuteStart - 90000), solo('basile', 'Basile', minuteStart - 70000));
  const page = await openPage({ world });
  assert.deepEqual(texts(page.all('soloistList', '.activity')), Array(3).fill('Actif à l’instant'));
  assert.deepEqual(texts(page.all('soloistList', '.soloist-row strong')), ['Aline', 'Basile', 'Zoé', 'Dora'],
    'par prénom, minute 1 comme minute 0 ; activité inconnue en dernier');
});

test('Accueil : liste « Solistes » triée par activité, prénom à saisir, QR de reprise en un toucher, recherche au-delà de 8', async () => {
  const world = soloWorld();
  const page = await openPage({ world });
  const names = () => texts(page.all('soloistList', '.soloist-row strong'));
  assert.deepEqual(names(), ['Eva', 'Farid', 'Gaël', 'Solo 3', 'Hana', 'Dora'], 'activité la plus récente d’abord, partis exclus');
  // Regression: deuxième relecture finale (RT2) — le nombre comptait « Solo 3 »
  // (sans prénom) : « 6 » à côté de « 5 solistes présents ».
  assert.equal(page.$('soloistCount').textContent, '5', 'une place « Solo N » sans prénom n’est pas comptée');
  assert.equal(page.$('soloistSearchBox').hidden, true, 'pas de recherche jusqu’à 8 solistes');
  const row = id => page.in('soloistList', `[data-soloist="${id}"]`);
  assert.equal(row('solo3').querySelector('.badge.name-missing').textContent, 'prénom à saisir');
  assert.equal(row('gael').querySelector('.activity').textContent, 'Sans nouvelles depuis 25 min');
  assert.equal(row('farid').querySelector('.soloist-note').textContent, 'casquette', 'repère du bar pour la reconnaître');
  assert.equal(row('dora').querySelector('.activity'), null);
  // « QR de reprise » : la fenêtre de transfert habituelle, sans recherche.
  page.replies['/api/staff/person/share'] = { code: '1234', qr: 'data:image/png;base64,QR', url: 'http://192.168.1.20:3000/r/x', expiresAt: world.now + 10 * MIN };
  await page.click(row('gael').querySelector('[data-soloist-share]'));
  assert.deepEqual(page.lastPost('/api/staff/person/share').body, { personId: 'gael' });
  assert.equal(page.$('shareDialog').open, true);
  assert.equal(page.$('shareTitle').textContent, 'Accès à Gaël');
  await page.click(page.$('shareClose'));
  const shares = page.postsTo('/api/staff/person/share').length;
  await page.click(row('gael').querySelector('.activity'));
  assert.equal(page.postsTo('/api/staff/person/share').length, shares, 'toucher la ligne ailleurs ne fait rien');

  // Plus de 8 solistes : recherche par prénom (ou repère).
  for (let i = 1; i <= 3; i++) {
    page.world.people.push({ id: `x${i}`, name: `Xavier ${i}`, tableId: 'Comptoir', active: true, songCount: 0, sung: 0, joinedAt: world.now - 200 * MIN });
  }
  await page.poll();
  assert.equal(page.$('soloistSearchBox').hidden, false);
  await page.type(page.$('soloistSearch'), 'ga');
  assert.deepEqual(names(), ['Gaël']);
  await page.type(page.$('soloistSearch'), 'CASQ');
  assert.deepEqual(names(), ['Farid'], 'recherche aussi sur le repère');
  await page.type(page.$('soloistSearch'), 'zz');
  assert.equal(page.$('soloistList').textContent.trim(), 'Aucun soliste à ce nom.');
  await page.type(page.$('soloistSearch'), '');
  assert.equal(names().length, 9);
  // Retour sous 9 solistes : la recherche disparaît et ne filtre plus.
  await page.type(page.$('soloistSearch'), 'ga');
  page.world.people = page.world.people.filter(p => !p.id.startsWith('x'));
  page.doc.activeElement = null;
  await page.poll();
  assert.equal(page.$('soloistSearchBox').hidden, true);
  assert.equal(names().length, 6);

  // Personne en solo.
  page.world.people = page.world.people.filter(p => p.tableId !== 'Comptoir');
  await page.poll();
  assert.equal(page.$('soloistList').textContent.trim(), 'Personne en solo pour le moment.');
  // Pas de groupe « En solo » : pas de liste.
  page.world.tables = page.world.tables.filter(t => t.id !== 'Comptoir');
  await page.poll();
  assert.equal(page.$('soloistsBox').hidden, true);
});

test('activité des solos : tuile « En solo », ligne de la file au-delà de 45 min et alerte « Je suis là »', async () => {
  const world = soloWorld();
  world.queue = [
    { source: 'helper', id: 'hana', pos: 1, name: 'Hana', table: 'En solo', ids: ['hana'], song: { title: 'A', entryId: 'h1' } },
    { source: 'helper', id: 'gael', pos: 2, name: 'Gaël', table: 'En solo', ids: ['gael'], song: { title: 'B', entryId: 'g1' } },
    { source: 'helper', id: 'alice', pos: 3, name: 'Alice', table: 'Table 1', ids: ['alice'], song: { title: 'C', entryId: 'a1' } },
    { source: 'helper', id: 'duo9', pos: 4, name: 'Eva & Solo 3', table: 'En solo', ids: ['eva', 'solo3'], kind: 'duo', song: { title: 'D', entryId: 'd1' } },
    { source: 'karafun', ours: false, pos: 5, singer: 'Invité', title: 'E' },
  ];
  world.maybeGone = [{ id: 'hana', name: 'Hana', table: 'En solo', skips: 2, title: 'A' }, { id: 'alice', name: 'Alice', table: 'Table 1', skips: 2, title: 'C' }];
  const page = await openPage({ world });
  const card = id => page.in('tBody', `[data-table-card="${id}"]`);
  // Regression: deuxième relecture finale (RT2) — « Solo 3 » (sans prénom,
  // 50 min) comptait parmi les « sans nouvelles » mais pas parmi les solistes.
  assert.equal(card('Comptoir').querySelector('.occupancy').textContent, '5 solistes · 2 sans nouvelles', 'Gaël et Hana ; « Solo 3 » sans prénom ne compte pas');
  assert.equal(card('1').querySelector('.occupancy').textContent, '2 actifs / 2 inscrits / 4 places', 'tables : inchangé');
  const lines = page.all('qBody', '.queue-item');
  // Repère court, la durée d'abord (jamais coupé au téléphone) ; la phrase complète dans l'infobulle.
  assert.equal(lines[0].querySelector('.idle-tag').textContent, 'inactif 1 h 05');
  assert.equal(lines[0].querySelector('.idle-tag .idle-for').textContent, 'inactif 1 h 05', 'la durée est dans la partie jamais abrégée');
  assert.equal(lines[0].querySelector('.idle-tag .idle-who'), null, 'solo : pas de prénom répété');
  assert.equal(lines[0].querySelector('.idle-tag').classList.contains('duo'), false, 'solo : la durée reste sur la ligne du prénom');
  assert.equal(lines[0].querySelector('.idle-tag').title, `Sans nouvelles depuis 1 h 05 · Dernière activité sur son téléphone à ${hhmm(world.now - 65 * MIN - 5000)}`);
  assert.equal(lines[1].querySelector('.idle-tag'), null, '25 min : pas encore sur la file');
  assert.equal(lines[2].querySelector('.idle-tag'), null, 'table ordinaire : rien');
  assert.equal(lines[3].querySelector('.idle-tag').textContent, `Solo 3 : inactif depuis ${hhmm(world.now - 50 * MIN)}`, 'duo : la personne concernée est nommée');
  assert.equal(lines[3].querySelector('.idle-tag .idle-who').textContent, 'Solo 3 : ', 'duo : seul le prénom peut prendre les « … »');
  assert.equal(lines[3].querySelector('.idle-tag').classList.contains('duo'), true, 'duo : « Prénom : inactif … » est un bloc qui passe à la ligne (staff-idle-layout.test.js)');
  assert.equal(lines[3].querySelector('.idle-tag .idle-for').textContent, `inactif depuis ${hhmm(world.now - 50 * MIN)}`);
  assert.equal(lines[3].querySelector('.idle-tag').title, `Solo 3 : Pas revenu depuis l’ouverture du QR (${hhmm(world.now - 50 * MIN)}) · Dernière activité sur son téléphone à ${hhmm(world.now - 50 * MIN)}`);
  assert.equal(lines[4].querySelector('.idle-tag'), null);
  const gone = page.all('staffAlerts', '.gone-alert');
  assert.equal(gone[0].querySelector('.activity').textContent, 'Sans nouvelles depuis 1 h 05');
  // Moins d'une heure : « inactif 52 min » ; l'Accueil et les Repères gardent la phrase complète.
  const hana = page.world.people.find(p => p.id === 'hana');
  const hanaBefore = hana.lastActiveAt;
  hana.lastActiveAt = page.world.now - 52 * MIN;
  await page.poll();
  assert.equal(page.all('qBody', '.queue-item')[0].querySelector('.idle-tag').textContent, 'inactif 52 min');
  assert.equal(page.all('staffAlerts', '.gone-alert')[0].querySelector('.activity').textContent, 'Sans nouvelles depuis 52 min');
  hana.lastActiveAt = hanaBefore;
  await page.poll();
  assert.equal(gone[1].querySelector('.activity'), null, 'table ordinaire : pas d’activité');
  // Plus personne sans nouvelles : la tuile ne compte que les solistes.
  for (const p of page.world.people) if (p.lastActiveAt) p.lastActiveAt = page.world.now;
  await page.poll();
  assert.equal(card('Comptoir').querySelector('.occupancy').textContent, '5 solistes');
});

test('événement privé : interrupteur, QR en grand, copier, imprimer, renouveler avec confirmation', async () => {
  const world = soloWorld();
  world.privateEvent = { enabled: false, url: null, qrUrl: null };
  const page = await openPage({ world });
  const toggle = page.$('privateEventToggle');
  assert.match(toggle.closest('label').textContent, /Événement privé : un seul QR pour tout le monde/);
  assert.match(page.$('privateEventBox').textContent, /Bar privatisé : chaque personne scanne le même QR avec son téléphone et gère ses propres chansons\./);
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, false);
  assert.equal(page.$('privateEventPanel').hidden, true, 'mode coupé : pas de QR');
  await page.change(toggle, true);
  assert.deepEqual(page.lastPost('/api/staff/private-event').body, { enabled: true });
  assert.equal(page.toast().text, 'Événement privé activé : montre ou imprime son QR');
  const url = 'http://192.168.1.20:3000/t/Comptoir/abc?evenement=secret';
  await page.update({ privateEvent: { enabled: true, url, qrUrl: '/qr-evenement.svg' } });
  assert.equal(toggle.checked, true);
  assert.equal(page.$('privateEventPanel').hidden, false);
  const src = page.$('privateEventQr').src;
  assert.match(src, new RegExp(`^/qr-evenement\\.svg\\?v=[0-9a-f]+&key=${KEY}$`), 'QR réservé au bar, versionné par son adresse');
  assert.equal(page.$('privateEventUrl').value, url);
  assert.equal(page.$('privateEventPrint').getAttribute('href'), `/print?key=${KEY}`);
  await page.poll();
  assert.equal(page.$('privateEventQr').src, src, 'pas de rechargement du QR à chaque rafraîchissement');
  await page.click(page.$('privateEventCopy'));
  assert.deepEqual(page.clipboard, [url]);
  assert.equal(page.toast().text, 'Lien de l’événement copié');
  // Renouveler : confirmation obligatoire.
  page.confirmAnswer = false;
  await page.click(page.$('privateEventRotate'));
  assert.match(page.confirms.at(-1), /^Renouveler le QR de l’événement privé \?/);
  assert.match(page.confirms.at(-1), /les personnes déjà inscrites gardent leur accès/);
  assert.equal(page.postsTo('/api/staff/private-event').length, 1, 'refusé : rien n’est envoyé');
  page.confirmAnswer = true;
  await page.click(page.$('privateEventRotate'));
  assert.deepEqual(page.lastPost('/api/staff/private-event').body, { rotate: true });
  assert.equal(page.toast().text, 'Nouveau QR d’événement privé : l’ancien est refusé');
  await page.update({ privateEvent: { enabled: true, url: url.replace('secret', 'neuf'), qrUrl: '/qr-evenement.svg' } });
  assert.notEqual(page.$('privateEventQr').src, src, 'nouveau QR affiché');
  // Couper.
  await page.change(toggle, false);
  assert.deepEqual(page.lastPost('/api/staff/private-event').body, { enabled: false });
  assert.equal(page.toast().text, 'Événement privé coupé : son QR ne permet plus de s’inscrire');
  // Refus du serveur : le message s'affiche, l'interrupteur suit ensuite le serveur.
  page.replies['/api/staff/private-event'] = { status: 400, error: 'Refusé.' };
  await page.change(toggle, false);
  assert.deepEqual(page.toast(), { text: 'Refusé.', bad: true });
  await page.poll();
  assert.equal(toggle.checked, true, 'l’état affiché est celui du serveur');
  // Ancien serveur (pas de privateEvent) ou pas de groupe « En solo ».
  delete page.world.privateEvent;
  await page.poll();
  assert.equal(toggle.checked, false);
  assert.equal(page.$('privateEventPanel').hidden, true);
  page.world.tables = page.world.tables.filter(t => t.id !== 'Comptoir');
  await page.poll();
  assert.equal(toggle.disabled, true);
});

// Lot J (8 octobre) : durée maximale des titres, dans « Plus » › règles ;
// titres déjà dans la file gardés, signalés, retirés d'un geste (décision D9).
test('durée maximale : interrupteur coupé par défaut, 5:00 à l’activation, minutes et secondes, badge et retrait groupé', async () => {
  const world = baseWorld();
  world.settings.maxSongSec = null;
  world.tooLong = { limitSec: null, count: 0 };
  world.queue = [
    { source: 'karafun', ours: true, queueId: 9, pos: 1, name: 'Alice', ids: ['alice'], song: { entryId: 'k1', title: 'Déjà chargé' } },
    { source: 'helper', id: 'bruno', pos: 2, name: 'Bruno', ids: ['bruno'], song: { entryId: 'b1', title: 'Épopée', duration: 372 } },
    { source: 'helper', id: 'dora', pos: 3, name: 'Dora', ids: ['dora'], song: { entryId: 'd1', title: 'Court', duration: 200 } },
  ];
  const page = await openPage({ world });
  assert.equal(page.$('maxSongOn').closest('section').dataset.tab, 'plus', 'avec les autres règles, dans « Plus »');
  assert.equal(page.$('maxSongOn').checked, false, 'coupé par défaut');
  assert.equal(page.$('maxSongFields').hidden, true, 'durée cachée tant que l’option est coupée');
  assert.equal(page.$('tooLongActions').hidden, true);
  assert.doesNotMatch(page.$('qBody').innerHTML, /too-long-tag/);

  page.replies['/api/staff/settings'] = body => {
    page.world.settings.maxSongSec = body.maxSongSec;
    page.world.tooLong = { limitSec: body.maxSongSec, count: body.maxSongSec != null && body.maxSongSec < 372 ? 1 : 0 };
    page.world.queue[1].tooLongSec = page.world.tooLong.count ? 372 : undefined;
    return { ok: true };
  };
  await page.change(page.$('maxSongOn'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { maxSongSec: 300 }, '5:00 proposé à l’activation');
  await page.poll();
  assert.equal(page.$('maxSongOn').checked, true);
  assert.equal(page.$('maxSongFields').hidden, false);
  assert.equal(page.$('maxSongMin').value, 5);
  assert.equal(page.$('maxSongSecPart').value, 0);
  // File : seul le titre pas encore envoyé et trop long porte le repère court,
  // au début de son titre ; la phrase complète est dans l'infobulle.
  const marks = page.all('qBody', '.too-long-tag');
  assert.deepEqual(marks.map(node => [node.closest('.song-cell') ? 'titre' : 'ailleurs', node.textContent]), [['titre', 'trop long']]);
  assert.match(marks[0].title, /Ce titre dure 6:12/);
  assert.doesNotMatch(page.$('qBody').innerHTML, /plus long que/, 'plus de long badge dans .queue-tags');
  assert.equal(page.$('tooLongActions').hidden, false);
  assert.equal(page.$('removeTooLong').textContent, 'Retirer le titre trop long');

  // Minutes et secondes : valeur vérifiée avant l'envoi, puis enregistrée ensemble.
  const status = key => page.doc.body.querySelector(`[data-save-status="${key}"]`).textContent;
  await page.type(page.$('maxSongMin'), '1');
  assert.equal(status('maxSongMin'), 'Non enregistré : entre 2:00 et 15:00');
  await page.type(page.$('maxSongMin'), '6');
  page.runTimers(800);
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { maxSongSec: 360 });
  await page.poll();
  await page.type(page.$('maxSongSecPart'), '75');
  assert.equal(status('maxSongSecPart'), 'Non enregistré : minutes et secondes entières (0 à 59 s)');
  await page.type(page.$('maxSongSecPart'), '');
  assert.equal(status('maxSongSecPart'), 'Non enregistré : minutes et secondes entières (0 à 59 s)');
  await page.type(page.$('maxSongSecPart'), '30');
  dispatch(page.$('maxSongSecPart'), 'blur');
  await page.flush();
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { maxSongSec: 390 });
  await page.poll();
  assert.equal(page.$('tooLongActions').hidden, true, 'plus aucun titre au-delà de 6:30');

  // Plusieurs titres trop longs : confirmation, puis retrait groupé.
  Object.assign(page.world, { tooLong: { limitSec: 300, count: 2 } });
  page.world.settings.maxSongSec = 300;
  await page.poll();
  assert.equal(page.$('removeTooLong').textContent, 'Retirer les 2 titres trop longs');
  page.confirmAnswer = false;
  await page.click(page.$('removeTooLong'));
  assert.match(page.confirms.at(-1), /^Retirer de la file les 2 titres plus longs que 5:00 \? Chaque personne est prévenue sur son téléphone\./);
  assert.equal(page.postsTo('/api/staff/songs-too-long/remove').length, 0, 'annulé : rien n’est retiré');
  page.confirmAnswer = true;
  page.replies['/api/staff/songs-too-long/remove'] = { ok: true, removed: 2, message: '2 titres trop longs retirés.' };
  await page.click(page.$('removeTooLong'));
  assert.deepEqual(page.lastPost('/api/staff/songs-too-long/remove').body, {});
  assert.equal(page.toast().text, '2 titres trop longs retirés.');
  page.world.tooLong = { limitSec: 300, count: 1 };
  await page.poll();
  await page.click(page.$('removeTooLong'));
  assert.match(page.confirms.at(-1), /^Retirer de la file le titre plus long que 5:00 \?/);

  // Coupé : plus de champs ni de bouton.
  await page.change(page.$('maxSongOn'), false);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { maxSongSec: null });
  await page.poll();
  assert.equal(page.$('maxSongFields').hidden, true);
  assert.equal(page.$('tooLongActions').hidden, true);
});

// ---------------------------------------------------------------- relecture finale (affichage)
// Regression: U1 — la pastille du panneau Spotify portait la phrase longue
// (« Spotify connecté, aucun appareil : ouvre Spotify sur … », nowrap) et
// débordait de la carte à 390 px. Pastille courte, phrase dans le texte.
// Regression: U11 — un refus de Spotify (401, 403…) s'affichait « Spotify
// injoignable, nouvel essai à … » alors que Spotify avait répondu.
test('Spotify : pastille courte, phrase longue sous le titre, refus de Spotify distinct de « injoignable »', async () => {
  const world = baseWorld();
  const at = Date.now() - 60000;
  world.spotify = { configured: true, connected: true, clientId: '0123456789abcdef', autoResume: true, autoPause: false,
    deviceId: 'dev-3', deviceName: 'Tablette', player: null, lastAction: null, lastError: null, devices: [],
    health: { state: 'no-device', device: { id: 'dev-3', name: 'Tablette', active: false }, checkedAt: at } };
  const page = await openPage({ world });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify : aucun appareil', 'pastille courte');
  assert.equal(page.$('spotifyPill').className, 'pill warn');
  assert.equal(page.$('spotifyText').textContent, `Spotify connecté, aucun appareil : ouvre Spotify sur Tablette. Vérifié à ${hhmm(at)}.`,
    'la phrase complète reste lisible sous le titre');
  const retryAt = Date.now() + 120000;
  await page.update({ spotify: { ...world.spotify, health: { state: 'error', device: null, checkedAt: at, retryAt, message: 'réseau' } } });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify injoignable');
  assert.match(page.$('spotifyText').textContent, new RegExp(`^Spotify injoignable, nouvel essai à ${hhmm(retryAt)}\\.`));
  // Refus de Spotify : le code et le message, sans promesse de nouvel essai.
  await page.update({ spotify: { ...world.spotify, lastError: 'Spotify refuse la commande pour ce compte.',
    health: { state: 'error', status: 403, device: null, checkedAt: at, retryAt, message: 'Spotify refuse la commande pour ce compte.' } } });
  assert.equal(page.$('spotifyPill').textContent, 'Spotify refuse la demande');
  assert.equal(page.$('spotifyPill').className, 'pill bad');
  assert.equal(page.$('spotifyChip').textContent, 'Spotify refuse la demande');
  assert.equal(page.$('spotifyText').textContent, `Spotify refuse la demande : Spotify refuse la commande pour ce compte. Vérifié à ${hhmm(at)}.`,
    'message une seule fois, pas d’« injoignable » ni de nouvel essai annoncé');
  assert.doesNotMatch(page.$('spotifyText').textContent, /injoignable|nouvel essai/);
  assert.equal(page.$('tabDotPlus').hidden, false, 'refus : point sur « Plus »');
});

// Regression: U7 — les boutons « QR de reprise » répétés n'avaient pas de nom distinct.
// Regression: U10 — le repère « plus long que … » était dans .queue-tags,
// caché au téléphone : un repère court hors de .queue-tags le remplace.
// Regression: U12 — l'aide promettait un « ajout pour quelqu’un » du bar, qui n'existe pas.
test('relecture : nom accessible des « QR de reprise », repère « trop long » au début du titre, aide de la durée maximale', async () => {
  const solo = await openPage({ world: soloWorld() });
  const share = solo.in('soloistList', '[data-soloist="gael"] [data-soloist-share]');
  assert.equal(share.getAttribute('aria-label'), 'QR de reprise pour Gaël');

  const world = baseWorld();
  world.settings.maxSongSec = 300;
  world.tooLong = { limitSec: 300, count: 1 };
  world.queue = [{ source: 'helper', id: 'bruno', pos: 1, name: 'Bruno', ids: ['bruno'], tooLongSec: 372, song: { entryId: 'b1', title: 'Épopée', duration: 372 } },
    { source: 'helper', id: 'dora', pos: 2, name: 'Dora', ids: ['dora'], song: { entryId: 'd1', title: 'Court', duration: 200 } }];
  const page = await openPage({ world });
  const [long, short] = page.all('qBody', '.queue-item');
  // Regression: U1 (seconde relecture) — sur PC, « plus long que 5:00 » était le
  // dernier badge de .queue-tags (overflow: hidden) : seul « p » restait, et les
  // prénoms courts devenaient des initiales. Un seul repère court, au début du
  // titre à toutes les largeurs (comme « ⚠ Doublon »), rend au nom et à la table toute leur place.
  const mark = long.querySelector('.song-cell .too-long-tag');
  assert.ok(mark, 'repère court dans la cellule du titre');
  assert.ok(mark === long.querySelector('.song-cell').children[0], 'au début du titre');
  assert.equal(long.querySelectorAll('.too-long-tag').length, 1, 'un seul repère');
  assert.equal(long.querySelector('.person-cell .too-long-tag'), null, 'rien dans la cellule du nom');
  assert.doesNotMatch(long.querySelector('.queue-tags').textContent, /plus long/, 'plus de long badge dans .queue-tags');
  assert.equal(mark.textContent, 'trop long');
  assert.match(mark.title, /Ce titre dure 6:12/);
  assert.equal(short.querySelector('.too-long-tag'), null);
  assert.doesNotMatch(page.$('maxSongOn').closest('section').textContent, /plus long que/, 'l’aide décrit le repère affiché');
  assert.match(page.$('maxSongOn').closest('section').textContent, /marqués « trop long »/);
  const help = page.$('maxSongOn').closest('section').textContent;
  assert.doesNotMatch(help, /ajout pour quelqu/, 'aucune route du bar n’ajoute pour quelqu’un');
  assert.match(help, /Battle lancée par le bar/);
  assert.match(help, /« Relancer »/);
  assert.match(help, /déjà dans KaraFun/);
});

// Regression: D3-2 (troisième relecture) — « trop long » et « ⚠ Chanté » au
// début du titre : le titre, dans la même ligne qu'eux, ne gardait que 18 à
// 24 px. Avec des repères, le titre (réglages compris) forme un bloc
// .song-main qui passe sous les repères quand ils ne lui laissent pas la
// place, suivi de l'interprète ; sans repère, la cellule est inchangée.
test('troisième relecture : titre sous ses repères « trop long » et « ⚠ Chanté »', async () => {
  const world = baseWorld();
  world.settings.maxSongSec = 300;
  world.tooLong = { limitSec: 300, count: 1 };
  world.queue = [{ source: 'helper', id: 'bruno', pos: 1, name: 'Bruno', ids: ['bruno'], tooLongSec: 372, repeat: { playedAt: Date.now() - 40 * 60000 },
    song: { entryId: 'b1', title: 'Épopée', artist: 'Groupe', duration: 372 } },
  { source: 'helper', id: 'dora', pos: 2, name: 'Dora', ids: ['dora'], song: { entryId: 'd1', title: 'Court', artist: 'Autre', duration: 200 } }];
  const page = await openPage({ world });
  const [both, plain] = page.all('qBody', '.queue-item').map(row => row.querySelector('.song-cell'));
  const kids = node => node.children.filter(child => typeof child !== 'string').map(child => child.className);
  assert.ok(both.classList.contains('has-marks'), 'cellule avec repères');
  assert.deepEqual(kids(both), ['badge too-long-tag', 'badge repeat', 'song-main', 'song-artist'], 'repères, le titre en un bloc, puis l’interprète');
  assert.deepEqual(kids(both.querySelector('.song-main')), ['song-title']);
  assert.equal(both.querySelector('.song-main .song-title').textContent, 'Épopée');
  assert.equal(both.title, 'Épopée — Groupe');
  assert.equal(plain.classList.contains('has-marks'), false, 'sans repère : pas de cellule en flex');
  // Le titre a aussi son bloc sans repère (18 décembre 2026) : deux lignes au
  // plus à partir de 651 px, l'interprète dessous (app.css).
  assert.deepEqual(kids(plain), ['song-main', 'song-artist']);
  assert.deepEqual(kids(plain.querySelector('.song-main')), ['song-title']);
});

// Retours du 11 octobre : « Duos uniquement » et « Options par défaut ».
test('Plus : « Duos uniquement » s’enregistre seul ; « Options par défaut » demande confirmation à côté des remises à zéro', async () => {
  const page = await openPage();
  assert.equal(page.$('duoOnly').checked, false, 'coupé par défaut');
  assert.equal(page.$('duoOnly').closest('section').dataset.tab, 'plus');
  page.replies['/api/staff/settings'] = body => { page.world.settings.duoOnly = body.duoOnly; return { ok: true }; };
  await page.change(page.$('duoOnly'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { duoOnly: true });
  await page.poll();
  assert.equal(page.$('duoOnly').checked, true);
  assert.equal(page.$('duoOnlyChip').hidden, false, 'rappel sur l’écran Scène');
  // Le bouton est dans « Fin de soirée », avec les autres remises à zéro.
  assert.equal(page.$('resetSettings').closest('section'), page.$('clearQueue').closest('section'));
  page.confirmAnswer = false;
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /^Remettre les options par défaut \? Ce sont les réglages d’usine\. .*code KaraFun, la connexion Spotify/);
  assert.match(page.confirms.at(-1), /Les solos seront de nouveau permis\./, 'ce qui change ce soir est annoncé');
  // Envoi automatique coupé : rallumé, sauf si le serveur le garde coupé.
  page.world.settings.auto = false;
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /L’envoi automatique à KaraFun sera rallumé\./);
  // Relecture du 11 octobre : en fin de soirée, des titres retenus par la
  // fermeture repartiraient vers KaraFun ; la confirmation le dit.
  page.world.closing = { at: Date.now() - 60000, passed: true, full: true, fitCount: 0, afterCount: 2 };
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /Les 2 titres retenus par la fermeture repartiront vers KaraFun : vide la file d’abord si la soirée est finie\./);
  page.world.closing = { ...page.world.closing, afterCount: 1 };
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /Le titre retenu par la fermeture repartira vers KaraFun : vide la file d’abord si la soirée est finie\./);
  // Heure pas encore passée, file complète : les titres d'après sont prévus, pas encore retenus.
  page.world.closing = { at: Date.now() + 3600000, passed: false, full: true, fitCount: 3, afterCount: 2 };
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /Les 2 titres prévus après l’heure de fermeture partiront aussi vers KaraFun : vide la file d’abord si la soirée est finie/);
  assert.doesNotMatch(page.confirms.at(-1), /retenus? par la fermeture/);
  page.world.closing = { ...page.world.closing, afterCount: 1 };
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /Le titre prévu après l’heure de fermeture partira aussi vers KaraFun : vide la file d’abord si la soirée est finie\./);
  // Place encore avant l'heure : aucun avertissement.
  page.world.closing = { at: Date.now() + 3600000, passed: false, full: false, fitCount: 3, afterCount: 2 };
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.doesNotMatch(page.confirms.at(-1), /vide la file d’abord|prévus? après l’heure de fermeture|retenus? par la fermeture/);
  // Heure passée, file déjà vidée : rien ne repartira.
  page.world.closing = { at: Date.now() - 60000, passed: true, full: true, fitCount: 0, afterCount: 0 };
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /L’heure de fermeture sera retirée\./);
  assert.doesNotMatch(page.confirms.at(-1), /repartira|partira|vide la file d’abord/);
  // Envoi automatique gardé coupé par le serveur (raison qu'il donne,
  // autoBlocked) : rien ne repart, et la confirmation dit pourquoi.
  page.world.closing = { at: Date.now() - 60000, passed: true, full: true, fitCount: 0, afterCount: 2 };
  page.world.persistenceError = 'disque plein';
  page.world.autoBlocked = 'la sauvegarde est impossible';
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.doesNotMatch(page.confirms.at(-1), /retenus? par la fermeture/);
  assert.match(page.confirms.at(-1), /L’envoi automatique à KaraFun restera coupé : la sauvegarde est impossible\./);
  page.world.persistenceError = null;
  page.world.autoBlocked = 'la fin de soirée automatique l’a suspendu, à réactiver depuis son bandeau';
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /restera coupé : la fin de soirée automatique l’a suspendu, à réactiver depuis son bandeau\./);
  delete page.world.persistenceError;
  delete page.world.autoBlocked;
  // « Nouvelle soirée automatique le matin » coupée alors que les options par
  // défaut l'allument : la confirmation la nomme parmi ce qui y revient.
  assert.doesNotMatch(page.confirms.at(-1), /nouvelle soirée automatique/i);
  page.world.autoNewEvening = false;
  page.world.defaultOptions = { savedAt: null, changed: [], differs: ['autoNewEvening'], error: null };
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /1 réglage de ce soir y revient : Nouvelle soirée automatique le matin\./);
  delete page.world.autoNewEvening;
  delete page.world.defaultOptions;
  delete page.world.closing;
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.doesNotMatch(page.confirms.at(-1), /retenus par la fermeture/);
  page.world.persistenceError = 'disque plein';
  page.world.autoBlocked = 'la sauvegarde est impossible';
  await page.poll();
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /L’envoi automatique à KaraFun restera coupé : la sauvegarde est impossible\./);
  assert.doesNotMatch(page.confirms.at(-1), /sera rallumé/);
  delete page.world.persistenceError;
  delete page.world.autoBlocked;
  page.world.settings.auto = true;
  await page.poll();
  assert.equal(page.postsTo('/api/staff/settings-reset').length, 0, 'rien sans confirmation');
  page.confirmAnswer = true;
  page.replies['/api/staff/settings-reset'] = { ok: true, kept: [] };
  await page.click(page.$('resetSettings'));
  assert.deepEqual(page.lastPost('/api/staff/settings-reset').body, { confirmation: 'OPTIONS PAR DÉFAUT' });
  assert.equal(page.toast().text, 'Options remises par défaut.');
  page.replies['/api/staff/settings-reset'] = { ok: true, kept: ['auto'], autoBlocked: 'un envoi interrompu est à vérifier dans KaraFun' };
  await page.click(page.$('resetSettings'));
  assert.equal(page.toast().text, 'Options remises par défaut. L’envoi automatique reste coupé : un envoi interrompu est à vérifier dans KaraFun.');
  page.replies['/api/staff/settings-reset'] = { ok: true, kept: ['spotify'], spotifyError: 'disque plein' };
  await page.click(page.$('resetSettings'));
  assert.deepEqual(page.toast(), { text: 'Options remises par défaut. Automatismes Spotify non remis : disque plein', bad: true });
  page.replies['/api/staff/settings-reset'] = { status: 400, error: 'Sauvegarde indisponible.' };
  await page.click(page.$('resetSettings'));
  assert.deepEqual(page.toast(), { text: 'Sauvegarde indisponible.', bad: true });
});

// Issue #25 (U1) : en mode serveur, l'adresse des QR vient de KARAOKE_PUBLIC_URL.
test('adresse des QR en mode serveur : champ en lecture seule, bouton caché, aucun envoi', async () => {
  const world = baseWorld();
  world.app = { mode: 'server', version: 'v0.0.0' };
  world.ips = [];
  world.phoneBase = 'https://clients.exemple.fr';
  const page = await openPage({ world });
  assert.equal(page.$('customBase').readOnly, true, 'champ en lecture seule');
  assert.equal(page.$('customBase').value, 'https://clients.exemple.fr', 'adresse du serveur affichée');
  assert.equal(page.$('saveBase').hidden, true, 'bouton « Utiliser » caché');
  page.$('customBase').value = 'https://autre.exemple.fr';
  await page.click(page.$('saveBase'));
  assert.equal(page.postsTo('/api/staff/settings').length, 0, 'aucun POST /api/staff/settings');
  await page.poll();
  assert.equal(page.$('customBase').readOnly, true, 'toujours en lecture seule après un rafraîchissement');
  assert.equal(page.$('saveBase').hidden, true);
  // Mode PC : champ et bouton utilisables, comme avant.
  await page.update({ app: { mode: 'pc', version: 'v0.0.0' } });
  assert.equal(page.$('customBase').readOnly, false, 'mode PC : champ modifiable');
  assert.equal(page.$('saveBase').hidden, false, 'mode PC : bouton visible');
  page.$('customBase').value = 'https://autre.exemple.fr';
  await page.click(page.$('saveBase'));
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { baseUrl: 'https://autre.exemple.fr' });
  const pc = await openPage({ world: { ...baseWorld(), app: { mode: 'pc', version: 'v0.0.0' } } });
  assert.equal(pc.$('customBase').readOnly, false, 'app.mode pc : champ modifiable');
  assert.equal(pc.$('saveBase').hidden, false, 'app.mode pc : bouton visible');
  const older = await openPage();
  assert.equal(older.$('customBase').readOnly, false, 'état sans app.mode : champ modifiable');
  assert.equal(older.$('saveBase').hidden, false);
});

// ------------------------------------------------------------------ textes selon le mode (#28)
// Texte qu'un gérant voit dans un élément du DOM simulé : rien d'un élément
// caché ni de ses enfants.
function visibleText(el) {
  if (el.hidden) return '';
  if (el._text !== undefined) return el._text;
  return el.children.map(child => typeof child === 'string' ? decode(child) : visibleText(child)).join('');
}
const SERVER_MODE_TEXTS = {
  baseSummary: 'Adresse des QR',
  customBaseHint: 'Adresse fixée par KARAOKE_PUBLIC_URL au démarrage du serveur : elle ne se change pas ici. Teste un QR en 4G/5G avant impression.',
  staffQrIntro: 'Réservé aux gérants. Scanne ce QR depuis ton téléphone, en Wi-Fi ou en 4G/5G. Il ouvre la page du bar par son adresse HTTPS. Ne le montre pas aux clients\u00a0: il donne accès aux commandes de la soirée.',
  staffQrHint: 'Ce QR reste le même d’un démarrage à l’autre. Il change seulement si la clé du bar est renouvelée sur le serveur.',
  stopHint: 'Sur le serveur, la file reste allumée : rien à arrêter en fin de soirée, la soirée est enregistrée en continu.',
};
const SERVER_ACCESS_TEXT = 'Accès Internet actif si cette adresse mène bien à ce serveur. Vérifie-la en données mobiles.';
// Consignes du PC du bar, fausses sur le serveur.
const PC_ONLY_TEXT = /ce PC|PC du bar|ARRETER|Wi-Fi local|Wi-Fi du bar|réseau local|localhost|change à chaque démarrage|fenêtre noire|Arrêter la soirée/;

test('page du bar en mode serveur : adresse des QR, QR des gérants, arrêt et version', async () => {
  const world = baseWorld();
  world.app = { version: 'v3.0.2', mode: 'server' };
  world.phoneBase = 'https://clients.exemple.fr';
  world.ips = [];
  world.tables[0].url = 'https://clients.exemple.fr/t/1/abc';
  const page = await openPage({ world });
  const check = label => {
    for (const [id, text] of Object.entries(SERVER_MODE_TEXTS)) assert.equal(page.$(id).textContent, text, `${label} : #${id}`);
    assert.equal(page.$('accessMode').textContent, SERVER_ACCESS_TEXT, `${label} : #accessMode`);
    assert.equal(page.$('accessMode').style.color, 'var(--ok, #167348)', label);
    assert.equal(page.$('localBaseLabel').hidden, true, `${label} : libellé du Wi-Fi local caché`);
    assert.equal(page.$('localBaseRow').hidden, true, `${label} : choix d’une adresse locale caché`);
    assert.equal(page.$('appVersion').title, 'Version en service sur le serveur', label);
  };
  check('premier rendu');
  await page.poll();
  check('second rendu');
  const sent = page.postsTo('/api/staff/settings').length;
  await page.click(page.$('useLocal'));
  assert.equal(page.postsTo('/api/staff/settings').length, sent, 'aucune adresse locale envoyée');
  const access = visibleText(page.doc.body.querySelector('section.access-panel'));
  const end = visibleText(page.doc.body.querySelector('section.end-panel'));
  assert.ok(access.includes(SERVER_ACCESS_TEXT), access);
  assert.ok(end.includes(SERVER_MODE_TEXTS.stopHint), end);
  assert.doesNotMatch(access, PC_ONLY_TEXT);
  assert.doesNotMatch(end, PC_ONLY_TEXT);
  // Image construite (builtAt) : son titre, le même dans les deux modes.
  await page.update({ app: { version: 'v3.0.2', mode: 'server', builtAt: '2026-10-01T12:00:00.000Z' } });
  assert.match(page.$('appVersion').title, /^Version installée, construite le /);
});

test('page du bar en mode PC : textes inchangés au caractère près', async () => {
  const PC_TEXTS = {
    baseSummary: 'Configurer l’adresse des QR',
    localBaseLabel: 'Wi-Fi local uniquement',
    customBaseHint: 'Cette adresse doit déjà ouvrir l’espace clients de cette application. Teste un QR en 4G/5G avant impression.',
    staffQrIntro: 'Réservé aux gérants. Sur le Wi-Fi du bar, scanne ce QR depuis ton téléphone. Ne le montre pas aux clients\u00a0: il donne accès aux commandes de la soirée.',
    staffQrHint: 'Le téléphone doit pouvoir joindre ce PC sur le réseau local. Ce QR change à chaque démarrage de l’application. Un téléphone qui a posé l’icône (« Premiers pas ») garde son accès.',
    stopHint: 'Pour arrêter l’application, utilise « Arrêter » (ARRETER.bat) sur le PC du bar : la soirée est enregistrée en continu.',
  };
  const page = await openPage();
  const check = label => {
    for (const [id, text] of Object.entries(PC_TEXTS)) assert.equal(page.$(id).textContent, text, `${label} : #${id}`);
    assert.equal(page.$('localBaseLabel').hidden, false, label);
    assert.equal(page.$('localBaseRow').hidden, false, label);
    assert.equal(page.$('accessMode').textContent, 'Mode Wi-Fi local : les QR codes ne fonctionneront que sur le réseau local du PC. ' +
      'Les téléphones sans Wi-Fi ne pourront pas les ouvrir.', label);
    assert.equal(page.$('appVersion').title, 'Version installée sur ce PC', label);
  };
  check('sans app');
  await page.update({ app: { version: 'v3.0.2', mode: 'pc' } });
  check('app.mode pc');
  // Adresse publique en mode PC : le texte du PC, pas celui du serveur.
  await page.update({ phoneBase: 'https://chant.exemple.fr' });
  assert.equal(page.$('accessMode').textContent, 'Accès Internet actif si cette adresse redirige bien vers ce PC. Vérifie-la en données mobiles.');
});

// Regression: relecture 2, cycle 1 — la copie prête d'une relance ⏮ inachevée garde le début du titre
// relancé (startedAt) sans avoir été jouée : « Supprimer toutes les tables » la retire comme un titre à
// venir et coupe l'envoi automatique, mais la confirmation ne l'annonçait pas (seuls les titres sans
// début comptaient). Marquée awaitingPlay par le serveur, elle est annoncée ; lancée puis chantée (plus
// marquée, encore suivie dans une file figée), elle ne l'est plus, comme le serveur qui ne la retire pas.
test('fin de soirée : la copie prête d’une relance ⏮ annonce la coupure de l’envoi automatique, plus une fois lancée', async () => {
  const world = baseWorld();
  world.settings.auto = true;
  world.tracked = [{ queueId: 'C-id', startedAt: Date.now() - 200000, awaitingPlay: true }];
  const page = await openPage({ world });
  page.confirmAnswer = false;
  await page.click(page.$('clearTables'));
  assert.match(page.confirms.at(-1), /L’envoi automatique sera coupé : titres encore dans KaraFun à vérifier\./, 'copie prête');
  // Lancée puis chantée : plus marquée.
  world.tracked = [{ queueId: 'C-id', startedAt: Date.now() - 20000 }];
  await page.poll();
  await page.click(page.$('clearTables'));
  assert.equal(page.confirms.length, 2);
  assert.ok(!/envoi automatique sera coupé/.test(page.confirms.at(-1)), page.confirms.at(-1));
  assert.equal(page.posts.some(post => post.path === '/api/staff/tables-clear'), false, 'confirmation refusée : rien envoyé');
});

// ------------------------------------------------------------------ fin de soirée automatique (A2, X1)
const dayFr = t => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(t);
const OPENED = new Date(2026, 10, 6, 21, 0).getTime();
const AT = new Date(2026, 10, 7, 9, 56).getTime();
const resetBanner = (extra = {}) => ({ kind: 'reset', at: AT, closedAt: AT - 60000, eveningId: '2026-11-06_2100_ab12', openedAt: OPENED,
  titles: 37, singers: 18, autoStopped: false, privateEvent: false, ...extra });
const splitBanner = (extra = {}) => resetBanner({ kind: 'split', ...extra });
const previous = () => [{ id: 'alice', name: 'Alice', tableId: '1', table: 'Table 1', titles: 2, inKaraFun: 1 },
  { id: 'bruno', name: 'Bruno', tableId: '1', table: 'Table 1', titles: 1, inKaraFun: 0 }];
const bannerLine = page => page.in('staffAlerts', '[data-alert="x1"]');
const bannerText = page => bannerLine(page)?.querySelector('span').textContent;
const bannerButtons = page => texts(bannerLine(page).querySelectorAll('button, a'));

test('A2 : bande des alertes ligne par ligne : ordre fixe, × gardé à la réouverture puis rendu après un redémarrage, mêmes nœuds et focus gardés aux rafraîchissements, aria-atomic', async () => {
  const world = { ...baseWorld(), autoClose: resetBanner(), presencePending: ['Zoé'] };
  const page = await openPage({ world });
  assert.equal(page.$('staffAlerts').getAttribute('aria-atomic'), 'false');
  assert.deepEqual(page.all('staffAlerts', '[data-alert]').map(line => line.dataset.alert), ['x1', 'presence']);
  // « × » : la ligne part, reste fermée aux rafraîchissements et à la réouverture de la page.
  await page.click(page.in('staffAlerts', '[data-dismiss-alert="presence"]'));
  assert.equal(page.in('staffAlerts', '[data-alert="presence"]'), null);
  await page.poll();
  assert.equal(page.in('staffAlerts', '[data-alert="presence"]'), null, 'elle reste fermée tant que rien ne change');
  const again = await openPage({ world, storage: Object.fromEntries(page.stored) });
  assert.equal(again.in('staffAlerts', '[data-alert="presence"]'), null, 'fermée à la réouverture de la page');
  again.world.bootId = 'boot-2';
  await again.poll();
  assert.match(again.in('staffAlerts', '[data-alert="presence"]').textContent, /Je suis là » pour Zoé/, 'après un redémarrage, elle revient');
  // Mêmes nœuds et focus : deux rafraîchissements, une minute qui change l'activité d'un
  // soliste peut-être parti, une alerte d'une autre sorte qui arrive.
  const ok = bannerLine(again).querySelector('[data-banner-ack]');
  ok.focus();
  await again.poll();
  await again.update({ maybeGone: [{ id: 'dora', name: 'Dora', table: 'En solo', skips: 2, title: 'A' }] });
  await again.update({ maybeGone: [{ id: 'dora', name: 'Dora', table: 'En solo', skips: 3, title: 'A' }], persistenceError: 'disque plein' });
  assert.equal(bannerLine(again).querySelector('[data-banner-ack]'), ok, 'la ligne X1 n’est pas réécrite');
  assert.equal(again.doc.activeElement, ok);
  // Ordre de la bande avec toutes ses sortes à la fois.
  await again.update({ kf: { ...again.world.kf, ready: false, connected: false }, eveningIssue: { kind: 'repair-failed', reason: null, since: AT },
    recoveredPending: true, queueClearPending: true, removalPending: 2, battle: { phase: 'requested' } });
  assert.deepEqual(again.all('staffAlerts', '[data-alert]').map(line => line.dataset.alert),
    ['kf', 'x1', 'evening', 'gone:dora', 'persistence', 'recovered', 'clear', 'presence', 'battle']);
});

test('A2 : bandeau de remise à zéro : phrases dans l’ordre, nombres sans 0, aspect d’information, Voir les statistiques, envoi suspendu puis réactivé', async () => {
  const world = { ...baseWorld(), autoClose: resetBanner() };
  const page = await openPage({ world });
  const day = dayFr(OPENED);
  assert.equal(bannerText(page), `Nouvelle soirée automatique à ${hhmm(AT)}. Soirée du ${day} archivée : 37 titres, 18 chanteurs. ` +
    'Les QR de tables de cette soirée ne servent plus. Lecture automatique coupée : rallume-la sur l’écran Scène.');
  // Options remises par défaut par la nouvelle soirée automatique (20 décembre
  // 2026) : dit après les QR. Le bandeau ci-dessus, écrit par une version
  // précédente (sans `defaults`), ne le dit pas ; celui d'un découpage non plus.
  await page.update({ autoClose: resetBanner({ defaults: true }) });
  assert.equal(bannerText(page), `Nouvelle soirée automatique à ${hhmm(AT)}. Soirée du ${day} archivée : 37 titres, 18 chanteurs. ` +
    'Les QR de tables de cette soirée ne servent plus. Options remises par défaut. Lecture automatique coupée : rallume-la sur l’écran Scène.');
  await page.update({ autoClose: resetBanner({ defaults: true, privateEvent: true }) });
  assert.match(bannerText(page), /pour en avoir un nouveau\. Options remises par défaut\. Lecture automatique coupée/);
  await page.update({ autoClose: splitBanner({ defaults: true }) });
  assert.doesNotMatch(bannerText(page), /Options remises/);
  await page.update({ autoClose: resetBanner() });
  assert.equal(bannerLine(page).querySelector('.staff-alert').className, 'staff-alert with-actions info');
  assert.deepEqual(bannerButtons(page), ['Voir les statistiques', 'OK']);
  const stats = bannerLine(page).querySelector('a');
  assert.deepEqual([stats.className, stats.getAttribute('href'), stats.getAttribute('target'), stats.getAttribute('rel')],
    ['btn small', `/stats?key=${KEY}&evening=2026-11-06_2100_ab12`, '_blank', 'noopener']);
  const cases = [[{ titles: null, singers: null }, `Soirée du ${day} archivée.`], [{ titles: 0, singers: 0 }, `Soirée du ${day} archivée, sans titre chanté.`],
    [{ titles: 12, singers: 0 }, `Soirée du ${day} archivée : 12 titres.`], [{ titles: 1, singers: 1 }, `Soirée du ${day} archivée : 1 titre, 1 chanteur.`]];
  for (const [extra, sentence] of cases) {
    await page.update({ autoClose: resetBanner(extra) });
    assert.ok(bannerText(page).includes(` ${sentence} Les QR de tables`), sentence);
  }
  // Soirée archivée sans identifiant connu (eveningId null) : pas de lien vers ses statistiques.
  await page.update({ autoClose: resetBanner({ eveningId: null }) });
  assert.deepEqual(bannerButtons(page), ['OK']);
  await page.update({ autoClose: splitBanner({ eveningId: null, autoStopped: true }), settings: { ...world.settings, auto: false } });
  assert.deepEqual(bannerButtons(page), ['Envoi automatique']);
  await page.update({ settings: world.settings });
  await page.update({ autoClose: resetBanner({ privateEvent: true }), settings: { ...world.settings, autoPlay: true } });
  assert.match(bannerText(page), /ne servent plus\. Le QR de l’événement privé, même imprimé, ne sert plus : réactive l’événement pour en avoir un nouveau\.$/);
  // Envoi suspendu : la phrase vient après l'heure, « Envoi automatique » remplace « OK ».
  await page.update({ autoClose: resetBanner({ autoStopped: true }), settings: { ...world.settings, auto: false, autoPlay: true } });
  assert.match(bannerText(page), /^Nouvelle soirée automatique à \d\d:\d\d\. Envoi automatique suspendu : vérifie la file de KaraFun, puis réactive l’envoi\. Soirée du/);
  assert.equal(bannerLine(page).querySelector('.staff-alert').className, 'staff-alert with-actions');
  assert.deepEqual(bannerButtons(page), ['Voir les statistiques', 'Envoi automatique']);
  page.doc.activeElement = null;
  await page.click(bannerLine(page).querySelector('[data-alert-goto="auto"]'));
  assert.equal(page.doc.activeElement, page.$('auto'), 'focus sur l’interrupteur de l’envoi');
  assert.equal(page.postsTo('/api/staff/auto-close/ack').length, 0, 'aucune réactivation directe');
  // Réactivé (autoStopped repasse à faux), puis coupé de nouveau par le bar : « OK » reste.
  await page.update({ autoClose: resetBanner({ autoStopped: false }), settings: { ...world.settings, auto: true } });
  assert.deepEqual(bannerButtons(page), ['Voir les statistiques', 'OK']);
  await page.update({ settings: { ...world.settings, auto: false } });
  assert.deepEqual(bannerButtons(page), ['Voir les statistiques', 'OK']);
  assert.doesNotMatch(bannerText(page), /suspendu/);
  assert.match(bannerLine(page).querySelector('.staff-alert').className, / info$/);
});

test('rappel du début de soirée : une information, sous les alertes, que « Oui, c’est vérifié » ferme pour la soirée affichée', async () => {
  const page = await openPage({ world: { ...baseWorld(), autoClose: resetBanner(), startReminder: AT, syncFailing: true } });
  const line = () => page.in('staffAlerts', '[data-alert="start"]');
  const button = () => line().querySelector('[data-start-reminder-done]');
  assert.deepEqual(page.all('staffAlerts', '[data-alert]').map(item => item.dataset.alert), ['x1', 'sync', 'start'], 'le moins grave en dernier');
  assert.equal(line().querySelector('span').textContent, 'Rappel de début de soirée : dans KaraFun, « Démarrer en pause » doit être coché (au bas du menu « Lecture »). ' +
    '« Afficher le QR Code sur l’écran » doit être décoché (« Télécommande », « Lien »). KaraFun ne nous dit pas si c’est fait : regarde, puis confirme ici.');
  assert.match(line().querySelector('.staff-alert').className, /\binfo\b/, 'une information, pas une alerte');
  assert.deepEqual(texts(line().querySelectorAll('button')), ['Voir où', 'Oui, c’est vérifié'], 'sans ×');
  assert.equal(line().querySelector('[data-see]').dataset.see, 'pause,qr');
  // Refus (nouvelle soirée entre-temps) : dit dans le toast, le rappel reste.
  page.replies['/api/staff/start-reminder/done'] = { status: 409, error: 'Nouvelle soirée commencée : le rappel reste affiché.', code: 'NEW_EVENING' };
  await page.click(button());
  assert.deepEqual(page.lastPost('/api/staff/start-reminder/done').body, { at: AT });
  assert.deepEqual(page.toast(), { text: 'Nouvelle soirée commencée : le rappel reste affiché.', bad: true });
  assert.ok(line(), 'toujours affiché');
  page.replies['/api/staff/start-reminder/done'] = () => { page.world.startReminder = null; return { ok: true }; };
  await page.click(button());
  assert.equal(line(), null, 'fermé');
  // Redémarrage du programme : seul le serveur dit s'il revient.
  await page.update({ bootId: 'boot-2' });
  assert.equal(line(), null, 'même soirée après un redémarrage');
  await page.update({ startReminder: AT + 86400000 });
  assert.ok(line(), 'soirée suivante');
  // KaraFun absent : le rappel n'en dépend pas.
  await page.update({ kf: { ...page.world.kf, ready: false, connected: false, settingsIssues: null } });
  assert.ok(line(), 'KaraFun pas encore ouvert');
});

test('première chanson prête : « Tout est prêt » porte « Lecture », la case et la croix, sur tous les écrans', async () => {
  const launch = { at: AT, name: 'Zoé <b>', title: 'Titre', held: false };
  const world = { ...baseWorld(), startReminder: AT, launchReminder: launch };
  world.settings = { ...world.settings, autoPlay: false, playDelaySec: 12 };
  const page = await openPage({ world });
  const line = () => page.in('staffAlerts', '[data-alert="launch"]');
  assert.deepEqual(page.all('staffAlerts', '[data-alert]').map(item => item.dataset.alert), ['launch', 'start'], 'avant le rappel des réglages');
  assert.equal(line().querySelector('span').textContent.replace(/\u00a0/g, ' '), 'Tout est prêt : lance Zoé <b>, « Titre ».');
  assert.match(line().querySelector('.alert-more').textContent, /après 12 s d’attente/, 'le délai réglé');
  await page.click(line().querySelector('[data-launch-play]'));
  assert.deepEqual(page.lastPost('/api/staff/kf').body, { action: 'play' });
  await page.change(line().querySelector('[data-launch-auto]'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { autoPlay: true });
  await page.click(line().querySelector('[data-launch-close]'));
  assert.deepEqual(page.lastPost('/api/staff/launch-reminder/done').body, { at: AT });
  await page.update({ launchReminder: { ...launch, held: true } });
  assert.equal(line().querySelector('[data-launch-auto]'), null, 'suspendue par Spotify : le bar lance lui-même');
  await page.update({ launchReminder: null });
  assert.equal(line(), null);
});

test('A2 : « OK » du bandeau : une requête par double toucher, inactif jusqu’au rafraîchissement, 409 et panne dans le toast puis état relu, focus après la fermeture', async () => {
  const world = { ...baseWorld(), autoClose: resetBanner(), maybeGone: [{ id: 'dora', name: 'Dora', table: 'En solo', skips: 2, title: 'A' }] };
  const page = await openPage({ world });
  page.replies['/api/staff/auto-close/ack'] = { status: 409, error: 'Bandeau déjà fermé.', code: 'BANNER_CLOSED' };
  let ok = bannerLine(page).querySelector('[data-banner-ack]');
  ok.click();
  assert.equal(bannerLine(page).querySelector('[data-banner-ack]').disabled, true, 'inactif dès le toucher');
  bannerLine(page).querySelector('[data-banner-ack]').click();
  const reads = page.fetches.filter(f => f.url.startsWith('/api/staff/state')).length;
  await page.flush();
  assert.equal(page.postsTo('/api/staff/auto-close/ack').length, 1, 'deux touchers, une requête');
  assert.deepEqual(page.lastPost('/api/staff/auto-close/ack').body, { at: AT });
  assert.deepEqual(page.toast(), { text: 'Bandeau déjà fermé.', bad: true });
  assert.ok(page.fetches.filter(f => f.url.startsWith('/api/staff/state')).length > reads, 'état relu après le refus');
  assert.equal(bannerLine(page).querySelector('[data-banner-ack]').disabled, false);
  page.replies['/api/staff/auto-close/ack'] = { throws: true };
  await page.click(bannerLine(page).querySelector('[data-banner-ack]'));
  assert.deepEqual(page.toast(), { text: 'Connexion perdue : réessaie dans un instant.', bad: true });
  // Succès, la ligne d'en dessous a un bouton : le focus y va.
  page.replies['/api/staff/auto-close/ack'] = body => { page.world.autoClose = null; return { ok: true, at: body.at }; };
  ok = bannerLine(page).querySelector('[data-banner-ack]');
  ok.focus();
  await page.click(ok);
  assert.equal(bannerLine(page), null);
  assert.equal(page.doc.activeElement, page.in('staffAlerts', '[data-gone-present]'), 'focus au premier bouton de la ligne qui prend sa place');
  // « OK » seul dans la bande : le focus retombe sur le document.
  const alone = await openPage({ world: { ...baseWorld(), autoClose: resetBanner() } });
  alone.replies['/api/staff/auto-close/ack'] = () => { alone.world.autoClose = null; return { ok: true }; };
  const only = bannerLine(alone).querySelector('[data-banner-ack]');
  only.focus();
  await alone.click(only);
  assert.equal(alone.doc.activeElement, alone.doc.body);
});

test('A2 : bandeau du découpage, repère « soirée précédente » et fenêtre #previousDialog : cases, bouton et phrase des titres à jour, Annuler, Échap et retour sans envoi, message du retrait', async () => {
  const world = { ...baseWorld(), autoClose: splitBanner(), previousEvening: previous(),
    queue: [{ id: 'alice', ids: ['alice', 'dora'], name: 'Alice & Dora', source: 'helper', kind: 'duo', table: 'Table 1', song: { title: 'Duo' } }] };
  const page = await openPage({ world, dialogFocus: true });
  const day = dayFr(OPENED);
  assert.equal(bannerText(page), `Soirée du ${day} archivée à part : 37 titres, 18 chanteurs. 2 personnes de cette soirée-là sont encore inscrites, ` +
    'avec 3 titres en attente. Lecture automatique coupée : rallume-la sur l’écran Scène.');
  assert.doesNotMatch(bannerText(page), /coupure|\d\d:\d\d/, 'ni heure ni « coupure »');
  assert.equal(bannerLine(page).querySelector('.staff-alert').className, 'staff-alert with-actions');
  assert.deepEqual(bannerButtons(page), ['Retirer les personnes de la soirée précédente', 'Les garder']);
  assert.equal(bannerLine(page).querySelector('[data-banner-leave]').className, 'btn small danger');
  // Repère sur la File (ligne de duo), dans Repères et dans Solistes.
  assert.match(page.$('qBody').innerHTML, /soirée précédente/);
  assert.match(page.in('identityBody', '[data-identity-person="alice"]').textContent, /soirée précédente/);
  assert.doesNotMatch(page.in('identityBody', '[data-identity-person="chloe"]').textContent, /soirée précédente/);
  // Fenêtre : toutes cochées, rangées comme previousEvening, focus sur le titre.
  await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
  assert.equal(page.$('previousDialog').open, true);
  assert.equal(page.doc.activeElement, page.$('previousTitle'));
  const boxes = page.all('previousList', 'input');
  assert.deepEqual(boxes.map(box => [box.dataset.previous, box.checked]), [['alice', true], ['bruno', true]]);
  assert.deepEqual(texts(page.all('previousList', 'label')), ['Alice Table 1 2 titres, dont 1 dans KaraFun', 'Bruno Table 1 1 titre']);
  assert.equal(page.$('previousConfirm').textContent, 'Retirer ces 2 personnes');
  assert.equal(page.$('previousTitles').textContent, '3 titres partent, dont 1 déjà dans KaraFun.');
  await page.change(boxes[0], false);
  assert.deepEqual([page.$('previousConfirm').textContent, page.$('previousTitles').textContent], ['Retirer cette personne', '1 titre part.']);
  await page.change(boxes[1], false);
  assert.deepEqual([page.$('previousConfirm').textContent, page.$('previousConfirm').disabled, page.$('previousTitles').textContent],
    ['Personne à retirer', true, 'Aucun titre ne part.']);
  // Annuler, Échap (fermeture de la fenêtre) et retour du téléphone : rien n'est envoyé.
  await page.click(page.$('previousCancel'));
  await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
  page.$('previousDialog').close();
  await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
  await page.back();
  assert.equal(page.$('previousDialog').open, false);
  assert.equal(page.postsTo('/api/staff/auto-close/leave-previous').length, 0);
  // Une case décochée n'est pas envoyée ; la réponse s'affiche par le toast.
  await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
  page.replies['/api/staff/auto-close/leave-previous'] = { removed: 1, titles: 2, kept: ['Léa'], ignored: 0 };
  await page.change(page.all('previousList', 'input')[1], false);
  await page.click(page.$('previousConfirm'));
  assert.equal(page.$('previousDialog').open, false);
  assert.deepEqual(page.lastPost('/api/staff/auto-close/leave-previous').body, { personIds: ['alice'], at: AT });
  assert.equal(page.toast().text, '1 personne et 2 titres retirés. Léa a agi pendant la soirée en cours : sa fiche est gardée.');
  for (const [reply, message] of [[{ removed: 0, titles: 0, kept: ['Léa', 'Max'] }, 'Personne n’a été retiré. Léa et Max ont agi pendant la soirée en cours : leurs fiches sont gardées.'],
    [{ removed: 3, titles: 0, kept: [] }, '3 personnes retirées, sans titre.'], [{ removed: 1, titles: 0, kept: [] }, '1 personne retirée, sans titre.']]) {
    page.replies['/api/staff/auto-close/leave-previous'] = reply;
    await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
    await page.click(page.$('previousConfirm'));
    assert.equal(page.toast().text, message);
  }
  // Refus du serveur : son texte dans le toast, le bandeau tel quel.
  page.replies['/api/staff/auto-close/leave-previous'] = { status: 409, error: 'Le bandeau a changé : personne n’a été retiré.', code: 'BANNER_CHANGED' };
  await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
  await page.click(page.$('previousConfirm'));
  assert.deepEqual(page.toast(), { text: 'Le bandeau a changé : personne n’a été retiré.', bad: true });
  assert.ok(bannerLine(page));
  // Une seule personne, sans titre ; envoi suspendu ; puis plus personne.
  await page.update({ previousEvening: [{ id: 'bruno', name: '<base href=//x.test>', tableId: '1', table: 'Table 1', titles: 0, inKaraFun: 0 }],
    autoClose: splitBanner({ autoStopped: true }), settings: { ...world.settings, auto: false, autoPlay: true } });
  assert.equal(bannerText(page), `Soirée du ${day} archivée à part : 37 titres, 18 chanteurs. 1 personne de cette soirée-là est encore inscrite, ` +
    'sans titre en attente. Envoi automatique suspendu : retire qui n’est plus là, puis réactive l’envoi.');
  assert.deepEqual(bannerButtons(page), ['Retirer les personnes de la soirée précédente', 'Envoi automatique']);
  await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
  assert.equal(page.in('previousList', 'strong').textContent, '<base href=//x.test>', 'prénom rendu tel quel');
  page.$('previousDialog').close();
  await page.update({ previousEvening: [] });
  assert.equal(bannerText(page), `Soirée du ${day} archivée à part : 37 titres, 18 chanteurs. Envoi automatique suspendu : vérifie la file de KaraFun, puis réactive l’envoi.`);
  assert.deepEqual(bannerButtons(page), ['Voir les statistiques', 'Envoi automatique']);
  assert.doesNotMatch(page.$('qBody').innerHTML, /soirée précédente/, 'repère parti');
  await page.update({ autoClose: splitBanner({ autoStopped: false }) });
  assert.deepEqual(bannerButtons(page), ['Voir les statistiques', 'OK']);
  assert.match(bannerLine(page).querySelector('.staff-alert').className, / info$/);
});

test('A2 : « Les garder », boutons du bandeau tous inactifs pendant la réponse : refusé, le focus revient au même bouton ; réussi, il va à la ligne qui prend sa place', async () => {
  const page = await openPage({ world: { ...baseWorld(), autoClose: splitBanner(), previousEvening: previous(),
    maybeGone: [{ id: 'dora', name: 'Dora', table: 'En solo', skips: 2, title: 'A' }] } });
  page.replies['/api/staff/auto-close/ack'] = { status: 409, error: 'Bandeau déjà fermé.', code: 'BANNER_CLOSED' };
  let keep = bannerLine(page).querySelector('[data-banner-ack]');
  keep.focus();
  await page.click(keep);
  // Nœuds comparés par === : le message d'un assert.equal raté imprimerait tout le faux DOM.
  const focused = () => `${page.doc.activeElement?.tagName} ${JSON.stringify(page.doc.activeElement?.dataset)}`;
  assert.ok(page.doc.activeElement === bannerLine(page).querySelector('[data-banner-ack]'), `refus : focus rendu à « Les garder » (${focused()})`);
  page.replies['/api/staff/auto-close/ack'] = () => { page.world.autoClose = null; page.world.previousEvening = []; return { ok: true }; };
  keep = bannerLine(page).querySelector('[data-banner-ack]');
  keep.focus();
  await page.click(keep);
  assert.equal(bannerLine(page), null);
  assert.ok(page.doc.activeElement === page.in('staffAlerts', '[data-gone-present]'), `focus à la ligne qui prend sa place (${focused()})`);
});

test('A2 : #previousDialog garde le bandeau de son ouverture : bandeau changé ou fermé pendant la fenêtre, le retrait part avec cet at et le refus du serveur s’affiche', async () => {
  const page = await openPage({ world: { ...baseWorld(), autoClose: splitBanner(), previousEvening: previous() }, dialogFocus: true });
  const leave = '/api/staff/auto-close/leave-previous';
  page.replies[leave] = { status: 409, error: 'Le bandeau a changé : personne n’a été retiré.', code: 'BANNER_CHANGED' };
  await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
  await page.update({ autoClose: splitBanner({ at: AT + 60000 }) });
  await page.click(page.$('previousConfirm'));
  assert.deepEqual(page.lastPost(leave).body, { personIds: ['alice', 'bruno'], at: AT }, 'at de l’ouverture, pas celui du nouveau bandeau');
  assert.deepEqual(page.toast(), { text: 'Le bandeau a changé : personne n’a été retiré.', bad: true });
  page.replies[leave] = { status: 409, error: 'Bandeau déjà fermé : rien n’a été retiré.', code: 'BANNER_CLOSED' };
  await page.click(bannerLine(page).querySelector('[data-banner-leave]'));
  await page.update({ autoClose: null });
  await page.click(page.$('previousConfirm'));
  assert.equal(page.postsTo(leave).length, 2, 'envoyé même sans bandeau : le serveur répond');
  assert.equal(page.lastPost(leave).body.at, AT + 60000);
  assert.deepEqual(page.toast(), { text: 'Bandeau déjà fermé : rien n’a été retiré.', bad: true });
});

test('A2 : alertes de fin de soirée : texte exact, consigne, envoi coupé, bouton vers le panneau et focus sur son titre, aucun « × »', async () => {
  const rule = 'Vérifie la file, puis « Supprimer toutes les tables » si la soirée précédente est encore là.';
  const since = new Date(2026, 10, 7, 9, 55).getTime();
  const page = await openPage({ world: { ...baseWorld(), app: { version: '1.0.0', mode: 'server' } } });
  const line = () => page.in('staffAlerts', '[data-alert="evening"]');
  const cases = [
    [{ kind: 'delayed', reason: 'update' }, `Nouvelle soirée automatique en retard depuis ${hhmm(since)} : une mise à jour est en cours. Aucun titre n’est envoyé à KaraFun d’ici là. Attends la fin de la mise à jour ; si elle dure, préviens le mainteneur.`, 'Mise à jour'],
    [{ kind: 'delayed', reason: 'unreadable' }, `Nouvelle soirée automatique en retard depuis ${hhmm(since)} : un message de KaraFun est illisible (alerte KaraFun). Aucun titre n’est envoyé à KaraFun d’ici là, et la fin de soirée reprendra seule à la fin de l’alerte. ${rule}`, 'Fin de soirée'],
    [{ kind: 'delayed', reason: 'sending' }, `Nouvelle soirée automatique en retard depuis ${hhmm(since)} : KaraFun n’a pas confirmé le dernier titre envoyé. Aucun titre n’est envoyé à KaraFun d’ici là. ${rule}`, 'Fin de soirée'],
    [{ kind: 'delayed', reason: 'restart' }, `Nouvelle soirée automatique en retard depuis ${hhmm(since)} : KaraFun n’a pas fini de relancer le titre en cours. Aucun titre n’est envoyé à KaraFun d’ici là. ${rule}`, 'Fin de soirée'],
    [{ kind: 'delayed', reason: 'save' }, `Nouvelle soirée automatique en retard depuis ${hhmm(since)} : la sauvegarde est impossible (alerte « Sauvegarde impossible »). La nouvelle soirée commencera seule dès que la sauvegarde remarchera : libère de la place sur le disque, ou préviens le mainteneur.`, null],
    [{ kind: 'check-failed' }, `Fin de soirée automatique en panne. ${rule} Envoi automatique coupé : réactive-le une fois la file vérifiée. En attendant le correctif, tu peux couper « Nouvelle soirée automatique le matin » (bouton « Fin de soirée ») : cette alerte part, l’envoi automatique reste tel quel, et « Supprimer toutes les tables » clôt la soirée à la fermeture. Préviens le mainteneur.`, 'Fin de soirée'],
    [{ kind: 'check-failed' }, `Fin de soirée automatique en panne. ${rule} Envoi automatique coupé : réactive-le une fois la file vérifiée. Préviens le mainteneur.`, 'Fin de soirée', { autoNewEvening: false }],
    [{ kind: 'repair-failed' }, `Au démarrage, la soirée précédente n’a pas pu être séparée de celle-ci : elle est peut-être encore là. ${rule} Préviens le mainteneur.`, 'Fin de soirée', { settings: { ...baseWorld().settings, auto: true } }],
    [{ kind: 'split-off' }, `La soirée précédente n’a pas été close : la séparation automatique des soirées est coupée (dépannage du mainteneur). ${rule} Envoi automatique coupé : réactive-le une fois la file vérifiée.`, 'Fin de soirée'],
  ];
  for (const [issue, text, button, extra = {}] of cases) {
    await page.update({ eveningIssue: { reason: null, ...issue, since }, autoNewEvening: true, settings: baseWorld().settings, ...extra });
    assert.equal(line().querySelector('span').textContent, text, `${issue.kind} ${issue.reason || ''}`);
    assert.equal(line().querySelector('[data-dismiss-alert]'), null, 'aucun « × »');
    assert.deepEqual(texts(line().querySelectorAll('button')), button ? [button] : []);
    if (!button) continue;
    page.doc.activeElement = null;
    await page.click(line().querySelector('button'));
    const panel = page.$(button === 'Mise à jour' ? 'serverUpdatePanel' : 'endPanel');
    assert.equal(page.doc.activeElement, panel.querySelector('h2'), 'focus sur le titre du panneau');
    assert.equal(panel.querySelector('h2').getAttribute('tabindex'), '-1');
  }
});

test('A2 : interrupteur « Nouvelle soirée automatique le matin » et phrase sous « Supprimer toutes les tables », en mode PC et en mode serveur', async () => {
  // La clôture automatique remet aussi les options par défaut (20 décembre 2026), ce que le bouton ne fait pas : la phrase le dit.
  const pcText = 'Sinon, la soirée se clôt seule après 8 h : au démarrage suivant du PC, ou, s’il reste allumé, dès 8 h, après trois heures sans titre. Un événement commencé dès 4 h du matin ne se clôt que le lendemain. Les options sont alors remises par défaut.';
  const page = await openPage({ world: { ...baseWorld(), app: { version: '1.0.0', mode: 'pc' }, autoNewEvening: true } });
  assert.equal(page.$('autoCloseHint').textContent, pcText);
  assert.equal(page.$('autoNewEvening').checked, true);
  await page.change(page.$('autoNewEvening'), false);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { autoNewEvening: false });
  await page.update({ autoNewEvening: false });
  assert.equal(page.$('autoNewEvening').checked, false);
  assert.equal(page.$('autoCloseHint').textContent, 'Nouvelle soirée automatique coupée : fais « Supprimer toutes les tables » à la fermeture.');
  await page.update({ autoNewEvening: true });
  assert.equal(page.$('autoCloseHint').textContent, pcText);
  const server = await openPage({ world: serverWorld({ autoNewEvening: true }) });
  assert.equal(server.$('autoCloseHint').textContent, 'Sinon, la soirée se clôt seule le matin, dès 8 h, après trois heures sans titre. Un événement commencé dès 4 h du matin ne se clôt que le lendemain. Les options sont alors remises par défaut.');
});


// ================================================================ lot C : déplacer des personnes (C4)
function moveWorld() {
  const world = baseWorld();
  world.tables = [
    { id: '1', name: 'Table 1', headcount: 4, activeCount: 2, count: 3, bonus: 1, songCount: 4, sentCount: 1, url: 'http://192.168.1.20:3000/t/1/abc', qrUrl: '/qr/1.png' },
    { id: '2', name: 'Table 2', headcount: 2, activeCount: 1, count: 1, songCount: 1, sentCount: 0, url: 'http://192.168.1.20:3000/t/2/def', qrUrl: '/qr/2.png' },
    { id: 'Comptoir', name: 'En solo', individual: true, headcount: 40, activeCount: 2, count: 2, songCount: 0, sentCount: 0 },
  ];
  world.people = [
    { id: 'alice', name: 'Alice', tableId: '1', active: true, songCount: 3, sentCount: 1, sung: 0 },
    { id: 'bruno', name: 'Bruno', tableId: '1', active: true, songCount: 1, sentCount: 0, sung: 1 },
    { id: 'chloe', name: 'Chloé', tableId: '1', active: false, songCount: 0, sentCount: 0, sung: 1 },
    { id: 'zoe', name: 'Zoé', tableId: '2', active: true, songCount: 1, sentCount: 0, sung: 0 },
    { id: 'dora', name: 'Dora', tableId: 'Comptoir', active: true, songCount: 0, sentCount: 0, sung: 0 },
    { id: 'eli', name: 'Éli', tableId: 'Comptoir', active: true, songCount: 0, sentCount: 0, sung: 0, noPhone: true },
  ];
  world.nextTableId = '3';
  return world;
}

test('C4 : tuiles et Détails : compteurs, personnes, parties sans case, ordre du balisage, focus au titre, toast lu', async () => {
  const page = await openPage({ world: moveWorld(), dialogFocus: true });
  const card = id => page.in('tBody', `[data-table-card="${id}"]`);
  assert.equal(card('1').querySelector('.table-songs').textContent, '5 titres en file, dont 1 dans KaraFun');
  assert.equal(card('2').querySelector('.table-songs').textContent, '1 titre en file');
  assert.equal(card('Comptoir').querySelector('.table-songs').textContent, 'Aucun titre en file');
  assert.ok(card('Comptoir').querySelector('.table-songs').classList.contains('muted'));
  assert.equal(page.$('toast').getAttribute('role'), 'status');
  await page.click(card('1').querySelector('[data-table-more]'));
  assert.ok(page.doc.activeElement === page.$('tableSheetTitle'), 'focus au titre, pas au champ du nom');
  const rows = page.$('tableSheetPeople').querySelectorAll('.pick-row');
  assert.deepEqual(rows.map(row => row.textContent.replace(/\s+/g, ' ').trim()), ['Alice 4 titres, dont 1 dans KaraFun', 'Bruno 1 titre']);
  assert.ok(rows[0].tagName === 'LABEL', 'ligne <label>');
  assert.equal(page.$('tableSheetPeople').querySelector('.gone-row').textContent, 'Chloé · partie');
  assert.equal(page.$('tableSheetPeople').querySelectorAll('input').length, 2, 'parties sans case');
  const order = ['tableSheetTitle', 'tableSheetInfo', 'tableSheetName', 'tableSheetHc', 'tableSheetBonus', 'tableSheetPeople',
    'tableMoveTarget', 'tableMoveGo', 'tableMoveClose', 'tableMoveStatus', 'tableSheetQr', 'tableSheetPage', 'tableSheetLeft', 'tableSheetClose'];
  const all = page.$('tableSheet').querySelectorAll('[id]').map(node => node.id);
  assert.deepEqual(order.map(id => all.indexOf(id)), [...order.map(id => all.indexOf(id))].sort((a, b) => a - b), 'ordre du balisage');
  assert.ok(['btn', 'small', 'primary'].every(name => page.$('tableMoveGo').classList.contains(name)));
  assert.ok(['btn', 'small', 'primary'].every(name => page.$('tableSheetClose').classList.contains(name)));
  assert.ok(page.$('tableMoveClose').parent.tagName === 'LABEL', 'case dans un label');
  assert.ok(page.$('tableMoveClose').parent.classList.contains('switch'));
  // Cibles : les autres tables, « En solo » et « Nouvelle table ».
  assert.deepEqual(page.$('tableMoveTarget').querySelectorAll('option').map(o => o.textContent),
    ['Choisir une table', 'Table 2', 'En solo', 'Nouvelle table (Table 3)']);
  assert.equal(page.$('tableMoveGo').disabled, true, 'sans personne cochée ni cible');
});

test('C4 : sélection gardée par identifiant, « Fermer » seulement quand tout est coché, confirmation et résultat dans la fenêtre', async () => {
  const page = await openPage({ world: moveWorld() });
  await page.click(page.in('tBody', '[data-table-more="1"]'));
  const box = id => page.in('tableSheetPeople', `[data-move-pick="${id}"]`);
  const tick = async id => { const input = box(id); input.checked = true; await page.change(input, true); };
  await tick('alice');
  assert.equal(page.$('tableMoveCloseRow').style.visibility, 'hidden', 'sélection partielle : pas de « Fermer »');
  await tick('bruno');
  assert.equal(page.$('tableMoveCloseRow').style.visibility, 'visible');
  assert.equal(page.$('tableMoveCloseLabel').textContent, 'Fermer Table 1 une fois vide');
  // Rafraîchissements : un compteur change, puis une autre personne arrive ; les cases restent.
  // Une case touchée garde le focus : la liste suit quand même, et le lui rend.
  box('bruno').focus();
  page.world.people[0].songCount = 4;
  page.world.people.push({ id: 'fred', name: 'Fred', tableId: '1', active: true, songCount: 0, sentCount: 0, sung: 0 });
  await page.poll();
  assert.deepEqual(['alice', 'bruno', 'fred'].map(id => box(id)?.checked), [true, true, false]);
  assert.match(page.$('tableSheetPeople').querySelector('.pick-row').textContent, /Alice.*5 titres/s);
  assert.ok(page.doc.activeElement === box('bruno'), 'focus rendu à la case de la même personne');
  assert.equal(page.$('tableMoveCloseRow').style.visibility, 'hidden', 'une arrivée : la table ne serait plus vide');
  page.world.people.pop();
  await page.poll();
  await page.change(page.$('tableMoveTarget'), '2');
  assert.equal(page.$('tableMoveGo').disabled, false);
  page.confirmAnswer = false;
  await page.click(page.$('tableMoveGo'));
  assert.equal(page.confirms.at(-1), ['Déplacer Alice et Bruno vers Table 2 ?', 'Leurs titres les suivent : 6 titres, dont 1 déjà dans KaraFun.',
    'Leurs téléphones suivent tout seuls.', 'Table 1 sera vide : sa personne partie suit aussi.',
    'Alice et Bruno prennent le bonus de Table 2 (Aucun) au lieu de celui de Table 1 (+1). Leurs bonus personnels restent.'].join('\n\n'));
  assert.equal(page.postsTo('/api/staff/people/move').length, 0, 'Annuler : rien n’est déplacé');
  assert.deepEqual([box('alice').checked, box('bruno').checked], [true, true], 'la sélection reste');
  // Refus : ligne d'état orange, sélection gardée.
  page.confirmAnswer = true;
  page.replies['/api/staff/people/move'] = { status: 409, code: 'MOVE_STALE', error: 'Bruno est maintenant à Table 2 : rien n\'a été déplacé.' };
  await page.click(page.$('tableMoveGo'));
  assert.deepEqual(page.lastPost('/api/staff/people/move').body, { from: '1', personIds: ['alice', 'bruno'], to: '2' });
  assert.equal(page.$('tableMoveStatus').textContent, 'Bruno est maintenant à Table 2 : rien n\'a été déplacé.');
  assert.ok(page.$('tableMoveStatus').classList.contains('notice-line'));
  assert.equal(page.$('tableSheet').open, true);
  // Panne réseau.
  page.replies['/api/staff/people/move'] = { throws: true };
  await page.click(page.$('tableMoveGo'));
  assert.equal(page.$('tableMoveStatus').textContent, 'Connexion perdue : réessaie dans un instant.');
  // Succès sans fermeture : message en texte normal, fenêtre ouverte, aucun toast.
  const toasts = page.toast()?.text;
  page.replies['/api/staff/people/move'] = { ok: true, message: 'Alice et Bruno sont maintenant à Table 2.', target: { id: '2', created: false }, source: { id: '1', closed: false } };
  await page.click(page.$('tableMoveGo'));
  assert.equal(page.$('tableMoveStatus').textContent, 'Alice et Bruno sont maintenant à Table 2.');
  assert.ok(!page.$('tableMoveStatus').classList.contains('notice-line'));
  assert.equal(page.$('tableSheet').open, true);
  assert.equal(page.toast()?.text, toasts, 'pas de toast sous la fenêtre');
});

test('C4 : succès qui ferme la source (toast, focus sur « Détails » de la cible) ; vers « Nouvelle table » (QR et sa note)', async () => {
  const page = await openPage({ world: moveWorld() });
  await page.click(page.in('tBody', '[data-table-more="1"]'));
  const tickAll = async () => { for (const id of ['alice', 'bruno']) { const input = page.in('tableSheetPeople', `[data-move-pick="${id}"]`); input.checked = true; await page.change(input, true); } };
  await tickAll();
  await page.change(page.$('tableMoveTarget'), '2');
  page.$('tableMoveClose').checked = true;
  await page.change(page.$('tableMoveClose'), true);
  page.replies['/api/staff/people/move'] = body => {
    page.world.tables = page.world.tables.filter(t => t.id !== '1');
    return { ok: true, message: 'Alice et Bruno sont maintenant à Table 2.', target: { id: '2', created: false }, source: { id: '1', closed: true }, body };
  };
  await page.click(page.$('tableMoveGo'));
  assert.deepEqual(page.lastPost('/api/staff/people/move').body, { from: '1', personIds: ['alice', 'bruno'], to: '2', closeSource: true });
  assert.equal(page.$('tableSheet').open, false);
  assert.equal(page.toast().text, 'Alice et Bruno sont maintenant à Table 2.');
  assert.ok(page.doc.activeElement === page.in('tBody', '[data-table-more="2"]'), 'focus sur « Détails » de la table cible');
  // Vers « Nouvelle table », en fermant la source : le QR de la nouvelle table s'ouvre, avec le message.
  const world = moveWorld();
  const next = await openPage({ world });
  await next.click(next.in('tBody', '[data-table-more="2"]'));
  const zoe = next.in('tableSheetPeople', '[data-move-pick="zoe"]');
  zoe.checked = true; await next.change(zoe, true);
  await next.change(next.$('tableMoveTarget'), '__new');
  next.confirmAnswer = false;
  await next.click(next.$('tableMoveGo'));
  assert.match(next.confirms.at(-1), /^Déplacer Zoé vers une nouvelle table, Table 3 \?/);
  next.confirmAnswer = true;
  next.$('tableMoveClose').checked = true;
  await next.change(next.$('tableMoveClose'), true);
  next.replies['/api/staff/people/move'] = () => {
    next.world.tables = [...next.world.tables.filter(t => t.id !== '2'), { id: '3', name: 'Table 3', headcount: 1, activeCount: 1, count: 1, url: 'http://192.168.1.20:3000/t/3/ghi', qrUrl: '/qr/3.png' }];
    return { ok: true, message: 'Zoé est maintenant à Table 3.', target: { id: '3', created: true }, source: { id: '2', closed: true } };
  };
  const before = next.toast()?.text;
  await next.click(next.$('tableMoveGo'));
  assert.deepEqual(next.lastPost('/api/staff/people/move').body, { from: '2', personIds: ['zoe'], newTable: true, closeSource: true });
  assert.equal(next.$('tableQrDialog').open, true);
  assert.equal(next.$('tableQrName').textContent, 'Table 3');
  assert.equal(next.$('tableQrNote').textContent, 'Zoé est maintenant à Table 3.');
  assert.equal(next.toast()?.text, before, 'aucun toast');
  await next.click(next.$('tableQrClose'));
  assert.ok(next.doc.activeElement === next.in('tBody', '[data-table-more="3"]'), 'QR fermé : focus sur « Détails » de la nouvelle table');
  await next.click(next.in('tBody', '[data-table-qr="3"]'));
  assert.equal(next.$('tableQrNote').textContent, '', 'note vide quand le QR s’ouvre autrement');
});

test('C4 : « En solo » : solistes regroupés vers une nouvelle table (« Montrer le QR »), jamais « Fermer » ; repère « sans téléphone » ; filtre', async () => {
  const world = moveWorld();
  const page = await openPage({ world });
  assert.match(page.$('identityBody').innerHTML, /sans téléphone/, 'repère dans « Solistes »');
  await page.click(page.in('tBody', '[data-table-more="Comptoir"]'));
  assert.deepEqual(page.$('tableMoveTarget').querySelectorAll('option').map(o => o.textContent),
    ['Choisir une table', 'Table 1', 'Table 2', 'Nouvelle table (Table 3)'], 'pas « En solo » vers « En solo »');
  for (const id of ['dora', 'eli']) { const input = page.in('tableSheetPeople', `[data-move-pick="${id}"]`); input.checked = true; await page.change(input, true); }
  assert.equal(page.$('tableMoveCloseRow').style.visibility, 'hidden', 'jamais « Fermer » pour « En solo »');
  await page.change(page.$('tableMoveTarget'), '__new');
  page.replies['/api/staff/people/move'] = () => {
    page.world.tables = [...page.world.tables, { id: '3', name: 'Table 3', headcount: 2, activeCount: 2, count: 2, url: 'http://192.168.1.20:3000/t/3/ghi', qrUrl: '/qr/3.png' }];
    return { ok: true, message: 'Dora et Éli sont maintenant à Table 3.', target: { id: '3', created: true }, source: { id: 'Comptoir', closed: false } };
  };
  await page.click(page.$('tableMoveGo'));
  assert.match(page.confirms.at(-1), /^Déplacer Dora et Éli vers une nouvelle table, Table 3 \?\n\nLeurs téléphones suivent tout seuls\.$/);
  assert.deepEqual(page.lastPost('/api/staff/people/move').body, { from: 'Comptoir', personIds: ['dora', 'eli'], newTable: true });
  assert.equal(page.$('tableMoveStatus').textContent, 'Dora et Éli sont maintenant à Table 3.');
  assert.equal(page.$('tableMoveQr').hidden, false);
  await page.click(page.$('tableMoveQr'));
  assert.equal(page.$('tableQrDialog').open, true);
  assert.equal(page.$('tableQrName').textContent, 'Table 3');
  // Vers « En solo » avec deux personnes : la confirmation parle des téléphones.
  const other = await openPage({ world: moveWorld() });
  await other.click(other.in('tBody', '[data-table-more="1"]'));
  for (const id of ['alice', 'bruno']) { const input = other.in('tableSheetPeople', `[data-move-pick="${id}"]`); input.checked = true; await other.change(input, true); }
  await other.change(other.$('tableMoveTarget'), 'Comptoir');
  other.confirmAnswer = false;
  await other.click(other.$('tableMoveGo'));
  assert.match(other.confirms.at(-1), /\n\nEn solo, chacun gère ses titres sur son propre téléphone : un téléphone qui gère plusieurs de ces personnes demande laquelle il garde\. Les autres seront marquées « sans téléphone » dans « Solistes » : donne à chacune son « QR de reprise »\.\n\n/);
  // Filtre au-delà de 8 personnes ; table sans personne présente.
  const crowd = moveWorld();
  crowd.people.push(...Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `Invité ${i}`, tableId: '1', active: true, songCount: 0, sentCount: 0, sung: 0 })));
  const big = await openPage({ world: crowd });
  await big.click(big.in('tBody', '[data-table-more="1"]'));
  assert.equal(big.$('tableSheetFilter').hidden, false);
  const alice = big.in('tableSheetPeople', '[data-move-pick="alice"]');
  alice.checked = true; await big.change(alice, true);
  await big.type(big.$('tableSheetFilter'), 'xyz');
  assert.match(big.$('tableSheetPeople').textContent, /Personne à ce nom\./);
  await big.change(big.$('tableMoveTarget'), '2');
  big.confirmAnswer = false;
  await big.click(big.$('tableMoveGo'));
  assert.match(big.confirms.at(-1), /^Déplacer Alice vers Table 2 \?/, 'une personne cochée que le filtre cache est nommée');
  const empty = moveWorld();
  empty.people = empty.people.filter(p => p.tableId !== '2');
  const lone = await openPage({ world: empty });
  await lone.click(lone.in('tBody', '[data-table-more="2"]'));
  assert.match(lone.$('tableSheetPeople').textContent, /Personne à déplacer\./);
  assert.equal(lone.$('tableMoveGo').disabled, true);
});


// ================================================================ lot D : disposition de la page du bar (D1 à D3)
const idsInOrder = (page, container, ids) => {
  const root = container === 'main' ? page.doc.body.querySelector('main') : page.$(container);
  const all = root.querySelectorAll('[id]').map(node => node.id);
  return ids.map(id => all.indexOf(id));
};

test('D1 : Accueil dans l’ordre du lot D, événement privé coupé : QR individuel, tables, solistes, puis l’événement et le transfert repliés', async () => {
  const page = await openPage();
  const order = idsInOrder(page, 'main', ['soloInviteBlock', 'tableName', 'tBody', 'soloistsBox', 'privateEventFold', 'transferFold']);
  assert.ok(order.every(i => i >= 0) && order.every((v, i) => !i || v > order[i - 1]), `ordre : ${order}`);
  assert.equal(page.$('privateEventFold').open, false, 'événement privé replié');
  assert.equal(page.$('transferFold').querySelector('summary').textContent, 'Donner un chanteur à un autre téléphone');
  assert.equal(page.$('tablesHelp').textContent, '« Détails » : nom, places, bonus, déplacer, départ.');
  assert.match(page.$('soloistsBox').textContent, /Page perdue : « QR de reprise », puis fais-le scanner par son téléphone\./);
  assert.doesNotMatch(page.doc.body.querySelector('main').textContent, /Laisse le nom vide|Touche une table pour montrer son QR en grand|Dernière activité sur son téléphone d’abord/);
});

test('D1 : événement privé actif : en tête d’Accueil et déplié ; changement venu d’ailleurs différé pendant une fenêtre ou une saisie ; geste local aussitôt, focus gardé', async () => {
  const world = baseWorld();
  world.privateEvent = { enabled: true, url: 'https://bar.example/e/abc', qrUrl: '/qr/event.svg' };
  const page = await openPage({ world });
  const first = () => idsInOrder(page, 'main', ['privateEventFold', 'soloInviteBlock']);
  assert.ok(first()[0] < first()[1], 'actif : en tête');
  assert.equal(page.$('privateEventFold').open, true, 'déplié à l’ouverture');
  assert.match(page.$('privateEventFold').querySelector('summary').textContent, /^Événement privé · activé$/);
  // Replié par le bar : il le reste après deux rafraîchissements.
  page.$('privateEventFold').open = false;
  await page.poll(); await page.poll();
  assert.equal(page.$('privateEventFold').open, false);
  // Coupé ailleurs pendant qu'une fenêtre est ouverte : rien ne bouge, puis il revient replié à sa place.
  page.$('shareDialog').showModal();
  await page.update({ privateEvent: { enabled: false } });
  assert.ok(first()[0] < first()[1], 'fenêtre ouverte : rien ne bouge');
  page.$('shareDialog').close();
  await page.poll();
  assert.ok(first()[0] > first()[1], 'puis à sa place');
  assert.equal(page.$('privateEventFold').open, false, 'replié');
  // Activé ailleurs pendant une saisie : différé, puis en tête et déplié.
  page.$('tableName').focus();
  await page.update({ privateEvent: { enabled: true, url: 'https://bar.example/e/abc', qrUrl: '/qr/event.svg' } });
  assert.ok(first()[0] > first()[1], 'champ focalisé : rien ne bouge');
  page.doc.activeElement = null;
  await page.poll();
  assert.ok(first()[0] < first()[1]);
  assert.equal(page.$('privateEventFold').open, true);
  // Geste sur l'interrupteur de cet appareil : aussitôt, focus gardé, bloc ramené à l'écran, encore ouvert.
  page.replies['/api/staff/private-event'] = () => { page.world.privateEvent = { enabled: false }; return { ok: true }; };
  const toggle = page.$('privateEventToggle');
  toggle.focus();
  toggle.checked = false;
  page.doc.scrolled = [];
  await page.change(toggle);
  assert.ok(first()[0] > first()[1], 'coupé ici : à sa place');
  assert.ok(page.doc.activeElement === toggle, 'focus sur l’interrupteur');
  assert.equal(page.$('privateEventFold').open, true, 'il reste ouvert jusqu’à ce que le bar le replie');
  assert.ok(page.doc.scrolled.some(row => row.id === 'privateEventFold'), 'bloc ramené à l’écran');
});

test('D2 : Plus dans l’ordre du lot D, titres des replis, réglages repliés des Règles de la soirée, infobulle « trop long »', async () => {
  const page = await openPage();
  const sections = page.doc.body.querySelector('main').querySelectorAll('section').filter(node => node.attrs['data-tab'] === 'plus');
  assert.deepEqual(sections.map(node => node.querySelector('h2').textContent.replace(/\s+\d+$/, '')),
    ['Battle KaraFun', 'Fermeture du bar', 'Premiers pas', 'KaraFun', 'Spotify pendant les silences', 'Règles de la soirée', 'Accès et QR',
      'Nom et logo du bar', 'Statistiques et journal', 'Mise à jour', 'Fin de soirée']);
  const summaries = node => node.querySelectorAll('summary').map(summary => summary.textContent);
  assert.deepEqual(summaries(sections[0]), ['Avant de montrer le QR KaraFun : vérifications, réglages et notifications', 'Comment ça marche ?']);
  assert.deepEqual(summaries(sections[1]).at(-1), 'Comment ça marche ?');
  assert.equal(sections[1].querySelector('.eyebrow').textContent, 'Heure de fermeture');
  assert.ok(idsInOrder(page, 'kfPanel', ['code', 'auto'])[0] < idsInOrder(page, 'kfPanel', ['code', 'auto'])[1], 'envoi automatique sous le code');
  assert.deepEqual(summaries(sections[4]).at(-1), 'Comment ça marche ?');
  assert.deepEqual(summaries(sections[5]), ['Ordre de passage', 'Durée et réglages des titres', 'Délais', 'Équité : réglages avancés']);
  const inFold = id => { for (let up = page.$(id).parent; up; up = up.parent) if (up.tagName === 'DETAILS') return up.querySelector('summary').textContent; return null; };
  assert.deepEqual(['duoOnly', 'requirePresence'].map(inFold), [null, null], 'visibles');
  assert.deepEqual(['rotationLine', 'lineHeadStartMin', 'lineTableTurn', 'lineFirstFirst', 'rotationPeople', 'interleaveArrivals', 'guestKeepsFirst', 'firstRunMax'].map(inFold),
    Array(8).fill('Ordre de passage'));
  assert.equal(inFold('fairnessLineNote'), 'Équité : réglages avancés');
  assert.deepEqual(['singerSongSettings', 'maxSongOn', 'removeTooLong'].map(inFold), Array(3).fill('Durée et réglages des titres'));
  assert.deepEqual(['presenceGraceSec', 'presenceMaxSkips', 'playDelaySec', 'repeatWarnMin', 'pushDelaySec'].map(inFold), Array(5).fill('Délais'));
  assert.equal(page.$('endPanel').querySelector('h2').textContent, 'Fin de soirée');
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'staff.html'), 'utf8');
  assert.match(html, /\(« Plus » › « Règles de la soirée » › « Durée et réglages des titres »\) : ajouté avant la limite/);
});

test('D3 : goTo et les alertes déplient chaque repli qui contient leur cible avant de la faire défiler', async () => {
  const staff = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'staff.html'), 'utf8');
  const targets = [...new Set([...staff.matchAll(/data-alert-goto="([A-Za-z]+)"/g), ...staff.matchAll(/goTo\('[a-z]+', '([A-Za-z]+)'\)/g)].map(m => m[1]))];
  assert.ok(targets.length >= 6, targets.join(', '));
  // goTo déplie chaque repli de sa cible (openFolds), avant le défilement.
  assert.match(staff, /const goTo = \(tab, id\) => \{ setTab\(tab\); openFolds\(\$\(id\)\); \$\(id\)\?\.scrollIntoView/);
  // Alerte « Saisir le code » : la cible défile, replis ouverts.
  const world = baseWorld();
  world.kf = null;
  const page = await openPage({ world });
  page.doc.scrolled = [];
  await page.click(page.in('staffAlerts', '[data-alert-goto="kfPanel"]'));
  assert.ok(page.doc.scrolled.some(row => row.id === 'kfPanel' && row.foldsOpen), JSON.stringify(page.doc.scrolled));
  // Une cible dans un repli fermé : déplié au moment du défilement.
  const fold = page.$('tooLongActions').parent;
  assert.equal(fold.tagName, 'DETAILS');
  fold.open = false;
  page.doc.scrolled = [];
  page.$('tooLongActions').scrollIntoView({ block: 'start' });
  assert.deepEqual(page.doc.scrolled.map(row => row.foldsOpen), [false], 'repli fermé noté');
  for (const id of targets) {
    let folded = null;
    for (let up = page.$(id).parent; up; up = up.parent) if (up.tagName === 'DETAILS') folded = up;
    assert.equal(folded, null, `${id} : cible hors de tout repli, ou dépliée par goTo`);
  }
});

// Demande du 18 décembre 2026 : un prénom par téléphone aux tables. Un
// téléphone qui veut gérer une personne de plus le demande au bar, qui choisit
// combien de personnes ce téléphone peut gérer au plus (pas d'interrupteur
// général). Repères : « 📱 avec … » rapproche les personnes d'un même téléphone.
test('un prénom par téléphone : demande au bar, nombre choisi, accepter, refuser, repère du téléphone', async () => {
  const world = baseWorld();
  const at = Date.now() - 60000;
  world.phoneRequests = [
    { id: 'r1', tableId: '1', table: 'Table 1', name: 'Zoé', kind: 'add', at, managed: ['Alice'], limit: 1 },
    { id: 'r2', tableId: '2', table: 'Table 2', name: 'Chloé', kind: 'claim', at, managed: ['Bruno', 'Marc'], limit: 2 },
  ];
  world.people[0] = { ...world.people[0], phoneMates: ['Bruno'] };
  world.people[1] = { ...world.people[1], phoneMates: ['Alice'] };
  const page = await openPage({ world });
  const alert = id => page.in('staffAlerts', `[data-phone-request="${id}"]`);
  assert.equal(alert('r1').querySelector('span').textContent, `📱 Table 1 (${hhmm(at)}) : le téléphone d’Alice demande à inscrire aussi Zoé, sans téléphone.`);
  assert.equal(alert('r2').querySelector('span').textContent, `📱 Table 2 (${hhmm(at)}) : le téléphone de Bruno et Marc demande à gérer aussi Chloé, inscrit sur un autre téléphone.`);
  const limit = id => alert(id).querySelector('[data-phone-limit]');
  assert.equal(limit('r1').value, '2', 'une personne de plus par défaut');
  assert.deepEqual([limit('r1').getAttribute('min'), limit('r1').getAttribute('max')], ['2', '20']);
  assert.equal(limit('r2').value, '3');
  assert.equal(alert('r1').querySelector('[data-dismiss-alert]'), null, 'pas de croix : la demande attend une réponse');
  // Le nombre choisi tient entre deux rafraîchissements de la page.
  await page.type(limit('r1'), '4');
  await page.poll();
  assert.equal(limit('r1').value, '4');
  await page.click(alert('r1').querySelector('[data-phone-grant]'));
  assert.deepEqual(page.lastPost('/api/staff/phone/grant').body, { id: 'r1', limit: 4 });
  assert.equal(page.toast().text, 'Accepté : ce téléphone peut gérer jusqu’à 4 personnes');
  await page.click(alert('r2').querySelector('[data-phone-refuse]'));
  assert.deepEqual(page.lastPost('/api/staff/phone/refuse').body, { id: 'r2' });
  assert.equal(page.toast().text, 'Demande refusée');
  // Demande déjà traitée ailleurs : le refus du serveur s'affiche.
  const stale = 'Cette demande n’attend plus de réponse : la page est peut-être à recharger.';
  page.replies['/api/staff/phone/grant'] = { status: 400, error: stale };
  await page.click(alert('r2').querySelector('[data-phone-grant]'));
  assert.deepEqual(page.toast(), { text: stale, bad: true });
  await page.update({ phoneRequests: [] });
  assert.equal(page.in('staffAlerts', '[data-phone-request]'), null, 'demande traitée : l’alerte disparaît');
  // Repères : les personnes d'un même téléphone se voient d'un coup d'œil.
  const mates = id => page.in('identityBody', `[data-identity-person="${id}"] .phone-mates`);
  assert.equal(mates('alice').textContent, '📱 avec Bruno');
  assert.equal(mates('bruno').textContent, '📱 avec Alice');
  assert.equal(mates('dora'), null, 'seule sur son téléphone : pas de repère');
});

// Même jour, suite : la règle devient un interrupteur du bar, coupé par
// défaut ; dans les deux cas, le bar voit les téléphones qui gèrent plusieurs
// personnes (liste dans Repères, 📱 dans la file et sur scène).
test('un prénom par téléphone : interrupteur coupé par défaut, téléphones partagés dans Repères, la file et sur scène', async () => {
  const world = baseWorld();
  world.people[0] = { ...world.people[0], phoneMates: ['Bruno'] };
  world.people[1] = { ...world.people[1], phoneMates: ['Alice'] };
  world.phoneShares = [['alice', 'bruno'], ['dora']];
  world.queue = [{ source: 'helper', id: 'alice', pos: 1, name: 'Alice', table: 'Table 1', ids: ['alice'], song: { title: 'Valse', entryId: 'e1' } },
    { source: 'helper', id: 'duo', pos: 2, name: 'Alice & Dora', table: 'Table 1', ids: ['alice', 'dora'], kind: 'duo', song: { title: 'Duo', entryId: 'e2' } },
    { source: 'helper', id: 'dora', pos: 3, name: 'Dora', table: 'En solo', ids: ['dora'], song: { title: 'Rock', entryId: 'e3' } }];
  world.stage = { ours: true, ids: ['bruno'], queueId: 'q1', singers: [{ id: 'bruno', name: 'Bruno', table: 'Table 1' }], title: 'Titre' };
  const page = await openPage({ world });
  // Interrupteur dans « Règles de la soirée », coupé par défaut, enregistré seul dans les deux sens.
  assert.equal(page.$('onePersonPerPhone').checked, false, 'coupé par défaut');
  assert.equal(page.$('onePersonPerPhone').closest('section').dataset.tab, 'plus');
  page.replies['/api/staff/settings'] = body => { page.world.settings.onePersonPerPhone = body.onePersonPerPhone; return { ok: true }; };
  await page.change(page.$('onePersonPerPhone'), true);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { onePersonPerPhone: true });
  await page.poll();
  assert.equal(page.$('onePersonPerPhone').checked, true);
  // « Remettre les options par défaut » nomme la règle quand elle diffère des options par défaut.
  page.world.defaultOptions = { savedAt: null, changed: [], differs: ['onePersonPerPhone'], error: null };
  await page.poll();
  page.confirmAnswer = false;
  await page.click(page.$('resetSettings'));
  assert.match(page.confirms.at(-1), /1 réglage de ce soir y revient : Un prénom par téléphone aux tables\./);
  page.confirmAnswer = true;
  await page.change(page.$('onePersonPerPhone'), false);
  assert.deepEqual(page.lastPost('/api/staff/settings').body, { onePersonPerPhone: false });
  // Repères : un téléphone par ligne, avec sa table ; une personne seule sur le sien n'y figure pas.
  assert.equal(page.$('identityPhonesBox').hidden, false);
  assert.deepEqual([...page.all('identityPhones', '[data-phone-share]')].map(row => row.textContent), ['📱 Alice et Bruno Table 1']);
  // File : « 📱 avec … » sur le titre ; en duo, le prénom concerné en plus.
  const lines = rows(page);
  assert.equal(lines[0].querySelector('.phone-shared').textContent, '📱 avec Bruno');
  assert.equal(lines[0].querySelector('.phone-shared').title, 'Même téléphone que Bruno : vérifie qui monte sur scène.');
  assert.equal(lines[1].querySelector('.phone-shared').textContent, '📱 Alice : avec Bruno');
  assert.equal(lines[2].querySelector('.phone-shared'), null, 'seule sur son téléphone : pas de 📱');
  // Scène : la carte de la personne au micro porte le même repère.
  assert.equal(page.in('stage', '[data-stage-person="bruno"] .phone-mates').textContent, '📱 avec Alice');
  // Plus aucun téléphone partagé : la liste se cache.
  await page.update({ phoneShares: [] });
  assert.equal(page.$('identityPhonesBox').hidden, true);
});

// ================================================================ options par défaut du bar (21 décembre 2026)
// Deux niveaux : les options par défaut du bar (enregistrées depuis « Fin de
// soirée »), qui reviennent à chaque nouvelle soirée et par « Remettre les
// options par défaut », et les réglages d'usine, par un bouton discret
// montré seulement quand il fait autre chose que la remise.
const DEFAULT_KEYS = ['pushDelaySec', 'playDelaySec', 'repeatWarnMin', 'presenceGraceSec', 'presenceMaxSkips', 'maxSongSec', 'singerSongSettings',
  'autoNewEvening', 'onePersonPerPhone', 'gap', 'cap', 'requirePresence', 'tableRotation', 'weightedTables', 'interleaveArrivals', 'firstRunMax',
  'guestIsTurn', 'waitLine', 'lineHeadStartMin', 'lineTableTurn', 'lineFirstFirst', 'battleCooldownMin', 'battleRejectedCooldownMin',
  'battleVoteMin', 'battleMinVoters', 'autoResume', 'autoPause', 'resumeDelaySec', 'pauseLeadSec'];
const SAVED_AT = '2026-12-21T01:10:00.000Z';
// La date telle que la page l'écrit, dans le fuseau de la machine d'essai.
const SAVED_WHEN = `le ${new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(SAVED_AT))}` +
  ` à ${new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(SAVED_AT))}`;
const UNREADABLE_DEFAULTS = 'Options par défaut illisibles : les réglages d’usine s’appliquent. Enregistre de nouveau tes options par défaut, ou reviens aux réglages d’usine.';
const KEPT = 'Le code KaraFun, la connexion Spotify, l’adresse des QR, les tables et la file sont gardés.';
const defaultsWorld = (defaultOptions, extra = {}) => ({ ...baseWorld(), settings: { ...baseWorld().settings, auto: true }, defaultOptions, ...extra });

test('Fin de soirée › options par défaut : d’où elles viennent, ce qui diffère ce soir, erreur de lecture ; « Enregistrer » grisé quand rien ne diffère ; « Revenir aux réglages d’usine » seulement avec des options du bar ou une erreur ; textes de l’en-tête des règles et du bloc', async () => {
  const page = await openPage();
  assert.equal(page.$('saveDefaults').closest('section').id, 'endPanel');
  assert.equal(page.$('saveDefaults').parentNode, page.$('resetSettings').parentNode, 'à côté de « Remettre les options par défaut »');
  // « automatique » : dans ce panneau, « la nouvelle soirée » seule désigne aussi
  // « Supprimer toutes les tables », qui garde les réglages.
  assert.equal(page.$('rulesHint').textContent, 'Chaque réglage s’applique dès qu’il change, jusqu’à la nouvelle soirée automatique. Pour le garder : « Enregistrer comme options par défaut » (Fin de soirée).');
  assert.equal(page.$('defaultsHint').textContent, 'Chaque nouvelle soirée automatique repart des options par défaut. Le code KaraFun, la connexion Spotify, l’adresse des QR, les tables et la file n’en font pas partie.');
  // Sans options du bar : réglages d'usine, rien à enregistrer, et le retour à l'usine ferait la même chose que la remise.
  assert.equal(page.$('defaultsState').textContent, 'Options par défaut : les réglages d’usine.');
  assert.equal(page.$('defaultsDiffer').textContent, 'Ce soir, tous les réglages sont ceux des options par défaut.');
  assert.equal(page.$('saveDefaults').disabled, true);
  assert.equal(page.$('factoryReset').hidden, true);
  assert.equal(page.$('defaultsError').hidden, true);
  await page.update({ autoNewEvening: true, defaultOptions: { savedAt: SAVED_AT, changed: ['maxSongSec', 'lineHeadStartMin', 'battleMinVoters'], differs: ['gap'], error: null } });
  assert.equal(page.$('defaultsState').textContent, `Options par défaut : les tiennes, enregistrées ${SAVED_WHEN} ; 3 réglages diffèrent de l’usine (Durée maximale des chansons, Avance d’une première chanson, Votants minimum).`);
  assert.equal(page.$('defaultsDiffer').textContent, 'Ce soir, 1 réglage diffère des options par défaut (Écart à l’inscription) : il y reviendra à la nouvelle soirée automatique, sauf si tu l’enregistres.');
  assert.equal(page.$('saveDefaults').disabled, false);
  assert.equal(page.$('factoryReset').hidden, false);
  // Date illisible ; trois clés de l'ordre de passage pour un seul nom ; nouvelle soirée automatique coupée : la phrase s'arrête à la liste.
  await page.update({ autoNewEvening: false, defaultOptions: { savedAt: 'illisible', changed: ['battleMinVoters'],
    differs: ['autoNewEvening', 'gap', 'tableRotation', 'weightedTables'], error: null } });
  assert.equal(page.$('defaultsState').textContent, 'Options par défaut : les tiennes ; 1 réglage diffère de l’usine (Votants minimum).');
  assert.equal(page.$('defaultsDiffer').textContent, 'Ce soir, 3 réglages diffèrent des options par défaut (Nouvelle soirée automatique le matin, Écart à l’inscription, Ordre de passage).');
  await page.update({ autoNewEvening: true, defaultOptions: { savedAt: null, changed: [], differs: ['gap', 'cap'], error: null } });
  assert.equal(page.$('defaultsDiffer').textContent, 'Ce soir, 2 réglages diffèrent des options par défaut (Écart à l’inscription, Recul maximal) : ils y reviendront à la nouvelle soirée automatique, sauf si tu les enregistres.');
  // Fichier illisible : l'erreur du serveur ; « Enregistrer » permis (il remplace le fichier) ; retour à l'usine montré.
  await page.update({ defaultOptions: { savedAt: null, changed: [], differs: [], error: UNREADABLE_DEFAULTS } });
  assert.equal(page.$('defaultsError').hidden, false);
  assert.equal(page.$('defaultsError').textContent, UNREADABLE_DEFAULTS);
  assert.equal(page.$('defaultsState').textContent, 'Options par défaut : les réglages d’usine.');
  assert.equal(page.$('saveDefaults').disabled, false);
  assert.equal(page.$('factoryReset').hidden, false);
  // Chacun des 29 réglages a un nom tiré de la page : jamais de nom technique.
  await page.update({ defaultOptions: { savedAt: SAVED_AT, changed: DEFAULT_KEYS, differs: DEFAULT_KEYS, error: null } });
  for (const id of ['defaultsState', 'defaultsDiffer']) {
    const text = page.$(id).textContent;
    assert.doesNotMatch(text, /\b(?:[a-z]+[A-Z]\w*|gap|cap)\b|Autre réglage/, `${id} : ${text}`);
  }
  assert.match(page.$('defaultsDiffer').textContent, /^Ce soir, 27 réglages diffèrent des options par défaut \(/, 'l’ordre de passage compte pour un');
});

test('« Enregistrer comme options par défaut » : la confirmation nomme ce qui change et ce qui n’en fait pas partie ; envoi, message, fichier illisible remplacé, refus', async () => {
  const page = await openPage({ world: defaultsWorld({ savedAt: null, changed: [], differs: ['gap', 'battleMinVoters'], error: null }) });
  page.confirmAnswer = false;
  await page.click(page.$('saveDefaults'));
  const notPart = 'L’envoi et la lecture automatiques, « Duos uniquement » et l’heure de fermeture n’en font pas partie.';
  assert.equal(page.confirms.at(-1), 'Enregistrer les réglages de ce soir comme options par défaut ? Chaque nouvelle soirée automatique et « Remettre les options par défaut » ' +
    `repartiront de ces valeurs. Changent : Écart à l’inscription, Votants minimum. ${notPart}`);
  assert.equal(page.postsTo('/api/staff/settings-defaults').length, 0, 'rien sans confirmation');
  page.confirmAnswer = true;
  page.replies['/api/staff/settings-defaults'] = () => {
    page.world.defaultOptions = { savedAt: SAVED_AT, changed: ['gap', 'battleMinVoters'], differs: [], error: null };
    return { ok: true };
  };
  await page.click(page.$('saveDefaults'));
  assert.deepEqual(page.lastPost('/api/staff/settings-defaults').body, { confirmation: 'GARDER CES OPTIONS' });
  assert.equal(page.toast().text, 'Options par défaut enregistrées.');
  assert.equal(page.$('saveDefaults').disabled, true, 'plus rien qui diffère');
  // Fichier illisible : rien qui diffère (il est effacé), ou des écarts (il est remplacé).
  await page.update({ defaultOptions: { savedAt: null, changed: [], differs: [], error: UNREADABLE_DEFAULTS } });
  page.confirmAnswer = false;
  await page.click(page.$('saveDefaults'));
  assert.match(page.confirms.at(-1), / repartiront de ces valeurs\. Ce sont les réglages d’usine : le fichier illisible sera effacé\. L’envoi/);
  await page.update({ defaultOptions: { savedAt: null, changed: [], differs: ['cap'], error: UNREADABLE_DEFAULTS } });
  await page.click(page.$('saveDefaults'));
  assert.match(page.confirms.at(-1), / Changent : Recul maximal\. Le fichier illisible sera remplacé\. L’envoi/);
  page.confirmAnswer = true;
  page.replies['/api/staff/settings-defaults'] = { status: 400, error: 'Options par défaut non enregistrées : écriture impossible (ENOSPC).' };
  await page.click(page.$('saveDefaults'));
  assert.deepEqual(page.toast(), { text: 'Options par défaut non enregistrées : écriture impossible (ENOSPC).', bad: true });
});

test('« Remettre les options par défaut » : la confirmation dit lesquelles (les tiennes, avec leur date, ou celles d’usine) et nomme les réglages de ce soir qui y reviennent', async () => {
  const page = await openPage({ world: defaultsWorld({ savedAt: SAVED_AT, changed: ['battleMinVoters'], differs: ['autoNewEvening', 'onePersonPerPhone'], error: null }) });
  page.confirmAnswer = false;
  await page.click(page.$('resetSettings'));
  assert.equal(page.confirms.at(-1), `Remettre les options par défaut ? Ce sont les tiennes, enregistrées ${SAVED_WHEN}. 2 réglages de ce soir y reviennent : ` +
    `Nouvelle soirée automatique le matin, Un prénom par téléphone aux tables. ${KEPT}`);
  await page.update({ defaultOptions: { savedAt: null, changed: [], differs: ['gap'], error: null } });
  await page.click(page.$('resetSettings'));
  assert.equal(page.confirms.at(-1), `Remettre les options par défaut ? Ce sont les réglages d’usine. 1 réglage de ce soir y revient : Écart à l’inscription. ${KEPT}`);
  await page.update({ defaultOptions: { savedAt: null, changed: [], differs: [], error: null } });
  await page.click(page.$('resetSettings'));
  assert.equal(page.confirms.at(-1), `Remettre les options par défaut ? Ce sont les réglages d’usine. Les réglages de ce soir sont déjà ceux-là. ${KEPT}`);
  assert.equal(page.postsTo('/api/staff/settings-reset').length, 0, 'rien sans confirmation');
});

test('« Revenir aux réglages d’usine » : la confirmation nomme les options du bar effacées et ce qui change ce soir ; envoi, messages, refus', async () => {
  const page = await openPage({ world: defaultsWorld({ savedAt: SAVED_AT, changed: ['gap', 'battleMinVoters'], differs: [], error: null }) });
  page.confirmAnswer = false;
  await page.click(page.$('factoryReset'));
  const after = 'tous les réglages reprennent leur valeur d’installation, ce soir et aux soirées suivantes.';
  assert.equal(page.confirms.at(-1), `Revenir aux réglages d’usine ? Tes options par défaut seront effacées (Écart à l’inscription, Votants minimum) : ${after} ${KEPT}`);
  page.world.settings.autoPlay = true;
  await page.poll();
  await page.click(page.$('factoryReset'));
  assert.match(page.confirms.at(-1), / soirées suivantes\. La lecture automatique sera coupée\. Le code KaraFun/);
  assert.equal(page.postsTo('/api/staff/settings-reset').length, 0, 'rien sans confirmation');
  page.confirmAnswer = true;
  page.replies['/api/staff/settings-reset'] = () => {
    page.world.defaultOptions = { savedAt: null, changed: [], differs: [], error: null };
    return { ok: true, kept: [] };
  };
  await page.click(page.$('factoryReset'));
  assert.deepEqual(page.lastPost('/api/staff/settings-reset').body, { confirmation: 'RÉGLAGES D’USINE' });
  assert.equal(page.toast().text, 'Réglages d’usine remis.');
  assert.equal(page.$('factoryReset').hidden, true, 'plus d’options du bar : caché');
  // Fichier illisible : c'est lui qui est effacé.
  await page.update({ defaultOptions: { savedAt: null, changed: [], differs: [], error: UNREADABLE_DEFAULTS } });
  page.world.settings.autoPlay = false;
  await page.poll();
  page.confirmAnswer = false;
  await page.click(page.$('factoryReset'));
  assert.equal(page.confirms.at(-1), `Revenir aux réglages d’usine ? Le fichier illisible des options par défaut sera effacé : ${after} ${KEPT}`);
  page.confirmAnswer = true;
  page.replies['/api/staff/settings-reset'] = { ok: true, kept: ['auto', 'spotify'], autoBlocked: 'la sauvegarde est impossible', spotifyError: 'disque plein' };
  await page.click(page.$('factoryReset'));
  assert.deepEqual(page.toast(), { text: 'Réglages d’usine remis. L’envoi automatique reste coupé : la sauvegarde est impossible. Automatismes Spotify non remis : disque plein', bad: true });
  page.replies['/api/staff/settings-reset'] = { status: 400, error: 'Réglages d’usine non remis : le fichier des options par défaut ne peut pas être supprimé (EACCES).' };
  await page.click(page.$('factoryReset'));
  assert.deepEqual(page.toast(), { text: 'Réglages d’usine non remis : le fichier des options par défaut ne peut pas être supprimé (EACCES).', bad: true });
});
