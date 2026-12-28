'use strict';
// Page des chanteurs (public/client.html) : parcours encore sans test.
// Langue du téléphone, lien invalide, perte de connexion, ancien jeton,
// catalogue ouvert pour un chanteur (ou refusé), choix d'un partenaire de duo,
// lien de transfert reçu ou envoyé, alertes (son, vibration, notifications),
// demandes en grand et infos en haut de page, fiches des personnes, actions de la liste, Battle, catalogue en
// erreur, paroles, fermeture du bar.
//
// Chaque test charge le premier <script> en ligne de la page dans un bac à
// sable `vm` nommé « client.html » (test/coverage.js y ramène la couverture),
// sur un DOM simulé construit à partir du vrai balisage de la page : les
// identifiants, les attributs data-*, l'imbrication (bouton dans une fiche,
// fiche dans une liste) et les éléments recréés par innerHTML sont ceux que
// verrait un téléphone. Aucun réseau : les réponses du serveur sont simulées.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Scheduler } = require('../scheduler');
const { createPhoneAlerts } = require('../lib/phone-alerts');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'client.html'), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0]?.[1];
assert.ok(script, 'script de la page client');
const bodyMarkup = html.slice(html.indexOf('<body'), html.indexOf('<script'));
const i18nSource = fs.readFileSync(path.join(root, 'public', 'client-i18n.js'), 'utf8');
const loadedI18n = { window: {} };
vm.runInNewContext(i18nSource, loadedI18n, { filename: 'client-i18n.js' });
const TRANSLATIONS = loadedI18n.window.CLIENT_TRANSLATIONS;
const ALERTS = require('../public/alerts');
assert.ok(TRANSLATIONS?.en?.texts, 'dictionnaire anglais chargé');

// ---------------------------------------------------------------- DOM simulé
const VOID = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'source']);
const decode = text => text.replace(/&(amp|lt|gt|quot|#39);/g, (all, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': '\'' }[name]));
const camel = name => name.replace(/-(\w)/g, (all, letter) => letter.toUpperCase());
function parseAttrs(text) {
  const attrs = {};
  for (const match of String(text || '').matchAll(/([^\s=/"]+)(?:="([^"]*)")?/g)) attrs[match[1]] = match[2] === undefined ? '' : decode(match[2]);
  return attrs;
}

// Un sélecteur simple : balise, classes, attributs ([a], [a=b], [a="b"]) et :not([a]).
function matchSimple(node, simple) {
  const nots = [];
  const rest = simple.replace(/:not\(\[([\w-]+)\]\)/g, (all, name) => { nots.push(name); return ''; });
  const parts = /^([a-z0-9]+)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/i.exec(rest);
  if (!parts) throw new Error(`Sélecteur non simulé : ${simple}`);
  if (parts[1] && node.tag !== parts[1].toLowerCase()) return false;
  for (const name of (parts[2] || '').split('.').filter(Boolean)) if (!node.classList.contains(name)) return false;
  for (const attr of (parts[3] || '').matchAll(/\[([\w-]+)(?:=("?)([^"\]]*)\2)?\]/g)) {
    if (!(attr[1] in node.attrs)) return false;
    if (attr[3] !== undefined && attr[0].includes('=') && node.attrs[attr[1]] !== attr[3]) return false;
  }
  for (const name of nots) {
    if (name === 'hidden' ? node.hidden : name === 'disabled' ? node.disabled : name in node.attrs) return false;
  }
  return true;
}
// Découpe hors des crochets : « a, b » (liste) et « a b » (descendant).
function splitOutside(text, separator) {
  const parts = [];
  let depth = 0, quoted = false, current = '';
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '[') depth++;
    else if (!quoted && ch === ']') depth--;
    if (!quoted && depth === 0 && separator.test(ch)) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean);
}
function matches(node, selector) {
  if (node.tag === '#text') return false;
  return splitOutside(selector, /,/).some(part => {
    const chain = splitOutside(part, /\s/);
    if (!matchSimple(node, chain.at(-1))) return false;
    let index = chain.length - 2;
    for (let current = node.parent; index >= 0 && current; current = current.parent) if (matchSimple(current, chain[index])) index--;
    return index < 0;
  });
}

class Element {
  constructor(page, tag, attrs = {}) {
    const classes = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
    Object.assign(this, { page, tag: tag.toLowerCase(), attrs: { ...attrs }, id: attrs.id || '', className: attrs.class || '',
      hidden: 'hidden' in attrs, disabled: 'disabled' in attrs, value: attrs.value ?? '', style: {}, listeners: {},
      children: [], parent: null, detached: false, focusCount: 0, dataset: {} });
    for (const [name, value] of Object.entries(attrs)) if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = value;
    this.classList = {
      toggle(name, on) { if (on ?? !classes.has(name)) classes.add(name); else classes.delete(name); },
      add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
    };
    this._html = '';
    this._text = '';
  }
  get tagName() { return this.tag.toUpperCase(); }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.clear(); this._text = String(value); }
  get innerHTML() { return this._html; }
  set innerHTML(value) {
    this.clear();
    this._html = String(value);
    parseInto(this.page, this, this._html);
    if (this.tag === 'select') this.value = selectValue(this);
  }
  clear() {
    for (const child of this.children) child.detached = true;
    this.children = [];
    this._html = '';
    this._text = '';
  }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  hasAttribute(name) { return name in this.attrs; }
  addEventListener(type, listener, options = {}) { (this.listeners[type] ||= []).push({ listener, once: !!options?.once }); }
  descendants() {
    const out = [];
    const visit = node => { for (const child of node.children) { out.push(child); visit(child); } };
    visit(this);
    return out;
  }
  querySelectorAll(selector) { return this.descendants().filter(node => matches(node, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.tag !== '#body' && matches(node, selector)) return node;
    return null;
  }
  focus(options) { this.focusCount++; this.focusOptions = options; this.page.document.activeElement = this; }
  appendChild(child) { child.parent = this; child.detached = false; this.children.push(child); return child; }
  remove() {
    if (!this.parent) return;
    // Comme un navigateur : retirer l'élément qui a le focus le rend à la page.
    for (let node = this.page.document.activeElement; node; node = node.parent) if (node === this) { this.page.document.activeElement = this.page.body; break; }
    this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = null;
    this.detached = true;
  }
  blur() { if (this.page.document.activeElement === this) this.page.document.activeElement = this.page.body; }
  setSelectionRange(start, end) { this.selection = [start, end]; }
  // Comme un navigateur : select() donne aussi le focus au champ.
  select() { this.selected = true; this.page.document.activeElement = this; }
  // Un repli (<details>) défilé : ouvert ou non à ce moment (E6).
  scrollIntoView(options) { this.scrolled = options || true; this.openAtScroll = !!this.open; }
}
function selectValue(select) {
  const options = select.descendants().filter(node => node.tag === 'option');
  return (options.find(option => 'selected' in option.attrs) || options[0])?.attrs.value ?? '';
}
function parseInto(page, rootNode, markup) {
  const stack = [rootNode];
  const pattern = /<!--[\s\S]*?-->|<\/(\w+)\s*>|<(\w+)((?:\s[^>]*?)?)(\/?)>|([^<]+)/g;
  for (const match of markup.matchAll(pattern)) {
    const top = stack.at(-1);
    if (match[1]) {
      const at = stack.map(node => node.tag).lastIndexOf(match[1].toLowerCase());
      if (at > 0) {
        for (const closed of stack.splice(at)) if (closed.tag === 'select') closed.value = selectValue(closed);
      }
    } else if (match[2]) {
      const node = new Element(page, match[2], parseAttrs(match[3]));
      node.parent = top;
      top.children.push(node);
      if (node.id) page.byId.set(node.id, node);
      if (!VOID.has(node.tag) && !match[4]) stack.push(node);
    } else if (match[5]) {
      // Nœud texte : l'ordre du texte et des éléments est gardé.
      const text = new Element(page, '#text');
      text._text = decode(match[5]);
      text.parent = top;
      top.children.push(text);
    }
  }
}

// ---------------------------------------------------------------- page chargée
const REPLY = Symbol('réponse');
const reply = (status, data = {}, headers = {}) => ({ [REPLY]: true, status, data, headers });
const DEAD_ACCESS = () => reply(403, { error: 'Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.', code: 'TABLE_ACCESS' });
// Corps illisible : réponse coupée en route, ou page HTML d'un portail Wi-Fi.
const CUT = { then: (_, refuse) => refuse(new SyntaxError('Unexpected end of JSON input')) };
const timeOf = (value, lang = 'fr') => new Date(value).toLocaleTimeString(lang === 'en' ? 'en-GB' : 'fr-FR', { hour: '2-digit', minute: '2-digit' });

const person = (id, name, extra = {}) => ({ id, name, active: true, songs: [], invites: [], inKaraFun: [], joinRequests: [],
  sentJoinRequests: [], canDefer: false, deferral: null, ...extra });
// Abonnement tel que le navigateur le donne à la page.
const SUBSCRIPTION = { endpoint: 'https://web.push.apple.com/telephone-fictif', keys: { p256dh: 'BGEw2wsHgLwzerjvnMTkbKrFRxdmwJ5S_k7zi7A1coR_sVjHmGrlvzYpAT1n4NPbioFlQkIrTNL8EH4V3ZZ4vJE', auth: 'q0Id2AqtL3nB4aGBgWdUzA' } };
const baseState = (extra = {}) => ({
  table: { id: '1', name: 'Table 1', headcount: 4, activeCount: 1 },
  tablePeople: [person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi' }] })],
  managedIds: ['alice'], people: [], queue: [], waiting: [], closing: null,
  battle: { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [], minVoters: 2, registered: 4 },
  catalogAvailable: true, stage: null, next: null, rules: {}, ...extra,
});

function defaultRoute(url) {
  if (url.startsWith('/api/catalog/categories?')) return [{ name: 'Années 80', filter: 'pl_1' }];
  if (url.startsWith('/api/catalog/highlights?')) return [{ songId: 21, title: 'Nouveau tube', artist: 'Révélation' }];
  if (url.startsWith('/api/catalog/songs?')) return { songs: [{ songId: 9, title: 'Tube', artist: 'Groupe' }], total: 1 };
  if (url.startsWith('/api/search?')) return [{ songId: 42, title: 'Bohemian Rhapsody', artist: 'Queen' }, { songId: 43, title: 'Under Pressure', artist: 'Queen' }];
  if (url.startsWith('/api/song/notice?')) return { notice: null };
  if (url.startsWith('/api/lyrics?')) return { lines: ['Premier vers'], url: 'https://www.karafun.fr/karaoke/a/b/', exact: true };
  if (url.startsWith('/api/duo/partners?')) return [];
  return { ok: true };
}

function makeAudio(log, { state = 'running', fail = false, refuse = false } = {}) {
  return class FakeAudioContext {
    constructor() {
      if (refuse) throw new Error('audio interdit');
      log.contexts++; this.state = state; this.currentTime = 10; this.destination = { output: true };
    }
    resume() { log.resumes++; this.state = 'running'; return Promise.resolve(); }
    createOscillator() {
      if (fail) throw new Error('audio bloqué');
      const oscillator = { frequency: {}, connect: gain => gain, start: at => { oscillator.startAt = at; }, stop: at => { oscillator.stopAt = at; } };
      log.oscillators.push(oscillator);
      return oscillator;
    }
    createGain() {
      const destination = this.destination;
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect: target => { if (target === destination) log.toSpeaker++; return target; } };
    }
  };
}

function boot(options = {}) {
  const page = { byId: new Map(), posts: [], requests: [], timers: new Map(), vibrations: [], notifications: [], workerRegistrations: [],
    subscribed: [], unsubscribed: 0, reloads: 0, opened: [], assigned: [], replaced: [],
    shares: [], copies: [], scrolls: [], focusWindow: 0, audio: { contexts: 0, resumes: 0, oscillators: [], toSpeaker: 0 } };
  page.state = options.state || baseState();
  const storage = new Map(Object.entries(options.storage || {}));
  page.storage = storage;
  const body = new Element(page, '#body');
  const document = {
    title: '', hidden: !!options.hidden, documentElement: { lang: 'fr' }, activeElement: body, listeners: {},
    getElementById: id => { const node = page.byId.get(id); return node && connected(node) ? node : null; },
    querySelectorAll: selector => body.querySelectorAll(selector),
    querySelector: selector => body.querySelector(selector),
    addEventListener(type, listener, opts = {}) { (this.listeners[type] ||= []).push({ listener, once: !!opts?.once }); },
    contains: node => connected(node),
    createElement: tag => new Element(page, tag),
    // Copie de secours : le champ sélectionné au moment de la copie est noté.
    execCommand: command => {
      page.execCommands = (page.execCommands || 0) + 1;
      const field = [...page.body.descendants()].reverse().find(node => node.selected);
      page.execCopied = (page.execCopied || []).concat(field ? [field.value] : []);
      return command === 'copy' && !!options.execCopy;
    },
  };
  const connected = node => {
    for (let current = node; current; current = current.parent) {
      if (current.detached) return false;
      if (current === body) return true;
    }
    return false;
  };
  page.document = document;
  page.body = body;
  body.innerHTML = bodyMarkup;
  // Le balisage commence à <body> : c'est lui, document.body.
  document.body = body.children.find(node => node.tag === 'body') || body;

  // Historique du navigateur : URL réécrites par la page (lien de transfert oublié).
  const windowListeners = {};
  const history = {
    entries: [], index: -1, urls: [],
    get state() { return this.entries[this.index]?.state ?? null; },
    replaceState(state, title, url) {
      if (options.historyThrows) throw new Error('SecurityError');
      if (url !== undefined) this.urls.push(url);
      this.entries[this.index < 0 ? (this.index = 0) : this.index] = { state };
    },
    pushState(state) { this.entries.splice(this.index + 1); this.entries.push({ state }); this.index++; },
    back() { if (this.index <= 0) return; this.index--; queueMicrotask(() => windowListeners.popstate?.({ state: this.state })); },
    go(delta) { this.index = Math.max(0, this.index + delta); queueMicrotask(() => windowListeners.popstate?.({ state: this.state })); },
  };
  page.history = history;

  const Notification = options.notification ? (() => {
    const config = options.notification;
    return class FakeNotification {
      static permission = config.permission || 'default';
      static async requestPermission() { page.permissionRequests = (page.permissionRequests || 0) + 1; FakeNotification.permission = config.grant || 'granted'; return FakeNotification.permission; }
      constructor(title, opts) {
        if (config.throws) throw new Error('notifications bloquées');
        Object.assign(this, { title, ...opts, closed: false });
        page.notifications.push(this);
      }
      close() { this.closed = true; }
    };
  })() : undefined;
  const AudioContext = options.audio ? makeAudio(page.audio, options.audio) : undefined;

  const localStorage = options.storageThrows ? {
    getItem() { throw new Error('stockage désactivé'); }, setItem() { throw new Error('stockage désactivé'); }, removeItem() { throw new Error('stockage désactivé'); },
  } : {
    getItem: key => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  };

  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    page.requests.push({ url, headers: init.headers || {}, body, keepalive: !!init.keepalive });
    if (init.method === 'POST') page.posts.push([url, body]);
    let result = options.respond ? options.respond(url, body, page) : undefined;
    if (result === undefined) result = url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(page.state)) : defaultRoute(url);
    if (result instanceof Error) throw result;
    const response = result?.[REPLY] ? result : { status: 200, data: result };
    // Lecture abandonnée par la page (AbortController) : la réponse attendue échoue aussitôt.
    const stopped = init.signal ? new Promise((_, refuse) => init.signal.addEventListener('abort', () => refuse(new Error('abandonnée')))) : null;
    stopped?.catch(() => {});
    const headers = Object.fromEntries(Object.entries(response.headers || {}).map(([name, value]) => [name.toLowerCase(), String(value)]));
    return { ok: response.status < 400, status: response.status, json: async () => stopped ? Promise.race([response.data, stopped]) : response.data,
      headers: { get: name => headers[String(name).toLowerCase()] ?? null } };
  };

  // Service worker des notifications (plan du 8 novembre, B3) : inscription
  // réussie et active ('active'), encore en cours ('pending' : prête à
  // page.activateWorker(), jamais sinon), refusée ('refused') ou absente.
  const worker = options.serviceWorker ? (() => {
    const mode = options.serviceWorker;
    let activate = null;
    // Abonnement aux notifications du serveur : `foreign`, déjà fait avec la clé
    // d'un autre serveur ; `refuse`, navigateur sans service de notifications ;
    // `slow`, service lent, jusqu'à page.answerSubscription().
    let current = null;
    const subscription = key => ({ key, toJSON: () => SUBSCRIPTION, async unsubscribe() { page.unsubscribed++; current = null; return true; } });
    if (options.push?.foreign) current = subscription('autre-serveur');
    const pushManager = { getSubscription: async () => current, async subscribe(asked) {
      page.subscribed.push({ ...asked });
      if (options.push.refuse) throw new Error('service de notifications absent');
      if (options.push.slow) await new Promise(resolve => { page.answerSubscription = async () => { resolve(); await page.settle(); }; });
      if (current && current.key !== asked.applicationServerKey) throw new Error('déjà abonné avec une autre clé');
      return current ||= subscription(asked.applicationServerKey);
    } };
    const registration = { scope: '/t/', async showNotification(title, opts) { page.notifications.push({ title, ...opts, worker: true, closed: false, close() { this.closed = true; } }); },
      getNotifications: async () => page.notifications.filter(notice => notice.worker && !notice.closed), ...(options.push ? { pushManager } : {}) };
    const ready = mode === 'active' ? Promise.resolve(registration) : new Promise(resolve => { activate = () => resolve(registration); });
    page.activateWorker = () => { activate?.(); };
    return { ready, getRegistration: async () => registration, async register(url, opts) {
      page.workerRegistrations.push([url, { ...opts }]);
      if (mode === 'refused') throw new Error('inscription refusée');
      return registration;
    } };
  })() : null;
  const navigator = {
    ...(worker ? { serviceWorker: worker } : {}),
    ...(options.languages !== undefined ? { languages: options.languages } : { languages: ['fr-FR'] }),
    ...(options.language !== undefined ? { language: options.language } : {}),
    ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}),
    ...(options.standalone !== undefined ? { standalone: options.standalone } : {}),
    ...(options.brave ? { brave: { isBrave: async () => true } } : {}),
    vibrate: pattern => { page.vibrations.push([...pattern]); return true; },
    // options.share en fonction : sa réponse (refus, annulation) suit le partage.
    ...(options.share ? { share: async data => { page.shares.push({ ...data }); if (typeof options.share === 'function') await options.share(data); } } : {}),
    // Page en http sur le Wi-Fi du bar : ni partage ni presse-papiers.
    ...(options.noClipboard ? {} : { clipboard: { writeText: async text => { if (options.clipboardFails) throw new Error('refusé'); page.copies.push(text); } } }),
  };
  // Requêtes média (E6, E7) : seules celles de la page sont simulées, toute
  // autre lève. Réponse de l'essai (fausse par défaut), puis page.setMedia en
  // rejoue le changement, comme un téléphone tourné ou une fenêtre réduite.
  page.media = { '(prefers-reduced-motion: reduce)': !!options.reducedMotion, '(max-height: 599.98px)': !!options.shortScreen,
    '(display-mode: standalone)': !!options.installed };
  const mediaLists = new Map();
  const matchMedia = query => {
    if (!(query in page.media)) throw new Error(`requête média non simulée : ${query}`);
    if (!mediaLists.has(query)) {
      const listeners = [];
      mediaLists.set(query, { media: query, listeners, get matches() { return page.media[query]; },
        addEventListener: (type, listener) => { if (type === 'change') listeners.push(listener); } });
    }
    return mediaLists.get(query);
  };
  page.setMedia = async (query, value) => {
    page.media[query] = value;
    for (const listener of mediaLists.get(query)?.listeners || []) listener({ matches: value, media: query });
    await page.settle();
  };
  const window = {
    isSecureContext: !!options.secure, history, matchMedia,
    scrollTo: position => page.scrolls.push({ ...position }),
    addEventListener: (type, listener) => { windowListeners[type] = listener; },
    focus: () => { page.focusWindow++; },
    // Onglet d'une personne déplacée (C3) : options.openBlocked, comme le
    // navigateur intégré d'une application, rend null.
    open: (url, name) => { page.opened.push([url, name]); return options.openBlocked ? null : {}; },
    ...(options.translations === false ? {} : { CLIENT_TRANSLATIONS: TRANSLATIONS }),
    ...(options.alertsFile === false ? {} : { CLIENT_ALERTS: ALERTS }),
    ...(Notification ? { Notification } : {}),
    ...(options.push ? { PushManager: class {} } : {}),
    ...(AudioContext ? { AudioContext } : {}),
    ...(options.session ? { sessionStorage: options.session } : {}),
  };
  let poll = null;
  const context = {
    document, window, navigator, localStorage, fetch, URLSearchParams, queueMicrotask, console, AbortController, Date: options.clock || Date,
    location: { pathname: options.path || '/t/1/secret', search: options.search || '',
      href: `https://chant.example.test${options.path || '/t/1/secret'}${options.search || ''}`, assign: url => page.assigned.push(url),
      replace: url => page.replaced.push(url), reload: () => { page.reloads++; } },
    // Navigateur sans Intl.Segmenter : la coupe du petit mot se fait par points de code.
    ...(options.noSegmenter ? { Intl: Object.fromEntries(Object.getOwnPropertyNames(Intl).filter(name => name !== 'Segmenter').map(name => [name, Intl[name]])) } : {}),
    setInterval: fn => { poll = fn; return 1; },
    setTimeout: (fn, ms) => { const id = Symbol('minuteur'); page.timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => page.timers.delete(id),
    ...(Notification ? { Notification } : {}),
  };
  // noArrayAt : navigateur d'avant Array.prototype.at (Safari 14, Chrome 85).
  vm.runInNewContext((options.noArrayAt ? 'delete Array.prototype.at;\n' : '') + script, context, { filename: 'client.html' });

  page.$ = id => document.getElementById(id);
  page.node = id => { const node = page.$(id); assert.ok(node, `élément #${id} affiché`); return node; };
  page.settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
  page.poll = async () => { poll(); await page.settle(); };
  // Événement du navigateur reçu par la fenêtre (installation, historique).
  page.fire = async (type, event = {}) => { windowListeners[type](event); await page.settle(); };
  page.dispatch = (target, type, extra = {}) => {
    const event = { type, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
    const results = [];
    const fire = holder => {
      for (const entry of [...(holder.listeners[type] || [])]) {
        if (entry.once) holder.listeners[type] = holder.listeners[type].filter(item => item !== entry);
        results.push(entry.listener(event));
      }
    };
    for (let node = target; node; node = node.parent) fire(node);
    if (target !== document) fire(document);
    return event;
  };
  page.click = async target => {
    assert.ok(target, 'élément à toucher');
    assert.ok(connected(target), 'élément touché encore affiché');
    // Comme un doigt : une action repliée dans le « ⋯ » d'un titre ne se touche pas (E1).
    assert.ok(!target.closest('.song-menu')?.hidden, 'action d’un titre touchée sans déplier son « ⋯ »');
    assert.equal(target.disabled, false, 'élément touché actif');
    page.dispatch(target, 'click');
    await page.settle();
  };
  page.find = (container, selector) => {
    const holder = typeof container === 'string' ? page.node(container) : container;
    const found = holder.querySelector(selector);
    assert.ok(found, `${selector} présent dans #${holder.id || holder.tag}`);
    return found;
  };
  // Action d'un titre (E1) : son « ⋯ » est touché d'abord, comme au doigt.
  page.tap = async (container, selector) => {
    const target = page.find(container, selector);
    const menu = target.closest('.song-menu');
    if (menu?.hidden) await page.click(menu.parent.querySelector('[data-song-more]'));
    return page.click(target);
  };
  page.type = async (id, value) => { const input = page.node(id); input.value = value; page.dispatch(input, 'input'); await page.settle(); };
  page.change = async (id, value) => { const select = page.node(id); select.value = value; page.dispatch(select, 'change'); await page.settle(); };
  page.submit = async id => { const form = page.node(id); const event = page.dispatch(form, 'submit'); assert.equal(event.defaultPrevented, true, 'la page ne se recharge pas'); await page.settle(); };
  page.runTimers = async ms => {
    for (const [id, timer] of [...page.timers]) if (timer.ms === ms) { page.timers.delete(id); timer.fn(); }
    await page.settle();
  };
  page.toast = () => ({ text: page.node('toast').textContent, bad: /\bbad\b/.test(page.node('toast').className),
    warn: /\bwarn\b/.test(page.node('toast').className), hidden: page.node('toast').hidden });
  page.stateRequests = () => page.requests.filter(request => request.url.startsWith('/api/state?'));
  page.sheetOpen = () => page.node('sheet').hidden === false;
  page.sheetHtml = () => page.node('sheetPanel').innerHTML;
  page.tabShown = () => ['table', 'queue', 'catalog'].find(name => page.node(`tab-${name}`).hidden === false);
  return page;
}
async function open(options) {
  const page = boot(options);
  await page.settle();
  return page;
}
// Texte visible d'un bouton : sans ce qui est caché aux lecteurs d'écran (♪ de « ♪ Paroles »).
const visibleText = node => node.tag === '#text' ? node.textContent
  : node.attrs?.['aria-hidden'] === 'true' ? '' : node.children.map(visibleText).join('').trim();
// « ⋯ » du titre `entryId` dans la fiche `personId` : déplié avant de toucher
// l'une de ses actions (E1). Un titre qui n'a qu'une action la garde à sa place.
async function openSongMenu(page, personId, entryId, list = 'r') {
  const card = page.find('peopleList', `[data-person-card="${personId}"]`);
  const toggle = card.querySelectorAll('[data-song-more]').find(node => node.dataset.songMore === `${list}:${personId}:${entryId}`);
  if (!toggle) return null;
  if (toggle.getAttribute('aria-expanded') !== 'true') await page.click(toggle);
  return toggle;
}
// Catalogue : sélections, puis titres de la première, puis un titre.
async function pickCatalogSong(page, index = 0) {
  await page.tap('catalogContent', '[data-category-index="0"]');
  await page.tap('catalogContent', `[data-song-index="${index}"]`);
}

// ================================================================ langue
test('langue : un téléphone en anglais affiche la page en anglais, attributs et bouton EN compris', async () => {
  const page = await open({ languages: ['en-US', 'fr-FR'] });
  assert.equal(page.document.documentElement.lang, 'en');
  assert.equal(page.node('stageLabel').textContent, 'On stage', 'texte fixe traduit');
  assert.equal(page.node('nav-table').textContent, 'My table');
  assert.equal(page.node('searchInput').getAttribute('placeholder'), 'Title or artist', 'attribut traduit');
  assert.equal(page.node('searchClear').getAttribute('aria-label'), 'Clear the search');
  const [fr, en] = page.node('langSwitch').querySelectorAll('[data-lang]');
  assert.equal(fr.getAttribute('aria-pressed'), 'false');
  assert.equal(en.getAttribute('aria-pressed'), 'true', 'le bouton EN est indiqué comme choisi');
  assert.equal(page.document.title, 'Karaoke — my table');
  assert.equal(page.node('conn').textContent, 'Live');
});

test('langue : réglage du téléphone, choix gardé et stockage désactivé', async () => {
  const lang = async options => (await open(options)).document.documentElement.lang;
  assert.equal(await lang({ languages: [], language: 'fr_CA' }), 'fr', 'navigator.language seul, variante fr_CA');
  assert.equal(await lang({ languages: [], language: 'de-DE' }), 'en', 'autre langue : anglais');
  assert.equal(await lang({ languages: [], language: '' }), 'fr', 'aucune langue connue : français');
  assert.equal(await lang({ languages: ['fr'] }), 'fr');
  assert.equal(await lang({ languages: ['en-GB'], storage: { kfLang: 'fr' } }), 'fr', 'le choix FR/EN gardé l’emporte');
  assert.equal(await lang({ languages: ['fr-FR'], storage: { kfLang: 'xx' } }), 'fr', 'valeur gardée inconnue : ignorée');

  // Stockage désactivé (navigation privée stricte) : langue du téléphone, page utilisable.
  const page = await open({ languages: ['en-US'], storageThrows: true, secure: true, notification: { permission: 'granted' }, respond: (url, body, self) => {
    if (url !== '/api/table/person') return undefined;
    self.state.tablePeople.push(person('zoe', 'Zoé', { songs: [{ entryId: 'z1', songId: 5, title: 'Son titre' }] }));
    self.state.managedIds.push('zoe');
    return { id: 'zoe', token: 'jeton-zoe' };
  } });
  assert.equal(page.document.documentElement.lang, 'en');
  assert.equal(page.node('conn').textContent, 'Live', 'l’état est chargé malgré le stockage');
  assert.equal(page.node('alertsToggle').textContent, 'Turn on notifications', 'alertes désactivées par défaut');
  await page.click(page.node('alertsToggle'));
  assert.equal(page.node('alertsToggle').getAttribute('aria-pressed'), 'true', 'les alertes restent actives pendant la visite');
  // Le jeton d'une personne ajoutée reste en mémoire et accompagne ses actions.
  page.node('newName').value = 'Zoé';
  await page.submit('addPersonForm');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person', { table: '1', access: 'secret', name: 'Zoé', noPhone: true }]);
  assert.equal(page.toast().text, 'Zoé was added to the table.', 'confirmation affichée en anglais');
  assert.ok(JSON.parse(page.stateRequests().at(-1).headers['x-person-tokens']).includes('jeton-zoe'), 'jeton présenté au serveur');
  await page.tap('peopleList', '[data-remove-song="z1"]');
  assert.equal(page.posts.at(-1)[1].token, 'jeton-zoe', 'l’action de Zoé porte son jeton');
});

// ================================================================ lien invalide et connexion
// Téléphone resté sur la soirée close, ou lien faux (A2) : « Ce lien ne sert
// plus… », « Lien périmé » sur la carte et dans la pastille, en orange.
function assertInvalidLink(page, { who = 'Lien périmé', conn = 'Lien périmé',
  text = 'Ce lien ne sert plus : la soirée est terminée ou son QR a changé. Scanne le QR de ta table, ou demande un nouveau QR au bar.' } = {}) {
  assert.equal(page.node('fatalBox').hidden, false, 'message « lien périmé » affiché');
  assert.equal(page.node('fatalBox').textContent.trim().replace(/\s+/g, ' '), text);
  for (const tab of ['table', 'queue', 'catalog']) assert.equal(page.node(`tab-${tab}`).hidden, true, `onglet ${tab} masqué`);
  assert.equal(page.document.querySelector('.tabs').hidden, true, 'barre d’onglets masquée');
  assert.equal(page.node('stageWho').textContent, who);
  assert.equal(page.node('stageWhat').textContent, '');
  // Rien de la dernière lecture : ni pochette, ni barre de lecture, ni suite, ni Battle, ni message.
  assert.equal(page.node('stageCover').textContent, '🎤');
  for (const id of ['stageProgress', 'nextBox', 'closingBox', 'battleJoin', 'infoBar']) assert.equal(page.node(id).hidden, true, id);
  assert.doesNotMatch(page.document.title, /^\(|🔴/, 'aucune demande annoncée dans le titre de l’onglet');
  assert.equal(page.node('conn').textContent, conn);
  assert.equal(page.node('conn').className, 'pill warn');
}

// Vu sur l'écran d'un téléphone à la fin d'une soirée jouée sur KaraFun, le 25
// décembre 2026 : sous « Lien périmé », la dernière chanson et « reste 3 min » ;
// au-dessus, un duo accepté dix minutes plus tôt. Relecture : l'heure de
// fermeture du bar restait aussi, et « (1) » dans le titre de l'onglet.
test('soirée close pendant une chanson : rien d’elle ne reste sous « Lien périmé »', async () => {
  let over = false;
  const alice = person('alice', 'Alice', { inbox: [{ id: 'n1', kind: 'songRemoved', at: Date.now(), params: { title: 'Hit' } }],
    invites: [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Slow' } }] });
  const progress = { elapsedSec: 60, durationSec: 240, paused: false, rate: 1 };
  const page = await open({ respond: url => over && url.startsWith('/api/state?') ? DEAD_ACCESS() : undefined,
    state: baseState({ now: Date.now(), tablePeople: [alice], next: { singer: 'Bob', title: 'Autre' }, closing: { at: Date.now() + 3600000 },
      stage: { kind: 'battle', singer: 'Alice', title: 'Hit', artist: 'X', img: 'https://exemple.fr/hit.jpg', progress },
      battle: { phase: 'cooldown', id: 'b1', joinUrl: 'https://exemple.fr/battle' } }) });
  assert.deepEqual([page.node('battleJoin').hidden, page.node('infoBar').hidden, page.node('stageCover').textContent === '🎤'], [false, false, false]);
  assert.deepEqual([page.node('closingBox').hidden, page.document.title], [false, '(1) Karaoké — ma table']);
  page.state.stage.kind = 'song';
  await page.poll();
  assert.equal(page.node('stageProgress').hidden, false);
  over = true;
  await page.poll();
  await page.runTimers(1100);
  assertInvalidLink(page);
});

test('lien invalide : adresse incomplète ou mal encodée, sans appel au serveur', async () => {
  for (const pathname of ['/t/1', '/t/%E0%A4%A/secret']) {
    const page = await open({ path: pathname });
    assertInvalidLink(page);
    assert.equal(page.stateRequests().length, 0, `${pathname} : aucun état demandé`);
    await page.poll();
    assert.equal(page.stateRequests().length, 0, 'pas de rafraîchissement périodique');
  }
  const english = await open({ path: '/t/1', languages: ['en'] });
  assertInvalidLink(english, { who: 'Expired link', conn: 'Expired link', text: 'This link no longer works: the evening is over or its QR code changed. Scan your table’s QR code, or ask the bar for a new one.' });
});

test('lien invalide : refus 403 du serveur, puis plus aucun rafraîchissement', async () => {
  const page = await open({ respond: url => url.startsWith('/api/state?') ? DEAD_ACCESS() : undefined });
  assertInvalidLink(page);
  // Page « En solo » de la soirée close (A2) : même texte, en français et en anglais.
  const refused = url => url.startsWith('/api/state?') ? reply(403, { error: 'Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.', code: 'TABLE_ACCESS' }) : undefined;
  assertInvalidLink(await open({ path: '/t/Comptoir/secret', respond: refused }));
  assertInvalidLink(await open({ path: '/t/Comptoir/secret', respond: refused, languages: ['en'] }), { who: 'Expired link', conn: 'Expired link',
    text: 'This link no longer works: the evening is over or its QR code changed. Scan your table’s QR code, or ask the bar for a new one.' });
  const count = page.stateRequests().length;
  await page.poll();
  page.dispatch(page.document, 'visibilitychange');
  await page.settle();
  assert.equal(page.stateRequests().length, count, 'la page ne redemande plus l’état');
});

// Avant : tout 403 de l'état valait un lien mort. Une règle de proxy, le défi du
// tunnel ou la page d'accueil d'un Wi-Fi coupait la page pour la soirée.
test('403 venu d’ailleurs que du serveur : « Hors ligne », les relevés continuent, rien n’est oublié', async () => {
  let answer = null;
  const tokens = JSON.stringify({ alice: 'jeton-a' });
  const page = await open({ storage: { 'kfPeople:1:secret': tokens }, respond: url => url.startsWith('/api/state?') && answer ? answer : undefined });
  for (const other of [reply(403, {}), reply(403, { error: 'Forbidden' }), reply(403, CUT)]) {
    answer = other;
    await page.poll();
    assert.equal(page.node('conn').textContent, 'Hors ligne');
    assert.equal(page.node('fatalBox').hidden, true, 'pas un lien mort');
    assert.equal(page.node('nav-table').parent.hidden, false, 'onglets gardés');
  }
  answer = null;
  await page.poll();
  assert.equal(page.node('conn').textContent, 'À jour', 'la page reprend seule');
  assert.equal(page.storage.get('kfPeople:1:secret'), tokens);
  assert.ok(page.node('peopleList').querySelector('[data-person-card="alice"]'));
});

// Avant : une réponse 200 illisible valait un état vide. Le téléphone oubliait
// ses chanteurs (jetons effacés) et redemandait un prénom, pour toute la soirée.
test('réponse coupée en route : « Hors ligne », le téléphone garde ses chanteurs', async () => {
  let cut = false;
  const tokens = JSON.stringify({ alice: 'jeton-a' });
  const page = await open({ storage: { 'kfPeople:1:secret': tokens }, respond: url => cut && url.startsWith('/api/') ? reply(200, CUT) : undefined });
  cut = true;
  await page.poll();
  assert.equal(page.node('conn').textContent, 'Hors ligne');
  assert.equal(page.storage.get('kfPeople:1:secret'), tokens, 'jetons gardés');
  assert.ok(page.node('peopleList').querySelector('[data-person-card="alice"]'), 'la fiche reste');
  assert.equal(page.node('joinBox').hidden, true, 'aucun prénom redemandé');
  // Même lecture coupée au catalogue : une panne à réessayer, pas « Aucune sélection ».
  await page.click(page.node('nav-catalog'));
  assert.match(page.node('catalogContent').textContent, /^Connexion perdue : réessaie dans un instant\..*Réessayer/s);
  cut = false;
  await page.poll();
  assert.equal(page.node('conn').textContent, 'À jour');
  // Une action acceptée dont la réponse se perd reste faite : l'état relu la montre.
  const sent = await open({ respond: url => url === '/api/table/song/remove' ? reply(200, CUT) : undefined });
  await sent.tap('peopleList', '[data-remove-song="e1"]');
  assert.equal(sent.toast().bad, false, 'action reçue par le serveur : aucune erreur');
});

// Avant : un relevé partait toutes les 4 s même sans réponse aux précédents, et la
// page restait « À jour » tant que le réseau ne disait rien.
test('réseau muet : un relevé à la fois, abandonné au bout de 12 s, puis « Hors ligne »', async () => {
  let silent = false;
  const page = await open({ respond: url => silent && url.startsWith('/api/state?') ? reply(200, new Promise(() => {})) : undefined });
  const before = page.stateRequests().length;
  silent = true;
  for (let k = 0; k < 5; k++) await page.poll();
  assert.equal(page.stateRequests().length, before + 1, 'les relevés ne s’empilent pas');
  await page.runTimers(12000);
  assert.equal(page.node('conn').textContent, 'Hors ligne');
  silent = false;
  await page.poll();
  assert.equal(page.node('conn').textContent, 'À jour');
  assert.ok(![...page.timers.values()].some(timer => timer.ms === 12000), 'plus aucun minuteur en attente');
});

// Avant : le message restait caché sous une fiche ouverte, et derrière la
// fenêtre de prénom d'une place « En solo ».
test('lien mort : la fiche ouverte et la fenêtre de prénom laissent voir le message', async () => {
  let dead = false;
  const page = await open({ respond: url => dead && url.startsWith('/api/state?') ? DEAD_ACCESS() : undefined });
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-category-index="0"]');
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(page.sheetOpen(), true);
  dead = true;
  await page.poll();
  assert.equal(page.sheetOpen(), false);
  assertInvalidLink(page);
  // Relecture : Retour (Android) ramenait la page de la soirée sous le message. Il la quitte.
  const steps = [];
  for (let press = 0; press < 3; press++) {
    page.history.back();
    await page.settle();
    assertInvalidLink(page);
    steps.push(page.history.index);
  }
  assert.deepEqual(steps, [0, 0, 0], 'un seul appui');
  dead = false;
  const solo = await open({ path: '/t/Comptoir/secret', state: baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true },
    tablePeople: [person('alice', 'Personne 1', { nameRequired: true })] }), respond: url => dead && url.startsWith('/api/state?') ? DEAD_ACCESS() : undefined });
  assert.equal(solo.node('nameGate').hidden, false);
  dead = true;
  await solo.poll();
  assert.equal(solo.node('nameGate').hidden, true);
  assert.equal(solo.node('mainContent').hidden, false);
  assert.notEqual(solo.node('mainContent').inert, true);
  assertInvalidLink(solo);
});

test('connexion perdue : « Hors ligne », puis « À jour » au retour du réseau', async () => {
  let offline = true;
  const page = await open({ respond: url => url.startsWith('/api/state?') && offline ? new TypeError('Failed to fetch') : undefined });
  assert.equal(page.node('conn').textContent, 'Hors ligne');
  assert.equal(page.node('conn').className, 'pill bad');
  assert.equal(page.node('fatalBox').hidden, true, 'une coupure réseau n’est pas un lien invalide');
  offline = false;
  await page.poll();
  assert.equal(page.node('conn').textContent, 'À jour');
  assert.equal(page.node('conn').className, 'pill ok');
  assert.match(page.node('peopleList').innerHTML, /Alice/);
});

test('historique indisponible au chargement : la page fonctionne quand même', async () => {
  const page = await open({ historyThrows: true });
  assert.equal(page.node('conn').textContent, 'À jour');
  assert.match(page.node('peopleList').innerHTML, /Alice/);
});

// ================================================================ jetons
test('ancien jeton unique : repris pour la personne du téléphone puis effacé', async () => {
  const state = baseState({ me: { id: 'alice', name: 'Alice' } });
  const page = await open({ state, storage: { 'kfTok:1:secret': 'jeton-ancien' } });
  assert.deepEqual(JSON.parse(page.stateRequests()[0].headers['x-person-tokens']), ['jeton-ancien'], 'l’ancien jeton est présenté au serveur');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), { alice: 'jeton-ancien' }, 'rangé au nom de la personne');
  assert.equal(page.storage.has('kfTok:1:secret'), false, 'l’ancien format est effacé');
  await page.tap('peopleList', '[data-remove-song="e1"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/song/remove', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1', token: 'jeton-ancien' }],
    'les actions de la personne portent son jeton');
  assert.equal(page.toast().text, 'Chanson retirée de la liste.');
});

test('gestion passée sur un autre téléphone : prévenu, jeton oublié, catalogue sans cible', async () => {
  const state = baseState();
  state.tablePeople.push(person('bob', 'Bob'));
  const page = await open({ state, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) } });
  assert.equal(page.toast().text, 'La gestion de Bob est passée sur un autre téléphone.');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), { alice: 'jeton-a' });
  await page.tap('peopleList', '[data-add-song="alice"]');
  assert.equal(page.node('catalogTarget').textContent, 'Chansons pour Alice.');
  page.state.managedIds = [];
  await page.poll();
  assert.equal(page.toast().text, 'La gestion d’Alice est passée sur un autre téléphone.');
  assert.equal(page.node('catalogTarget').textContent,
    'Explore le catalogue. Pour ajouter un titre, inscris une personne ou reprends sa gestion avec un code.', 'plus de chanteur visé');
});

// Demande du gérant (8 octobre) : voir la durée d'un titre avant de l'ajouter.
test('durée des titres : catalogue, fiche avant l’ajout et « Mes titres »', async () => {
  const page = await open({
    state: baseState({ tablePeople: [person('alice', 'Alice', { songs: [
      { entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duration: 245 },
      { entryId: 'e2', songId: 2, title: 'Sans durée', artist: 'Lui' }] })] }),
    respond: url => url.startsWith('/api/catalog/songs?') ? { songs: [
      { songId: 9, title: 'Tube', artist: 'Groupe', duration: 237 },
      { songId: 10, title: 'Inconnu', artist: 'Personne', duration: null },
      { songId: 11, title: 'Aberrant', artist: 'Erreur', duration: 99999 },
      { songId: 12, title: 'Court', artist: '', duration: 59.6 }], total: 4 } : undefined,
  });
  assert.match(page.node('peopleList').innerHTML, /Moi · 4:05 · prochain titre/, 'durée dans « Mes titres »');
  assert.match(page.node('peopleList').innerHTML, /Lui · à suivre/, 'sans durée connue, rien de plus');
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-category-index="0"]');
  const list = page.node('catalogContent').innerHTML;
  assert.match(list, /Groupe · 3:57/, 'durée à côté de l’artiste');
  assert.match(list, />Personne</, 'durée inconnue : artiste seul');
  assert.doesNotMatch(list, /Erreur ·/, 'durée aberrante ignorée');
  assert.match(list, />1:00</, 'sans artiste : la durée seule, arrondie');
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(page.sheetOpen(), true);
  assert.match(page.sheetHtml(), /Groupe · 3:57/, 'durée dans la fiche, avant l’ajout');
});

// Lot J (8 octobre) : durée maximale réglée au bar, envoyée dans rules.maxSongSec.
test('durée maximale : titre trop long grisé « trop long », fiche avec le message, Battle refusée, traduit', async () => {
  const catalog = [{ songId: 9, title: 'Tube', artist: 'Groupe', duration: 237 },
    { songId: 13, title: 'Épopée', artist: 'Rock', duration: 372 },
    { songId: 10, title: 'Inconnu', artist: 'Personne', duration: null }];
  const respond = url => url.startsWith('/api/catalog/songs?') ? { songs: catalog, total: 3 }
    : url.startsWith('/api/search?') ? catalog : undefined;
  const page = await open({ state: baseState({ rules: { maxSongSec: 300 } }), respond });
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-category-index="0"]');
  const rows = page.node('catalogContent').querySelectorAll('[data-song-index]');
  assert.deepEqual(rows.map(row => row.className), ['song-row', 'song-row too-long', 'song-row'], 'seul le titre trop long est grisé');
  assert.match(page.node('catalogContent').innerHTML, /Rock · 6:12 · trop long/);
  assert.match(page.node('catalogContent').innerHTML, /Groupe · 3:57</, 'un titre normal reste inchangé');
  assert.match(page.node('catalogContent').innerHTML, />Personne</, 'durée inconnue : rien ne change');
  await page.tap('catalogContent', '[data-song-index="1"]');
  assert.equal(page.sheetOpen(), true);
  assert.match(page.sheetHtml(), /Ce titre dure 6:12 : le bar limite les chansons à 5:00\./);
  assert.equal(page.$('appendSong'), null, 'pas de bouton d’ajout pour un titre trop long');
  assert.equal(page.posts.filter(([url]) => url === '/api/table/song').length, 0);
  await page.tap('sheetPanel', '[data-close-sheet]');
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.ok(page.$('appendSong'), 'titre normal : la fiche d’ajout habituelle');
  await page.tap('sheetPanel', '[data-close-sheet]');

  // Proposition de Battle : un créneau ouvre le catalogue, où le titre trop
  // long reste grisé et refusé.
  await page.click(page.node('nav-queue'));
  await page.tap('battleVotes', '[data-battle-propose]');
  await page.tap('battleSelected', '[data-battle-slot="0"]');
  assert.equal(page.tabShown(), 'catalog');
  assert.equal(page.find('catalogContent', '[data-song-index="1"]').className, 'song-row too-long');
  await page.tap('catalogContent', '[data-song-index="1"]');
  assert.match(page.sheetHtml(), /Ce titre dure 6:12 : le bar limite les chansons à 5:00\./);
  await page.tap('sheetPanel', '[data-close-sheet]');
  await page.click(page.node('battlePickDone'));
  assert.equal(page.node('battleSelected').querySelectorAll('[data-battle-remove]').length, 0, 'titre trop long non retenu');

  // En anglais, et sans limite : rien de grisé.
  const english = await open({ state: baseState({ rules: { maxSongSec: 300 } }), respond, languages: ['en'] });
  await english.click(english.node('nav-catalog'));
  await english.tap('catalogContent', '[data-category-index="0"]');
  assert.match(english.node('catalogContent').innerHTML, /Rock · 6:12 · too long/);
  await english.tap('catalogContent', '[data-song-index="1"]');
  assert.match(english.sheetHtml(), /This song lasts 6:12: the bar limits songs to 5:00\./);
  const free = await open({ state: baseState(), respond });
  await free.click(free.node('nav-catalog'));
  await free.tap('catalogContent', '[data-category-index="0"]');
  assert.doesNotMatch(free.node('catalogContent').innerHTML, /trop long/);
  await free.tap('catalogContent', '[data-song-index="1"]');
  assert.ok(free.$('appendSong'), 'option coupée : le titre long s’ajoute comme avant');
});

// ================================================================ catalogue ouvert pour un chanteur
test('catalogue pour un chanteur : cible, duo, et refus pour un chanteur non géré', async () => {
  const state = baseState();
  state.tablePeople.push(person('bob', 'Bob'), person('chloe', 'Chloé'));
  state.managedIds = ['alice', 'bob'];
  const page = await open({ state });
  await page.tap('peopleList', '[data-add-song="alice"]');
  assert.equal(page.tabShown(), 'catalog');
  assert.equal(page.node('catalogTarget').textContent, 'Chansons pour Alice. Tu pourras changer de chanteur avant de valider.');
  assert.deepEqual(page.scrolls.at(-1), { top: 0, behavior: 'smooth' }, 'retour en haut de page');
  assert.equal(page.node('battlePickBar').hidden, true);
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-duet-song="bob"]');
  assert.equal(page.node('catalogTarget').textContent, 'Choisis un titre pour un duo avec Bob.');

  // Garde-fou : un bouton visant une personne gérée par un autre téléphone.
  await page.click(page.node('nav-table'));
  assert.equal(page.node('peopleList').querySelector('[data-person-card="chloe"]'), null, 'Chloé, gérée ailleurs, n’est pas sur la page');
  const stray = new Element(page, 'button', { 'data-add-song': 'chloe' });
  stray.parent = page.node('peopleList');
  page.dispatch(stray, 'click');
  await page.settle();
  assert.deepEqual(page.toast(), { text: 'Ce téléphone ne gère pas ce chanteur.', bad: true, warn: false, hidden: false });
  assert.equal(page.tabShown(), 'table', 'on reste sur « Ma table »');

  const english = await open({ state, languages: ['en'] });
  english.dispatch(Object.assign(new Element(english, 'button', { 'data-duet-song': 'chloe' }), { parent: english.node('peopleList') }), 'click');
  await english.settle();
  assert.equal(english.toast().text, 'This phone doesn’t manage this singer.');
  await english.tap('peopleList', '[data-duet-song="alice"]');
  assert.equal(english.node('catalogTarget').textContent, 'Choose a song for a duet with Alice.');
});

test('catalogue en solo : « Choisir une chanson » ouvre le catalogue pour soi', async () => {
  const state = baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 3 }, soloInvitationReady: false });
  const page = await open({ state, path: '/t/Comptoir/secret' });
  assert.equal(page.node('quickSongBox').hidden, false);
  await page.tap('quickSongActions', '[data-quick-song="alice"]');
  assert.equal(page.tabShown(), 'catalog');
  assert.equal(page.node('catalogTarget').textContent, 'Chansons pour Alice.');
  // Duo depuis son propre téléphone : pas « un duo avec Alice » sur le téléphone d'Alice.
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-duet-song="alice"]');
  assert.equal(page.node('catalogTarget').textContent, 'Choisis le titre de ton duo : tu choisiras ensuite avec qui chanter.');
});

// ================================================================ partenaire de duo
const partners = [
  { id: 'alice', name: 'Alice', tableId: '1', table: 'Table 1' },
  { id: 'marc', name: 'Marc', tableId: '1', table: 'Table 1' },
  { id: 'marc', name: 'Marc', tableId: '1', table: 'Table 1' },
  { id: 'zoe', name: 'Zoé', tableId: '2', table: 'Table 2', guestDuos: 2 },
  { id: 'sam', name: 'Sam', tableId: 'Comptoir', table: '', individual: true, guestDuos: 1 },
];

test('duo : partenaires de la table et des autres tables, invitation ou ajout direct', async () => {
  const page = await open({ respond: (url, body) => {
    if (url.startsWith('/api/duo/partners?')) return partners;
    if (url.startsWith('/api/catalog/songs?')) return { songs: [{ songId: 9, title: 'Tube', artist: 'Groupe', duration: 200 }], total: 1 };
    if (url === '/api/table/duet') return body.partnerId === 'marc' ? { ok: true } : { ok: true, notice: { queued: [{ pos: 3, name: 'Léa' }] } };
    return undefined;
  } });
  await page.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(page);
  assert.ok(page.requests.some(request => request.url === '/api/duo/partners?table=1&access=secret'), 'liste des partenaires demandée');
  assert.equal(page.sheetOpen(), true);
  const sheet = page.sheetHtml();
  assert.match(sheet, /Duo sur « Tube »/);
  assert.match(sheet, /Alice utilise son tour/);
  const select = page.node('duoPartner');
  const own = select.querySelector('optgroup[label="À ma table"]');
  const others = select.querySelector('optgroup[label="Autres tables · invitation à accepter"]');
  assert.deepEqual(own.querySelectorAll('option').map(option => option.textContent), ['Marc · Table 1'], 'Marc une seule fois, jamais soi-même');
  assert.deepEqual(others.querySelectorAll('option').map(option => option.textContent), ['↗ Zoé · Table 2', '↗ Sam'], 'un soliste : son prénom seul');
  assert.equal(select.value, 'marc');
  assert.equal(page.node('sendDuo').textContent, 'Ajouter le duo');
  assert.equal(page.node('duoConsent').textContent, 'Même table : le duo est ajouté directement.');
  assert.equal(page.node('duoPartnerHint').hidden, true);

  await page.change('duoPartner', 'zoe');
  assert.equal(page.node('sendDuo').textContent, 'Envoyer l’invitation');
  assert.equal(page.node('duoConsent').textContent, 'Son téléphone devra accepter l’invitation. Sans réponse avant son tour, Alice chantera seul.',
    'repère : sans réponse, le titre part en solo');
  assert.equal(page.node('duoPartnerHint').hidden, false);
  assert.match(page.node('duoPartnerHint').textContent, /^Zoé a déjà 2 duos prévus\. Trois autres chansons passent entre deux montées sur scène/);
  await page.change('duoPartner', 'sam');
  assert.match(page.node('duoPartnerHint').textContent, /^Sam a déjà 1 duo prévu\./, 'singulier');

  await page.change('duoPartner', 'zoe');
  await page.click(page.node('sendDuo'));
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet', { table: '1', access: 'secret', personId: 'alice', partnerId: 'zoe',
    song: { songId: 9, title: 'Tube', artist: 'Groupe', duration: 200 } }]);
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.tabShown(), 'table', 'retour à « Ma table »');
  const sent = page.toast();
  assert.match(sent.text, /^Invitation de duo envoyée\. ⚠ Quelqu’un l’a aussi prévu plus tard dans la file \(n°3, Léa\)\.$/);
  assert.equal(sent.warn, true, 'titre déjà prévu : avertissement');

  await page.tap('peopleList', '[data-duet-song="alice"]');
  // Le catalogue est resté sur les titres de la sélection.
  await page.tap('catalogContent', '[data-song-index="0"]');
  await page.click(page.node('sendDuo'));
  assert.equal(page.posts.at(-1)[1].partnerId, 'marc');
  assert.deepEqual(page.toast(), { text: 'Duo ajouté à la liste.', bad: false, warn: false, hidden: false });
});

test('duo : refus, liste vide, erreur réseau et erreur du serveur à l’envoi', async () => {
  let mode = 'error';
  const page = await open({ respond: url => {
    if (url.startsWith('/api/duo/partners?')) {
      if (mode === 'error') return reply(503, { error: 'Liste des partenaires indisponible.' });
      if (mode === 'network') return new TypeError('Failed to fetch');
      if (mode === 'alone') return [partners[0]];
      return partners;
    }
    if (url === '/api/table/duet') return reply(409, { error: 'Zoé chante déjà deux fois ce tour-ci.' });
    return undefined;
  } });
  await page.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(page);
  assert.deepEqual(page.toast(), { text: 'Liste des partenaires indisponible.', bad: true, warn: false, hidden: false });
  assert.equal(page.sheetOpen(), false, 'pas de fenêtre vide');
  mode = 'network';
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(page.toast().bad, true);
  // Regression: relecture — le message brut du navigateur, en anglais, n'est plus montré.
  assert.equal(page.toast().text, 'Connexion perdue : réessaie dans un instant.');
  assert.equal(page.sheetOpen(), false);
  mode = 'alone';
  await page.tap('catalogContent', '[data-song-index="0"]');
  // Personne d'autre : la fiche le dit elle-même, sans toast d'erreur par-dessus.
  assert.notEqual(page.toast().text, 'Aucun partenaire disponible pour un duo.');
  assert.equal(page.find('sheetPanel', '[data-duo-alone]').textContent, 'Aucun partenaire disponible pour l’instant.');
  mode = 'ok';
  await page.tap('catalogContent', '[data-song-index="0"]');
  await page.change('duoPartner', 'zoe');
  await page.click(page.node('sendDuo'));
  assert.deepEqual(page.toast(), { text: 'Zoé chante déjà deux fois ce tour-ci.', bad: true, warn: false, hidden: false });
  assert.equal(page.sheetOpen(), true, 'la fenêtre reste ouverte pour choisir quelqu’un d’autre');
  assert.equal(page.node('sendDuo').disabled, false, 'bouton de nouveau utilisable');

  const english = await open({ languages: ['en'], respond: url => url.startsWith('/api/duo/partners?') ? [partners[0]] : undefined });
  await english.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(english);
  assert.equal(english.toast().hidden, true);
  assert.equal(english.find('sheetPanel', '[data-duo-alone]').textContent, 'No one is available for a duet yet.');
});

test('duo depuis la fiche du titre : chanteur choisi parmi plusieurs, « Chanter en duo »', async () => {
  const state = baseState();
  state.tablePeople.push(person('bob', 'Bob'));
  state.managedIds = ['alice', 'bob'];
  const page = await open({ state, respond: url => url.startsWith('/api/duo/partners?') ? partners : undefined });
  await page.click(page.node('nav-catalog'));
  await pickCatalogSong(page);
  assert.equal(page.node('songPerson').tag, 'select', 'deux chanteurs : liste de choix');
  assert.deepEqual(page.node('songPerson').querySelectorAll('option').map(option => option.textContent), ['Alice', 'Bob']);
  assert.equal(page.node('replaceSong').hidden, false, 'Alice a une chanson à remplacer');
  await page.change('songPerson', 'bob');
  assert.equal(page.node('replaceSong').hidden, true, 'Bob n’a rien à remplacer');
  await page.click(page.node('duetSongChoice'));
  assert.match(page.sheetHtml(), /Bob utilise son tour/);
  assert.deepEqual(page.node('duoPartner').querySelectorAll('option').map(option => option.attrs.value), ['alice', 'marc', 'zoe', 'sam'],
    'Alice devient partenaire possible de Bob');
});

// ================================================================ nom et logo du bar
test('nom et logo du bar : en-tête, fenêtre du prénom et onglet ; rien de réglé, l’allure habituelle', async () => {
  const plain = await open();
  assert.equal(plain.node('brandMark').textContent.trim(), '🎤');
  assert.equal(plain.node('barName').hidden, true);
  assert.equal(plain.document.title, 'Karaoké — ma table');

  const page = await open({ state: baseState({ bar: { name: 'Le <b>Bar</b> à Thym', logo: '/logo/0123456789abcdef' } }) });
  const image = page.node('brandMark').querySelector('img');
  assert.deepEqual([image.attrs.src, image.attrs.alt], ['/logo/0123456789abcdef', ''], 'le nom est écrit à côté : l’image reste muette');
  assert.equal(page.node('barName').textContent, 'Le <b>Bar</b> à Thym', 'écrit tel quel');
  assert.equal(page.node('barName').hidden, false);
  assert.equal(page.document.title, 'Le <b>Bar</b> à Thym — karaoké');

  // Réglé ou retiré pendant la soirée : la page suit au relevé suivant.
  page.state.bar = { name: null, logo: '/logo/fedcba9876543210' };
  await page.poll();
  assert.equal(page.node('barName').hidden, true);
  assert.equal(page.node('brandMark').querySelector('img').attrs.alt, 'Logo du bar', 'seul, le logo se lit');
  assert.equal(page.document.title, 'Karaoké — ma table');
  delete page.state.bar;
  await page.poll();
  assert.equal(page.node('brandMark').textContent.trim(), '🎤');

  const english = await open({ languages: ['en'], state: baseState({ bar: { name: 'Le Bar à Thym', logo: null } }) });
  assert.equal(english.document.title, 'Le Bar à Thym — karaoke');
});

// ================================================================ lien de transfert reçu
function transferPage(offer, extra = {}) {
  const state = baseState(extra.state || {});
  return open({ search: '?reprise=LIEN-TEST&utm=affiche', ...extra, state, respond: (url, body, page) => {
    if (url.startsWith('/api/state?')) {
      const data = JSON.parse(JSON.stringify(page.state));
      if (new URLSearchParams(url.split('?')[1]).get('reprise')) data.transferOffer = offer;
      return data;
    }
    return extra.respond?.(url, body, page);
  } });
}

test('transfert reçu : récupérer un chanteur, lien oublié ensuite', async () => {
  const page = await transferPage({ personId: 'bob', name: 'Bob' }, { respond: (url, body, self) => {
    if (url === '/api/table/person/claim') {
      self.state.tablePeople.push(person('bob', 'Bob'));
      self.state.managedIds.push('bob');
      return { id: 'bob', token: 'jeton-bob' };
    }
    return undefined;
  } });
  assert.match(page.stateRequests()[0].url, /reprise=LIEN-TEST/, 'le lien est transmis au serveur');
  assert.equal(page.node('transferBox').hidden, false);
  assert.equal(page.node('transferHeading').textContent, 'Gérer Bob sur ce téléphone');
  assert.match(page.node('transferText').textContent, /choisir les chansons de Bob.*garde ses autres chanteurs\.$/);
  assert.deepEqual(page.node('transferActions').querySelectorAll('button').map(button => button.textContent), ['Récupérer Bob', 'Pas maintenant']);
  await page.tap('transferActions', '[data-transfer-claim]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person/claim', { table: '1', access: 'secret', link: 'LIEN-TEST' }]);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), { bob: 'jeton-bob' });
  assert.equal(page.history.urls.at(-1), '/t/1/secret?utm=affiche', 'le lien disparaît de l’adresse, le reste est gardé');
  const last = page.stateRequests().at(-1);
  assert.doesNotMatch(last.url, /reprise/, 'le lien déjà servi n’est plus envoyé');
  assert.ok(JSON.parse(last.headers['x-person-tokens']).includes('jeton-bob'));
  assert.equal(page.node('transferBox').hidden, true);
  assert.equal(page.toast().text, 'Tu gères maintenant Bob sur ce téléphone.');
  assert.ok(page.find('peopleList', '[data-person-card="bob"]'), 'Bob apparaît parmi les chanteurs du téléphone');
});

test('transfert reçu : lien expiré, déjà géré, « En solo », « Pas maintenant » et refus du serveur', async () => {
  const expired = await transferPage({ invalid: true });
  assert.equal(expired.node('transferHeading').textContent, 'Lien de transfert expiré');
  assert.match(expired.node('transferText').textContent, /^Ce lien a déjà servi ou n’est plus valable\./);
  await expired.tap('transferActions', '[data-transfer-dismiss]');
  assert.equal(expired.node('transferBox').hidden, true, '« Fermer » masque l’encadré');
  assert.equal(expired.history.urls.at(-1), '/t/1/secret?utm=affiche');
  await expired.poll();
  assert.doesNotMatch(expired.stateRequests().at(-1).url, /reprise/);
  assert.equal(expired.node('transferBox').hidden, true, 'il ne revient pas au rafraîchissement suivant');

  // Personne déplacée par le bar depuis la création du lien.
  for (const [table, languages, text] of [
    [{ id: '5', name: 'Table 5', individual: false }, ['fr'], 'Léa est maintenant à Table 5. Demande un nouveau lien à l’autre téléphone, ou au bar.'],
    [{ id: 'Comptoir', name: 'En solo', individual: true }, ['fr'], 'Léa est maintenant en solo. Demande un nouveau lien à l’autre téléphone, ou au bar.'],
    [{ id: '5', name: 'Table 5', individual: false }, ['en'], 'Léa is now at Table 5. Ask for a new link from the other phone, or from the bar.'],
  ]) {
    const moved = await transferPage({ moved: true, name: 'Léa', table }, { languages });
    assert.equal(moved.node('transferText').textContent, text);
    assert.ok(!moved.node('transferActions').querySelector('[data-transfer-claim]'), 'rien à reprendre d’ici');
    assert.ok(moved.node('transferActions').querySelector('[data-transfer-dismiss]'));
  }

  const already = await transferPage({ personId: 'alice', name: 'Alice' });
  assert.equal(already.node('transferHeading').textContent, 'Déjà sur ce téléphone');
  assert.equal(already.node('transferText').textContent, 'Ce téléphone gère déjà les chansons d’Alice. Rien à faire.');
  assert.equal(already.node('transferActions').querySelector('[data-transfer-claim]'), null);

  const solo = await transferPage({ personId: 'bob', name: 'Bob' }, { path: '/t/Comptoir/secret',
    state: { table: { id: 'Comptoir', name: 'En solo', individual: true, count: 2 }, managedIds: [], soloInvitationReady: false } });
  assert.equal(solo.node('transferHeading').textContent, 'Récupérer tes chansons sur ce téléphone');
  assert.match(solo.node('transferText').textContent, /L’autre téléphone perdra cette gestion\.$/);
  assert.equal(solo.find('transferActions', '[data-transfer-claim]').textContent, 'Récupérer mes chansons');

  const english = await transferPage({ personId: 'bob', name: 'Bob' }, { languages: ['en'] });
  assert.equal(english.node('transferHeading').textContent, 'Manage Bob on this phone');

  const later = await transferPage({ personId: 'bob', name: 'Bob' });
  await later.tap('transferActions', '[data-transfer-dismiss]');
  assert.equal(later.node('transferBox').hidden, true, '« Pas maintenant »');
  assert.equal(later.posts.length, 0, 'rien n’est demandé au serveur');

  const refused = await transferPage({ personId: 'bob', name: 'Bob' }, { respond: url =>
    url === '/api/table/person/claim' ? reply(410, { error: 'Ce lien de transfert a expiré.' }) : undefined });
  await refused.tap('transferActions', '[data-transfer-claim]');
  assert.deepEqual(refused.toast(), { text: 'Ce lien de transfert a expiré.', bad: true, warn: false, hidden: false });
  assert.equal(refused.history.urls.length, 0, 'le lien n’est pas oublié après un échec');
  assert.equal(refused.node('transferBox').hidden, false);

  const noLink = await open({ state: baseState({ transferOffer: { personId: 'bob', name: 'Bob' } }) });
  assert.equal(noLink.node('transferBox').hidden, true, 'sans lien dans l’adresse, rien à proposer');
});

// ================================================================ transfert envoyé (QR, lien)
const share = (extra = {}) => ({ url: 'http://192.168.1.20:3000/t/1/secret?reprise=abc', qr: 'data:image/png;base64,QRFAUX',
  code: '4321', linkExpiresAt: Date.now() + 10 * 60000, ...extra });

test('transférer un chanteur : QR code, liens de partage, code, partage et copie', async () => {
  const shared = share();
  const page = await open({ share: true, respond: url => url === '/api/table/person/share' ? shared : undefined });
  await page.tap('peopleList', '[data-share-person="alice"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person/share', { table: '1', access: 'secret', personId: 'alice' }]);
  assert.equal(page.sheetOpen(), true);
  const sheet = page.sheetHtml();
  assert.match(page.find('sheetPanel', 'h3').textContent, /^Changer Alice de téléphone$/);
  assert.equal(page.find('sheetPanel', 'img').attrs.src, 'data:image/png;base64,QRFAUX');
  assert.equal(page.find('sheetPanel', 'img').attrs.alt, 'QR code pour transférer Alice sur un autre téléphone');
  assert.match(sheet, /touche « Récupérer Alice »/);
  const message = `Pour gérer les chansons d’Alice au karaoké (Table 1), ouvre ce lien : ${shared.url}`;
  assert.ok(sheet.includes(`https://wa.me/?text=${encodeURIComponent(message)}`), 'WhatsApp préremplit le lien');
  assert.ok(sheet.includes(`sms:?&body=${encodeURIComponent(message)}`), 'SMS');
  assert.ok(sheet.includes(`mailto:?subject=${encodeURIComponent('Karaoké : Alice')}`), 'e-mail');
  assert.equal(page.node('transferUrl').value, shared.url);
  assert.equal(page.find('sheetPanel', '.share-code').textContent, '4321');
  assert.ok(sheet.includes(`jusqu’à ${timeOf(shared.linkExpiresAt)}`), 'heure limite du lien');
  assert.match(sheet, /Ce lien ne fonctionne que sur le Wi-Fi du bar\./, 'adresse locale : prévenir');
  assert.equal('open' in page.find('sheetPanel', 'details').attrs, false, 'le code reste replié sous le QR');

  await page.click(page.node('shareTransfer'));
  assert.deepEqual(page.shares, [{ title: 'Karaoké', text: 'Pour gérer les chansons d’Alice au karaoké (Table 1), ouvre ce lien :', url: shared.url }]);
  await page.click(page.node('copyTransfer'));
  assert.deepEqual(page.copies, [shared.url]);
  assert.deepEqual(page.toast(), { text: 'Lien copié : colle-le dans ton message.', bad: false, warn: false, hidden: false });
});

test('transférer : copie refusée, lien https sans heure, code seul et « En solo »', async () => {
  const refused = await open({ clipboardFails: true, respond: url => url === '/api/table/person/share' ? share() : undefined });
  await refused.tap('peopleList', '[data-share-person="alice"]');
  assert.equal(refused.$('shareTransfer'), null, 'sans partage natif, pas de bouton « Partager… »');
  await refused.click(refused.node('copyTransfer'));
  assert.equal(refused.node('transferUrl').selected, true, 'le lien est sélectionné pour une copie à la main');
  assert.equal(refused.execCommands, 1);
  assert.deepEqual(refused.toast(), { text: 'Sélectionne le lien ci-dessous pour le copier.', bad: true, warn: false, hidden: false });

  const fallback = await open({ clipboardFails: true, execCopy: true, respond: url => url === '/api/table/person/share' ? share() : undefined });
  await fallback.tap('peopleList', '[data-share-person="alice"]');
  await fallback.click(fallback.node('copyTransfer'));
  assert.equal(fallback.toast().text, 'Lien copié : colle-le dans ton message.', 'copie de secours réussie');

  const secure = await open({ respond: url => url === '/api/table/person/share' ? share({ url: 'https://karaoke.example/t/1/secret?reprise=abc', linkExpiresAt: null }) : undefined });
  await secure.tap('peopleList', '[data-share-person="alice"]');
  assert.doesNotMatch(secure.sheetHtml(), /Wi-Fi du bar/);
  assert.match(secure.sheetHtml(), /QR code et lien valables une seule fois\. Ne les envoie qu’à la personne concernée\./);

  const codeOnly = await open({ respond: url => url === '/api/table/person/share' ? { code: '9876' } : undefined });
  await codeOnly.tap('peopleList', '[data-share-person="alice"]');
  assert.equal(codeOnly.node('sheetPanel').querySelector('img'), null, 'pas de QR sans lien');
  assert.equal('open' in codeOnly.find('sheetPanel', 'details').attrs, true, 'le code est déplié');
  assert.equal(codeOnly.find('sheetPanel', '.share-code').textContent, '9876');
  assert.match(codeOnly.sheetHtml(), /ouvre le QR code de la table, touche « Voir toute la table », puis « C’est moi » à côté du prénom Alice/);

  const state = baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 2 } });
  const solo = await open({ state, path: '/t/Comptoir/secret', respond: url => url === '/api/table/person/share' ? share() : undefined });
  await solo.tap('peopleList', '[data-share-person="alice"]');
  assert.equal(solo.find('sheetPanel', 'h3').textContent, 'Changer de téléphone');
  assert.ok(solo.sheetHtml().includes(encodeURIComponent('Lien pour récupérer mes chansons du karaoké sur ce téléphone :')));
  assert.match(solo.sheetHtml(), /ouvre le QR que te montre le bar \(si la page demande un prénom, touche d’abord « Déjà inscrit\u00a0\? J’ai un code »\), touche « Je suis Alice »/);
  assert.doesNotMatch(solo.sheetHtml(), /En solo/, 'le groupe n’est jamais nommé');
});

// ================================================================ alertes
// Stockage de l'onglet (sessionStorage) partagé entre deux chargements.
function sessionMap(entries = {}) {
  const map = new Map(Object.entries(entries));
  return { map, getItem: key => map.has(key) ? map.get(key) : null, setItem: (key, value) => map.set(key, String(value)) };
}
// L'horloge de la page avance de `ms` pendant `work`.
async function later(ms, work) {
  const realNow = Date.now;
  Date.now = () => realNow() + ms;
  try { return await work(); } finally { Date.now = realNow; }
}
const ACTION_BUZZ = [200, 100, 200, 100, 400];

test('alertes : son et vibration actifs par défaut, notifications du navigateur au choix', async () => {
  const page = await open({ secure: true, hidden: true, notification: { permission: 'default', grant: 'granted' }, audio: { state: 'suspended' } });
  assert.equal(page.node('signalsBox').hidden, false, 'réglage en haut de « Ma table »');
  assert.equal(page.node('signalsToggle').textContent, '🔔 Son et vibration : activés');
  assert.equal(page.node('signalsToggle').getAttribute('aria-pressed'), 'true');
  assert.equal(page.node('alertsToggle').textContent, 'Activer les notifications');
  // E2 : une seule ligne, que les notifications soient possibles ou non.
  assert.equal(page.node('alertsHelp').textContent, 'Garde cette page ouverte : les demandes de duo et l’annonce de ton passage s’affichent ici.');

  page.state.tablePeople[0].needConfirm = true;
  await page.poll();
  assert.deepEqual(page.vibrations, [ACTION_BUZZ], 'longue vibration sans rien activer');
  assert.deepEqual(page.audio.oscillators.map(note => [note.frequency.value, note.startAt]), [[660, 10], [880, 10.18]], 'deux notes');
  assert.equal(page.audio.toSpeaker, 2);
  assert.equal(page.notifications.length, 0, 'notifications du navigateur : seulement sur demande');

  await page.click(page.node('alertsToggle'));
  assert.equal(page.permissionRequests, 1, 'autorisation du navigateur demandée');
  assert.equal(page.storage.get('kfAlerts'), '1');
  assert.equal(page.node('alertsToggle').textContent, 'Désactiver les notifications');
  assert.equal(page.toast().text, 'Notifications activées tant que la page reste ouverte.');

  page.state.tablePeople[0].invites = [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }];
  await page.poll();
  const [notice] = page.notifications;
  assert.deepEqual([notice.title, notice.body, notice.tag], ['Zoé propose un duo à Alice', 'Sur « Hit ». Réponds avant le tour de Zoé.', 'invite:alice:x1-1']);
  assert.equal(page.vibrations.length, 2);
  notice.onclick();
  assert.equal(page.focusWindow, 1);
  assert.equal(notice.closed, true);
  await page.poll();
  assert.equal(page.vibrations.length, 2, 'la même demande ne vibre pas deux fois');

  // Page visible, demande sans réponse : le son revient toutes les 20 s.
  page.document.hidden = false;
  await page.poll();
  assert.equal(page.audio.oscillators.length, 4, 'pas avant 20 s');
  await later(21000, () => page.poll());
  assert.equal(page.audio.oscillators.length, 6, 'rappel sonore');
  assert.equal(page.vibrations.length, 2, 'le rappel ne vibre pas');

  await page.click(page.node('signalsToggle'));
  assert.equal(page.storage.get('kfSignals:1:secret'), '0');
  assert.equal(page.node('signalsToggle').textContent, '🔕 Son et vibration : coupés');
  assert.equal(page.toast().text, 'Son et vibration coupés.');
  page.state.tablePeople[0].invites.push({ entryId: 'x2', fromName: 'Marc', song: { title: 'Autre' } });
  await page.poll();
  assert.equal(page.vibrations.length, 2, 'son et vibration coupés');
  await later(60000, () => page.poll());
  assert.equal(page.audio.oscillators.length, 6, 'ni rappel sonore');
  await page.click(page.node('signalsToggle'));
  assert.equal(page.toast().text, 'Son et vibration activés.');
  assert.deepEqual(page.vibrations.at(-1), [120], 'courte vibration pour essayer');
  await page.click(page.node('alertsToggle'));
  assert.equal(page.toast().text, 'Notifications du navigateur désactivées.');
  assert.equal(page.storage.get('kfAlerts'), '0');
});

test('alertes : son débloqué au premier toucher, choix coupé gardé, échecs silencieux', async () => {
  const plain = await open({ audio: {} });
  assert.equal(plain.node('alertsToggle').hidden, true, 'sans HTTPS : pas de bouton de notification');
  assert.equal(plain.node('alertsHelp').textContent, 'Garde cette page ouverte : les demandes de duo et l’annonce de ton passage s’affichent ici.', 'la même ligne sans notifications (E2)');
  plain.dispatch(plain.document, 'pointerdown');
  plain.dispatch(plain.document, 'pointerdown');
  assert.equal(plain.audio.contexts, 1, 'le premier toucher prépare le son, sans réglage');
  const refused = await open({ audio: { refuse: true } });
  assert.doesNotThrow(() => refused.dispatch(refused.document, 'pointerdown'), 'son interdit : aucune erreur');

  const quiet = await open({ audio: {}, storage: { 'kfSignals:1:secret': '0' } });
  assert.equal(quiet.node('signalsToggle').getAttribute('aria-pressed'), 'false');
  quiet.state.tablePeople[0].needConfirm = true;
  await quiet.poll();
  assert.equal(quiet.node('attention').hidden, false, 'la demande s’affiche quand même');
  assert.deepEqual([quiet.vibrations.length, quiet.audio.oscillators.length], [0, 0]);

  // Son bloqué, notifications refusées par le navigateur : la page continue.
  const broken = await open({ secure: true, hidden: true, audio: { fail: true }, notification: { permission: 'granted', throws: true },
    storage: { kfAlerts: '1' } });
  broken.state.tablePeople[0].needConfirm = true;
  broken.state.tablePeople[0].invites = [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }];
  await broken.poll();
  assert.equal(broken.node('attention').hidden, false);
  assert.equal(broken.notifications.length, 0);
  assert.deepEqual(broken.vibrations, [ACTION_BUZZ], 'une seule alerte pour deux demandes arrivées ensemble');

  const denied = await open({ secure: true, notification: { permission: 'default', grant: 'denied' } });
  await denied.click(denied.node('alertsToggle'));
  assert.deepEqual(denied.toast(), { text: 'Le navigateur refuse ses notifications : le son et la vibration restent actifs.', bad: true, warn: false, hidden: false });
});

// ================================================================ notifications du téléphone (demande du 25 décembre 2026)
// Téléphone d'Alice, page à l'écran, notifications permises. `subscriptions` :
// ce que le serveur a reçu ; `header` : ce que le dernier relevé lui dit.
async function alertsPage({ sent = true, ...options } = {}) {
  const page = await open({ secure: true, push: {}, serviceWorker: 'active', notification: { permission: 'granted' }, session: sessionMap(),
    respond: url => url === '/api/table/alerts/key' ? { key: 'cle-du-serveur' } : url === '/api/table/alerts' ? { id: 'abonne-1', sent } : undefined,
    ...options, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a' }), ...options.storage } });
  return { page, subscriptions: () => page.posts.filter(([url]) => url === '/api/table/alerts').map(([, body]) => body),
    header: () => JSON.parse(page.stateRequests().at(-1).headers['x-alerts'] || 'null'),
    hide: async hidden => { page.document.hidden = hidden; page.dispatch(page.document, 'visibilitychange'); await page.settle(); } };
}
const ON = { kfAlerts: '1' };
const invited = (page, entryId = 'x1') => { page.state.tablePeople[0].invites = [{ entryId, fromId: 'zoe', fromName: 'Zoé', song: { title: 'Hit' } }]; };

test('notifications : un geste abonne le téléphone au serveur, qui notifie à la place de la page endormie', async () => {
  const { page, subscriptions, header, hide } = await alertsPage({ notification: { permission: 'default', grant: 'granted' } });
  page.state.now = Date.now() + 3600000; // horloge du téléphone en retard d'une heure
  await hide(true);
  await hide(false);
  assert.deepEqual([subscriptions(), header()], [[], null], 'rien sans son accord');
  await page.click(page.node('alertsToggle'));
  assert.equal(page.permissionRequests, 1);
  assert.deepEqual(page.subscribed, [{ userVisibleOnly: true, applicationServerKey: 'cle-du-serveur' }]);
  assert.deepEqual(subscriptions(), [{ table: '1', access: 'secret', personId: 'alice', token: 'jeton-a', subscription: SUBSCRIPTION, lang: 'fr', hello: true }]);
  assert.equal(page.toast().text, 'Notifications activées, même téléphone verrouillé.');
  assert.deepEqual(header(), { id: 'abonne-1', lang: 'fr', got: page.state.now, later: {} });
  assert.equal(page.node('alertsHelp').textContent, 'Garde cette page ouverte : les demandes de duo et l’annonce de ton passage s’affichent ici.');
  page.state.alerts = true;
  await page.poll();
  assert.equal(page.node('alertsHelp').textContent, 'Tu peux verrouiller ton téléphone : duos, Battle et ton passage arrivent en notification.');

  // « Plus tard », à l'heure du serveur ; puis la page se cache et le dit aussitôt.
  invited(page);
  page.state.now++;
  await page.poll();
  await page.tap('attentionChoices', '[data-attn="later"]');
  const before = page.stateRequests().length;
  await hide(true);
  const [leaving, ...more] = page.stateRequests().slice(before);
  assert.deepEqual([more.length, leaving.keepalive, leaving.headers['x-page-visible'], header().got], [0, true, '0', page.state.now]);
  assert.ok(Math.abs(header().later['invite:alice:x1'] - (page.state.now + 60000)) < 2000, 'une minute, à l’horloge du serveur');
  // Encore vivante, elle se tait ; la vue qu'elle n'a pas montrée n'est pas dite montrée.
  const seen = page.state.now;
  invited(page, 'x2');
  page.state.now += 4000;
  await page.poll();
  await page.poll();
  assert.deepEqual([page.notifications.length, header().got], [0, seen]);
  // Les envois du serveur échouent : elle reprend la main.
  page.state.alerts = false;
  invited(page, 'x3');
  await page.poll();
  assert.deepEqual(page.notifications.map(({ title, tag }) => [title, tag]), [['Zoé propose un duo à Alice', 'invite:alice:x3-1']]);
});

test('notifications : page rouverte, celles de sa table s’en vont ; coupées, le téléphone est désabonné', async () => {
  const { page, header, hide } = await alertsPage({ storage: ON });
  await hide(true);
  const notice = tag => { const item = { tag, worker: true, closed: false, close() { this.closed = true; } }; page.notifications.push(item); return item; };
  const notices = [notice('invite:alice:x1-1'), notice('invite:bob:x1-2')];
  await hide(false);
  assert.deepEqual(notices.map(({ closed }) => closed), [true, false], 'l’autre table garde les siennes');
  await page.click(page.node('alertsToggle'));
  assert.equal(page.toast().text, 'Notifications du navigateur désactivées.');
  await page.poll();
  assert.deepEqual([page.unsubscribed, header(), page.storage.get('kfAlerts')], [1, null, '0']);
});

// Le même QR scanné deux fois : le choix vaut pour le téléphone, pas pour l'onglet.
test('notifications coupées ou activées dans un autre onglet : celui-ci suit, au lieu de les rallumer', async () => {
  const { page, subscriptions, header } = await alertsPage({ storage: ON });
  const button = () => page.node('alertsToggle').textContent;
  assert.deepEqual([subscriptions().length, button()], [1, 'Désactiver les notifications']);
  page.storage.set('kfAlerts', '0');
  await later(61000, () => page.poll());
  assert.deepEqual([subscriptions().length, header(), button()], [1, null, 'Activer les notifications']);
  page.storage.set('kfAlerts', '1');
  await later(130000, () => page.poll());
  assert.deepEqual([subscriptions().length, header()?.id, button()], [2, 'abonne-1', 'Désactiver les notifications']);

  const before = await alertsPage();
  before.page.storage.set('kfAlerts', '1');
  await before.page.poll();
  assert.deepEqual([before.header()?.id, before.page.workerRegistrations.length], ['abonne-1', 1], 'ouvert avant l’activation : il dit au serveur ce qu’il montre');
});

test('notifications : choix gardé, le téléphone se réabonne sans rien demander quand le serveur ne le connaît pas, une fois par minute', async () => {
  const { page, subscriptions, header } = await alertsPage({ storage: ON });
  assert.deepEqual(subscriptions().map(({ hello }) => hello), [false], 'nouvelle page ou nouvelle soirée : sans message de confirmation');
  assert.equal(page.toast().hidden, true);
  assert.equal(header().id, 'abonne-1', 'suivi aussitôt');
  await later(50000, () => page.poll());
  assert.equal(subscriptions().length, 1);
  await later(61000, () => page.poll());
  assert.equal(subscriptions().length, 2);
  page.state.alerts = true;
  await later(200000, () => page.poll());
  assert.equal(subscriptions().length, 2, 'connu : plus rien à redire');
  // Page suivante : elle donne son numéro dès son premier relevé, et renouvelle
  // une fois l'abonnement : le navigateur a pu en changer.
  const known = { ...ON, kfAlertsId: page.storage.get('kfAlertsId') };
  const next = await alertsPage({ storage: known, state: baseState({ alerts: true }) });
  assert.equal(JSON.parse(next.page.stateRequests()[0].headers['x-alerts']).id, 'abonne-1');
  await next.page.poll();
  assert.equal(next.subscriptions().length, 1);
  const blocked = await alertsPage({ storage: known, notification: { permission: 'denied' } });
  assert.deepEqual([blocked.subscriptions(), blocked.header()], [[], null], 'refusées depuis dans les réglages du navigateur');
  // Personne sur ce téléphone, ou page sans notifications possibles : rien.
  for (const options of [{ state: baseState({ managedIds: [] }) }, { push: undefined }, { notification: { permission: 'denied' } }, { serviceWorker: undefined }]) {
    assert.deepEqual((await alertsPage({ storage: ON, ...options })).subscriptions(), [], JSON.stringify(options));
  }
});

test('notifications : abonné ailleurs avec une autre clé, il recommence ; service absent ou muet, la page ouverte suffit et le dit', async () => {
  const moved = await alertsPage({ storage: ON, push: { foreign: true } });
  assert.deepEqual([moved.page.unsubscribed, moved.page.subscribed.length, moved.subscriptions().length], [1, 2, 1]);
  for (const options of [{ push: { refuse: true } }, { sent: false }]) {
    const { page, hide } = await alertsPage({ notification: { permission: 'default', grant: 'granted' }, ...options });
    await page.click(page.node('alertsToggle'));
    assert.deepEqual([page.toast().text, page.toast().bad], ['Notifications activées tant que la page reste ouverte.', false], JSON.stringify(options));
    await hide(true);
    invited(page);
    await page.poll();
    assert.equal(page.notifications.length, 1, 'elle notifie elle-même');
  }
});

test('notifications : service lent, la personne n’attend pas devant un bouton grisé et l’abonnement se finit seul ; coupées entre-temps, il est rendu', async () => {
  const slow = async options => {
    const phone = await alertsPage({ notification: { permission: 'default', grant: 'granted' }, push: { slow: true }, ...options });
    await phone.page.click(phone.page.node('alertsToggle'));
    assert.deepEqual([phone.page.node('alertsToggle').disabled, phone.page.toast().text], [true, 'Activation en cours…']);
    await phone.page.runTimers(10000);
    assert.deepEqual([phone.page.node('alertsToggle').disabled, phone.page.toast().text], [false, 'Notifications activées tant que la page reste ouverte.']);
    return phone;
  };
  const { page, subscriptions, header } = await slow();
  await page.answerSubscription();
  assert.deepEqual(subscriptions().map(({ hello }) => hello), [true], 'la confirmation part quand même');
  assert.equal(header().id, 'abonne-1', 'le serveur suit la page aussitôt, sans attendre le relevé suivant');

  const off = await slow();
  await off.page.click(off.page.node('alertsToggle'));
  await off.page.answerSubscription();
  await off.page.poll();
  assert.deepEqual([off.page.unsubscribed, off.subscriptions(), off.header()], [1, [], null]);

  // Service worker long à s'installer (Wi-Fi du bar chargé) : même attente.
  const late = await slow({ push: {}, serviceWorker: 'pending' });
  late.page.activateWorker();
  await late.page.settle();
  assert.equal(late.subscriptions().length, 1);
});

// Sur iPhone, seule l'icône de l'écran d'accueil notifie. Page ouverte dans
// `name` : la fin du nom qu'un navigateur se donne.
const IN_SAFARI = 'Version/18.5 Mobile/15E148 Safari/604.1';
const IN_CHROME = 'CriOS/138.0.7204.119 Mobile/15E148 Safari/604.1';
const iPhone = (name = IN_SAFARI, version = '18_5') => ({ secure: true, standalone: false,
  userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${name}` });
const SUITE = 'CODE-DE-SUITE';
const toSafari = page => page.posts.filter(([url]) => url === '/api/table/phone/link').map(([, body]) => body);

test('iPhone : la fiche montre les gestes où le navigateur pose l’icône, mène à Safari où il ne la pose pas ; rien où elle ne retrouverait pas la personne', async () => {
  const brave = { brave: true }; // il se fait passer pour Safari
  const iPad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
  for (const [options, expected, why] of [[iPhone(), 'guide', 'Safari'], [iPhone(IN_SAFARI, '17_2_1'), 'guide', 'iOS 17.2'], [{ ...iPhone(), userAgent: iPad }, 'guide', 'iPad'],
    [iPhone(IN_CHROME), 'guide', 'Chrome'], [iPhone('FxiOS/140.0 Mobile/15E148 Safari/605.1.15'), 'guide', 'Firefox'],
    [iPhone('Version/18.0 EdgiOS/138.0.3351.65 Mobile/15E148 Safari/604.1'), 'guide', 'Edge'],
    [{ ...iPhone(), ...brave }, 'safari', 'Brave'], [iPhone(`${IN_SAFARI} OPT/5.4.1`), 'safari', 'Opera'], [iPhone('GSA/375.0 Mobile/15E148 Safari/604.1'), 'safari', 'application Google'],
    [iPhone('Version/18.5 Mobile/15E148 DuckDuckGo/7 Safari/605.1.15'), 'safari', 'DuckDuckGo'],
    [iPhone('Mobile/15E148 Snapchat/13.40.0.40 (like Safari/8621.2.5, panda)'), 'safari', 'Snapchat'], [iPhone('Mobile/15E148'), 'safari', 'page d’une application'],
    [iPhone(IN_SAFARI, '17_1'), null, 'iOS 17.1'], [{ ...iPhone(IN_SAFARI, '16_7'), ...brave }, null, 'Brave, iOS 16'], [{ ...iPhone(), secure: false }, null, 'page en http'],
    [{ ...iPhone(), standalone: undefined }, null, 'autre téléphone'], [{ ...iPhone(), standalone: true, notification: { permission: 'denied' } }, null, 'refusées dans l’icône']]) {
    const page = await open({ respond: url => url === '/api/table/phone/link' ? { code: SUITE } : undefined, ...options });
    if (!page.node('alertsToggle').hidden) await page.click(page.node('alertsToggle'));
    assert.equal(appStep(page), expected, why);
  }

  // D'office après une chanson, puis à la demande.
  for (const [name, menu] of [[IN_SAFARI, 'dans le menu à côté de l’adresse.'], [IN_CHROME, 'dans le menu du navigateur.']]) {
    const page = await open(iPhone(name));
    await page.runTimers(2500);
    for (const open of [() => {}, () => page.click(page.node('alertsToggle'))]) {
      await open();
      assert.equal(appStep(page), 'guide');
      const [share, ...others] = page.node('sheetPanel').querySelectorAll('li');
      assert.ok(share.textContent.endsWith(menu), share.textContent);
      assert.equal(others.length, 2);
      await page.tap('sheetPanel', '.btn.primary');
      assert.equal(page.sheetOpen(), false);
    }
    assert.deepEqual([page.storage.has('kfAlerts'), toSafari(page)], [false, []], 'le choix se fait dans l’icône');
  }
});

// Essai du gérant du 25 décembre 2026 : inscrit dans Brave, qui ne pose pas
// l'icône, il a rouvert le lien dans Safari ; son prénom y était déjà pris.
test('iPhone, Brave : la fiche ouvre Safari avec la place de la personne ; il ne vient pas, le lien se copie ; au retour, elle est refermée', async () => {
  let answer = { code: SUITE };
  const brave = { ...iPhone(), brave: true, storage: { 'kfPeople:1:secret': '{"alice":"jeton-a"}' }, respond: url => url === '/api/table/phone/link' ? answer : undefined };
  const page = await open(brave);
  await page.runTimers(2500);
  const link = `https://chant.example.test/t/1/secret?suite=${SUITE}`;
  assert.deepEqual([appStep(page), page.node('toSafari').getAttribute('href'), page.node('safariStuck').hidden], ['safari', `x-safari-${link}`, true]);
  // Téléphone verrouillé avant qu'elle l'ait lue : proposée une fois, elle reste.
  page.dispatch(page.document, 'visibilitychange');
  await page.settle();
  assert.equal(appStep(page), 'safari');
  await page.click(page.node('toSafari'));
  await page.runTimers(3000);
  assert.equal(page.node('safariStuck').hidden, false, 'toujours là : Safari ne s’est pas ouvert');
  await page.tap('sheetPanel', '[data-app="copy"]');
  assert.deepEqual([page.copies, page.toast().text, appStep(page)], [[link], 'Lien copié : colle-le dans Safari.', 'safari']);
  // Revenue de Safari : le lien a servi, le prochain sera neuf.
  await page.click(page.node('toSafari'));
  page.dispatch(page.document, 'visibilitychange');
  await page.runTimers(3000);
  assert.equal(page.sheetOpen(), false);
  await page.poll();
  await page.runTimers(2500);
  assert.deepEqual([page.sheetOpen(), toSafari(page)], [false, [{ table: '1', access: 'secret', tokens: ['jeton-a'] }]], 'proposée une fois');
  await page.click(page.node('alertsToggle'));
  assert.deepEqual([appStep(page), toSafari(page).length], ['safari', 2]);
  await page.tap('sheetPanel', '[data-app="copy"]');
  page.dispatch(page.document, 'visibilitychange');
  await page.settle();
  assert.equal(page.sheetOpen(), false, 'lien copié : pris aussi');

  const stuck = await open({ ...brave, clipboardFails: true });
  await stuck.click(stuck.node('alertsToggle'));
  await stuck.tap('sheetPanel', '[data-app="copy"]');
  assert.deepEqual([stuck.toast().text, stuck.toast().bad], ['Ce navigateur refuse la copie.', true]);

  // Sans lien, rien ne s'ouvre d'office : le réseau revenu, elle réessaie ; le
  // serveur ne peut pas en donner (témoins refusés, en solo), elle n'insiste pas.
  for (const [failure, asked] of [[new Error('coupé'), 2], [reply(400, { error: 'Ce navigateur ne garde pas ta place.' }), 1]]) {
    answer = failure;
    const alone = await open(brave);
    for (let i = 0; i < 2; i++) { await alone.runTimers(2500); await alone.poll(); }
    assert.deepEqual([alone.sheetOpen(), alone.node('toast').hidden, toSafari(alone).length], [false, true, asked]);
    await alone.click(alone.node('alertsToggle'));
    assert.deepEqual([alone.sheetOpen(), alone.toast().bad], [false, true], 'à la demande : la raison');
  }
  // Partie ailleurs pendant que le lien se prépare : la fiche attend.
  let send;
  answer = new Promise(resolve => { send = () => resolve({ code: SUITE }); });
  const away = await open(brave);
  await away.runTimers(2500);
  await away.click(away.node('nav-catalog'));
  send();
  await away.settle();
  assert.equal(away.sheetOpen(), false);
});

test('« Continuer dans Safari » : la place suit et les gestes s’affichent aussitôt ; restée là-bas, la page dit pourquoi', async () => {
  const search = `?suite=${SUITE}`;
  const restored = baseState({ restored: [{ id: 'alice', token: 'jeton-a' }], phoneLink: { names: ['Alice'] } });
  const page = await open({ ...iPhone(), search, state: restored });
  const asked = () => new URLSearchParams(page.stateRequests().at(-1).url.split('?')[1]).get('suite');
  assert.deepEqual([asked(), page.history.urls.at(-1), appStep(page)], [SUITE, '/t/1/secret', 'guide']);
  assert.deepEqual([page.storage.get('kfPeople:1:secret'), page.toast().text], ['{"alice":"jeton-a"}', 'Ta place et tes chansons sont bien ici, Alice.']);
  await page.tap('sheetPanel', '.btn.primary');
  delete page.state.restored;
  await page.poll();
  await page.runTimers(2500);
  assert.deepEqual([asked(), page.sheetOpen()], [null, false], 'une fois');

  // Android ou ordinateur, lien collé là : les notifications, sans détour ; déjà
  // actives, rien. Dans l'icône, dont l'adresse garde le lien, seule la règle
  // « une fois par soirée » joue : pas à chaque ouverture.
  const elsewhere = async options => appStep((await alertsPage({ ...UNASKED, search, state: restored, ...options })).page);
  assert.deepEqual([await elsewhere(), await elsewhere({ notification: { permission: 'granted' }, storage: ON }), await elsewhere({ standalone: true })], ['alerts', null, null]);
  const moved = await open({ ...iPhone(), search, state: baseState({ managedIds: [], phoneLink: { names: ['Alice'] }, place: '/t/2/autre' }) });
  assert.deepEqual([moved.replaced, moved.sheetOpen()], [['/t/2/autre'], false], 'changée de table entre-temps');
  // Une demande attend déjà Alice : elle passe devant, les gestes viennent après.
  const alice = person('alice', 'Alice', { invites: [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }] });
  const busy = await open({ ...iPhone(), search, state: { ...restored, tablePeople: [alice] },
    respond: url => url === '/api/table/duet/answer' ? (alice.invites = [], { ok: true }) : undefined });
  assert.deepEqual([busy.node('attention').hidden, busy.node('sheet').inert], [false, true]);
  await busy.tap('attentionChoices', 'button');
  assert.deepEqual([busy.node('attention').hidden, busy.node('sheet').inert, appStep(busy)], [true, false, 'guide']);

  // Une lecture à la fois : de deux réponses croisées, ce navigateur garderait
  // les témoins de l'une, et le serveur ceux de l'autre. Coupée, elle repart.
  let answer = null;
  const slow = await open({ ...iPhone(), search, respond: url => url.startsWith('/api/state?') && !answer
    ? new Promise((_, reject) => { answer = () => reject(new Error('coupé')); }) : undefined, state: restored });
  slow.dispatch(slow.document, 'visibilitychange');
  await slow.settle();
  assert.equal(slow.stateRequests().length, 1);
  answer();
  await slow.settle();
  await slow.poll();
  assert.deepEqual([slow.stateRequests().map(({ url }) => url.includes(SUITE)), appStep(slow)], [[true, true], 'guide']);

  const lost = await open({ ...iPhone(), search, state: baseState({ managedIds: [], phoneLink: { lost: true } }) });
  const card = () => [lost.node('transferBox').hidden, lost.node('transferHeading').textContent];
  assert.deepEqual([...card(), appStep(lost)], [false, 'Ta place est restée dans l’autre navigateur', null]);
  assert.match(lost.node('transferText').textContent, /ne sert qu’une fois.*« Activer les notifications »/);
  delete lost.state.phoneLink;
  await lost.poll();
  assert.equal(card()[0], false, 'elle reste, le temps de la lire');
  lost.state.managedIds = ['alice'];
  await lost.poll();
  assert.equal(card()[0], true, 'inscrite ici : plus rien à dire');
  lost.state.managedIds = [];
  await lost.poll();
  await lost.tap('transferActions', '[data-transfer-dismiss]');
  await lost.poll();
  assert.equal(card()[0], true);

  // Safari est déjà pris par quelqu'un d'autre : rien n'est annoncé, rien ne s'installe.
  const taken = await open({ ...iPhone(), search, state: baseState({ phoneLink: { kept: ['Alice', 'Bob'] } }) });
  assert.deepEqual([taken.node('toast').hidden, taken.sheetOpen(), taken.node('transferHeading').textContent, taken.node('transferText').textContent],
    [true, false, 'Ta place est restée dans l’autre navigateur', 'Ce navigateur gère déjà Alice et Bob ce soir. Continue dans l’autre, ou vois avec le bar.']);
  delete taken.state.phoneLink;
  await taken.poll();
  assert.equal(taken.node('transferBox').hidden, false);
  await taken.tap('transferActions', '[data-transfer-dismiss]');
  assert.equal(taken.node('transferBox').hidden, true);
  // Et inscrit à une autre table : la page le dit au lieu d'y aller.
  const elsewhereTaken = await open({ ...iPhone(), search, state: baseState({ managedIds: [], phoneLink: { kept: ['Bob'] }, place: '/t/2/autre' }) });
  assert.deepEqual([elsewhereTaken.replaced, elsewhereTaken.node('transferBox').hidden], [[], false]);
  // Icône dont l'adresse garde ce lien, mort depuis : elle s'ouvre comme d'habitude.
  const icon = await open({ ...iPhone(), standalone: true, search, state: baseState({ phoneLink: { lost: true } }) });
  assert.deepEqual([icon.node('transferBox').hidden, icon.node('toast').hidden], [true, true]);
});

test('icône de l’écran d’accueil : page neuve, ses personnes lui sont rendues ; fichier des annonces perdu : la page se recharge', async () => {
  const page = await open({ state: baseState({ restored: [{ id: 'alice', token: 'jeton-a' }] }) });
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), { alice: 'jeton-a' });
  await page.poll();
  assert.deepEqual(JSON.parse(page.stateRequests().at(-1).headers['x-person-tokens']), ['jeton-a']);

  const broken = boot({ alertsFile: false });
  await broken.runTimers(3000);
  assert.equal(broken.reloads, 1);
});

// ================================================================ l'application (demande du 25 décembre 2026)
// Fiche « On te prévient quand c'est à toi ? » : son étape affichée, ses boutons.
const appStep = page => page.sheetOpen() ? page.$('appSheet')?.dataset.step : null;
const appButtons = page => page.node('sheetPanel').querySelectorAll('.sheet-actions button').map(visibleText);
const UNASKED = { notification: { permission: 'default', grant: 'granted' } };
// Invite d'installation que Chrome confie à la page, et ce que la personne y répond.
const installInvite = outcome => ({ prompts: 0, kept: false, preventDefault() { this.kept = true; },
  async prompt() { this.prompts++; }, userChoice: Promise.resolve({ outcome }) });

test('application, sur Android : proposée à qui va chanter, posée en un geste ; les notifications se demandent une fois l’icône en place', async () => {
  const { page, subscriptions } = await alertsPage({ ...UNASKED, state: baseState({ tablePeople: [person('alice', 'Alice')] }) });
  const chrome = installInvite('accepted');
  await page.fire('beforeinstallprompt', chrome);
  assert.equal(chrome.kept, true, 'pas de bandeau de Chrome');
  await page.runTimers(2500);
  assert.equal(page.sheetOpen(), false, 'rien à chanter encore');
  page.state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi' }];
  await page.poll();
  assert.equal(page.sheetOpen(), false, 'd’abord le temps de voir son titre');
  await page.runTimers(2500);
  assert.deepEqual([appStep(page), appButtons(page)], ['install', ['Installer l’application', 'Juste les notifications', 'Plus tard']]);

  await page.tap('sheetPanel', '[data-app="install"]');
  assert.deepEqual([chrome.prompts, appStep(page), appButtons(page)], [1, 'wait', []]);
  await page.fire('appinstalled');
  assert.equal(appStep(page), 'wait', 'Chrome l’annonce dès l’accord, avant que l’icône existe');
  await page.fire('appinstalled');
  assert.deepEqual([appStep(page), appButtons(page), page.permissionRequests], ['done', ['Activer les notifications', 'Plus tard'], undefined]);
  await page.tap('sheetPanel', '[data-app="alerts"]');
  assert.deepEqual([page.permissionRequests, page.sheetOpen(), subscriptions().length, page.toast().text],
    [1, false, 1, 'Notifications activées, même téléphone verrouillé.']);
});

test('application refusée : restent les notifications ; la fiche ne revient que par « Activer les notifications »', async () => {
  const { page } = await alertsPage(UNASKED);
  await page.fire('beforeinstallprompt', installInvite('dismissed'));
  await page.runTimers(2500);
  await page.tap('sheetPanel', '[data-app="install"]');
  assert.deepEqual([appStep(page), appButtons(page)], ['alerts', ['Activer les notifications', 'Plus tard']]);
  await page.tap('sheetPanel', '.sheet-actions [data-close-sheet]');
  // Chrome redonne une invite après un refus.
  await page.fire('beforeinstallprompt', installInvite('accepted'));
  await page.poll();
  await page.runTimers(2500);
  assert.equal(page.sheetOpen(), false);

  await page.click(page.node('alertsToggle'));
  await page.tap('sheetPanel', '[data-app="install"]');
  await page.runTimers(30000);
  assert.equal(appStep(page), 'done', 'fin d’installation jamais annoncée (Chrome ancien) : 30 s au plus');
  await page.tap('sheetPanel', '.sheet-actions [data-close-sheet]');
  await page.fire('beforeinstallprompt', installInvite('accepted'));
  await page.click(page.node('alertsToggle'));
  await page.tap('sheetPanel', '[data-app="install"]');
  await page.tap('sheetPanel', '[data-close-sheet]');
  await page.runTimers(30000);
  assert.equal(page.sheetOpen(), false, 'fermée pendant l’installation : elle ne revient pas');

  // Installée entre-temps par le menu de Chrome : l'invite gardée ne vaut plus.
  await page.fire('beforeinstallprompt', installInvite('accepted'));
  await page.click(page.node('alertsToggle'));
  await page.fire('appinstalled');
  await page.tap('sheetPanel', '[data-app="install"]');
  assert.deepEqual([page.sheetOpen(), page.node('toast').hidden], [false, true]);
  await page.click(page.node('alertsToggle'));
  assert.deepEqual([page.permissionRequests, page.node('alertsToggle').textContent], [1, 'Désactiver les notifications'], 'plus rien à installer : les notifications tout de suite');
});

test('permission remise à zéro par Android, qui confie les notifications à l’application installée : la page repropose', async () => {
  const { page } = await alertsPage({ ...UNASKED, storage: ON });
  assert.deepEqual([page.node('alertsToggle').textContent, page.node('alertsToggle').getAttribute('aria-pressed')], ['Activer les notifications', 'false']);
  await page.click(page.node('alertsToggle'));
  assert.deepEqual([page.permissionRequests, page.node('alertsToggle').textContent], [1, 'Désactiver les notifications']);
});

test('dans l’application : la dernière étape vient dès que sa personne est là, même si le navigateur a déjà montré la sienne', async () => {
  const alone = baseState({ tablePeople: [person('alice', 'Alice')] });
  for (const options of [{ standalone: true }, { installed: true, storage: { kfOffer: '1:secret' } }]) {
    const { page } = await alertsPage({ ...UNASKED, state: alone, ...options });
    await page.runTimers(2500);
    assert.deepEqual([appStep(page), page.node('sheetPanel').querySelector('h3').textContent], ['alerts', 'Dernière étape : les notifications']);
    await page.tap('sheetPanel', '.sheet-actions [data-close-sheet]');
    await page.poll();
    await page.runTimers(2500);
    assert.equal(page.sheetOpen(), false, 'une fois');
  }
  const nobody = await alertsPage({ ...UNASKED, installed: true, state: baseState({ managedIds: [] }) });
  await nobody.page.runTimers(2500);
  assert.equal(nobody.page.sheetOpen(), false, 'd’abord s’inscrire');
});

test('fiche proposée au calme, une fois par soirée, et seulement là où elle sert', async () => {
  const offered = async (options, busy = () => {}) => {
    const { page } = await alertsPage({ ...UNASKED, ...options });
    await busy(page);
    await page.poll();
    await page.runTimers(2500);
    return [page, appStep(page)];
  };
  assert.equal((await offered({}))[1], 'alerts', 'navigateur sans installation : les notifications seules');
  assert.equal((await offered({ storage: { kfOffer: '1:hier' } }))[1], 'alerts', 'nouvelle soirée : proposée à nouveau');
  assert.equal((await offered({ state: baseState({ tablePeople: [person('alice', 'Alice')], queue: [{ pos: 1, ids: ['zoe', 'alice'], singer: 'Zoé & Alice', title: 'Duo' }] }) }))[1],
    'alerts', 'invitée d’un duo : elle va chanter aussi');
  assert.equal((await offered({ state: baseState({ tablePeople: [person('alice', 'Alice', { inKaraFun: [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi' }] })] }) }))[1],
    'alerts', 'premier titre de la soirée : aussitôt chez KaraFun, il n’est plus dans la file');
  for (const [why, options] of Object.entries({
    'page en http': { secure: false }, 'refusées au navigateur': { notification: { permission: 'denied' } }, 'déjà actives': { notification: { permission: 'granted' }, storage: ON },
    'coupées exprès': { storage: { kfAlerts: '0' } }, 'déjà proposée': { storage: { kfOffer: '1:secret' } }, 'personne d’autres': { state: baseState({ managedIds: [] }) },
    'navigateur sans notifications (celui d’une application)': { notification: null, userAgent: 'Mozilla/5.0 (Linux; Android 15) Instagram 400.0' },
  })) assert.equal((await offered(options))[1], null, why);

  // Occupée ailleurs : la fiche attend qu'elle ait fini.
  for (const [why, busy, free] of [
    ['page cachée', page => { page.document.hidden = true; }, page => { page.document.hidden = false; }],
    ['dans le catalogue', page => page.click(page.node('nav-catalog')), page => page.click(page.node('nav-table'))],
    ['un champ en main', page => page.node('newName').focus(), page => page.node('newName').blur()],
    ['une demande à l’écran', page => { page.state.tablePeople[0].needConfirm = true; }, page => { page.state.tablePeople[0].needConfirm = false; }],
    ['son tour juste après', page => { page.state.next = { ours: true, ids: ['alice'], title: 'Mon titre' }; }, page => { page.state.next = null; }],
    ['une fiche ouverte', page => page.tap('peopleList', '[data-share-person="alice"]'), page => page.tap('sheetPanel', '[data-close-sheet]')],
  ]) {
    const [page, step] = await offered({}, busy);
    assert.notEqual(step, 'alerts', why);
    await free(page);
    await page.poll();
    await page.runTimers(2500);
    assert.equal(appStep(page), 'alerts', `${why}, puis libre`);
  }
  // Un avertissement se lit d'abord ; une simple confirmation s'efface.
  const { page } = await alertsPage(UNASKED);
  const toast = page.node('toast');
  Object.assign(toast, { hidden: false, className: 'toast warn' });
  await page.runTimers(2500);
  assert.equal(page.sheetOpen(), false);
  toast.className = 'toast';
  await page.poll();
  await page.runTimers(2500);
  assert.deepEqual([appStep(page), toast.hidden], ['alerts', true]);

  const off = await open({ secure: true, storageThrows: true, ...UNASKED });
  await off.runTimers(2500);
  assert.equal(appStep(off), 'alerts');
  await off.tap('sheetPanel', '.sheet-actions [data-close-sheet]');
  await off.poll();
  await off.runTimers(2500);
  assert.equal(off.sheetOpen(), false, 'stockage désactivé : une fois par page');
});

// L'icône garde l'adresse du premier soir. iOS rouvre l'application telle
// qu'elle était : c'est à elle de redemander, une fois l'inscription faite.
test('lien mort : la page va à la place que le serveur lui donne ; l’application redemande quand elle revient à l’écran', async () => {
  let place = '/t/5/ce-soir';
  const respond = url => url.startsWith('/api/state?') ? reply(403, { error: 'Lien de table invalide ou périmé.', code: 'TABLE_ACCESS', ...(place ? { place } : {}) }) : undefined;
  const gone = await open({ respond });
  assert.deepEqual([gone.replaced, gone.history.entries.length], [['/t/5/ce-soir'], 1], 'aucune étape du lien mort : Retour y ramènerait, donc à sa place, sans fin');

  place = null;
  const back = async page => { page.dispatch(page.document, 'visibilitychange'); await page.settle(); };
  const texts = { fr: 'Ce lien ne sert plus : la soirée est terminée ou son QR a changé. Nouvelle soirée ? Scanne le QR de ta table : elle s’ouvre ici. Dans un autre bar, son QR ouvre sa propre page.',
    en: 'This link no longer works: the evening is over or its QR code changed. New night? Scan your table’s QR code: it opens right here. In another bar, its QR code opens its own page.' };
  const page = await open({ respond, installed: true });
  assertInvalidLink(page, { text: texts.fr });
  assertInvalidLink(await open({ respond, standalone: true, languages: ['en'] }), { who: 'Expired link', conn: 'Expired link', text: texts.en });
  await back(page);
  assert.deepEqual([page.replaced, page.reloads], [[], 0]);
  place = '/t/5/ce-soir';
  page.document.hidden = true;
  await back(page);
  assert.deepEqual(page.replaced, [], 'cachée : rien');
  page.document.hidden = false;
  await back(page);
  assert.deepEqual(page.replaced, ['/t/5/ce-soir']);
});

// Ce que la page dit d'elle-même et ce que le serveur envoie quand elle dort :
// les mêmes annonces, les mêmes mots, les mêmes étiquettes, la même adresse.
test('notifications : page cachée et serveur annoncent exactement la même chose, en français et en anglais', async () => {
  const song = title => ({ title, artist: 'Artiste' });
  const notice = (id, kind, params) => ({ id, kind, at: Date.now() + 60000, params: { name: 'Zoé', title: 'Hit', ...params } });
  const people = [
    person('alice', 'Alice', { needConfirm: true, presenceAsk: 'e1:1', songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }],
      joinRequests: [{ entryId: 'e1', fromId: 'marc', fromName: 'Marc', song: song('Mon titre') }] }),
    person('bob', 'Bob', { invites: [{ entryId: 'x1', fromId: 'zoe', fromName: 'Zoé', song: song('Hit') }],
      joinRequests: ['lea', 'max'].map((fromId, at) => ({ open: true, entryId: 'b1', fromId, at: at + 1, song: song('Toxic') })),
      inbox: [notice(1, 'duoRefused', { why: 'tooHard', message: 'Bientôt' }), notice(2, 'presenceRemoved', { skips: 2 }), notice(3, 'tableMoved', { table: 'Table 2' }),
        notice(4, 'duoAdded', { fromId: 'alice' })] }),
    person('carol', 'Carol')];
  const steps = [{}, { tablePeople: people, next: { ours: true, ids: ['alice', 'carol'], song: { entryId: 'c1' } },
    openDuets: [{ entryId: 'o1', openedAt: Date.now() + 60000, ownerId: 'paul', ownerName: 'Paul', song: song('Toxic'), volunteerIds: ['carol'] },
      { entryId: 'o2', openedAt: Date.now() + 60000, ownerId: 'bob', ownerName: 'Bob', song: song('Hit'), volunteerIds: ['carol'] }],
    battle: { id: 'b1', phase: 'voting', mode: 'songs', eligiblePersonIds: ['alice', 'zoe'], votedPersonIds: [], closesAt: Date.now() + 90000, songOptions: [], minVoters: 2, registered: 4 } },
  { battle: { id: 'b1', phase: 'cooldown', eligiblePersonIds: [], votedPersonIds: [], joinUrl: 'https://www.karafun.fr/123456' }, stage: { kind: 'battle', title: 'Tube', singer: 'Battle collective' } },
  { battle: { id: 'b1', phase: 'cooldown', eligiblePersonIds: [], votedPersonIds: [], joinUrl: null }, stage: null }];
  for (const lang of ['fr', 'en']) {
    const view = step => baseState({ tablePeople: people.map(({ id, name }) => person(id, name)), managedIds: ['alice', 'bob', 'carol'], karafun: { ready: true }, now: Date.now(), alerts: false, ...step });
    const page = await open({ state: view(steps[0]), hidden: true, secure: true, serviceWorker: 'active', notification: { permission: 'granted' }, session: sessionMap(),
      storage: { ...ON, kfLang: lang } });
    const clock = { at: Date.now() }, sent = [];
    let state = view(steps[0]);
    const phones = createPhoneAlerts({ persistent: false, site: () => 'https://chant.example.test', now: () => clock.at,
      views: () => [{ state, path: '/t/1/secret' }], send: async (phone, message) => { sent.push(message.notification); return 201; } });
    const id = phones.add({ subscription: SUBSCRIPTION, lang, person: 'alice' });
    phones.poll({ id, lang, got: 0, later: {} }, { table: '1', access: 'secret', visible: true, people: { alice: 'a', bob: 'b', carol: 'c' }, state });
    const said = [];
    for (const step of steps.slice(1)) {
      state = view(step);
      page.state = view(step);
      await page.poll();
      clock.at += 20000;
      await phones.tick();
      const [mine, theirs] = [page.notifications.splice(0).map(({ title, body, tag, data }) => ({ title, body, tag, path: data.url })),
        sent.splice(0).map(({ title, body, tag, navigate }) => ({ title, body, tag, path: new URL(navigate).pathname }))]
        .map(rows => rows.sort((a, b) => a.tag.localeCompare(b.tag)));
      assert.deepEqual(theirs, mine, lang);
      said.push(mine.length);
    }
    assert.deepEqual(said, [9, 1, 1], 'neuf annonces d’un coup, le départ de la Battle, sa fin');
  }
});

test('demandes : fenêtre bloquante, une demande à la fois dans l’ordre, pour chaque personne du téléphone', async () => {
  const state = baseState({ battle: { id: 'b1', phase: 'voting', mode: 'yesno', eligiblePersonIds: ['alice', 'bob'], votedPersonIds: [],
    closesAt: Date.now() + 120000, eligible: 4, threshold: 2, minVoters: 2, registered: 4 } });
  // La demande de Marc vise le deuxième titre d'Alice : la présence (premier titre) passe avant.
  state.tablePeople = [person('alice', 'Alice', { needConfirm: true, canDefer: true, songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' },
    { entryId: 'e2', songId: 2, title: 'Deuxième' }],
    invites: [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }],
    joinRequests: [{ entryId: 'e2', fromId: 'marc', fromName: 'Marc', song: { title: 'Deuxième' } }] }), person('bob', 'Bob')];
  state.managedIds = ['alice', 'bob'];
  let answer = null;
  const page = await open({ state, respond: (url, body, self) => {
    const alice = self.state.tablePeople[0];
    if (url === '/api/table/confirm') alice.needConfirm = false;
    if (url === '/api/table/duet/answer') return answer || ((alice.invites = []), { ok: true });
    if (url === '/api/table/duet/join/answer') alice.joinRequests = [];
    if (url === '/api/table/battle/vote') self.state.battle.votedPersonIds.push(body.personId);
    return undefined;
  } });
  const choices = () => page.node('attentionChoices').querySelectorAll('button').map(button => button.textContent);
  // Les signaux « vue » partent à l'affichage d'un duo ; ils ne sont pas une réponse.
  const lastAction = () => page.posts.filter(([url]) => url !== '/api/table/duet/seen').at(-1);
  assert.equal(page.node('attention').hidden, false);
  assert.equal(page.node('attentionPanel').getAttribute('role'), 'alertdialog');
  assert.equal(page.node('attentionPanel').getAttribute('aria-modal'), 'true');
  assert.equal(page.node('attentionWho').textContent, 'Pour Alice', 'le nom de la personne d’abord');
  assert.equal(page.node('attentionTitle').textContent, 'C’est bientôt au tour d’Alice\u00a0!');
  assert.equal(page.node('attentionCount').textContent, '1 / 5');
  assert.deepEqual(choices(), ['Je suis là', 'Pas prêt : repousser d’une chanson'], 'présence : jamais « Plus tard »');
  for (const id of ['topBar', 'tabsNav', 'mainContent', 'sheet', 'infoBar']) assert.equal(page.node(id).inert, true, `${id} inerte`);
  const first = page.node('attentionChoices').querySelector('button');
  assert.equal(page.document.activeElement, first, 'le bouton principal reçoit le focus');
  assert.equal(page.document.title, '(5) Karaoké — ma table');

  // Clavier : Échap ne ferme pas, Tab reste dans la fenêtre.
  const escape = page.dispatch(first, 'keydown', { key: 'Escape' });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(page.node('attention').hidden, false);
  const last = page.node('attentionChoices').querySelectorAll('button').at(-1);
  last.focus();
  assert.equal(page.dispatch(last, 'keydown', { key: 'Tab', shiftKey: false }).defaultPrevented, true);
  assert.equal(page.document.activeElement, first);
  assert.equal(page.dispatch(first, 'keydown', { key: 'Tab', shiftKey: true }).defaultPrevented, true);
  assert.equal(page.document.activeElement, last);
  page.dispatch(last, 'keydown', { key: 'a' });
  // La mise à jour régulière ne recrée pas la fenêtre et ne déplace pas le focus.
  await page.poll();
  assert.equal(page.node('attentionChoices').querySelectorAll('button').at(-1), last, 'mêmes boutons');
  assert.equal(page.document.activeElement, last);

  await page.click(first);
  assert.deepEqual(lastAction(), ['/api/table/confirm', { table: '1', access: 'secret', personId: 'alice' }]);
  assert.equal(page.toast().text, 'Présence confirmée.');
  assert.equal(page.node('attentionTitle').textContent, 'Zoé propose un duo à Alice');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/seen', { table: '1', access: 'secret', personId: 'alice', entryId: 'x1' }],
    'invitation affichée : vue');
  assert.equal(page.node('attentionText').textContent,
    'Sur « Hit ». Alice garde ses propres chansons. Réponds avant le tour de Zoé.');
  assert.equal(page.node('attentionCount').textContent, '1 / 4');
  assert.deepEqual(choices(), ['Accepter', 'Refuser', 'Plus tard (1 min)']);

  // Erreur du serveur : affichée dans la fenêtre, boutons de nouveau actifs.
  answer = reply(400, { error: 'Invitation expirée.' });
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.equal(page.node('attentionError').hidden, false);
  assert.equal(page.node('attentionError').textContent, 'Invitation expirée.');
  assert.equal(page.find('attentionChoices', '[data-attn="yes"]').disabled, false);
  answer = null;

  // Plus tard : l'invitation revient dans une minute, la demande suivante passe.
  await page.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(page.node('attentionTitle').textContent, 'Marc aimerait chanter « Deuxième » avec Alice.');
  assert.equal(page.node('attentionError').hidden, true, 'l’erreur ne suit pas la demande suivante');
  await page.tap('attentionChoices', '[data-attn="no"]');
  assert.deepEqual(lastAction()[1], { table: '1', access: 'secret', personId: 'alice', entryId: 'e2', fromId: 'marc', accept: false });
  assert.equal(page.toast().text, 'Demande refusée.');
  assert.equal(page.node('attentionTitle').textContent, 'Vote Battle : toute la salle chante\u00a0!');
  assert.deepEqual(choices(), ['Oui', 'Non', 'Plus tard (1 min)']);
  await page.tap('attentionChoices', '[data-choice="yes"]');
  assert.deepEqual(lastAction(), ['/api/table/battle/vote', { table: '1', access: 'secret', personId: 'alice', choice: 'yes' }]);
  assert.equal(page.node('attentionWho').textContent, 'Pour Bob', 'le téléphone répond ensuite pour Bob');
  assert.equal(page.node('attentionCount').textContent, '', 'dernière demande');
  await page.tap('attentionChoices', '[data-choice="no"]');
  assert.equal(page.toast().text, 'Vote enregistré.');
  assert.equal(page.node('attention').hidden, true, 'plus rien à répondre');
  assert.equal(page.node('mainContent').inert, false);
  assert.equal(page.document.title, 'Karaoké — ma table');

  // Une minute plus tard, l'invitation remise revient.
  await later(61000, () => page.poll());
  assert.equal(page.node('attentionTitle').textContent, 'Zoé propose un duo à Alice');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.equal(page.toast().text, 'Duo accepté.');
  assert.equal(page.node('attention').hidden, true);
});

test('demandes : vote par titre, refus d’invitation, lien refusé et changement de langue', async () => {
  const state = baseState({ battle: { id: 'b2', phase: 'voting', mode: 'songs', eligiblePersonIds: ['alice'], votedPersonIds: [],
    closesAt: Date.now() + 65000, songOptions: [{ songId: 9, title: 'Tube', artist: 'Groupe', votes: 0 }], minVoters: 2, registered: 4 } });
  // Lien refusé (C3) : un refus TABLE_ACCESS d'une action fait d'abord relire
  // l'état ; le lien n'est périmé que si cette lecture est refusée elle aussi.
  let revoked = false;
  const page = await open({ state, respond: url => {
    if (url === '/api/table/battle/vote') { revoked = true; return reply(403, { error: 'Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.', code: 'TABLE_ACCESS' }); }
    return revoked && url.startsWith('/api/state?') ? reply(403, { error: 'Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.', code: 'TABLE_ACCESS' }) : undefined;
  } });
  assert.match(page.node('attentionText').textContent, /^Choisis un titre ou « Pas de Battle »\. Fin du vote dans 1:0\d\.$/);
  assert.deepEqual(page.node('attentionChoices').querySelectorAll('button').map(button => button.textContent), ['Tube — Groupe', 'Pas de Battle', 'Plus tard (1 min)']);
  await later(10000, () => page.runTimers(1000));
  assert.match(page.node('attentionClock').textContent, /^Fin du vote dans 0:5\d\.$/, 'compte à rebours à la seconde');
  await page.click(page.find('langSwitch', '[data-lang="en"]'));
  assert.equal(page.node('attentionTitle').textContent, 'Battle vote: the whole room sings!', 'la fenêtre suit la langue');
  assert.equal(page.document.title, '(1) Karaoke — my table');
  await page.tap('attentionChoices', '[data-choice="none"]');
  await page.settle();
  assert.equal(page.node('attention').hidden, true, 'lien refusé : la fenêtre se ferme');
  assertInvalidLink(page, { who: 'Expired link', conn: 'Expired link', text: 'This link no longer works: the evening is over or its QR code changed. Scan your table’s QR code, or ask the bar for a new one.' });

  // Invitation refusée.
  const invited = baseState();
  invited.tablePeople[0].invites = [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }];
  const second = await open({ state: invited, respond: (url, body, self) => { if (url === '/api/table/duet/answer') self.state.tablePeople[0].invites = []; } });
  await second.tap('attentionChoices', '[data-attn="no"]');
  // « Refuser » ouvre l'étape du refus (B3) ; « Refuser sans rien dire » répond comme avant.
  await second.tap('attentionChoices', '[data-attn="plain"]');
  assert.deepEqual(second.posts.at(-1)[1], { table: '1', access: 'secret', personId: 'alice', entryId: 'x1', accept: false });
  assert.equal(second.toast().text, 'Invitation refusée.');
});

test('demandes : la fenêtre ouverte dessous reste intacte, Retour ne ferme pas la demande, le focus revient', async () => {
  const page = await open({ respond: (url, body, self) => { if (url === '/api/table/duet/answer') self.state.tablePeople[0].invites = []; } });
  await page.click(page.node('nav-catalog'));
  await pickCatalogSong(page);
  assert.equal(page.sheetOpen(), true);
  const append = page.node('appendSong');
  append.focus();
  page.state.tablePeople[0].invites = [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }];
  await page.poll();
  assert.equal(page.node('attention').hidden, false, 'la demande passe devant la fenêtre du titre');
  assert.equal(page.node('sheet').inert, true);
  const depth = page.history.index;
  page.history.back();
  await page.settle();
  assert.equal(page.node('attention').hidden, false, 'Retour ne ferme pas la demande');
  assert.equal(page.sheetOpen(), true, 'ni la fenêtre du titre');
  assert.equal(page.history.index, depth, 'l’étape d’historique est remise');
  await page.tap('attentionChoices', '[data-attn="no"]');
  await page.tap('attentionChoices', '[data-attn="plain"]');
  assert.equal(page.node('attention').hidden, true);
  assert.equal(page.sheetOpen(), true, 'la fenêtre du titre est toujours là');
  assert.equal(page.node('appendSong'), append, 'avec le même titre choisi');
  assert.equal(page.tabShown(), 'catalog', 'sur le catalogue');
  assert.equal(page.document.activeElement, append, 'le focus revient où il était');
  assert.equal(page.node('sheet').inert, false);
});

test('infos : Battle, résultat, passage imminent, fermeture et messages ; deux au plus, × gardé pour l’onglet', async () => {
  const now = Date.now();
  const state = baseState({
    battle: { id: 'b3', phase: 'requested', mode: 'staff', selectedSong: { songId: 77, title: 'Tube', artist: 'Groupe' }, eligiblePersonIds: [], votedPersonIds: [],
      lastOutcome: { id: 'b2', outcome: 'rejected', at: now - 60000 } },
    next: { ours: true, ids: ['alice'], song: { entryId: 'e1' }, title: 'Mon titre' },
    closing: { at: now + 3600000, full: true, passed: false, fitCount: 2 },
  });
  state.tablePeople = [person('alice', 'Alice', { canDefer: true, songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }],
    guestDuos: [{ entryId: 'g1', ownerId: 'bob', fromName: 'Bob', song: { title: 'Slow' } }],
    inbox: [{ id: 'n1', kind: 'joinExpired', params: { name: 'Zoé', title: 'Hit', reason: 'sent' }, at: now },
      { id: 'n2', kind: 'duoAdded', params: { name: 'Bob', fromId: 'bob', title: 'Slow', entryId: 'g1' }, at: now },
      { id: 'n3', kind: 'inconnu', params: {}, at: now }] }),
  person('carla', 'Carla', { inbox: [{ id: 'n4', kind: 'duoAdded', params: { name: 'Alice', fromId: 'alice', title: 'Duo' }, at: now }] })];
  state.managedIds = ['alice', 'carla'];
  const session = sessionMap();
  const page = await open({ state, session });
  const items = () => page.node('infoBar').querySelectorAll('.info-item').map(item => item.querySelector('p').textContent);
  assert.equal(page.node('infoBar').hidden, false);
  // Ce qui presse pour ce téléphone (Battle lancée, passage imminent) d'abord.
  assert.deepEqual(items(), ['Le bar lance une Battle\u00a0! Tube — Groupe. Au départ de la Battle, touche « Rejoindre la Battle » sur cette page (ou scanne le QR code affiché par KaraFun) : ton téléphone sert de micro.',
    'Alice chante la prochaine chanson : prépare-toi\u00a0!']);
  assert.equal(page.find('infoBar', '[data-info-more]').textContent, '+4 autres messages');
  assert.deepEqual(page.vibrations, [[120]], 'courte vibration pour les infos');
  assert.deepEqual(page.posts.filter(([url]) => url === '/api/table/notice/ack').map(([, body]) => [body.personId, body.ids]), [['carla', ['n4']]],
    'duo ajouté depuis ce même téléphone : effacé sans être montré');
  await page.tap('infoBar', '[data-info-more]');
  // Puis les messages de ce téléphone, avant ceux de la salle.
  assert.deepEqual(items().slice(2), ['La demande de duo d’Alice à Zoé a expiré : « Hit » est parti dans KaraFun.', 'Bob chantera « Slow » en duo avec Alice.',
    'Pas de Battle cette fois : la salle a voté contre.',
    'Fermeture du bar à ' + timeOf(now + 3600000) + '. La file est complète jusqu’à cette heure. Tu peux encore ajouter un titre : la rotation décide s’il passe avant.']);
  // « Pas prêt » depuis l'info du passage imminent.
  await page.tap('infoBar', '[data-info-defer="alice"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/defer', { table: '1', access: 'secret', personId: 'alice', songs: 1 }]);
  // × : l'info disparaît, le message est effacé sur le serveur.
  await page.tap('infoBar', '[data-info-dismiss="notice:n1"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/notice/ack', { table: '1', access: 'secret', personId: 'alice', ids: ['n1'] }]);
  assert.ok(!items().some(text => /a expiré/.test(text)));
  await page.tap('infoBar', '[data-info-dismiss="battle-req:b3:77"]');
  // « Je ne chante pas ce duo » : confirmation dans la fenêtre.
  await page.tap('infoBar', '[data-info-leave="notice:n2"]');
  assert.equal(page.node('attentionTitle').textContent, 'Alice ne chante plus ce duo\u00a0?');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/leave', { table: '1', access: 'secret', personId: 'alice', ownerId: 'bob', entryId: 'g1' }]);

  // Rechargement : les infos fermées ne reviennent pas, rien ne vibre de nouveau.
  const reloaded = await open({ state: page.state, session });
  assert.ok(!reloaded.node('infoBar').querySelectorAll('.info-item').some(item => /Battle\u00a0!/.test(item.textContent)));
  assert.deepEqual(reloaded.vibrations, []);
  // KaraFun refuse le mode Battle pour ce titre : la Battle passe sur un autre,
  // l'info revient même fermée (soirée du 10 octobre).
  reloaded.state.battle = { ...reloaded.state.battle, selectedSong: { songId: 78, title: 'Autre tube', artist: 'Groupe' } };
  await reloaded.poll();
  reloaded.node('infoBar').querySelector('[data-info-more]') && await reloaded.tap('infoBar', '[data-info-more]');
  assert.ok(reloaded.node('infoBar').querySelectorAll('.info-item').some(item => /Autre tube/.test(item.textContent)));
  assert.equal(reloaded.vibrations.length, 1, 'nouvelle info signalée');
  await reloaded.tap('infoBar', '[data-info-dismiss="battle-req:b3:78"]');
  reloaded.vibrations.length = 0;
  // Sur scène : plus d'avis de passage (retour du bar, 4 octobre), rien ne vibre.
  reloaded.state.stage = { ours: true, ids: ['alice'], queueId: 5, title: 'Mon titre' };
  reloaded.state.next = null;
  await reloaded.poll();
  reloaded.node('infoBar').querySelector('[data-info-more]') && await reloaded.tap('infoBar', '[data-info-more]');
  assert.ok(!reloaded.node('infoBar').querySelectorAll('.info-item p').some(p => /sur scène/.test(p.textContent)));
  assert.deepEqual(reloaded.vibrations, []);
  // Plus rien à montrer : la barre disparaît.
  reloaded.state.stage = null;
  reloaded.state.battle = baseState().battle;
  reloaded.state.closing = null;
  reloaded.state.tablePeople.forEach(row => { row.inbox = []; });
  await reloaded.poll();
  assert.equal(reloaded.node('infoBar').hidden, true);
});

test('infos : chaque message du serveur a son texte, et la fermeture annoncée ou passée', async () => {
  const at = Date.now();
  const notices = [['duoCancelled', { name: 'Bob', title: 'T' }, 'Bob a annulé le duo avec Alice sur « T ».'],
    ['duoRefused', { name: 'Bob', title: 'T' }, 'Bob ne chantera pas « T » avec Alice : Alice le chantera en solo.'],
    ['duoLeft', { name: 'Bob', title: 'T', sent: true }, 'Bob ne chante plus « T » avec Alice : Alice le chantera en solo. KaraFun affiche encore les deux noms.'],
    ['duoLeft', { name: 'Bob', title: 'T', sent: false }, 'Bob ne chante plus « T » avec Alice : Alice le chantera en solo.'],
    ['joinAccepted', { name: 'Bob', title: 'T' }, 'Bob accepte de chanter « T » avec Alice.'],
    ['joinRefused', { title: 'T' }, 'Quelqu’un préfère chanter « T » sans Alice.'],
    ['joinExpired', { name: 'Bob', reason: 'removed' }, 'La demande de duo d’Alice à Bob est close : « ce titre » n’est plus dans sa liste.'],
    // Duos ouverts (demande du 6 décembre 2026) : appel rouvert, candidature
    // choisie (par l'auteur ou d'office), close (relecture, passe 8). Les
    // candidats non choisis ne reçoivent plus rien (retours d'essai du 7 décembre).
    ['duoLeft', { name: 'Bob', title: 'T', sent: false, reopened: true }, 'Bob ne chante plus « T » avec Alice : le duo est ouvert à toute la salle.'],
    // Invitation refusée en « Duos uniquement » (retours d'essai du 7 décembre
    // 2026) : le duo s'ouvre à toute la salle, pas de solo.
    ['duoRefused', { name: 'Bob', title: 'T', reopened: true }, 'Bob ne chantera pas « T » avec Alice : le duo est ouvert à toute la salle.'],
    ['duoRefused', { name: 'Bob', title: 'T', why: 'notNow', reopened: true }, 'Bob ne chantera pas « T » avec Alice : « Pas cette fois, merci\u00a0! ». Le duo est ouvert à toute la salle.'],
    ['duoRefused', { name: 'Bob', title: 'T', why: 'tooHard', message: 'Désolé', reopened: true },
      'Bob ne chantera pas « T » avec Alice : « Trop dur pour moi » · « Désolé ». Le duo est ouvert à toute la salle.'],
    ['joinAccepted', { name: 'Bob', title: 'T', open: true }, 'Bob a choisi Alice pour chanter « T » en duo.'],
    ['joinAccepted', { name: 'Bob', title: 'T', open: true, auto: true }, 'Bob n’a pas choisi à temps : Alice chante « T » avec Bob.'],
    ['joinExpired', { name: 'Bob', title: 'T', reason: 'closed', open: true }, 'Bob ne cherche plus de partenaire pour « T » : la candidature d’Alice est close.'],
    ['joinExpired', { name: 'Bob', title: 'T', reason: 'removed', open: true }, 'La candidature d’Alice à Bob est close : « T » n’est plus dans sa liste.'],
    ['joinExpired', { name: 'Bob', title: 'T', reason: 'sent', open: true }, 'La candidature d’Alice à Bob est close : « T » est parti en solo dans KaraFun.'],
    ['openUnanswered', { title: 'T', applicants: 2 }, 'Aucun candidat ne pouvait chanter tout de suite : Alice chante « T » en solo.'],
    ['presenceRemoved', { title: 'T', skips: 3 }, '« T » est retiré de la liste d’Alice : présence non confirmée 3 fois. Vois avec le bar si besoin.'],
    ['closingPulled', { title: 'T' }, '« T » passerait après la fermeture : il est retiré de KaraFun et reste dans la liste d’Alice.'],
    // Durée maximale : retrait groupé des titres trop longs par le bar.
    ['tooLongRemoved', { title: 'T', limit: '5:00' }, '« T » est retiré de la liste d’Alice : le bar limite maintenant les chansons à 5:00.'],
    ['tooLongRemoved', { title: 'T', limit: '5:00', name: 'Bob' }, 'Le duo « T » avec Bob est retiré de la file : le bar limite maintenant les chansons à 5:00.'],
    // Invitée d'un duo : le titre revient dans la liste de son auteur.
    ['closingPulled', { title: 'T', name: 'Bob' }, '« T » passerait après la fermeture : il est retiré de KaraFun et reste dans la liste de Bob.']];
  const state = baseState({ closing: { at: at + 600000, passed: true } });
  state.tablePeople[0].inbox = notices.map(([kind, params], index) => ({ id: `m${index}`, kind, params, at }));
  const page = await open({ state });
  await page.tap('infoBar', '[data-info-more]');
  assert.deepEqual(page.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent),
    [...notices.map(row => row[2]), 'Fermeture du bar atteinte : plus de titre lancé, sauf si le bar décale l’heure.'],
    'les messages de ce téléphone, puis ceux de la salle');
  const english = await open({ state, languages: ['en'] });
  await english.tap('infoBar', '[data-info-more]');
  assert.ok(english.node('infoBar').querySelectorAll('.info-item p').some(p => p.textContent === '“T” was removed from Alice’s list: presence not confirmed 3 times. Check with the bar if needed.'));
  assert.ok(english.node('infoBar').querySelectorAll('.info-item p').some(p => p.textContent === '“T” would play after closing time: it was taken out of KaraFun and stays on Bob’s list.'));
  assert.ok(english.node('infoBar').querySelectorAll('.info-item p').some(p => p.textContent === '“T” was removed from Alice’s list: the bar now limits songs to 5:00.'));
  for (const text of ['Alice’s application to Bob is closed: “T” went to KaraFun as a solo.', 'Alice’s application to Bob is closed: “T” is no longer on their list.',
    'No applicant could sing right away: Alice sings “T” solo.']) {
    assert.ok(english.node('infoBar').querySelectorAll('.info-item p').some(p => p.textContent === text), text);
  }
  state.closing = { at: at + 600000, passed: false, full: false };
  state.tablePeople[0].inbox = [];
  state.battle = { ...state.battle, lastOutcome: { id: 'old', outcome: 'quorum', at } };
  const open2 = await open({ state });
  assert.deepEqual(open2.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent),
    ['Pas de Battle cette fois : pas assez de votants.', `Fermeture du bar à ${timeOf(at + 600000)}`]);
  state.battle = { ...state.battle, phase: 'requested', id: 'v', mode: 'songs', lastOutcome: { id: 'v0', outcome: 'dismissed', at } };
  state.closing = null;
  const open3 = await open({ state });
  assert.deepEqual(open3.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent),
    ['La Battle aura lieu\u00a0! Au départ de la Battle, touche « Rejoindre la Battle » sur cette page (ou scanne le QR code affiché par KaraFun) : ton téléphone sert de micro.', 'Le bar a écarté la Battle proposée.']);
});

test('duos : se retirer, chanter seul, avec confirmation dans la fenêtre ; sans ligne « ⇅ » (E1) ; « Duo ? » sans repère dans « La file »', async () => {
  const state = baseState({ queue: [
    { pos: 1, source: 'helper', id: 'bruno', ids: ['bruno'], name: 'Bruno', title: 'Tube', song: { entryId: 'b1', title: 'Tube' } },
    { pos: 2, source: 'helper', id: 'chloe', ids: ['chloe'], name: 'Chloé', title: 'Slow', song: { entryId: 'c1', title: 'Slow' } }] });
  state.tablePeople[0] = person('alice', 'Alice', {
    songs: [{ entryId: 'e1', songId: 1, title: 'Un' }, { entryId: 'e2', songId: 2, title: 'Deux' }],
    guestDuos: [{ entryId: 'g1', ownerId: 'bruno', fromName: 'Bruno', song: { title: 'Hit' } }],
    sentJoinRequests: [{ ownerId: 'chloe', ownerName: 'Chloé', entryId: 'c1', song: { title: 'Slow' } }],
    inKaraFun: [{ title: 'Envoyé', entryId: 'k1', duo: { role: 'guest', ownerId: 'zoe', ownerName: 'Zoé', guestName: 'Alice' }, canLeave: true },
      { title: 'Mien', entryId: 'k2', duo: { role: 'owner', ownerId: 'alice', ownerName: 'Alice', guestName: 'Marc' }, canLeave: true },
      { title: 'Trop tard', entryId: 'k3', duo: { role: 'owner', ownerId: 'alice', ownerName: 'Alice', guestName: 'Léa' }, canLeave: false }] });
  let leaveAnswer;
  const page = await open({ state, respond: url => url === '/api/table/duet/leave' ? leaveAnswer : undefined });
  const card = () => page.find('peopleList', '[data-person-card="alice"]');
  assert.match(card().textContent, /Envoyé.*duo avec Zoé/s);
  assert.match(card().textContent, /Mien.*duo avec Marc/s);
  assert.equal(card().querySelector('[data-duet-solo="k3"]'), null, 'duo déjà sur scène : plus de retrait');
  // E1 : « Changer l'ordre » est dans le « ⋯ » de chaque titre ; plus de ligne d'aide.
  assert.doesNotMatch(card().textContent, /⇅|change l’ordre de ses titres/);
  assert.equal(card().querySelectorAll('.song-menu [data-reorder-song]').length, 2, 'Changer l’ordre dans la rangée de chaque titre');
  assert.match(card().textContent, /Demande de duo envoyée à Chloé pour « Slow »\. Sans réponse avant l’envoi de son titre, elle expire\./);
  // Gérant, 20 décembre 2026 : plus de repère « réponse avant l’envoi » sous « Duo ? » ; l'échéance se lit
  // après la demande (ligne ci-dessus).
  assert.match(page.node('queueList').innerHTML, /data-join-request="bruno"/);
  assert.doesNotMatch(page.node('queueList').textContent, /réponse avant l’envoi/);

  await page.tap('peopleList', '[data-duet-leave="g1"]');
  assert.equal(page.node('attentionWho').textContent, 'Pour Alice');
  assert.equal(page.node('attentionTitle').textContent, 'Alice ne chante plus ce duo\u00a0?');
  assert.equal(page.node('attentionText').textContent, 'Bruno chantera « Hit » en solo. Alice garde ses propres chansons.');
  assert.equal(page.vibrations.length, 0, 'une confirmation ne sonne pas');
  await page.tap('attentionChoices', '[data-attn="cancel"]');
  assert.equal(page.node('attention').hidden, true);
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/leave'), 'annulé : rien d’envoyé');
  await page.tap('peopleList', '[data-duet-leave="g1"]');
  leaveAnswer = reply(400, { error: 'Duo introuvable.' });
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.equal(page.node('attentionError').textContent, 'Duo introuvable.', 'erreur dans la fenêtre');
  leaveAnswer = undefined;
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/leave', { table: '1', access: 'secret', personId: 'alice', ownerId: 'bruno', entryId: 'g1' }]);
  assert.equal(page.toast().text, 'Alice ne chante plus ce duo.');
  assert.equal(page.node('attention').hidden, true);
  await page.tap('peopleList', '[data-duet-leave="k1"]');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.deepEqual(page.posts.at(-1)[1], { table: '1', access: 'secret', personId: 'alice', ownerId: 'zoe', entryId: 'k1' });
  await page.tap('peopleList', '[data-duet-solo="k2"]');
  assert.equal(page.node('attentionTitle').textContent, 'Alice chante « Mien » en solo\u00a0?');
  assert.equal(page.node('attentionText').textContent, 'Marc ne chantera plus ce duo. Le titre garde sa place ; KaraFun affichera encore les deux noms.');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/solo', { table: '1', access: 'secret', personId: 'alice', entryId: 'k2' }]);
  assert.equal(page.toast().text, 'Alice chantera en solo.');

  const solo = await open({ state: baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true },
    tablePeople: [person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Un' }, { entryId: 'e2', songId: 2, title: 'Deux' }] })] }),
  path: '/t/Comptoir/secret' });
  assert.doesNotMatch(solo.node('peopleList').textContent, /⇅|change l’ordre de tes titres/, 'en solo non plus, plus de ligne ⇅ (E1)');
  assert.equal(solo.node('peopleList').querySelectorAll('.song-menu [data-reorder-song]').length, 2);
});

// Relecture (passe 12) : quand son retrait rouvrirait l'appel (duo né d'un
// appel, ou « Duos uniquement » ; `reopens` du serveur, avant l'envoi),
// l'invitée le lit dans sa confirmation.
test('invitée : « Je ne chante plus ce duo » annonce l’appel rouvert quand le serveur le prévoit', async () => {
  const state = baseState();
  state.tablePeople[0].guestDuos = [{ entryId: 'g1', ownerId: 'bruno', fromName: 'Bruno', song: { title: 'Hit' }, reopens: true }];
  const page = await open({ state });
  await page.tap('peopleList', '[data-duet-leave="g1"]');
  assert.equal(page.node('attentionTitle').textContent, 'Alice ne chante plus ce duo ?');
  assert.equal(page.node('attentionText').textContent, 'Bruno cherchera un autre partenaire pour « Hit » : l’appel est rouvert. Alice garde ses propres chansons.');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/leave', { table: '1', access: 'secret', personId: 'alice', ownerId: 'bruno', entryId: 'g1' }]);
});

test('mise à jour : la page cachée continue de se mettre à jour et son titre clignote tant qu’une demande attend', async () => {
  const page = await open({ hidden: true });
  const before = page.stateRequests().length;
  await page.poll();
  assert.equal(page.stateRequests().length, before + 1, 'page cachée : mise à jour quand même');
  page.state.tablePeople[0].needConfirm = true;
  await page.poll();
  assert.equal(page.document.title, '🔴 Réponse attendue');
  await page.runTimers(1000);
  assert.equal(page.document.title, '(1) Karaoké — ma table');
  await page.runTimers(1000);
  assert.equal(page.document.title, '🔴 Réponse attendue');
  page.document.hidden = false;
  page.document.listeners.visibilitychange.forEach(entry => entry.listener());
  await page.settle();
  assert.equal(page.document.title, '(1) Karaoké — ma table', 'page revenue : plus de clignotement');
  assert.equal(page.stateRequests().length, before + 3, 'et mise à jour immédiate');
});

// ================================================================ fiches des personnes
// Retours du 4 octobre (D3) : la page d'une table ne montre plus que les
// personnes gérées par ce téléphone ; une personne gérée ailleurs se retrouve
// dans « Voir toute la table », avec « C'est moi ».
test('fiches : sur scène, duos, présence, report, parti, personne gérée ailleurs', async () => {
  const at = Date.now() + 15 * 60000;
  const state = baseState({ rules: { requirePresence: true }, me: { id: 'eve', inKaraFun: [{ title: 'Prête', artist: '' }] } });
  state.tablePeople = [
    person('alice', 'Alice', { inKaraFun: [{ title: 'Chanson KF', artist: 'Artiste', stage: true }],
      songs: [{ entryId: 'e1', title: 'Duo 1', artist: 'A', duet: { state: 'pending', partnerName: 'Zoé' } }, { entryId: 'e2', title: 'Duo 2', artist: 'B', duet: { state: 'accepted' } }],
      guestDuos: [{ fromName: 'Marc', song: { title: 'Hit' } }], needConfirm: true, canDefer: true }),
    person('bob', 'Bob', { invites: [{ entryId: 'x9', fromName: 'Léa', song: { title: 'Slow', artist: 'Lui' } }],
      songs: [{ entryId: 'b1', title: 'Rock', artist: 'R' }] }),
    person('carla', 'Carla', { confirmed: true, deferral: { remaining: 2, pendingRemoval: true, canDeferMore: true } }),
    person('dan', 'Dan', { active: false, invites: [{ entryId: 'x8', fromName: 'Léa', song: { title: 'Slow', artist: 'Lui' } }],
      songs: [{ entryId: 'd1', title: 'Rock', artist: 'R' }] }),
    person('eve', 'Eve'),
  ];
  state.managedIds = ['alice', 'carla', 'dan', 'eve'];
  state.queue = [{ pos: 2, ids: ['carla'], id: 'carla', name: 'Carla', title: 'Rock', source: 'helper', eta: at, song: { entryId: 'c1' } }];
  const page = await open({ state });
  const card = id => page.find('peopleList', `[data-person-card="${id}"]`);
  const status = id => card(id).querySelector('.person-state').textContent;

  assert.equal(status('alice'), 'Sur scène');
  assert.match(card('alice').textContent, /SUR SCÈNE.*Chanson KF.*Artiste/s);
  assert.match(card('alice').textContent, /SA LISTE · 2 CHANSONS/);
  assert.match(card('alice').textContent, /A · prochain titre · duo avec Zoé \(en attente de sa réponse\)/);
  assert.match(card('alice').textContent, /B · à suivre · duo avec un autre chanteur/);
  assert.equal(card('alice').querySelectorAll('[data-reorder-song]').length, 2, 'ordre modifiable');
  assert.equal(card('alice').querySelectorAll('[data-duet-cancel]').length, 2, 'duos annulables');
  const strict = await open({ state: { ...state, rules: { ...state.rules, duoOnly: true } } });
  assert.equal(strict.find('peopleList', '[data-person-card="alice"]').querySelectorAll('[data-duet-cancel]').length, 1,
    'duos uniquement : seule l’invitation en attente s’annule ; un duo accepté ne redevient pas un solo (le titre peut être retiré)');
  // E2 : une phrase, sans « Ses propres chansons restent dans sa liste… ».
  assert.match(card('alice').textContent, /Alice chantera aussi en duo avec Marc sur « Hit »\./);
  assert.doesNotMatch(card('alice').textContent, /Ses propres chansons restent/);
  assert.match(card('alice').textContent, /Confirme la présence d’Alice pour son prochain passage\./);
  assert.ok(card('alice').querySelector('[data-confirm-person="alice"]') && card('alice').querySelector('[data-defer-person="alice"]'),
    'présence et report : une seule question, deux réponses');
  assert.doesNotMatch(card('alice').textContent, /C’est bientôt au tour/, 'pas de seconde question');

  assert.equal(page.node('peopleList').querySelector('[data-person-card="bob"]'), null, 'Bob, géré ailleurs, n’est pas sur la page');
  assert.equal(status('carla'), `2e dans la file · vers ${timeOf(at)}`);
  // Regression: soirée du 2 octobre — Mel voyait la demande de JP sans aucun
  // bouton. Si c'est bien Bob, il reprend sa fiche avec le code du bar, depuis
  // « Voir toute la table ».
  await page.click(page.node('tableAllButton'));
  await page.tap('tableSheetList', '[data-sheet-claim="bob"]');
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Gérer les chansons de Bob');
  assert.ok(page.node('claimCode'), 'code de reprise demandé');
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));
  // Personne partie : sa fiche reste, sans réponse ni modification possibles.
  // Regression: U7 (quatrième relecture) — « Seul le téléphone qui gère Dan
  // peut répondre. » sur le téléphone qui le gère. Le serveur refuse désormais
  // d'inviter une personne partie ; une invitation restée d'une sauvegarde
  // d'une version précédente se répond une fois Dan réactivé.
  assert.match(card('dan').textContent, /Léa propose un duo sur « Slow »\..*Pour répondre, demande au bar de réactiver Dan\./s);
  assert.doesNotMatch(card('dan').textContent, /Seul le téléphone/);
  assert.equal(card('dan').querySelector('[data-duet-answer]'), null, 'pas de réponse pour une personne partie');
  assert.equal(card('dan').querySelector('[data-rename-person]'), null);
  assert.equal(card('dan').querySelector('[data-remove-song]'), null);
  assert.ok(card('dan').querySelector('[data-lyrics-title="Rock"]'), 'les paroles restent consultables');

  assert.match(card('carla').textContent, /Passage repoussé : encore 2 chansons avant Carla\. Son titre sort de KaraFun et garde son tour\./);
  assert.ok(card('carla').querySelector('[data-ready-person="carla"]'));
  assert.equal(card('carla').querySelector('[data-defer-person="carla"]').textContent, 'Encore une chanson');
  assert.match(card('carla').textContent, /Présence confirmée pour ce passage\./);
  assert.match(card('carla').textContent, /Aucune chanson préparée\./);

  assert.equal(status('dan'), 'Parti · historique conservé');
  assert.equal(status('eve'), 'Chanson prête dans la file', 'titre envoyé connu par « me »');
  assert.match(card('eve').textContent, /Prête.*bientôt sur scène/);

  const english = await open({ state, languages: ['en'] });
  assert.match(english.find('peopleList', '[data-person-card="carla"]').querySelector('.person-state').textContent,
    new RegExp(`^2nd in the queue · around ${timeOf(at, 'en')}`));
  assert.match(english.find('peopleList', '[data-person-card="dan"]').textContent, /To answer, ask the bar to bring Dan back\./);
  assert.match(english.find('peopleList', '[data-person-card="alice"]').textContent, /THEIR LIST · 2 SONGS/);
});

// Textes revus avec le gérant le 20 décembre 2026, après l'audit côté
// participant : « Ma liste » sur un téléphone qui ne gère qu'une personne,
// l'effectif de la table seulement quand il dit autre chose que le bouton, et
// une seule façon de dire qu'une fiche est vide.
test('fiches : « Ma liste » pour une seule personne gérée, effectif masqué s’il répète le bouton, fiche vide dite une fois', async () => {
  const card = (page, id) => page.find('peopleList', `[data-person-card="${id}"]`);
  // Boutons de la fiche d'un titre : l'ajout, et le remplacement sous « Plus de choix ».
  const sheetButtons = async (page, id) => {
    await page.tap('peopleList', `[data-add-song="${id}"]`);
    await pickCatalogSong(page);
    return [page.node('appendSong').textContent, page.node('replaceSong').textContent];
  };

  // Une seule personne gérée, une autre à la table sur son propre téléphone.
  const state = baseState();
  state.table.activeCount = 2;
  state.tablePeople.push(person('bob', 'Bob', { songs: [{ entryId: 'b1', title: 'Rock' }] }));
  const one = await open({ state });
  assert.match(card(one, 'alice').textContent, /MA LISTE · 1 CHANSON/);
  assert.doesNotMatch(card(one, 'alice').textContent, /SA LISTE/);
  assert.equal(one.node('peopleCount').hidden, true, '2 présentes, 2 inscrites : « Voir toute la table (2) » le dit déjà');
  assert.equal(one.node('peopleCount').textContent, '');
  assert.equal(one.node('tableAllButton').textContent, 'Voir toute la table (2)');
  assert.deepEqual(await sheetButtons(one, 'alice'), ['Ajouter à ma liste', 'Remplacer ma prochaine chanson']);
  const oneEnglish = await open({ state, languages: ['en'] });
  assert.match(card(oneEnglish, 'alice').textContent, /MY LIST · 1 SONG/);
  assert.equal(oneEnglish.node('peopleCount').hidden, true);
  assert.deepEqual(await sheetButtons(oneEnglish, 'alice'), ['Add to my list', 'Replace my next song']);

  // Quelqu'un est parti : les deux nombres diffèrent, l'effectif revient.
  state.tablePeople[1].active = false;
  state.table.activeCount = 1;
  await one.poll();
  assert.equal(one.node('peopleCount').hidden, false);
  assert.equal(one.node('peopleCount').textContent, '1 présente · 2 inscrites à la table');

  // Deux personnes gérées, dont une partie (sa fiche reste affichée) : « Sa liste ».
  const two = baseState();
  two.tablePeople.push(person('dan', 'Dan', { active: false, songs: [{ entryId: 'd1', title: 'Rock' }] }));
  two.managedIds = ['alice', 'dan'];
  const pair = await open({ state: two });
  assert.match(card(pair, 'alice').textContent, /SA LISTE · 1 CHANSON/);
  assert.match(card(pair, 'dan').textContent, /SA LISTE · 1 CHANSON/);
  assert.deepEqual(await sheetButtons(pair, 'alice'), ['Ajouter à sa liste', 'Remplacer sa prochaine chanson']);

  // Fiche sans rien : l'état « Pas encore de chanson » suffit sous le prénom.
  const bare = baseState();
  bare.tablePeople = [person('alice', 'Alice')];
  const blank = await open({ state: bare });
  assert.equal(card(blank, 'alice').querySelector('.person-state').textContent, 'Pas encore de chanson');
  assert.equal(card(blank, 'alice').querySelector('.empty-copy'), null, 'pas de seconde phrase pour dire la même chose');
  assert.doesNotMatch(card(blank, 'alice').textContent, /Aucune chanson préparée/);
  // Un titre déjà parti dans la file, ou chanté en ce moment : une seule phrase, vraie.
  bare.tablePeople = [person('alice', 'Alice', { inKaraFun: [{ title: 'Envoyé', entryId: 'k1' }] })];
  await blank.poll();
  assert.equal(card(blank, 'alice').querySelector('.person-state').textContent, 'Chanson prête dans la file');
  assert.equal(card(blank, 'alice').querySelector('.empty-copy'), null);
  bare.tablePeople = [person('alice', 'Alice', { onStage: true, inKaraFun: [{ title: 'Envoyé', artist: 'Elle', entryId: 'k1', stage: true }] })];
  await blank.poll();
  assert.equal(card(blank, 'alice').querySelector('.song-mark').textContent, 'SUR SCÈNE');
  assert.doesNotMatch(card(blank, 'alice').textContent, /DÉJÀ PRÊTE|Aucune chanson|Elle · sur scène/);
});

// ================================================================ actions depuis les fiches
test('fiches : répondre, annuler, retirer, confirmer, avec le message de chaque action', async () => {
  const state = baseState({ rules: { requirePresence: true } });
  state.tablePeople[0] = person('alice', 'Alice', {
    songs: [{ entryId: 'e1', title: 'Duo 1', duet: { state: 'pending', partnerName: 'Zoé' } }],
    invites: [{ entryId: 'x1', fromName: 'Marc', song: { title: 'Hit' } }],
    sentJoinRequests: [{ ownerId: 'bruno', ownerName: 'Bruno', entryId: 'b1', song: { title: 'Tube' } }],
    needConfirm: true,
  });
  const page = await open({ state });
  const base = { table: '1', access: 'secret', personId: 'alice' };
  const steps = [
    ['[data-duet-answer="yes"]', '/api/table/duet/answer', { entryId: 'x1', accept: true }, 'Duo accepté.'],
    // « Refuser » de la fiche ouvre l'étape du refus (B3) : essai « B3 : Refuser depuis la fiche ».
    ['[data-duet-cancel="e1"]', '/api/table/duet/cancel', { entryId: 'e1' }, 'Duo annulé.'],
    ['[data-join-cancel="bruno"]', '/api/table/duet/join/cancel', { ownerId: 'bruno', entryId: 'b1' }, 'Demande de duo annulée.'],
    ['[data-confirm-person="alice"]', '/api/table/confirm', {}, 'Présence confirmée.'],
    ['[data-remove-song="e1"]', '/api/table/song/remove', { entryId: 'e1' }, 'Chanson retirée de la liste.'],
  ];
  for (const [selector, url, extra, message] of steps) {
    const before = page.stateRequests().length;
    await page.tap('peopleList', selector);
    assert.deepEqual(page.posts.at(-1), [url, { ...base, ...extra }], selector);
    assert.equal(page.stateRequests().length, before + 1, `${selector} : la page se met à jour`);
    assert.deepEqual(page.toast(), { text: message, bad: false, warn: false, hidden: false });
  }
  assert.match(page.find('peopleList', '[data-person-card="alice"]').textContent, /Demande de duo envoyée à Bruno pour « Tube »\./);
});

test('fiches : erreurs du serveur (traduites en anglais), réseau coupé, lien de table refusé', async () => {
  let answer = reply(409, { error: 'Cette chanson est déjà prête dans KaraFun.' });
  let stateAnswer;
  const page = await open({ respond: url => url === '/api/table/song/remove' ? answer : url.startsWith('/api/state?') ? stateAnswer : undefined });
  await openSongMenu(page, 'alice', 'e1');
  const remove = page.find('peopleList', '[data-remove-song="e1"]');
  await page.click(remove);
  assert.deepEqual(page.toast(), { text: 'Cette chanson est déjà prête dans KaraFun.', bad: true, warn: false, hidden: false });
  assert.equal(remove.disabled, false, 'bouton de nouveau utilisable');
  answer = new TypeError('Failed to fetch');
  await page.tap('peopleList', '[data-remove-song="e1"]');
  assert.equal(page.toast().bad, true, 'réseau coupé : message d’erreur');
  assert.equal(page.toast().text, 'Connexion perdue : réessaie dans un instant.');
  answer = reply(500, {});
  await page.tap('peopleList', '[data-remove-song="e1"]');
  assert.equal(page.toast().text, 'Une erreur est survenue.', 'erreur sans message : texte générique');
  answer = reply(403, {});
  await page.tap('peopleList', '[data-remove-song="e1"]');
  assert.equal(page.toast().text, 'Lien de table invalide.', '403 sans code : message de lien');
  assert.equal(page.node('fatalBox').hidden, true);
  answer = reply(403, { error: 'Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.', code: 'TABLE_ACCESS' });
  // La page relit d'abord l'état (C3) : accepté, elle reste ; refusé, lien périmé.
  await page.tap('peopleList', '[data-remove-song="e1"]');
  await page.settle();
  assert.equal(page.node('fatalBox').hidden, true, 'l’état se lit encore : la page reste');
  stateAnswer = reply(403, { error: 'Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.', code: 'TABLE_ACCESS' });
  await page.tap('peopleList', '[data-remove-song="e1"]');
  await page.settle();
  assertInvalidLink(page);

  const english = await open({ languages: ['en'], respond: url => url === '/api/table/song/remove'
    ? reply(403, { error: 'Ce téléphone ne gère pas cette personne. Demande au bar un code de reprise si tu as changé de téléphone.' }) : undefined });
  await english.tap('peopleList', '[data-remove-song="e1"]');
  assert.equal(english.toast().text, 'This phone doesn’t manage this person. Ask the bar for a recovery code if you changed phones.');
  assert.equal(english.toast().bad, true);
});

test('renommer et changer l’ordre : fenêtres, contrôles et envois', async () => {
  const state = baseState();
  state.tablePeople[0].songs.push({ entryId: 'e2', songId: 2, title: 'Deuxième', artist: 'Moi' });
  const page = await open({ state });
  const renameButton = page.find('peopleList', '[data-rename-person="alice"]');
  renameButton.focus();
  await page.click(renameButton);
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Renommer Alice');
  assert.equal(page.node('renameInput').value, 'Alice');
  assert.equal(page.document.activeElement, page.node('renameInput'), 'curseur dans le champ');
  assert.equal(page.node('renameInput').selected, true, 'prénom sélectionné pour être retapé');
  page.node('renameInput').value = '   ';
  await page.submit('renameForm');
  assert.deepEqual(page.toast(), { text: 'Indique un prénom.', bad: true, warn: false, hidden: false });
  page.node('renameInput').value = 'Alice';
  await page.submit('renameForm');
  assert.equal(page.sheetOpen(), false, 'même prénom : fermeture sans envoi');
  assert.equal(page.posts.length, 0);
  assert.equal(page.document.activeElement, renameButton, 'le focus revient au bouton « Renommer »');
  await page.click(renameButton);
  page.node('renameInput').value = ' Alicia ';
  await page.submit('renameForm');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person/rename', { table: '1', access: 'secret', personId: 'alice', name: 'Alicia' }]);
  assert.equal(page.toast().text, 'Prénom modifié.');
  assert.equal(page.sheetOpen(), false);

  await page.tap('peopleList', '[data-reorder-song="e2"]');
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Ordre des chansons d’Alice');
  assert.match(page.sheetHtml(), /Déplace « Deuxième » sans changer la place d’Alice dans la file\./);
  // Le titre de la fenêtre dit déjà de qui : ni « sa liste » ni « ma liste » sous le prénom.
  assert.match(page.sheetHtml(), /<label class="field" for="newSongPosition">Nouvelle position<\/label>/);
  assert.equal(page.node('newSongPosition').value, '1', 'position actuelle présélectionnée');
  await page.click(page.node('saveSongPosition'));
  assert.equal(page.sheetOpen(), false, 'même position : rien à envoyer');
  assert.equal(page.posts.length, 1);
  await page.tap('peopleList', '[data-reorder-song="e2"]');
  await page.change('newSongPosition', '0');
  await page.click(page.node('saveSongPosition'));
  assert.deepEqual(page.posts.at(-1), ['/api/table/song/reorder', { table: '1', access: 'secret', personId: 'alice', entryId: 'e2', toIndex: 0 }]);
  assert.equal(page.toast().text, 'Ordre des chansons mis à jour.');
});

// Demande du 18 décembre 2026 : l'ordre de sa liste se change au doigt (poignée
// ⠿), plus par une liste déroulante. Le DOM simulé ne calcule pas la mise en
// page : le glisser lui-même est essayé dans un vrai navigateur
// (client-song-drag.test.js) ; ici, la poignée, le clavier, le toucher sans
// glisser et la liste gardée telle quelle pendant l'enregistrement.
test('glisser-déposer des titres : poignée sur chaque titre de sa liste, ↑ et ↓ au clavier, rappel du geste au toucher', async () => {
  const single = await open();
  assert.equal(single.node('peopleList').querySelectorAll('[data-drag-song]').length, 0, 'un seul titre : rien à réordonner');

  const state = baseState();
  state.tablePeople[0].songs.push({ entryId: 'e2', songId: 2, title: 'Deuxième', artist: 'Moi' }, { entryId: 'e3', songId: 3, title: 'Troisième', artist: 'Moi' });
  let hold = null, refuse = false;
  const page = await open({ state, respond: (url, body, current) => {
    if (url !== '/api/table/song/reorder') return undefined;
    if (refuse) return reply(400, { error: 'Le prochain titre est en cours d’envoi à KaraFun. Réordonne les suivants ou réessaie dans un instant.' });
    const apply = () => {
      const songs = current.state.tablePeople[0].songs;
      const [moved] = songs.splice(songs.findIndex(song => song.entryId === body.entryId), 1);
      songs.splice(body.toIndex, 0, moved);
      return { ok: true };
    };
    return hold ? hold.then(apply) : apply();
  } });
  const order = () => page.node('peopleList').querySelectorAll('[data-drag-song]').map(node => node.dataset.dragSong);
  const handle = id => page.find('peopleList', `[data-drag-song="${id}"]`);
  assert.deepEqual(order(), ['e1', 'e2', 'e3'], 'une poignée par titre, dans l’ordre de la liste');
  assert.equal(handle('e1').getAttribute('aria-label'), 'Déplacer « Mon titre » (flèches haut et bas)');
  assert.equal(handle('e1').getAttribute('title'), 'Fais glisser pour changer l’ordre');
  assert.equal(handle('e1').closest('[data-song-row]').dataset.songRow, 'r:alice:e1', 'poignée dans la ligne du titre, hors du « ⋯ »');
  assert.equal(handle('e1').closest('.song-menu'), null);
  assert.ok(handle('e1').querySelector('svg'), 'poignée dessinée (⠿)');

  // Toucher sans glisser : le geste rappelé, rien d'envoyé.
  await page.click(handle('e2'));
  assert.deepEqual(page.toast(), { text: 'Fais glisser ⠿ vers le haut ou le bas pour changer l’ordre.', bad: false, warn: false, hidden: false });
  assert.equal(page.posts.length, 0);

  // ↑ sur le deuxième titre : premier ; le focus reste sur sa poignée redessinée.
  handle('e2').focus();
  const up = page.dispatch(handle('e2'), 'keydown', { key: 'ArrowUp' });
  assert.equal(up.defaultPrevented, true, 'la page ne défile pas');
  await page.settle();
  assert.deepEqual(page.posts.at(-1), ['/api/table/song/reorder', { table: '1', access: 'secret', personId: 'alice', entryId: 'e2', toIndex: 0 }]);
  assert.deepEqual(order(), ['e2', 'e1', 'e3']);
  assert.equal(page.toast().text, 'Ordre des chansons mis à jour.');
  assert.ok(page.document.activeElement === handle('e2'), 'focus rendu à la même poignée');
  // Déjà premier, déjà dernier, autre touche : rien.
  page.dispatch(handle('e2'), 'keydown', { key: 'ArrowUp' });
  page.dispatch(handle('e3'), 'keydown', { key: 'ArrowDown' });
  assert.equal(page.dispatch(handle('e3'), 'keydown', { key: 'a' }).defaultPrevented, false);
  await page.settle();
  assert.equal(page.posts.length, 1);

  // Enregistrement en cours : le relevé de 4 s ne redessine pas la liste ; une
  // seconde flèche attend la fin du premier envoi.
  let release;
  hold = new Promise(resolve => { release = resolve; });
  const held = handle('e1');
  page.dispatch(held, 'keydown', { key: 'ArrowDown' });
  await page.settle();
  page.dispatch(held, 'keydown', { key: 'ArrowDown' });
  page.state.tablePeople[0].songs[2].title = 'Troisième (renommé)';
  await page.poll();
  assert.equal(page.document.contains(held), true, 'liste gardée telle quelle pendant l’envoi');
  assert.doesNotMatch(page.node('peopleList').textContent, /renommé/);
  release();
  hold = null;
  await page.settle();
  assert.equal(page.posts.filter(([url]) => url === '/api/table/song/reorder').length, 2, 'une seule flèche envoyée pendant l’envoi');
  assert.deepEqual(order(), ['e2', 'e3', 'e1']);
  assert.match(page.node('peopleList').textContent, /renommé/, 'liste redessinée après l’envoi');

  // Refus du serveur : son message, la liste du serveur redessinée, la poignée de nouveau utilisable.
  refuse = true;
  page.dispatch(handle('e3'), 'keydown', { key: 'ArrowUp' });
  await page.settle();
  assert.deepEqual(page.toast(), { text: 'Le prochain titre est en cours d’envoi à KaraFun. Réordonne les suivants ou réessaie dans un instant.', bad: true, warn: false, hidden: false });
  assert.deepEqual(order(), ['e2', 'e3', 'e1']);
  refuse = false;
  page.dispatch(handle('e3'), 'keydown', { key: 'ArrowUp' });
  await page.settle();
  assert.deepEqual(order(), ['e3', 'e2', 'e1'], 'après un refus, la poignée resservait');

  // Personne partie : plus de poignée (titres en lecture seule).
  page.state.tablePeople[0].active = false;
  await page.poll();
  assert.equal(page.node('peopleList').querySelectorAll('[data-drag-song]').length, 0);
});

test('fenêtre : Tab reste dans la fenêtre, Échap la ferme et rend le focus', async () => {
  const page = await open();
  const opener = page.find('peopleList', '[data-rename-person="alice"]');
  opener.focus();
  await page.click(opener);
  const close = page.find('sheetPanel', '[data-close-sheet]');
  const submit = page.node('renameSubmit');
  submit.focus();
  let event = page.dispatch(page.document.activeElement, 'keydown', { key: 'Tab', shiftKey: false });
  assert.equal(event.defaultPrevented, true);
  assert.equal(page.document.activeElement, close, 'après le dernier bouton, retour au premier');
  event = page.dispatch(close, 'keydown', { key: 'Tab', shiftKey: true });
  assert.equal(event.defaultPrevented, true);
  assert.equal(page.document.activeElement, submit, 'Maj+Tab sur le premier : vers le dernier');
  page.node('renameInput').focus();
  event = page.dispatch(page.node('renameInput'), 'keydown', { key: 'Tab', shiftKey: false });
  assert.equal(event.defaultPrevented, false, 'au milieu : Tab normal');
  page.dispatch(page.node('renameInput'), 'keydown', { key: 'a' });
  assert.equal(page.sheetOpen(), true, 'une autre touche ne ferme rien');
  page.dispatch(page.node('renameInput'), 'keydown', { key: 'Escape' });
  await page.settle();
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.document.activeElement, opener, 'focus rendu au bouton d’origine');
  page.dispatch(page.document, 'keydown', { key: 'Escape' });
  assert.equal(page.sheetOpen(), false, 'fenêtre fermée : Échap sans effet');

  // Fond de la fenêtre touché : fermeture ; bouton d'origine disparu : pas de focus perdu.
  await page.click(opener);
  await page.poll();
  await page.click(page.node('sheet'));
  assert.equal(page.sheetOpen(), false);
  assert.notEqual(page.document.activeElement, opener, 'un bouton retiré de la page ne reprend pas le focus');
});

// ================================================================ inscription et accès
test('accès : « Inscrire une personne » et « Reprendre » mènent au bon formulaire, le titre choisi est gardé', async () => {
  const state = baseState({ managedIds: [] });
  const page = await open({ state, respond: (url, body, self) => {
    if (url === '/api/join' || url === '/api/table/person') {
      const id = body.name === 'Zoé' ? 'zoe' : 'karim';
      self.state.tablePeople.push(person(id, body.name));
      self.state.managedIds = [...self.state.managedIds, id];
      return { id, token: `jeton-${id}` };
    }
    return undefined;
  } });
  await page.click(page.node('nav-catalog'));
  assert.equal(page.node('catalogTarget').textContent,
    'Explore le catalogue. Pour ajouter un titre, inscris une personne ou reprends sa gestion avec un code.');
  await pickCatalogSong(page);
  assert.match(page.find('sheetPanel', 'h3').textContent, /^Avant d’ajouter « Tube »$/);
  assert.match(page.sheetHtml(), /Ton titre restera sélectionné pendant l’inscription\./);
  // Retours du 4 octobre (D3) : reprendre se fait depuis la liste de toute la table.
  await page.tap('sheetPanel', '[data-access-go="claim"]');
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Toute la table');
  assert.ok(page.find('tableSheetList', '[data-sheet-claim="alice"]'), '« C’est moi » prêt à toucher');

  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-song-index="0"]');
  await page.tap('sheetPanel', '[data-access-go="register"]');
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.tabShown(), 'table');
  assert.ok(page.node('joinBox').scrolled, 'téléphone sans personne : il rejoint la table');
  assert.equal(page.document.activeElement, page.node('firstName'));
  page.node('firstName').value = 'Zoé';
  await page.submit('joinForm');
  assert.deepEqual(page.posts.at(-1), ['/api/join', { table: '1', access: 'secret', name: 'Zoé' }]);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), { zoe: 'jeton-zoe' });
  assert.equal(page.node('firstName').value, '');
  // Sans participe à accorder avec le prénom.
  assert.equal(page.toast().text, 'Bienvenue, Zoé\u00a0!');
  assert.equal(page.sheetOpen(), true, 'le titre choisi revient tout de suite');
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Tube');
  assert.match(page.sheetHtml(), /Pour Zoé/);
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));

  // Téléphone qui gère déjà quelqu'un : ajouter une personne sans téléphone.
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Tube');
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));
  page.state.managedIds = ['zoe'];
  const register = Object.assign(new Element(page, 'button', { 'data-access-go': 'register' }), { parent: page.node('catalogAccessActions') });
  page.dispatch(register, 'click');
  await page.settle();
  assert.ok(page.node('addPersonBox').scrolled, 'table déjà occupée : ajouter une personne');
  assert.equal(page.document.activeElement, page.node('newName'));
  page.node('newName').value = 'Karim';
  await page.submit('addPersonForm');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person', { table: '1', access: 'secret', name: 'Karim', noPhone: true }]);
  assert.equal(page.node('newName').value, '');
  assert.equal(page.toast().text, 'Karim a rejoint la table.');

  page.node('newName').value = '';
  await page.submit('addPersonForm');
  assert.deepEqual(page.toast(), { text: 'Indique un prénom.', bad: true, warn: false, hidden: false });
  page.node('firstName').value = '';
  await page.submit('joinForm');
  assert.deepEqual(page.toast(), { text: 'Indique un prénom.', bad: true, warn: false, hidden: false });
});

test('accès : table vide vers « Commencer », « En solo » déjà géré sans effet', async () => {
  const empty = await open({ state: baseState({ tablePeople: [], managedIds: [] }) });
  await empty.click(empty.node('nav-catalog'));
  await empty.tap('catalogAccessActions', '[data-access-go="register"]');
  assert.equal(empty.tabShown(), 'table');
  assert.ok(empty.node('joinBox').scrolled);
  assert.equal(empty.document.activeElement, empty.node('firstName'));

  const state = baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 2 }, recoveryPeople: [person('bob', 'Bob')] });
  const solo = await open({ state, path: '/t/Comptoir/secret' });
  await solo.click(solo.node('nav-catalog'));
  const stray = Object.assign(new Element(solo, 'button', { 'data-access-go': 'claim' }), { parent: solo.node('catalogAccessActions') });
  solo.dispatch(stray, 'click');
  await solo.settle();
  assert.equal(solo.tabShown(), 'catalog', 'déjà inscrit en solo : pas de reprise');
});

// ================================================================ Battle
test('Battle : vote oui/non, vote par titre, choix obligatoire et résultats en direct', async () => {
  const closesAt = Date.now() + 120000;
  const state = baseState({ battle: { id: 'b1', phase: 'voting', mode: 'yesno', eligiblePersonIds: ['alice'], votedPersonIds: [], closesAt,
    eligible: 4, threshold: 2, voters: 1, minVoters: 2, registered: 4 } });
  const page = await open({ state });
  assert.match(page.node('battleText').textContent, /^Vote ouvert : oui ou non\. Fin du vote dans [12]:\d\d\. 1 votant sur 4 ; il en faut au moins 2\./);
  await page.tap('battleVotes', '[data-battle-vote="alice"][data-choice="no"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/battle/vote', { table: '1', access: 'secret', personId: 'alice', choice: 'no' }]);
  assert.equal(page.toast().text, 'Vote enregistré.');

  page.state.battle = { ...page.state.battle, id: 'b2', mode: 'songs', noVotes: 1, voters: 3,
    songOptions: [{ songId: 9, title: 'Tube', artist: 'Groupe', votes: 2 }, { songId: 10, title: 'Autre', artist: '', votes: 0 }] };
  await page.poll();
  const rows = () => page.node('battleVotes').querySelectorAll('.battle-options li');
  assert.deepEqual(rows().map(row => [row.querySelector('span').textContent, row.querySelector('b').textContent]),
    [['Tube — Groupe', '2 voix · en tête'], ['Autre', '0 voix'], ['Pas de Battle', '1 voix']]);
  const before = page.posts.length;
  await page.tap('battleVotes', '[data-battle-vote="alice"]');
  assert.deepEqual(page.toast(), { text: 'Choisis un titre ou « Pas de Battle ».', bad: true, warn: false, hidden: false });
  assert.equal(page.posts.length, before, 'rien n’est envoyé sans choix');

  // Pendant le choix, les voix changent : la liste n'est pas recréée, le choix reste.
  const select = page.node('battleChoice-alice');
  select.value = '10';
  page.state.battle.songOptions[1].votes = 3;
  await page.poll();
  assert.equal(page.node('battleChoice-alice'), select, 'même liste de choix');
  assert.equal(select.value, '10');
  assert.deepEqual(rows().map(row => row.querySelector('b').textContent), ['2 voix', '3 voix · en tête', '1 voix']);
  assert.deepEqual(rows().map(row => row.querySelector('i').style.width), ['67%', '100%', '33%']);
  await page.tap('battleVotes', '[data-battle-vote="alice"]');
  assert.deepEqual(page.posts.at(-1)[1], { table: '1', access: 'secret', personId: 'alice', choice: '10' });
});

// Regression: retours du bar — une personne arrivée après l'ouverture du
// vote Battle doit pouvoir voter dès l'état suivant, sans recharger la page.
test('Battle : la personne admise au vote après son ouverture voit le vote au prochain état (FR et EN)', async () => {
  for (const [languages, label, text, notice] of [
    [['fr-FR'], 'Oui', /2 votants sur 6 ; il en faut au moins 5\./, 'Vote Battle : toute la salle chante !'],
    [['en-GB'], 'Yes', /2 voters out of 6; at least 5 needed\./, null],
  ]) {
    const state = baseState({ battle: { id: 'late', phase: 'voting', mode: 'yesno', eligiblePersonIds: ['bob', 'carl', 'dan', 'eve', 'fay'],
      votedPersonIds: ['bob'], closesAt: Date.now() + 120000, eligible: 5, threshold: 5, voters: 1, yesVotes: 1, noVotes: 0,
      minVoters: 5, registered: 6 } });
    const page = await open({ state, languages });
    assert.equal(page.node('battleVotes').querySelector('[data-battle-vote="alice"]'), null, 'pas encore électrice : pas de vote');
    assert.equal(page.node('attention').hidden, true, 'ni notification de vote');
    page.state.battle = { ...page.state.battle, eligiblePersonIds: [...page.state.battle.eligiblePersonIds, 'alice'],
      eligible: 6, voters: 2, votedPersonIds: ['bob', 'carl'] };
    await page.poll();
    assert.match(page.node('battleText').textContent, text, 'l’électorat agrandi est affiché');
    const button = page.find('battleVotes', '[data-battle-vote="alice"][data-choice="yes"]');
    assert.ok(button, 'le vote apparaît sans recharger');
    assert.equal(button.textContent, label);
    assert.equal(page.node('attention').hidden, false, 'la demande de vote s’affiche');
    if (notice) assert.equal(page.node('attentionTitle').textContent, notice);
    await page.tap('battleVotes', '[data-battle-vote="alice"][data-choice="yes"]');
    assert.deepEqual(page.posts.at(-1), ['/api/table/battle/vote', { table: '1', access: 'secret', personId: 'alice', choice: 'yes' }]);
  }
});

test('Battle : proposition à plusieurs, créneaux ouverts sur le catalogue, retrait, limites et messages du vote', async () => {
  const state = baseState();
  state.tablePeople.push(person('bob', 'Bob'));
  state.managedIds = ['alice', 'bob'];
  let proposeAnswer = { ok: true, battle: { phase: 'requested' } };
  const songs = [1, 2, 3, 4].map(n => ({ songId: 40 + n, title: `Titre ${n}`, artist: 'Groupe' }));
  const page = await open({ state, respond: url => {
    if (url.startsWith('/api/search?')) return songs;
    if (url === '/api/table/battle/propose') return proposeAnswer;
    return undefined;
  } });
  const openProposal = async () => {
    await page.tap('battleVotes', '[data-battle-propose]');
    assert.equal(page.find('sheetPanel', 'h3').textContent, 'Proposer une Battle');
  };
  const slots = () => page.node('battleSelected').querySelectorAll('li').map(li => li.querySelector('b')?.textContent || li.querySelector('[data-battle-slot]')?.textContent);
  // Un créneau vide ouvre le catalogue, champ de recherche vidé ; le titre
  // touché remplit le créneau et ramène à la proposition (demande du
  // 18 décembre 2026, suite : deux gestes avant de pouvoir taper). Le curseur
  // n'entre pas dans la recherche : au téléphone, le clavier cacherait les
  // pochettes ; on touche le champ pour taper (retour du gérant, même jour).
  const openSlot = async slot => {
    const focused = page.node('searchInput').focusCount || 0;
    await page.tap('battleSelected', `[data-battle-slot="${slot}"]`);
    assert.equal(page.sheetOpen(), false, 'la fenêtre laisse la place au catalogue');
    assert.equal(page.tabShown(), 'catalog');
    assert.equal(page.node('battlePickBar').hidden, false, 'choix Battle annoncé');
    assert.equal(page.node('searchInput').focusCount || 0, focused, 'pas de clavier ouvert d’office : le catalogue reste visible');
    assert.notEqual(page.document.activeElement, page.node('searchInput'), 'curseur hors de la recherche');
    assert.equal(page.node('searchInput').value, '', 'champ vidé');
  };
  const pick = async (slot, index) => {
    await openSlot(slot);
    await page.tap('catalogContent', `[data-song-index="${index}"]`);
    assert.equal(page.sheetOpen(), true, 'titre touché : retour à la proposition');
  };
  await openProposal();
  assert.deepEqual(page.node('battleProposer').querySelectorAll('option').map(option => option.textContent), ['Alice', 'Bob'], 'qui propose ?');
  assert.equal(page.$('battleSearch'), null, 'la recherche est celle du catalogue');
  assert.doesNotMatch(page.sheetHtml(), /Parcourir le catalogue/);
  // Trois créneaux numérotés, toujours visibles : on voit qu'on peut proposer
  // jusqu'à trois titres ; un seul suffit pour le vote (demande du 18 décembre
  // 2026, sans obligation de trois titres).
  assert.deepEqual(slots(), ['1＋ Choisir le titre 1', '2＋ Choisir le titre 2', '3＋ Choisir le titre 3']);
  assert.equal(page.node('battleSlotCount').textContent, '0/3');
  assert.equal(page.node('startBattleVote').disabled, true);
  assert.equal(page.node('startBattleVote').textContent, 'Lancer le vote');
  await page.change('battleProposer', 'bob');
  await openSlot(0);
  await page.type('searchInput', 'Titre');
  await page.runTimers(300);
  assert.match(page.node('catalogContent').textContent, /^Résultats pour « Titre »/);
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(page.sheetOpen(), true, 'titre touché : retour à la proposition');
  assert.equal(page.toast().text, '« Titre 1 » ajouté à la Battle.');
  assert.deepEqual(slots(), ['Titre 1', '2＋ Choisir le titre 2', '3＋ Choisir le titre 3'], 'les créneaux libres restent proposés');
  assert.equal(page.node('battleSlotCount').textContent, '1/3');
  assert.equal(page.node('startBattleVote').disabled, false, 'un titre : le vote peut partir');
  assert.equal(page.node('battleProposer').value, 'bob', 'la personne qui propose est gardée');
  // Créneau suivant : la recherche d'avant reste affichée, le titre déjà
  // retenu y est marqué ; le toucher de nouveau laisse le catalogue ouvert.
  await openSlot(1);
  assert.equal(page.find('catalogContent', '[data-song-index="0"]').getAttribute('aria-pressed'), 'true', 'titre retenu marqué ✓');
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.deepEqual(page.toast(), { text: 'Titre déjà proposé.', bad: true, warn: false, hidden: false });
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.tabShown(), 'catalog');
  await page.tap('catalogContent', '[data-song-index="1"]');
  assert.equal(page.sheetOpen(), true);
  assert.deepEqual(slots(), ['Titre 1', 'Titre 2', '3＋ Choisir le titre 3']);
  assert.equal(page.node('battleSlotCount').textContent, '2/3');
  assert.equal(page.node('battleMyChoice').value, '41', 'son vote : premier titre');
  await page.change('battleMyChoice', '42');
  await pick(2, 2);
  assert.equal(page.node('battleMyChoice').value, '42', 'le vote choisi est gardé au retour du catalogue');
  assert.equal(page.node('battleSlotCount').textContent, '3/3');
  assert.equal(page.node('battleSelected').querySelector('[data-battle-slot]'), null, 'créneaux pleins : plus de case vide');
  assert.equal(page.node('startBattleVote').disabled, false);
  // Créneaux pleins : « Proposer en Battle » depuis la fiche d'un titre refuse un quatrième.
  await page.tap('sheetPanel', '[data-close-sheet]');
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-song-index="3"]');
  await page.click(page.node('songBattle'));
  assert.deepEqual(page.toast(), { text: 'Trois titres maximum.', bad: true, warn: false, hidden: false });
  await page.tap('sheetPanel', '[data-close-sheet]');
  await openProposal();
  assert.equal(page.node('battleMyChoice').value, '42', 'fenêtre rouverte : le vote choisi reste');
  await page.tap('battleSelected', '[data-battle-remove="1"]');
  assert.deepEqual(slots(), ['Titre 1', 'Titre 3', '3＋ Choisir le titre 3']);
  assert.equal(page.node('battleMyChoice').value, '41', 'titre retiré : le vote revient au premier');
  assert.equal(page.node('startBattleVote').disabled, false, 'titre retiré : deux titres, le vote peut toujours partir');
  await page.tap('battleSelected', '[data-battle-remove="0"]');
  await page.tap('battleSelected', '[data-battle-remove="0"]');
  assert.deepEqual(slots(), ['1＋ Choisir le titre 1', '2＋ Choisir le titre 2', '3＋ Choisir le titre 3']);
  assert.equal(page.node('battleMyChoice').textContent, 'Ajoute d’abord un titre');
  assert.equal(page.node('battleMyChoice').disabled, true);
  assert.equal(page.node('startBattleVote').disabled, true, 'rien à proposer');
  // Bouton forcé (page restée ouverte) : rien ne part sans titre.
  const posted = page.posts.length;
  page.dispatch(page.node('startBattleVote'), 'click');
  await page.settle();
  assert.equal(page.posts.length, posted);
  assert.deepEqual(page.toast(), { text: 'Choisis au moins un titre.', bad: true, warn: false, hidden: false });

  for (const [slot, index] of [[0, 3], [1, 0], [2, 1]]) await pick(slot, index);
  await page.click(page.node('startBattleVote'));
  assert.deepEqual(page.posts.at(-1), ['/api/table/battle/propose', { table: '1', access: 'secret', personId: 'bob',
    songs: [44, 41, 42].map(songId => ({ songId, title: `Titre ${songId - 40}`, artist: 'Groupe' })), proposerChoice: 44 }]);
  assert.equal(page.toast().text, 'Majorité obtenue : le bar est prévenu.');
  assert.equal(page.sheetOpen(), false);

  for (const [answer, message] of [[{ battle: { phase: 'voting', voteMinutes: 5 } }, 'Vote Battle ouvert pendant 5 minutes.'],
    [{ battle: { phase: 'voting', voteMinutes: 1 } }, 'Vote Battle ouvert pendant 1 minute.'], [{ ok: true }, 'Vote Battle ouvert.']]) {
    proposeAnswer = answer;
    await openProposal();
    assert.equal(page.node('battleSlotCount').textContent, '0/3', 'nouvelle proposition : créneaux vides');
    assert.equal(page.node('battleProposer').value, 'bob', 'la personne qui propose est retenue');
    await pick(0, 0);
    await page.click(page.node('startBattleVote'));
    assert.equal(page.toast().text, message);
    assert.equal(page.posts.at(-1)[1].songs.length, 1, 'proposition d’un seul titre envoyée');
  }
});

// Demande du gérant du 26 octobre 2026 : rejoindre la Battle depuis la page,
// puis revenir. Pas de « rescanne le QR de ta table » : l'onglet d'origine
// reste ouvert et la notification y ramène.
test('Battle : « Rejoindre la Battle » ouvre la télécommande KaraFun dans un nouvel onglet ; à la fin, notification puis « Te revoilà ! »', async () => {
  const LINK = 'https://www.karafun.fr/123456';
  const alerts = { secure: true, notification: { permission: 'granted' }, storage: { kfAlerts: '1' } };
  const hide = async (page, hidden) => { page.document.hidden = hidden; page.dispatch(page.document, 'visibilitychange'); await page.settle(); };
  const page = await open(alerts);
  assert.equal(page.node('battleJoin').hidden, true, 'pas de Battle en tête de KaraFun : pas de bouton');
  page.state.battle = { ...page.state.battle, id: 'b7', phase: 'cooldown', joinUrl: LINK };
  await page.poll();
  const link = page.node('battleJoinLink');
  assert.equal(page.node('battleJoin').hidden, false);
  assert.equal(link.tag, 'a');
  assert.equal(link.textContent, 'Rejoindre la Battle');
  assert.equal(link.getAttribute('href'), LINK);
  assert.equal(link.getAttribute('target'), '_blank', 'nouvel onglet : la page d’origine reste ouverte');
  assert.equal(link.getAttribute('rel'), 'noopener');
  assert.match(page.node('battleJoin').textContent, /À la fin de la Battle, appuie sur ← Retour pour revenir ici\./);
  assert.doesNotMatch(page.node('battleJoin').textContent, /rescanne/i);

  // Le bouton touché, la page passe en arrière-plan ; la Battle passe sur
  // scène. KaraFun se déconnecte un instant : le serveur ne lit plus sa file,
  // la page garde le bouton sans conclure à la fin de la Battle.
  await hide(page, true);
  page.state.stage = { ours: false, kind: 'battle', singer: 'Battle collective', title: 'Tube collectif', artist: 'Groupe' };
  await page.poll();
  page.state.karafun = { connected: false, ready: false, demo: false };
  page.state.stage = null;
  page.state.battle = { ...page.state.battle, joinUrl: null };
  await page.poll();
  assert.equal(page.node('battleJoin').hidden, false, 'coupure de KaraFun : le bouton reste');
  assert.equal(page.node('battleJoinLink').getAttribute('href'), LINK);
  assert.equal(page.notifications.length, 0, 'pas de « Battle terminée » pendant la coupure');
  page.state.karafun = { connected: true, ready: true, demo: false };
  page.state.stage = { ours: false, kind: 'battle', singer: 'Battle collective', title: 'Tube collectif', artist: 'Groupe' };
  page.state.battle = { ...page.state.battle, joinUrl: LINK };
  await page.poll();
  assert.equal(page.notifications.length, 0);
  // La Battle se termine.
  page.state.stage = null;
  page.state.battle = { ...page.state.battle, joinUrl: null };
  await page.poll();
  assert.equal(page.node('battleJoin').hidden, true, 'Battle finie : plus de bouton');
  const [notice] = page.notifications;
  assert.deepEqual([notice?.title, notice?.body, notice?.tag], ['Battle terminée', 'Touche ici pour revenir à ta page karaoké.', 'battle-end-b7-1']);
  notice.onclick();
  assert.equal(page.focusWindow, 1, 'la notification ramène sur la page');
  await page.poll();
  assert.equal(page.notifications.length, 1, 'une seule notification');
  await hide(page, false);
  assert.deepEqual([page.toast().text, page.toast().hidden], ['Te revoilà\u00a0!', false], 'espace insécable du français');
  await page.runTimers(4000);
  await page.poll();
  assert.equal(page.toast().hidden, true, 'message bref, une seule fois');

  // Battle suivante : sa propre notification. Une Battle retirée de KaraFun
  // avant son lancement (jamais sur scène) n'est pas « terminée ».
  await hide(page, true);
  page.state.battle = { ...page.state.battle, id: 'b8', joinUrl: LINK };
  await page.poll();
  page.state.battle = { ...page.state.battle, joinUrl: null };
  await page.poll();
  assert.equal(page.node('battleJoin').hidden, true, 'Battle retirée : plus de bouton');
  // Arrivée du lien, page cachée : « la Battle commence » (B3) ; retirée avant son lancement : pas de « Battle terminée ».
  assert.deepEqual(page.notifications.map(item => item.tag), ['battle-end-b7-1', 'battle-start-b8-1'], 'Battle retirée avant son lancement : pas de « Battle terminée »');
  assert.deepEqual([page.notifications[1].title, page.notifications[1].body],
    ['Karaoké : la Battle commence', 'Touche ici, puis « Rejoindre la Battle » : ton téléphone sert de micro.']);
  page.state.battle = { ...page.state.battle, id: 'b9', joinUrl: LINK };
  page.state.stage = { ours: false, kind: 'battle', singer: 'Battle collective', title: 'Tube collectif', artist: 'Groupe' };
  await page.poll();
  page.state.stage = null;
  page.state.battle = { ...page.state.battle, joinUrl: null };
  await page.poll();
  assert.deepEqual(page.notifications.map(item => item.tag), ['battle-end-b7-1', 'battle-start-b8-1', 'battle-start-b9-1', 'battle-end-b9-1'],
    'une notification par arrivée du lien et par Battle terminée');
  await hide(page, false);

  // Revenue pendant la Battle, page visible à sa fin : ni notification ni message.
  const back = await open(alerts);
  back.state.battle = { ...back.state.battle, phase: 'cooldown', joinUrl: LINK };
  back.state.stage = { ours: false, kind: 'battle', singer: 'Battle collective', title: 'Tube collectif', artist: 'Groupe' };
  await back.poll();
  await hide(back, true);
  await hide(back, false);
  back.state.battle = { ...back.state.battle, joinUrl: null };
  await back.poll();
  assert.equal(back.notifications.length, 0);
  assert.doesNotMatch(back.toast().text, /revoilà/);

  // Page déjà en arrière-plan quand la Battle arrive, sans notification
  // autorisée : rien d'affiché à sa fin, « Te revoilà ! » au retour. En anglais.
  const english = await open({ languages: ['en-US'], hidden: true });
  english.state.battle = { ...english.state.battle, phase: 'cooldown', joinUrl: LINK };
  await english.poll();
  assert.equal(english.node('battleJoinLink').textContent, 'Join the Battle');
  assert.match(english.node('battleJoin').textContent, /When the Battle is over, tap ← Back to come back here\./);
  english.state.battle = { ...english.state.battle, joinUrl: null };
  await english.poll();
  assert.equal(english.notifications.length, 0, 'notifications non autorisées');
  await hide(english, false);
  assert.equal(english.toast().text, 'Welcome back!');
});

// ================================================================ catalogue en erreur
test('catalogue : chaque lecture apporte le QR de table sans changer les URL', async () => {
  const page = await open();
  await page.click(page.node('nav-catalog'));
  const read = page.requests.find(request => request.url.startsWith('/api/catalog/'));
  assert.ok(read, 'le catalogue est demandé');
  assert.equal(read.headers['x-table-id'], '1');
  assert.equal(read.headers['x-table-access'], 'secret');
  const solo = await open({ path: '/t/Comptoir/secret', search: '?invitation=qr-personnel', storage: { 'kfPeople:Comptoir:secret': '{"alice":"jeton-a"}' },
    state: baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 1 } }) });
  await solo.click(solo.node('nav-catalog'));
  const soloRead = solo.requests.find(request => request.url.startsWith('/api/catalog/'));
  assert.equal(soloRead.headers['x-table-id'], 'Comptoir');
  assert.equal(soloRead.headers['x-solo-invitation'], 'qr-personnel');
  assert.equal(soloRead.headers['x-person-tokens'], '["jeton-a"]', 'place continuée dans Safari : son jeton la prouve encore ici');
});

test('catalogue saturé : Réessayer attend Retry-After, même après un changement d’onglet', async () => {
  let attempts = 0;
  let now = Date.now();
  class Clock extends Date { static now() { return now; } }
  const page = await open({ clock: Clock, respond: url => {
    if (!url.startsWith('/api/catalog/categories?')) return undefined;
    return attempts++ === 0
      ? reply(429, { error: 'Beaucoup de recherches en ce moment. Réessaie dans quelques secondes.' }, { 'Retry-After': '5' })
      : [{ name: 'Années 80', filter: 'pl_1' }];
  } });
  await page.click(page.node('nav-catalog'));
  const retry = page.find('catalogContent', '[data-retry]');
  assert.equal(retry.disabled, true);
  assert.match(retry.textContent, /Réessayer dans 5 s/);
  page.dispatch(retry, 'click');
  await page.settle();
  assert.equal(attempts, 1, 'un clic forcé ne relance pas la demande pendant le délai');
  await page.tap(page.body, '[data-catalog="styles"]');
  assert.equal(attempts, 1, 'changer de sélection ne contourne pas non plus le délai');
  const timer = [...page.timers.values()].find(value => value.ms > 4000 && value.ms <= 5000);
  assert.ok(timer, 'le délai du serveur programme le déblocage');
  await page.click(page.node('nav-table'));
  assert.ok(![...page.timers.values()].some(value => value.fn === timer.fn), 'le minuteur est retiré hors du catalogue');
  await page.click(page.node('nav-catalog'));
  assert.equal(attempts, 1, 'revenir au catalogue ne contourne pas le délai');
  assert.equal(page.find('catalogContent', '[data-retry]').disabled, true);
  const resumed = [...page.timers.values()].find(value => value.ms > 4000 && value.ms <= 5000);
  assert.ok(resumed, 'le temps restant est reprogrammé au retour');
  now += 5000;
  await page.runTimers(resumed.ms);
  assert.equal(page.find('catalogContent', '[data-retry]').disabled, false);
  await page.tap('catalogContent', '[data-retry]');
  assert.equal(attempts, 2);
  assert.match(page.node('catalogContent').textContent, /Années 80/);
});

test('catalogue : Nouveautés, À découvrir, sélections vides, « Voir plus » et « Réessayer »', async () => {
  const failures = { categories: 1, songs: 1, search: 1, highlights: 1 };
  let categoriesEmpty = false;
  const page = await open({ respond: url => {
    if (url.startsWith('/api/catalog/categories?')) {
      if (failures.categories-- > 0) return reply(503, { error: 'Catalogue KaraFun indisponible.' });
      return categoriesEmpty ? [] : undefined;
    }
    if (url.startsWith('/api/catalog/songs?')) {
      if (failures.songs-- > 0) return new TypeError('Failed to fetch');
      return url.includes('offset=0') ? { songs: [{ songId: 9, title: 'Tube', artist: 'Groupe' }, { songId: 10, title: 'Autre tube', artist: '' }], total: 3 }
        : { songs: [{ songId: 11, title: 'Dernier tube', artist: 'Groupe' }], total: 3 };
    }
    if (url.startsWith('/api/search?') && failures.search-- > 0) return reply(502, {});
    if (url.startsWith('/api/catalog/highlights?') && failures.highlights-- > 0) return reply(503, { error: 'Nouveautés KaraFun indisponibles.' });
    return undefined;
  } });
  await page.click(page.node('nav-catalog'));
  assert.match(page.node('catalogContent').textContent, /^Catalogue KaraFun indisponible\.Réessayer$/);
  await page.tap('catalogContent', '[data-retry]');
  assert.match(page.node('catalogContent').innerHTML, /Années 80/, '« Réessayer » recharge les sélections');

  await page.tap('catalogContent', '[data-category-index="0"]');
  assert.match(page.node('catalogContent').textContent, /^Connexion perdue : réessaie dans un instant\./);
  await page.tap('catalogContent', '[data-retry]');
  assert.equal(page.node('catalogContent').querySelectorAll('[data-song-index]').length, 2);
  assert.equal(page.find('catalogContent', '[data-more]').textContent, 'Voir plus');
  await page.tap('catalogContent', '[data-more]');
  assert.ok(page.requests.some(request => request.url === '/api/catalog/songs?filter=pl_1&offset=2'), 'suite de la sélection demandée');
  assert.deepEqual(page.node('catalogContent').querySelectorAll('.song-title').map(node => node.textContent), ['Tube', 'Autre tube', 'Dernier tube']);
  assert.equal(page.node('catalogContent').querySelector('[data-more]'), null, 'tout est affiché');

  await page.type('searchInput', 'Queen');
  await page.runTimers(300);
  assert.equal(page.node('catalogContent').textContent, 'Une erreur est survenue.Réessayer');
  await page.tap('catalogContent', '[data-retry]');
  assert.match(page.node('catalogContent').textContent, /Résultats pour « Queen »/, '« Réessayer » relance la recherche');

  await page.tap(page.body, '[data-catalog="news"]');
  assert.ok(page.requests.some(request => request.url === '/api/catalog/highlights?type=news'));
  assert.equal(page.node('catalogContent').textContent, 'Nouveautés KaraFun indisponibles.Réessayer', 'Nouveautés en panne');
  await page.tap('catalogContent', '[data-retry]');
  assert.equal(page.requests.filter(request => request.url === '/api/catalog/highlights?type=news').length, 2, '« Réessayer » redemande les Nouveautés');
  assert.match(page.node('catalogContent').textContent, /^Nouveautés.*Nouveau tube.*Révélation/s);
  assert.equal(page.node('catalogContent').querySelector('[data-back]'), null, 'pas de retour aux sélections');
  assert.equal(page.find(page.body, '[data-catalog="news"]').classList.contains('on'), true);
  await page.tap(page.body, '[data-catalog="featured"]');
  assert.match(page.node('catalogContent').textContent, /^À découvrir/);

  categoriesEmpty = true;
  await page.tap(page.body, '[data-catalog="styles"]');
  assert.equal(page.node('catalogContent').textContent, 'Aucune sélection disponible.');
});

// Avant : rien ne disait que « Voir plus » chargeait, et une panne effaçait les
// titres déjà affichés.
test('« Voir plus » : chargement dit, focus au premier titre ajouté, liste gardée en cas de panne', async () => {
  let more = null;
  const page = await open({ respond: url => !url.startsWith('/api/catalog/songs?') ? undefined
    : url.includes('offset=0') ? { songs: [{ songId: 9, title: 'Tube', artist: 'Groupe' }], total: 2 } : more });
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-category-index="0"]');
  let finish;
  more = reply(200, new Promise(resolve => { finish = resolve; }));
  page.find('catalogContent', '[data-more]').focus();
  await page.tap('catalogContent', '[data-more]');
  const button = page.find('catalogContent', '[data-more]');
  assert.equal(button.disabled, true);
  assert.equal(button.getAttribute('aria-busy'), 'true');
  assert.equal(button.textContent, 'Chargement des chansons…');
  finish({ songs: [{ songId: 10, title: 'Autre tube', artist: 'Groupe' }], total: 2 });
  await page.settle();
  assert.ok(page.document.activeElement === page.find('catalogContent', '[data-song-index="1"]'), 'le bouton a disparu : focus au premier titre ajouté');

  await page.tap('catalogContent', '[data-back]');
  await page.tap('catalogContent', '[data-category-index="0"]');
  more = new TypeError('Failed to fetch');
  await page.tap('catalogContent', '[data-more]');
  assert.deepEqual(page.node('catalogContent').querySelectorAll('.song-title').map(node => node.textContent), ['Tube'], 'titres gardés');
  assert.deepEqual(page.toast(), { text: 'Connexion perdue : réessaie dans un instant.', bad: true, warn: false, hidden: false });
  assert.equal(page.find('catalogContent', '[data-more]').disabled, false, '« Voir plus » se retouche');
});

test('« ← Sélections » : les sélections déjà lues reviennent sans être redemandées', async () => {
  let now = Date.now();
  class Clock extends Date { static now() { return now; } }
  const page = await open({ clock: Clock });
  const asked = type => page.requests.filter(request => request.url === `/api/catalog/categories?type=${type}`).length;
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-category-index="0"]');
  await page.tap('catalogContent', '[data-back]');
  assert.match(page.node('catalogContent').textContent, /Années 80/);
  assert.equal(asked('playlist'), 1);
  await page.tap(page.body, '[data-catalog="styles"]');
  await page.tap(page.body, '[data-catalog="playlist"]');
  assert.deepEqual([asked('styles'), asked('playlist')], [1, 1]);
  // Dix minutes plus tard : relues, au cas où KaraFun les aurait changées.
  now += 10 * 60000 + 1;
  await page.tap(page.body, '[data-catalog="styles"]');
  assert.equal(asked('styles'), 2);
});

test('catalogue indisponible côté bar : message sur l’onglet Catalogue', async () => {
  const page = await open({ respond: url => url.startsWith('/api/catalog/categories?') ? reply(503, { error: 'Catalogue KaraFun indisponible.' }) : undefined });
  page.state.catalogAvailable = false;
  await page.click(page.node('nav-catalog'));
  await page.poll();
  assert.equal(page.node('catalogContent').textContent, 'Le catalogue est momentanément indisponible. Réessaie dans un instant.');
});

// ================================================================ paroles et alerte « déjà chanté »
test('paroles : erreur du service, paroles non publiées, version proche et retour au titre', async () => {
  let lyrics = reply(502, { error: 'Service de paroles indisponible.' });
  const page = await open({ respond: url => url.startsWith('/api/lyrics?') ? lyrics : undefined });
  await page.tap('peopleList', '[data-lyrics-title="Mon titre"]');
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Paroles · Mon titre');
  assert.equal(page.node('lyricsBody').textContent, 'Service de paroles indisponible.');
  assert.ok(page.requests.some(request => request.url.startsWith('/api/lyrics?table=1&access=secret&songId=1&title=Mon+titre&artist=Moi')));
  lyrics = { lines: [], url: 'https://www.karafun.fr/karaoke/x/', exact: true };
  await page.tap('peopleList', '[data-lyrics-title="Mon titre"]');
  assert.equal(page.node('lyricsBody').textContent, 'KaraFun ne publie pas les paroles de ce titre.Chercher sur KaraFun');
  lyrics = { lines: null, unavailable: true };
  await page.tap('peopleList', '[data-lyrics-title="Mon titre"]');
  assert.equal(page.node('lyricsBody').textContent, 'Paroles indisponibles pour le moment.');
  lyrics = { lines: ['Couplet'], exact: false, url: '' };
  await page.click(page.node('nav-catalog'));
  await pickCatalogSong(page);
  await page.click(page.node('songLyrics'));
  assert.equal(page.node('lyricsBody').textContent, 'Version la plus proche trouvée sur KaraFun.Couplet');
  await page.click(page.node('lyricsBack'));
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Tube', '« Revenir au titre » rouvre la fiche du titre');
  assert.ok(page.$('appendSong'));
});

test('titre déjà chanté ce soir : alerte dans la fiche, sans proposition de duo', async () => {
  let notice = { playedAt: Date.now() - 12 * 60000, minutesAgo: 12, queued: [] };
  const page = await open({ respond: url => url.startsWith('/api/song/notice?') ? { notice } : undefined });
  await page.click(page.node('nav-catalog'));
  await pickCatalogSong(page);
  assert.equal(page.node('songNotice').hidden, false);
  assert.equal(page.node('songNotice').textContent, '⚠ Ce titre a été chanté il y a 12 min. Tu peux l’ajouter quand même ou choisir un autre titre.');
  assert.equal(page.node('songJoinOffer').hidden, true, 'personne d’autre ne l’a prévu');
  notice = { playedAt: Date.now(), minutesAgo: 0, queued: [{ pos: 4, name: 'Alice', ownerId: 'alice', entryId: 'e1' }] };
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(page.node('songNotice').textContent,
    '⚠ Ce titre vient d’être lancé sur scène. Il est déjà prévu dans la file (n°4, Alice). Tu peux l’ajouter quand même ou choisir un autre titre.',
    'son propre titre : pas de duo à proposer');
  assert.equal(page.node('songJoinOffer').hidden, true);
});

test('demande de duo depuis la file : choisir qui chante quand le téléphone gère plusieurs personnes', async () => {
  const state = baseState();
  state.tablePeople.push(person('bob', 'Bob'));
  state.managedIds = ['alice', 'bob'];
  state.queue = [{ pos: 1, source: 'helper', id: 'bruno', ids: ['bruno'], name: 'Bruno', title: 'Tube', song: { entryId: 'b1', title: 'Tube' }, eta: Date.now() + 60000 }];
  let direct = true;
  const page = await open({ state, respond: url => url === '/api/table/duet/join' ? { ok: true, direct } : undefined });
  await page.click(page.node('nav-queue'));
  await page.tap('queueList', '[data-join-request="bruno"]');
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Chanter « Tube » avec Bruno\u00a0?');
  // Regression: soirée du 2 octobre — le premier nom était choisi d'office.
  assert.equal(page.$('joinPerson'), null, 'plus de liste avec un choix par défaut');
  assert.equal(page.$('sendJoin'), null);
  assert.deepEqual(page.node('sheetPanel').querySelectorAll('[data-join-as]').map(button => button.textContent), ['Alice', 'Bob']);
  await page.tap('sheetPanel', '[data-join-as="bob"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join', { table: '1', access: 'secret', personId: 'bob', ownerId: 'bruno', entryId: 'b1' }]);
  assert.equal(page.toast().text, 'Duo ajouté : Bob chante avec Bruno.', 'même table : duo direct, le nom de celui qui chante');
  direct = false;
  await page.tap('queueList', '[data-join-request="bruno"]');
  await page.tap('sheetPanel', '[data-join-as="alice"]');
  assert.equal(page.toast().text, 'Demande de duo d’Alice envoyée à Bruno.');
});

// Soirée du 2 octobre : JP ne pouvait pas savoir que Mel n'avait jamais vu sa demande.
test('demande et invitation de duo : « vue » signalée à l’affichage, statut chez le demandeur', async () => {
  const state = baseState();
  state.tablePeople = [person('alice', 'Alice', {
    songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', duet: { state: 'pending', partnerName: 'Zoé', seen: false } }],
    joinRequests: [{ entryId: 'e1', fromId: 'marc', fromName: 'Marc', song: { title: 'Mon titre' } }],
    sentJoinRequests: [{ ownerId: 'mel', ownerName: 'Mel', entryId: 'm1', song: { title: 'Barbie Girl' }, seen: false }],
  }), person('bob', 'Bob', { invites: [{ entryId: 'x1', fromName: 'Léa', song: { title: 'Slow' } }] })];
  state.managedIds = ['alice', 'bob'];
  const page = await open({ state, hidden: true });
  const seenPosts = () => page.posts.filter(([url]) => url === '/api/table/duet/seen').map(([, body]) => body);
  assert.equal(page.node('attention').hidden, false);
  assert.deepEqual(seenPosts(), [], 'page cachée : rien n’est encore vu');
  page.document.hidden = false;
  page.document.listeners.visibilitychange.forEach(entry => entry.listener());
  await page.settle();
  assert.deepEqual(seenPosts(), [{ table: '1', access: 'secret', personId: 'bob', entryId: 'x1' }],
    'seule l’invitation affichée (la première) est vue');
  await page.poll();
  assert.equal(seenPosts().length, 1, 'une seule fois');
  await page.tap('attentionChoices', '[data-attn="later"]');
  assert.deepEqual(seenPosts().at(-1), { table: '1', access: 'secret', personId: 'alice', entryId: 'e1', fromId: 'marc' },
    'la demande affichée ensuite');
  await page.tap('attentionChoices', '[data-attn="later"]');
  const card = page.find('peopleList', '[data-person-card="alice"]').textContent;
  assert.match(card, /Demande de duo envoyée à Mel pour « Barbie Girl »\. Mel ne l’a pas encore vue : va lui en parler\u00a0!/);
  assert.match(card, /duo avec Zoé \(invitation pas encore vue\)/);
  page.state.tablePeople[0].sentJoinRequests[0].seen = true;
  page.state.tablePeople[0].songs[0].duet.seen = true;
  await page.poll();
  const after = page.find('peopleList', '[data-person-card="alice"]').textContent;
  assert.match(after, /Mel l’a vue\. Sans réponse/);
  assert.match(after, /duo avec Zoé \(en attente de sa réponse\)/);
});

// Soirée du 2 octobre : une invitée ne voyait pas la demande et son auteur
// était sauté sans limite. L'invitation ne retient plus le titre : à son
// tour, il part en solo. Chacun le sait à l'avance, et après coup.
test('invitation de duo sans réponse : avertie chez l’auteur et l’invité, marquée dans la file, avis d’expiration', async () => {
  const at = Date.now();
  const pending = { state: 'pending', partnerName: 'Zoé', seen: false };
  const state = baseState({ queue: [
    { pos: 1, source: 'helper', id: 'carla', ids: ['carla'], name: 'Carla', title: 'Valse', song: { entryId: 'c1', title: 'Valse', duet: { ...pending, partnerName: 'Dan' } } },
    { pos: 2, source: 'helper', id: 'marc', ids: ['marc'], name: 'Marc', title: 'Tube', song: { entryId: 'm1', title: 'Tube' } }] });
  state.tablePeople = [person('alice', 'Alice', {
    songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', duet: pending }, { entryId: 'e2', songId: 2, title: 'Seul' }],
    inbox: [{ id: 'n1', kind: 'inviteUnanswered', params: { name: 'Zoé', title: 'Avant' }, at }] }),
  person('bob', 'Bob', { invites: [{ entryId: 'x1', fromName: 'Léa', song: { title: 'Slow' } }],
    inbox: [{ id: 'n2', kind: 'inviteExpired', params: { name: 'Léa', title: 'Tango' }, at }] })];
  state.managedIds = ['alice', 'bob'];
  const page = await open({ state });
  // Fenêtre de l'invité : répondre avant le tour de l'auteur.
  assert.equal(page.node('attentionTitle').textContent, 'Léa propose un duo à Bob');
  assert.equal(page.node('attentionText').textContent,
    'Sur « Slow ». Bob garde ses propres chansons. Réponds avant le tour de Léa.');
  await page.tap('attentionChoices', '[data-attn="later"]');
  const card = id => page.find('peopleList', `[data-person-card="${id}"]`).textContent;
  // E2 : l'avis de la fiche tient en une phrase ; l'échéance est dans la fenêtre.
  assert.match(card('bob'), /Léa propose un duo sur « Slow »\.\s*AccepterRefuser/);
  assert.doesNotMatch(card('bob'), /Réponds avant/);
  // Chez l'auteur : sous le titre en attente seulement.
  assert.match(card('alice'), /duo avec Zoé \(invitation pas encore vue\)\s*Sans réponse avant son tour, Alice chantera seul\./);
  assert.equal((card('alice').match(/Sans réponse avant son tour/g) || []).length, 1, 'pas sous le titre solo');
  // File : le titre est à sa place, marqué, sans « Duo ? » (il a déjà son invitée).
  const queue = page.node('queueList').innerHTML;
  assert.match(queue, /Valse[^]*?invitation de duo en attente/);
  assert.equal(page.node('queueList').querySelector('[data-join-request="carla"]'), null);
  assert.ok(page.find('queueList', '[data-join-request="marc"]'), 'un titre solo reste proposable');
  // En cours d'envoi : plus de repère, l'invitation expire à l'accusé.
  page.state.queue[0] = { ...page.state.queue[0], source: 'envoi' };
  await page.poll();
  assert.doesNotMatch(page.node('queueList').innerHTML, /invitation de duo en attente/);
  page.state.queue[0] = { ...page.state.queue[0], source: 'helper' };
  await page.poll();
  // Avis d'expiration, des deux côtés.
  const infos = () => page.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent);
  assert.deepEqual(infos(), ['Zoé n’a pas répondu à temps : Alice chante « Avant » en solo.',
    'L’invitation de duo de Léa sur « Tango » a expiré : son tour est arrivé avant la réponse de Bob. Léa le chante en solo.']);

  const english = await open({ state, languages: ['en'] });
  await english.tap('attentionChoices', '[data-attn="later"]');
  assert.deepEqual(english.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent),
    ['Zoé didn’t answer in time: Alice sings “Avant” solo.',
      'Léa’s duet invitation for “Tango” has expired: their turn came before Bob answered. Léa sings it solo.']);
  assert.match(english.find('peopleList', '[data-person-card="alice"]').textContent, /Without an answer before their turn, Alice will sing solo\./);
  assert.match(english.find('peopleList', '[data-person-card="bob"]').textContent, /Léa suggests a duet on “Slow”\./);
  assert.doesNotMatch(english.find('peopleList', '[data-person-card="bob"]').textContent, /Answer before/, 'E2 : l’échéance est dans la fenêtre');
  assert.match(english.node('queueList').innerHTML, /duet invitation pending/);

  // Une personne seule sur son téléphone : à la deuxième personne.
  const solo = await open({ state: baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true },
    tablePeople: [person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', duet: { ...pending, seen: true } }] })] }),
  path: '/t/Comptoir/secret' });
  assert.match(solo.node('peopleList').textContent, /duo avec Zoé \(en attente de sa réponse\)\s*Sans réponse avant ton tour, tu chanteras seul\./);
  // Repère dès l'invitation, à côté de « Envoyer l'invitation ».
  const soloDuo = await open({ state: baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true } }), path: '/t/Comptoir/secret',
    respond: url => url.startsWith('/api/duo/partners?') ? partners : undefined });
  await soloDuo.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(soloDuo);
  assert.equal(soloDuo.node('sendDuo').textContent, 'Envoyer l’invitation');
  assert.equal(soloDuo.node('duoConsent').textContent, 'Son accord est nécessaire. Sans réponse avant ton tour, tu chanteras seul.');
});

// ================================================================ prénom seul des solistes (lot K)
test('soliste : prénom en en-tête, « Bienvenue » avant le prénom, partenaires sans « À ma table » (FR et EN)', async () => {
  const soloTable = { id: 'Comptoir', name: 'En solo', individual: true, count: 3 };
  const page = await open({ state: baseState({ table: soloTable }), path: '/t/Comptoir/secret',
    respond: url => url.startsWith('/api/duo/partners?') ? partners : undefined });
  assert.equal(page.node('tableName').textContent, 'Alice', 'en-tête : le prénom du soliste');
  assert.equal(page.node('joinHeading').textContent, 'Bienvenue');
  await page.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(page);
  const select = page.node('duoPartner');
  assert.equal(select.querySelector('optgroup[label="À ma table"]'), null, 'les autres solistes ne sont pas « à ma table »');
  const others = select.querySelector('optgroup[label="Autres personnes · invitation à accepter"]');
  assert.deepEqual(others.querySelectorAll('option').map(option => option.textContent), ['↗ Marc · Table 1', '↗ Zoé · Table 2', '↗ Sam']);
  assert.doesNotMatch(page.sheetHtml(), /En solo/);

  const english = await open({ state: baseState({ table: soloTable }), path: '/t/Comptoir/secret', languages: ['en'],
    respond: url => url.startsWith('/api/duo/partners?') ? partners : undefined });
  assert.equal(english.node('tableName').textContent, 'Alice');
  await english.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(english);
  const englishOthers = english.node('duoPartner').querySelector('optgroup[label="Other people · invitation to accept"]');
  assert.deepEqual(englishOthers.querySelectorAll('option').map(option => option.textContent), ['↗ Marc · Table 1', '↗ Zoé · Table 2', '↗ Sam']);
  assert.doesNotMatch(english.sheetHtml(), /Solo\b/);

  // Prénom pas encore donné, ou personne gérée : « Bienvenue » / « Welcome ».
  const waiting = await open({ state: baseState({ table: soloTable, tablePeople: [person('alice', 'Solo 1', { nameRequired: true })] }),
    path: '/t/Comptoir/secret' });
  assert.equal(waiting.node('tableName').textContent, 'Bienvenue', 'jamais le prénom provisoire');
  const nobody = await open({ state: baseState({ table: soloTable, managedIds: [] }), path: '/t/Comptoir/secret', languages: ['en'] });
  assert.equal(nobody.node('tableName').textContent, 'Welcome');

  // Une table garde son nom en en-tête ; l'accueil ne le répète pas (« Bienvenue à Table 1 ! »).
  const table = await open({ state: baseState() });
  assert.equal(table.node('tableName').textContent, 'Table 1');
  assert.equal(table.node('joinHeading').textContent, 'Bienvenue à ta table\u00a0!');
  const tableEn = await open({ state: baseState(), languages: ['en'] });
  assert.equal(tableEn.node('tableName').textContent, 'Table 1');
  assert.equal(tableEn.node('joinHeading').textContent, 'Welcome to your table!');
});

// ================================================================ fermeture du bar
test('fermeture : place restante, file complète, heure passée, annonce retirée', async () => {
  const at = Date.now() + 45 * 60000;
  const page = await open({ state: baseState({ closing: { at, passed: false, full: false, fitCount: 2, afterCount: 0 } }) });
  const box = page.node('closingBox');
  assert.equal(box.hidden, false);
  assert.equal(box.textContent, `Fermeture du bar à ${timeOf(at)}2 titres prévus passeront avant la fermeture : il reste de la place.`);
  assert.equal(box.classList.contains('warn'), false, 'simple information tant qu’il reste de la place');
  const shown = box.querySelector('b');
  await page.poll();
  assert.equal(box.querySelector('b'), shown, 'texte inchangé : pas réécrit (lecteur d’écran)');
  page.state.closing.fitCount = 1;
  await page.poll();
  assert.match(box.textContent, /1 titre prévu passera avant la fermeture : il reste de la place\.$/);
  page.state.closing = { at, passed: false, full: true, fitCount: 1, afterCount: 2 };
  await page.poll();
  assert.match(box.textContent, /La file est complète jusqu’à cette heure\. Tu peux encore ajouter un titre/);
  assert.equal(box.classList.contains('warn'), true);
  page.state.closing = { at: Date.now() - 60000, passed: true, full: true, fitCount: 0, afterCount: 0 };
  await page.poll();
  assert.equal(box.querySelector('b').textContent, 'Fermeture du bar atteinte');
  // Regression: essai au bar du 2 octobre — les titres d'après l'heure ne sont plus lancés.
  assert.match(box.textContent, /Les titres prévus après l’heure ne seront pas lancés, sauf si le bar la décale\.$/);
  assert.equal(box.classList.contains('warn'), true);
  page.state.closing = null;
  await page.poll();
  assert.equal(box.hidden, true, 'heure de fermeture retirée par le bar');

  const english = await open({ languages: ['en'], state: baseState({ closing: { at, passed: false, full: false, fitCount: 3 } }) });
  assert.equal(english.node('closingBox').querySelector('b').textContent, `The bar closes at ${timeOf(at, 'en')}`);
  english.state.closing = { at: Date.now() - 60000, passed: true, full: true, fitCount: 0, afterCount: 0 };
  await english.poll();
  assert.match(english.node('closingBox').textContent, /Songs planned after closing time will not be started, unless the bar moves the time\.$/);
});

// ================================================================ réglages de titre
// Tonalité, tempo, voix guide et chœurs : le chanteur règle ses titres à
// venir depuis son téléphone (duo : l'auteur seul), tant qu'ils n'ont pas
// commencé et que le bar n'a pas coupé la fonction.
const SONG_SETTINGS = { enabled: true, ranges: { pitch: { min: -6, max: 6, step: 1 }, tempo: { min: -50, max: 50, step: 5 },
  volume: { min: 0, max: 100, step: 25 } }, defaults: { pitch: 0, tempo: 0, guide: 0, backing: 53 } };
function tuneState(extra = {}) {
  const state = baseState({ songSettings: JSON.parse(JSON.stringify(SONG_SETTINGS)), ...extra });
  state.tablePeople = [
    person('alice', 'Alice', {
      songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', settings: null }],
      inKaraFun: [{ entryId: 'k1', songId: 2, title: 'Déjà prête', artist: 'Elle', queueId: 11, canAdjust: true, tracks: [5],
        settings: { pitch: 2, tempo: -10 } }],
    }),
    person('bob', 'Bob', { songs: [{ entryId: 'b1', songId: 3, title: 'Rock', artist: 'R', settings: { pitch: -1, guide: 50 } }] }),
  ];
  state.managedIds = ['alice'];
  return state;
}
// Le serveur garde les réglages reçus (tonalité et tempo d'origine retirés).
function keepSettings(self, body) {
  const out = {};
  for (const [field, value] of Object.entries(body.settings || {})) {
    if (Number.isInteger(value) && !((field === 'pitch' || field === 'tempo') && value === 0)) out[field] = value;
  }
  if (Object.keys(body.settings?.guideVoices || {}).length) out.guideVoices = { ...body.settings.guideVoices };
  for (const p of self.state.tablePeople) for (const song of [...p.songs, ...p.inKaraFun]) {
    if (song.entryId === body.entryId) song.settings = Object.keys(out).length ? out : null;
  }
  return { ok: true, settings: Object.keys(out).length ? out : null, applied: body.entryId === 'k1' ? 'karafun' : 'list' };
}
const tunePosts = page => page.posts.filter(([url]) => url === '/api/table/song/settings').map(([, body]) => body);
const pressed = (page, field) => page.node('songSettingsBody').querySelectorAll(`[data-tune="${field}"][aria-pressed="true"]`)
  .map(node => node.dataset.value);

test('réglages de titre : bouton sur chaque titre à venir, fiche, enregistrement automatique et badge', async () => {
  const page = await open({ state: tuneState(), respond: (url, body, self) => url === '/api/table/song/settings' ? keepSettings(self, body) : undefined });
  const card = id => page.find('peopleList', `[data-person-card="${id}"]`);
  const button = card('alice').querySelector('[data-song-settings="e1"]');
  assert.ok(button, 'titre de sa liste : bouton « Réglages »');
  assert.equal(button.getAttribute('aria-label'), 'Réglages de Mon titre', 'texte lu par le lecteur d’écran');
  assert.ok(card('alice').querySelector('[data-song-settings="k1"]'), 'titre déjà dans KaraFun, pas commencé : réglable');
  assert.equal(card('alice').querySelector('.tune-badge').textContent, '♯ +2 · tempo −10 %', 'badge des réglages');
  assert.equal(page.node('peopleList').querySelector('[data-person-card="bob"]'), null, 'autre téléphone : pas sur la page');
  const gone = tuneState({ managedIds: ['alice', 'bob'] });
  gone.tablePeople[1].active = false;
  gone.managedIds = ['alice', 'bob'];
  const bobCard = (await open({ state: gone })).find('peopleList', '[data-person-card="bob"]');
  assert.equal(bobCard.querySelector('[data-song-settings]'), null, 'personne partie : aucun bouton');
  assert.equal(bobCard.querySelector('.tune-badge').textContent, '♭ −1 · guide 50', 'réglages visibles');

  await openSongMenu(page, 'alice', 'e1');
  await page.click(button);
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Réglages · Mon titre');
  assert.equal(page.node('tunePitch').textContent, '0');
  assert.match(page.node('songSettingsBody').textContent, /0 = originale/);
  assert.equal(page.node('tuneTempo').textContent, '0 %');
  assert.deepEqual(pressed(page, 'guide'), ['0'], 'voix guide par défaut : coupée');
  assert.deepEqual(pressed(page, 'backing'), [], 'chœurs à 53 par défaut : aucun choix marqué');
  assert.match(page.node('songSettingsBody').textContent, /Réglage de KaraFun : 53/);
  assert.match(page.node('songSettingsBody').textContent, /Si le titre en a\./, 'pistes encore inconnues avant l’envoi');
  assert.equal(page.node('tuneReset').disabled, true, 'rien à réinitialiser');

  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
  assert.equal(page.node('tunePitch').textContent, '+2');
  assert.equal(page.node('tuneStatus').textContent, 'Modifié…');
  assert.deepEqual(tunePosts(page), [], 'enregistré après un court instant');
  assert.equal(card('alice').querySelector('[data-song-settings="e1"]').closest('li').querySelector('.tune-badge').textContent, '♯ +2',
    'le badge suit le réglage tout de suite');
  await page.runTimers(600);
  assert.deepEqual(tunePosts(page), [{ table: '1', access: 'secret', personId: 'alice', entryId: 'e1', settings: { pitch: 2, guideVoices: {} } }]);
  assert.equal(page.node('tuneStatus').textContent, 'Enregistré ✓');
  await page.tap('songSettingsBody', '[data-tune="tempo"][data-step="-5"]');
  await page.tap('songSettingsBody', '[data-tune="guide"][data-value="50"]');
  await page.tap('songSettingsBody', '[data-tune="backing"][data-value="0"]');
  assert.equal(page.node('tuneTempo').textContent, '−5 %');
  assert.deepEqual(pressed(page, 'guide'), ['50']);
  assert.deepEqual(pressed(page, 'backing'), ['0']);
  await page.runTimers(600);
  assert.deepEqual(tunePosts(page).at(-1).settings, { pitch: 2, tempo: -5, guide: 50, backing: 0, guideVoices: {} }, 'un seul envoi pour trois changements');
  await page.poll();
  assert.equal(page.node('tunePitch').textContent, '+2', 'valeur relue sur le serveur');
  // Bornes de KaraFun : + désactivé à +6.
  for (let i = 0; i < 6; i++) {
    const plus = page.find('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
    if (!plus.disabled) await page.click(plus);
  }
  assert.equal(page.node('tunePitch').textContent, '+6');
  assert.equal(page.find('songSettingsBody', '[data-tune="pitch"][data-step="1"]').disabled, true, 'plus haut que +6 : impossible');
  await page.click(page.node('tuneReset'));
  assert.equal(page.node('tunePitch').textContent, '0');
  await page.runTimers(600);
  assert.deepEqual(tunePosts(page).at(-1).settings, { guideVoices: {} }, 'réinitialiser : réglages de KaraFun (clé des autres voix toujours envoyée)');
  await page.poll();
  assert.equal(card('alice').querySelector('[data-song-settings="e1"]').closest('li').querySelector('.tune-badge') === null, true, 'plus de badge');

  // Titre déjà dans KaraFun : ses pistes sont connues, sans chœurs.
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));
  await page.tap('peopleList', '[data-song-settings="k1"]');
  assert.equal(page.node('tunePitch').textContent, '+2');
  assert.equal(page.node('songSettingsBody').querySelector('[data-tune="backing"]') === null, true, 'titre sans chœurs : pas de réglage des chœurs');
  assert.doesNotMatch(page.node('songSettingsBody').textContent, /Si le titre en a/);
  await page.tap('songSettingsBody', '[data-tune="tempo"][data-step="5"]');
  await page.runTimers(600);
  assert.deepEqual(tunePosts(page).at(-1), { table: '1', access: 'secret', personId: 'alice', entryId: 'k1', settings: { pitch: 2, tempo: -5, guideVoices: {} } });
  assert.equal(page.node('tuneStatus').textContent, 'Enregistré ✓ · envoyé à KaraFun');
});

// Relecture 2, tour 4 : pendant une alerte « message de KaraFun illisible »,
// le réglage d'un titre déjà dans KaraFun n'y part pas tout de suite, et n'y
// part jamais si le titre commence avant la fin de l'alerte (réponse
// « unreadable ») : le téléphone le dit et renvoie au bar, en français comme
// en anglais.
test('réglages de titre : message de KaraFun illisible, le téléphone dit « pas encore envoyé » et renvoie au bar', async () => {
  for (const [languages, text] of [[undefined, 'Enregistré ✓ · pas encore envoyé à KaraFun : demande au bar'],
    [['en'], 'Saved ✓ · not sent to KaraFun yet: ask the bar']]) {
    const page = await open({ state: tuneState(), languages, respond: (url, body, self) => url === '/api/table/song/settings'
      ? { ...keepSettings(self, body), applied: 'unreadable' } : undefined });
    await page.tap('peopleList', '[data-song-settings="k1"]');
    await page.tap('songSettingsBody', '[data-tune="tempo"][data-step="5"]');
    await page.runTimers(600);
    assert.equal(page.node('tuneStatus').textContent, text);
  }
});

// Suite 5 de la PR 64 — l'avis « pas encore envoyé » prenait la teinte du succès et s'effaçait au
// bout de 2,6 s, comme « Enregistré ✓ » : le chanteur pouvait le manquer et croire son réglage
// parti. C'est un avertissement, qui reste tant que la fiche est ouverte, jusqu'au changement
// suivant ; la fiche refermée, il ne revient pas.
test('réglages de titre : l’avis « pas encore envoyé » est un avertissement qui reste, jusqu’au changement suivant', async () => {
  let applied = 'unreadable';
  const page = await open({ state: tuneState(), respond: (url, body, self) => url === '/api/table/song/settings'
    ? { ...keepSettings(self, body), applied } : undefined });
  const unsent = 'Enregistré ✓ · pas encore envoyé à KaraFun : demande au bar';
  await page.tap('peopleList', '[data-song-settings="k1"]');
  await page.tap('songSettingsBody', '[data-tune="tempo"][data-step="5"]');
  await page.runTimers(600);
  assert.equal(page.node('tuneStatus').textContent, unsent);
  assert.equal(page.node('tuneStatus').className, 'tune-status warn', 'teinte d’avertissement, pas celle du succès');
  await page.runTimers(2600);
  await page.poll();
  assert.equal(page.node('tuneStatus').textContent, unsent, 'toujours affiché après 2,6 s');
  // Changement suivant, envoyé cette fois : succès ordinaire, qui s'efface.
  applied = 'karafun';
  await page.tap('songSettingsBody', '[data-tune="tempo"][data-step="5"]');
  await page.runTimers(600);
  assert.equal(page.node('tuneStatus').textContent, 'Enregistré ✓ · envoyé à KaraFun');
  assert.equal(page.node('tuneStatus').className, 'tune-status ok');
  await page.runTimers(2600);
  assert.equal(page.node('tuneStatus').textContent, 'Chaque changement s’enregistre tout seul.');
  // Nouvel avis, puis la fiche refermée et rouverte : il ne revient pas.
  applied = 'unreadable';
  await page.tap('songSettingsBody', '[data-tune="tempo"][data-step="5"]');
  await page.runTimers(600);
  assert.equal(page.node('tuneStatus').textContent, unsent);
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));
  await page.tap('peopleList', '[data-song-settings="k1"]');
  assert.equal(page.node('tuneStatus').textContent, 'Chaque changement s’enregistre tout seul.', 'fiche rouverte : plus l’avis');
});

// Relecture de la branche (simplification, design, mainteneur, essais, adversaire) — un changement envoyé à
// la fermeture de la fiche (moins de 0,6 s après lui) ou encore en route recevait « pas encore envoyé »
// fiche fermée : l'avis, sans délai, revenait à sa réouverture, peut-être après la fin de l'alerte et
// l'envoi du réglage. Fiche fermée, un message le dit, en avertissement, et l'avis ne revient pas.
test('réglages de titre : fiche fermée avant la réponse « pas encore envoyé » : un message le dit, l’avis ne revient pas', async () => {
  const page = await open({ state: tuneState(), respond: (url, body, self) => url === '/api/table/song/settings'
    ? { ...keepSettings(self, body), applied: 'unreadable' } : undefined });
  await page.tap('peopleList', '[data-song-settings="k1"]');
  await page.tap('songSettingsBody', '[data-tune="tempo"][data-step="5"]');
  await page.click(page.find('sheetPanel', '[data-close-sheet]')); // le changement part à la fermeture
  await page.poll();
  assert.equal(tunePosts(page).length, 1, 'changement envoyé à la fermeture');
  assert.deepEqual([page.toast().text, page.toast().warn, page.toast().bad],
    ['Réglages de « Déjà prête » pas encore envoyés à KaraFun : demande au bar', true, false], 'message d’avertissement');
  await page.runTimers(2600);
  await page.tap('peopleList', '[data-song-settings="k1"]');
  assert.equal(page.node('tuneStatus').textContent, 'Chaque changement s’enregistre tout seul.', 'fiche rouverte : pas d’ancien avis');
});

// Relecture de la branche, passe 2 (machines à états, essais) — l'avis part aussi quand une autre fiche
// remplace celle des réglages (openSheet), pas seulement à sa fermeture.
test('réglages de titre : l’avis « pas encore envoyé » part quand une autre fiche remplace celle des réglages', async () => {
  const page = await open({ state: tuneState(), respond: (url, body, self) => url === '/api/table/song/settings'
    ? { ...keepSettings(self, body), applied: 'unreadable' } : undefined });
  await page.tap('peopleList', '[data-song-settings="k1"]');
  await page.tap('songSettingsBody', '[data-tune="tempo"][data-step="5"]');
  await page.runTimers(600);
  assert.equal(page.node('tuneStatus').textContent, 'Enregistré ✓ · pas encore envoyé à KaraFun : demande au bar');
  await page.tap('peopleList', '[data-song-settings="e1"]'); // une autre fiche remplace celle de k1
  await page.tap('peopleList', '[data-song-settings="k1"]');
  assert.equal(page.node('tuneStatus').textContent, 'Chaque changement s’enregistre tout seul.', 'fiche de k1 rouverte : plus l’avis');
});

test('réglages de titre : le rafraîchissement n’écrase pas un réglage en cours d’envoi ; fermer la fiche l’envoie', async () => {
  const waiting = [];
  const page = await open({ state: tuneState(), respond: (url, body, self) => url === '/api/table/song/settings'
    ? new Promise(resolve => waiting.push(() => resolve(keepSettings(self, body)))) : undefined });
  await page.tap('peopleList', '[data-song-settings="e1"]');
  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
  await page.runTimers(600);
  assert.equal(page.node('tuneStatus').textContent, 'Enregistrement…');
  await page.poll();
  assert.equal(page.node('tunePitch').textContent, '+1', 'l’état du serveur (sans réglage) ne remplace pas la valeur envoyée');
  // Nouveau changement pendant l'envoi : il repart après la réponse, dans l'ordre.
  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
  assert.equal(page.node('tunePitch').textContent, '+2');
  await page.runTimers(600);
  assert.equal(tunePosts(page).length, 1, 'un seul envoi à la fois');
  waiting.shift()();
  await page.settle();
  assert.deepEqual(tunePosts(page).map(body => body.settings), [{ pitch: 1, guideVoices: {} }, { pitch: 2, guideVoices: {} }]);
  await page.poll();
  assert.equal(page.node('tunePitch').textContent, '+2', 'réponse du premier envoi sans effet sur la valeur suivante');
  waiting.shift()();
  await page.settle();
  await page.poll();
  assert.equal(page.node('tunePitch').textContent, '+2');
  assert.equal(page.node('tuneStatus').textContent, 'Enregistré ✓');
  await page.runTimers(2600);
  assert.equal(page.node('tuneStatus').textContent, 'Chaque changement s’enregistre tout seul.');

  // Fiche fermée avant le court instant : le réglage part tout de suite.
  await page.tap('songSettingsBody', '[data-tune="guide"][data-value="25"]');
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));
  assert.equal(page.sheetOpen(), false);
  assert.deepEqual(tunePosts(page).at(-1).settings, { pitch: 2, guide: 25, guideVoices: {} });
  waiting.shift()();
  await page.settle();
});

test('réglages de titre : duo, titre commencé, envoi en cours, fonction coupée par le bar et refus du serveur', async () => {
  const state = tuneState();
  state.tablePeople[0].songs[0].duet = { state: 'accepted', partnerName: 'Bob' };
  state.tablePeople[0].inKaraFun = [
    { entryId: 'k1', title: 'Sur scène', stage: true, canAdjust: false, settings: { tempo: 5 } },
    { entryId: 's1', title: 'En route', sending: true, canAdjust: true, settings: null },
  ];
  state.tablePeople[1].songs = [];
  state.tablePeople[1].guestDuos = [{ entryId: 'e1', ownerId: 'alice', fromName: 'Alice', song: { title: 'Mon titre', settings: { pitch: 3 } } }];
  state.managedIds = ['alice', 'bob'];
  let answer = null;
  const page = await open({ state, respond: (url, body, self) => url === '/api/table/song/settings' ? answer || keepSettings(self, body) : undefined });
  const card = id => page.find('peopleList', `[data-person-card="${id}"]`);
  assert.equal(card('alice').querySelector('[data-song-settings="k1"]') === null, true, 'titre commencé : plus réglable du téléphone');
  assert.equal(card('alice').querySelector('.tune-badge').textContent, 'tempo +5 %');
  assert.ok(card('alice').querySelector('[data-song-settings="s1"]'), 'titre en cours d’envoi : encore réglable');
  assert.equal(card('bob').querySelector('[data-song-settings]') === null, true, 'partenaire du duo : pas de bouton');
  assert.equal(card('bob').querySelector('.tune-badge').textContent, '♯ +3', 'partenaire : réglages de l’auteur visibles');

  await page.tap('peopleList', '[data-song-settings="e1"]');
  // Duo : plus de voix 2 qui suit la voix 1 ; chaque voix a son réglage (D6).
  assert.doesNotMatch(page.node('songSettingsBody').textContent, /Duo : les deux voix guides/);
  assert.match(page.node('songSettingsBody').textContent, /Voix 2Si le titre en a deux\./);
  // Refus du serveur : message dans la fiche, « Réessayer ».
  answer = reply(409, { error: 'Ce titre a déjà commencé : seul le bar peut encore le régler.', code: 'SONG_STARTED' });
  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="-1"]');
  await page.runTimers(600);
  assert.equal(page.node('tuneStatus').textContent, 'Non enregistré : Ce titre a déjà commencé : seul le bar peut encore le régler. · Réessayer');
  const refusedLine = card('alice').querySelector('[data-song-settings="e1"]').closest('li');
  assert.deepEqual(refusedLine.querySelectorAll('.tune-badge').map(node => node.textContent), ['Réglages non enregistrés'],
    'réglage refusé : le badge montre ce que le serveur a gardé (rien), pas le choix non enregistré, et signale le refus');
  answer = null;
  await page.tap('tuneStatus', '[data-tune-retry]');
  assert.deepEqual(tunePosts(page).at(-1).settings, { pitch: -1, guideVoices: {} }, 'réessayé avec la même valeur');
  assert.equal(page.node('tuneStatus').textContent, 'Enregistré ✓');

  // Le titre part sur scène pendant que la fiche est ouverte.
  page.state.tablePeople[0].songs = [];
  await page.poll();
  assert.match(page.node('songSettingsBody').textContent, /Ce titre n’est plus prévu : il a peut-être déjà été chanté ou retiré\./);
  assert.equal(page.find('songSettingsBody', '[data-tune="pitch"][data-step="1"]').disabled, true, 'plus rien à régler');
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));

  // Le bar coupe la fonction : plus de bouton ni de badge ; une fiche ouverte se fige.
  await page.tap('peopleList', '[data-song-settings="s1"]');
  page.state.songSettings.enabled = false;
  await page.poll();
  assert.match(page.node('songSettingsBody').textContent, /Le bar a désactivé les réglages de titre depuis les téléphones\./);
  assert.equal(page.find('songSettingsBody', '[data-tune="guide"][data-value="50"]').disabled, true);
  assert.equal(page.node('tuneReset').disabled, true);
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));
  assert.equal(page.node('peopleList').querySelector('[data-song-settings]') === null, true, 'fonction coupée : aucun bouton');
  assert.equal(page.node('peopleList').querySelector('.tune-badge') === null, true, 'ni badge');
  assert.equal(tunePosts(page).length, 2, 'rien d’envoyé fonction coupée (le refus, puis « Réessayer »)');
});

test('réglages de titre : en anglais, textes de la fiche et refus traduits', async () => {
  const page = await open({ languages: ['en'], state: tuneState(), respond: url => url === '/api/table/song/settings'
    ? reply(403, { error: 'Le bar a désactivé les réglages de titre depuis les téléphones.', code: 'SONG_SETTINGS_OFF' }) : undefined });
  const button = page.find('peopleList', '[data-song-settings="e1"]');
  assert.equal(button.getAttribute('aria-label'), 'Settings for Mon titre');
  assert.equal(page.find('peopleList', '.tune-badge').textContent, '♯ +2 · tempo −10%', 'typographie anglaise');
  await openSongMenu(page, 'alice', 'e1');
  await page.click(button);
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Settings · Mon titre');
  const body = page.node('songSettingsBody').textContent;
  for (const text of ['Key', '0 = original', 'Tempo', 'Voice 1', 'Voice 2', 'If the song has two.', 'Backing vocals', 'Off', 'If the song has them.', 'KaraFun setting: 53']) {
    assert.ok(body.includes(text), `texte anglais : ${text}`);
  }
  assert.equal(page.node('tuneReset').textContent, 'Reset');
  await page.tap('songSettingsBody', '[data-tune="guide"][data-value="75"]');
  assert.equal(page.node('tuneStatus').textContent, 'Changed…');
  await page.runTimers(600);
  assert.equal(page.node('tuneStatus').textContent, 'Not saved: The bar has turned off song settings from phones. · Try again');
  const duo = await open({ languages: ['en'], state: tuneState(), respond: url => url === '/api/table/song/settings'
    ? reply(403, { error: 'Alice a choisi ce duo : les réglages se font sur son téléphone.', code: 'DUO_GUEST' }) : undefined });
  await duo.tap('peopleList', '[data-song-settings="e1"]');
  await duo.tap('songSettingsBody', '[data-tune="tempo"][data-step="5"]');
  await duo.runTimers(600);
  assert.equal(duo.node('tuneStatus').textContent, 'Not saved: Alice picked this duet: settings are made on their phone. · Try again');
});

// Lot G2 (décision D6) : un réglage par voix guide, sans réglage commun ;
// pistes inconnues avant l'envoi : voix 1, et voix 2 si le titre en a deux.
test('réglages de titre : une voix guide par réglage, voix 1 et voix 2, résumé voix par voix, en français et en anglais', async () => {
  const state = tuneState();
  state.tablePeople[0].inKaraFun[0].tracks = [4, 5, 6];
  state.tablePeople[0].inKaraFun[0].settings = { guide: 50, guideVoices: { 6: 25 } };
  const page = await open({ state, respond: (url, body, self) => url === '/api/table/song/settings' ? keepSettings(self, body) : undefined });
  const labels = () => page.node('songSettingsBody').querySelectorAll('.tune-label').map(node => node.textContent);
  const badge = entryId => page.find('peopleList', `[data-song-settings="${entryId}"]`).closest('li').querySelector('.tune-badge');
  assert.equal(badge('k1').textContent, 'voix 1 50 · voix 2 25');
  await page.tap('peopleList', '[data-song-settings="k1"]');
  assert.deepEqual(labels(), ['Tonalité', 'Tempo', 'Voix 1', 'Voix 2', 'Chœurs']);
  assert.deepEqual([pressed(page, 'guide'), pressed(page, 'voice:6')], [['50'], ['25']]);
  assert.ok(page.node('tuneLabel-voice6'));
  await page.tap('songSettingsBody', '[data-tune="voice:6"][data-value="75"]');
  assert.equal(badge('k1').textContent, 'voix 1 50 · voix 2 75', 'le badge suit tout de suite');
  await page.runTimers(600);
  assert.deepEqual(tunePosts(page).at(-1).settings, { guide: 50, guideVoices: { 6: 75 } }, 'la voix 1 garde son réglage');
  await page.poll();
  assert.deepEqual(pressed(page, 'voice:6'), ['75'], 'valeur relue sur le serveur');
  // Troisième voix annoncée : « Voix 3 ». Une seule voix : « Voix guide ».
  page.state.tablePeople[0].inKaraFun[0].tracks = [4, 5, 6, 7];
  await page.poll();
  assert.deepEqual(labels(), ['Tonalité', 'Tempo', 'Voix 1', 'Voix 2', 'Voix 3', 'Chœurs']);
  page.state.tablePeople[0].inKaraFun[0].tracks = [4, 5];
  page.state.tablePeople[0].inKaraFun[0].settings = { guide: 50 };
  await page.poll();
  assert.deepEqual(labels(), ['Tonalité', 'Tempo', 'Voix guide', 'Chœurs']);
  assert.equal(badge('k1').textContent, 'guide 50');
  // Voix 2 coupée alors que KaraFun la mettrait ailleurs par défaut : rappelée.
  page.state.tablePeople[0].inKaraFun[0].settings = { guideVoices: { 6: 0 } };
  page.state.songSettings.defaults.guide = 25;
  await page.poll();
  assert.equal(badge('k1').textContent, 'voix 2 coupée');
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));
  // En anglais.
  const english = tuneState();
  english.tablePeople[0].inKaraFun[0].tracks = [4, 5, 6];
  english.tablePeople[0].inKaraFun[0].settings = { guide: 50, guideVoices: { 6: 25 } };
  const en = await open({ languages: ['en'], state: english });
  assert.equal(en.find('peopleList', '[data-song-settings="k1"]').closest('li').querySelector('.tune-badge').textContent, 'voice 1 50 · voice 2 25');
  en.state.tablePeople[0].inKaraFun[0].settings = { guideVoices: { 6: 0 } };
  en.state.songSettings.defaults.guide = 25;
  await en.poll();
  assert.equal(en.find('peopleList', '[data-song-settings="k1"]').closest('li').querySelector('.tune-badge').textContent, 'voice 2 off');
  en.state.tablePeople[0].inKaraFun[0].tracks = [5];
  await en.poll();
  await en.tap('peopleList', '[data-song-settings="k1"]');
  assert.match(en.node('songSettingsBody').textContent, /Guide vocals/);
});

test('réglages de titre : un refus oublié quand le titre n’est plus réglable ; titre sans voix guide', async () => {
  const state = tuneState();
  state.tablePeople[0].inKaraFun[0].tracks = [4];
  let answer = reply(409, { error: 'Ce titre a déjà commencé : seul le bar peut encore le régler.', code: 'SONG_STARTED' });
  const page = await open({ state, respond: (url, body, self) => url === '/api/table/song/settings' ? answer || keepSettings(self, body) : undefined });
  await page.tap('peopleList', '[data-song-settings="k1"]');
  assert.match(page.node('songSettingsBody').textContent, /Ce titre n’a pas de voix guide\./);
  assert.equal(page.node('songSettingsBody').querySelector('[data-tune="guide"]') === null, true);
  assert.ok(page.node('songSettingsBody').querySelector('[data-tune="backing"]'), 'chœurs présents');
  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
  await page.runTimers(600);
  assert.match(page.node('tuneStatus').textContent, /^Non enregistré/);
  // Le titre commence : le choix refusé est oublié.
  page.state.tablePeople[0].inKaraFun[0].canAdjust = false;
  await page.poll();
  assert.match(page.node('songSettingsBody').textContent, /Ce titre a commencé : seul le bar peut encore le régler\./);
  assert.equal(page.node('tunePitch').textContent, '+2', 'valeur gardée par le serveur');
  // Puis redevient réglable (relance refusée, par exemple) : plus d'ancien refus ni d'ancien choix.
  page.state.tablePeople[0].inKaraFun[0].canAdjust = true;
  await page.poll();
  assert.equal(page.node('tunePitch').textContent, '+2');
  assert.equal(page.node('tuneStatus').textContent, 'Chaque changement s’enregistre tout seul.');
  answer = null;
});

test('réglages de titre : refus arrivé fiche fermée, signalé par un message et sur la ligne du titre', async () => {
  let answer = reply(409, { error: 'Ce titre est en train de sortir de KaraFun. Réessaie dans un instant.' });
  const page = await open({ state: tuneState(), respond: (url, body, self) => url === '/api/table/song/settings' ? answer || keepSettings(self, body) : undefined });
  const line = entryId => page.find('peopleList', `[data-song-settings="${entryId}"]`).closest('li');
  await page.tap('peopleList', '[data-song-settings="e1"]');
  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
  // « Terminé » tout de suite : le réglage part, la fiche est déjà fermée quand le refus arrive.
  await page.click(page.find('sheetPanel', '.sheet-actions [data-close-sheet]'));
  assert.equal(page.sheetOpen(), false);
  assert.deepEqual(page.toast(), { text: 'Réglages de « Mon titre » non enregistrés : Ce titre est en train de sortir de KaraFun. Réessaie dans un instant.',
    bad: true, warn: false, hidden: false });
  assert.equal(line('e1').querySelector('.tune-badge.bad').textContent, 'Réglages non enregistrés', 'le refus reste visible sur la ligne');
  await page.poll();
  assert.equal(line('e1').querySelector('.tune-badge.bad').textContent, 'Réglages non enregistrés', 'et au rafraîchissement suivant');
  // La fiche rouverte le dit aussi, avec « Réessayer ».
  await page.tap('peopleList', '[data-song-settings="e1"]');
  assert.match(page.node('tuneStatus').textContent, /^Non enregistré : Ce titre est en train de sortir de KaraFun/);
  answer = null;
  await page.tap('tuneStatus', '[data-tune-retry]');
  assert.equal(page.node('tuneStatus').textContent, 'Enregistré ✓');
  await page.click(page.find('sheetPanel', '.sheet-actions [data-close-sheet]'));
  await page.poll();
  assert.equal(line('e1').querySelector('.tune-badge.bad') === null, true);
  assert.equal(line('e1').querySelector('.tune-badge').textContent, '♯ +1');
  // Le titre commence pendant l'envoi : plus réglable, mais le message reste affiché.
  answer = reply(409, { error: 'Ce titre a déjà commencé : seul le bar peut encore le régler.', code: 'SONG_STARTED' });
  await page.tap('peopleList', '[data-song-settings="k1"]');
  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
  Object.assign(page.state.tablePeople[0].inKaraFun[0], { canAdjust: false, stage: true, lock: 'started' });
  await page.click(page.find('sheetPanel', '.sheet-actions [data-close-sheet]'));
  assert.equal(page.toast().text, 'Réglages de « Déjà prête » non enregistrés : Ce titre a déjà commencé : seul le bar peut encore le régler.');
  assert.equal(page.toast().bad, true);
  // Fiche ouverte sur ce titre : le refus s'affiche dans la fiche, pas en message.
  answer = reply(409, { error: 'Ce titre est en train de sortir de KaraFun. Réessaie dans un instant.' });
  await page.runTimers(4000);
  await page.tap('peopleList', '[data-song-settings="e1"]');
  await page.tap('songSettingsBody', '[data-tune="pitch"][data-step="1"]');
  await page.runTimers(600);
  assert.match(page.node('tuneStatus').textContent, /^Non enregistré/);
  assert.equal(page.toast().hidden, true, 'pas de message en double');
});

test('réglages de titre : la fiche dit pourquoi le titre ne se règle plus (sortie de KaraFun, sur scène, autre téléphone, parti)', async () => {
  const state = tuneState();
  state.tablePeople[0].inKaraFun[0].lock = null;
  const page = await open({ state });
  const lock = () => page.find('songSettingsBody', '.tune-lock').textContent;
  await page.tap('peopleList', '[data-song-settings="k1"]');
  // « Pas prêt » ou retrait du bar : le titre sort de KaraFun et reviendra dans la liste.
  Object.assign(page.state.tablePeople[0].inKaraFun[0], { canAdjust: false, lock: 'leaving' });
  await page.poll();
  assert.equal(lock(), 'Ce titre est en train de sortir de KaraFun : il se réglera de nouveau une fois revenu dans la liste.');
  Object.assign(page.state.tablePeople[0].inKaraFun[0], { canAdjust: false, stage: true, lock: 'started' });
  await page.poll();
  assert.equal(lock(), 'Ce titre a commencé : seul le bar peut encore le régler.');
  Object.assign(page.state.tablePeople[0].inKaraFun[0], { canAdjust: false, stage: false, lock: 'duo' });
  await page.poll();
  assert.equal(lock(), 'Seul l’auteur de ce duo peut régler ce titre.');
  await page.click(page.find('sheetPanel', '.sheet-actions [data-close-sheet]'));
  // Titre de sa liste, gestion passée sur un autre téléphone.
  await page.tap('peopleList', '[data-song-settings="e1"]');
  page.state.managedIds = [];
  await page.poll();
  assert.equal(lock(), 'Ce téléphone ne gère plus Alice : ses titres se règlent depuis l’autre téléphone.');
  // Partie de la soirée.
  page.state.managedIds = ['alice'];
  page.state.tablePeople[0].active = false;
  await page.poll();
  assert.equal(lock(), 'Alice a quitté la soirée : ses titres ne se règlent plus.');
});

// ================================================================ QA navigateur du 2026-10-03
// Found by /qa on 2026-10-03
// Report: .gstack/qa-reports/run-20261003T140104Z/qa-report-127.0.0.1-2026-10-03.md

// Regression: ISSUE-019 — élision manquante (« de Alice »)
// Regression: ISSUE-021 — le « ? » final passait seul à la ligne
// Fiche d'une personne gérée par un autre téléphone, avec une demande qui l'attend.
const otherPhoneState = name => {
  const state = baseState();
  state.tablePeople.push(person('other', name, { invites: [{ entryId: 'x1', fromName: 'Léa', song: { title: 'Slow' } }] }));
  return state;
};
test('français : « d’Alice », « de Bruno », espace insécable avant « ? » et « ! », rien de tel en anglais', async () => {
  const state = baseState();
  state.tablePeople = [person('alice', 'Alice', { needConfirm: true, songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }] })];
  const page = await open({ state });
  assert.equal(page.node('attentionTitle').textContent, 'C’est bientôt au tour d’Alice\u00a0!');
  const bruno = baseState();
  bruno.tablePeople = [person('bruno', 'Bruno', { needConfirm: true, songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }] })];
  bruno.managedIds = ['bruno'];
  assert.equal((await open({ state: bruno })).node('attentionTitle').textContent, 'C’est bientôt au tour de Bruno\u00a0!');
  const hugo = baseState();
  hugo.tablePeople = [person('hugo', 'Hugo', { needConfirm: true, songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }] })];
  hugo.managedIds = ['hugo'];
  assert.equal((await open({ state: hugo })).node('attentionTitle').textContent, 'C’est bientôt au tour d’Hugo\u00a0!', 'h muet');
  const en = await open({ state, languages: ['en-GB'] });
  assert.ok(!/\u00a0/.test(en.node('attentionTitle').textContent), 'pas d’espace insécable en anglais');
  // Feuille de reprise.
  const claim = await open({ state: otherPhoneState('Émilie') });
  await claim.click(claim.node('tableAllButton'));
  await claim.tap('tableSheetList', '[data-sheet-claim="other"]');
  assert.equal(claim.find('sheetPanel', 'h3').textContent, 'Gérer les chansons d’Émilie');
});

// Regression: ISSUE-015 — « Pas prêt » seul : la fenêtre revenait aussitôt avec « Je suis là » seul, sans explication
test('demandes : « Je suis là » sans « Pas prêt » quand personne d’autre n’attend, avec la raison ; refus traduit', async () => {
  const state = baseState();
  state.tablePeople = [person('alice', 'Alice', { needConfirm: true, canDefer: false, deferAlone: true, songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }] })];
  const page = await open({ state });
  assert.deepEqual(page.node('attentionChoices').querySelectorAll('button').map(button => button.textContent), ['Je suis là']);
  assert.equal(page.find('attentionChoices', '.attention-note').textContent,
    'Personne d’autre n’attend pour chanter : ton passage ne peut pas être repoussé.');
  const en = await open({ state, languages: ['en-GB'] });
  assert.equal(en.find('attentionChoices', '.attention-note').textContent, 'Nobody else is waiting to sing: your turn can’t be pushed back.');
  // Refus du serveur (course entre deux téléphones) : message traduit dans la fenêtre.
  const raced = baseState();
  raced.tablePeople = [person('alice', 'Alice', { needConfirm: true, canDefer: true, songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }] })];
  const late = await open({ state: raced, languages: ['en-GB'], respond: url => url === '/api/table/defer'
    ? reply(400, { error: 'Personne d’autre n’attend pour chanter : ton passage ne peut pas être repoussé.', code: 'DEFER_ALONE' }) : undefined });
  await late.tap('attentionChoices', '[data-attn="defer"]');
  assert.equal(late.node('attentionError').textContent, 'Nobody else is waiting to sing: your turn can’t be pushed back.');
});

// Regression: ISSUE-014 — « Je suis là » faisait partir le titre avant que la demande de duo sur ce titre soit vue
// Regression: relecture PR #11 — la règle du propriétaire prévoit « Plus tard (1 min) » pour toute demande de duo
test('demandes : une demande de duo sur le titre attendu passe avant « Je suis là », avec « Plus tard » ; avis à l’auteur', async () => {
  const state = baseState();
  state.tablePeople = [person('alice', 'Alice', { needConfirm: true, songs: [{ entryId: 'w1', songId: 1, title: 'Waterloo' }],
    joinRequests: [{ entryId: 'w1', fromId: 'dan', fromName: 'Dan', song: { title: 'Waterloo' } }] })];
  const page = await open({ state, respond: (url, body, self) => {
    if (url === '/api/table/duet/join/answer') self.state.tablePeople[0].joinRequests = [];
    return undefined;
  } });
  assert.equal(page.node('attentionCount').textContent, '1 / 2');
  assert.equal(page.node('attentionTitle').textContent, 'Dan aimerait chanter « Waterloo » avec Alice.', 'la demande d’abord');
  const choices = () => page.node('attentionChoices').querySelectorAll('button').map(button => button.textContent);
  assert.deepEqual(choices(), ['Accepter', 'Refuser', 'Plus tard (1 min)'], '« Plus tard » existe pour les duos');
  // « Plus tard » : « Je suis là » passe en tête pendant une minute.
  const later = await open({ state: JSON.parse(JSON.stringify(state)) });
  await later.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(later.node('attentionTitle').textContent, 'C’est bientôt au tour d’Alice\u00a0!');
  assert.deepEqual(later.posts.filter(([url]) => url === '/api/table/duet/join/answer'), [], 'aucune réponse envoyée');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.equal(page.node('attentionTitle').textContent, 'C’est bientôt au tour d’Alice\u00a0!', 'puis la présence');
  // Demande expirée quand même (titre parti) : l'auteur est prévenu.
  page.state.tablePeople[0].needConfirm = false;
  page.state.tablePeople[0].inbox = [{ id: 'm1', kind: 'joinMissed', params: { name: 'Dan', title: 'Waterloo' }, at: Date.now() }];
  await page.poll();
  assert.ok(page.node('infoBar').querySelectorAll('.info-item p').some(p => p.textContent ===
    'Dan demandait à chanter « Waterloo » avec Alice : le titre est parti dans KaraFun avant la réponse, la demande a expiré.'));
});

// Regression: ISSUE-016 — les messages dépliés s'empilaient sans limite et couvraient les fiches
test('infos : messages dépliés repliables, hauteur bornée et sous les fiches', async () => {
  const now = Date.now();
  const state = baseState();
  state.tablePeople = [person('alice', 'Alice', { inbox: Array.from({ length: 6 }, (_, i) =>
    ({ id: `n${i}`, kind: 'joinRefused', params: { name: `Ami ${i}`, title: `Titre ${i}` }, at: now })) })];
  const page = await open({ state });
  const shown = () => page.node('infoBar').querySelectorAll('.info-item').length;
  assert.equal(shown(), 2);
  await page.tap('infoBar', '[data-info-more]');
  assert.equal(shown(), 6);
  assert.equal(page.node('infoBar').classList.contains('expanded'), true, 'dépliés : hauteur bornée, défilement');
  assert.equal(page.find('infoBar', '[data-info-less]').textContent, 'Replier les messages');
  await page.tap('infoBar', '[data-info-less]');
  assert.equal(shown(), 2);
  assert.equal(page.node('infoBar').classList.contains('expanded'), false);
  assert.equal(page.find('infoBar', '[data-info-more]').textContent, '+4 autres messages');
  const css = html.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = selector => (new RegExp(`${selector.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`).exec(css) || [])[1] || '';
  const z = selector => Number(/z-index:\s*(\d+)/.exec(rule(selector))?.[1]);
  assert.ok(z('.client .info-bar') < 20, 'les messages passent sous une fiche ouverte (z-index 20)');
  assert.match(rule('.client .info-bar.expanded'), /max-height:\s*45vh/);
  assert.match(rule('.client .info-bar.expanded'), /overflow-y:\s*auto/);
});

// Regression: ISSUE-017 — la fiche « Transférer … » restait ouverte sur l'ancien téléphone après la reprise
test('transfert : la fiche se ferme quand l’autre téléphone a repris la personne', async () => {
  const state = baseState();
  state.tablePeople.push(person('bruno', 'Bruno'));
  state.managedIds = ['alice', 'bruno'];
  const page = await open({ state, respond: url => url === '/api/table/person/share' ? share() : undefined });
  await page.tap('peopleList', '[data-share-person="bruno"]');
  assert.equal(page.sheetOpen(), true);
  await page.poll();
  assert.equal(page.sheetOpen(), true, 'tant que le transfert attend, la fiche reste');
  page.state.managedIds = ['alice'];
  await page.poll();
  assert.equal(page.sheetOpen(), false, 'repris ailleurs : la fiche se ferme');
  // Une autre fiche ouverte n'est pas fermée par la reprise d'une autre personne.
  page.state.managedIds = ['alice', 'bruno'];
  await page.poll();
  await page.tap('peopleList', '[data-share-person="alice"]');
  page.state.managedIds = ['alice'];
  await page.poll();
  assert.equal(page.sheetOpen(), true, 'la fiche d’Alice reste ouverte');
});

// Regression: ISSUE-018 — le champ du code de reprise n'avait pas le style des autres champs
test('reprise : le champ du code à 4 chiffres a le type texte (style des champs), clavier numérique', async () => {
  const page = await open({ state: otherPhoneState('Bob') });
  await page.click(page.node('tableAllButton'));
  await page.tap('tableSheetList', '[data-sheet-claim="other"]');
  const input = page.node('claimCode');
  assert.equal(input.getAttribute('type'), 'text', 'input[type=text] reçoit le style commun (48 px, coins arrondis)');
  assert.equal(input.getAttribute('inputmode'), 'numeric');
});

// Regression: ISSUE-020 — « (à ta table, le duo est direct) » s'affichait pour une personne d'une autre table
test('demande de duo : le duo direct n’est annoncé que pour une personne de sa table', async () => {
  const state = baseState();
  state.tablePeople.push(person('marc', 'Marc', { songs: [{ entryId: 'm1', songId: 3, title: 'Hit' }] }));
  state.queue = [{ pos: 1, source: 'helper', id: 'dan', ids: ['dan'], name: 'Dan', title: 'Waterloo', song: { entryId: 'w1', title: 'Waterloo' }, eta: Date.now() + 60000 },
    { pos: 2, source: 'helper', id: 'marc', ids: ['marc'], name: 'Marc', title: 'Hit', song: { entryId: 'm1', title: 'Hit' }, eta: Date.now() + 120000 }];
  const page = await open({ state });
  await page.click(page.node('nav-queue'));
  await page.tap('queueList', '[data-join-request="dan"]');
  const text = () => page.find('sheetPanel', 'p.small').textContent;
  assert.equal(text(), 'Dan garde son passage et accepte ou refuse ta demande. Tes propres chansons restent dans ta liste.');
  assert.ok(!/direct/.test(page.sheetHtml()), 'autre table : pas de mention du duo direct');
  await page.tap('sheetPanel', '[data-close-sheet]');
  // Même table : la proposition vient du catalogue (titre déjà prévu par Marc).
  const same = await open({ state, respond: url => url.startsWith('/api/song/notice?')
    ? { notice: { playedAt: null, queued: [{ pos: 2, name: 'Marc', ownerId: 'marc', entryId: 'm1' }] } } : undefined });
  await same.click(same.node('nav-catalog'));
  await pickCatalogSong(same);
  await same.tap('songJoinOffer', '[data-join-request="marc"]');
  assert.equal(same.find('sheetPanel', 'p.small').textContent,
    'Marc est à ta table : le duo est ajouté tout de suite et Marc garde son passage. Tes propres chansons restent dans ta liste.');
});

// Regression: ISSUE-022 — les boutons d'Alice et de Bruno avaient les mêmes noms accessibles
test('fiches : le prénom figure dans le nom accessible de « Chanson », « Duo » et « Changer de téléphone »', async () => {
  const state = baseState();
  state.tablePeople.push(person('bruno', 'Bruno'));
  state.managedIds = ['alice', 'bruno'];
  const page = await open({ state });
  const label = (selector) => page.find('peopleList', selector).getAttribute('aria-label');
  assert.equal(label('[data-add-song="alice"]'), 'Ajouter une chanson pour Alice');
  assert.equal(label('[data-add-song="bruno"]'), 'Ajouter une chanson pour Bruno');
  assert.equal(label('[data-duet-song="bruno"]'), 'Ajouter un duo pour Bruno');
  assert.equal(label('[data-share-person="alice"]'), 'Changer Alice de téléphone');
  assert.equal(label('[data-share-person="bruno"]'), 'Changer Bruno de téléphone');
});

// Regression: relecture PR #11 — pendant une demande bloquante, le message de
// confirmation était rendu inerte : un lecteur d'écran ne l'annonçait pas.
test('demandes : la confirmation d’une réponse reste annoncée quand une autre demande suit', async () => {
  const state = baseState();
  state.tablePeople = [person('alice', 'Alice', { invites: [{ entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } },
    { entryId: 'x2', fromName: 'Marc', song: { title: 'Autre' } }] })];
  const page = await open({ state, respond: (url, body, self) => {
    if (url === '/api/table/duet/answer') self.state.tablePeople[0].invites = self.state.tablePeople[0].invites.filter(i => i.entryId !== body.entryId);
    return undefined;
  } });
  assert.equal(page.node('attention').hidden, false);
  assert.equal(page.node('mainContent').inert, true);
  await page.tap('attentionChoices', '[data-attn="no"]');
  await page.tap('attentionChoices', '[data-attn="plain"]');
  assert.equal(page.node('attention').hidden, false, 'la seconde invitation reste ouverte');
  assert.match(page.node('attentionTitle').textContent, /Marc/);
  assert.equal(page.node('toast').textContent, 'Invitation refusée.');
  assert.equal(page.node('toast').hidden, false);
  assert.equal(page.node('toast').getAttribute('role'), 'status');
  assert.notEqual(page.node('toast').inert, true, 'zone d’état annoncée, jamais inerte');
  assert.equal(page.node('mainContent').inert, true, 'le reste de la page reste bloqué');
});

// ================================================================ retours du test du 4 octobre
test('infos : plus d’avis « c’est à toi, sur scène maintenant », l’avis « passe juste après » reste', async () => {
  const state = baseState({ next: { ours: true, ids: ['alice'], song: { entryId: 'e1' }, title: 'Mon titre' } });
  state.tablePeople = [person('alice', 'Alice', { canDefer: true, songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }] })];
  const page = await open({ state });
  const items = () => page.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent);
  // Rien ne joue : pas de « chanson en cours ». Un autre titre démarre : même avis, sans resonner.
  assert.deepEqual(items(), ['Alice chante la prochaine chanson : prépare-toi !'], 'prévenue juste avant son passage');
  page.state.stage = { ours: true, ids: ['bob'], queueId: 4, title: 'Avant' };
  await page.poll();
  assert.deepEqual(items(), ['Alice passe juste après la chanson en cours : prépare-toi !']);
  assert.equal(page.vibrations.length, 1);
  // Sur scène : aucun nouvel avis, rien ne vibre.
  page.state.stage = { ours: true, ids: ['alice'], queueId: 5, title: 'Mon titre' };
  page.state.next = null;
  await page.poll();
  assert.ok(!items().some(text => /sur scène/.test(text)), `aucun avis de passage sur scène : ${items().join(' | ')}`);
  assert.equal(page.node('infoBar').hidden, true, 'plus rien à annoncer');
  assert.equal(page.vibrations.length, 1, 'pas de vibration pour le passage sur scène');
  assert.ok(!/sur scène maintenant/.test(html), 'le texte a disparu de la page');
});

// Recherche du catalogue : nombre de demandes envoyées et résultats « Queen »
// encore affichés, champ vidé et sans × (la recherche suivante se tape tout de suite).
const searchUrls = page => page.requests.filter(request => request.url.startsWith('/api/search?')).map(request => request.url);
function assertQueenKept(page, label) {
  assert.equal(page.tabShown(), 'catalog', label);
  assert.equal(page.node('searchInput').value, '', `${label} : champ vidé`);
  assert.equal(page.node('searchClear').hidden, true, `${label} : plus de ×`);
  assert.match(page.node('catalogContent').textContent, /^Résultats pour « Queen »/, `${label} : recherche précédente affichée`);
  assert.deepEqual(page.node('catalogContent').querySelectorAll('.song-title').map(node => node.textContent),
    ['Bohemian Rhapsody', 'Under Pressure'], `${label} : avec ses titres`);
}

test('catalogue : « ＋ Chanson », « ＋ Duo » et « Choisir une chanson » gardent les résultats précédents, champ de recherche vidé', async () => {
  const state = baseState();
  state.tablePeople = [person('alice', 'Alice'), person('bruno', 'Bruno')];
  state.managedIds = ['alice', 'bruno'];
  const page = await open({ state });
  const searchQueen = async () => {
    await page.type('searchInput', 'Queen');
    await page.runTimers(300);
    assert.match(page.node('catalogContent').textContent, /^Résultats pour « Queen »/);
  };
  // « ＋ Chanson » pour Alice, recherche, titre ajouté à sa liste…
  await page.tap('peopleList', '[data-add-song="alice"]');
  await searchQueen();
  await page.tap('catalogContent', '[data-song-index="0"]');
  await page.click(page.node('appendSong'));
  assert.equal(page.tabShown(), 'table');
  // … puis « ＋ Chanson » de nouveau, pour elle ou pour Bruno, et « ＋ Duo » :
  // la recherche « Queen » est encore ouverte, sans nouvelle demande.
  const sent = searchUrls(page).length;
  await page.tap('peopleList', '[data-add-song="alice"]');
  assertQueenKept(page, '« ＋ Chanson » pour la même personne');
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="bruno"]');
  assertQueenKept(page, '« ＋ Chanson » pour une autre personne');
  assert.match(page.node('catalogTarget').textContent, /Bruno/);
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-duet-song="alice"]');
  assertQueenKept(page, '« ＋ Duo »');
  assert.equal(searchUrls(page).length, sent, 'résultats gardés : aucune nouvelle recherche');
  // Une autre recherche se tape normalement.
  await page.type('searchInput', 'A');
  assert.equal(page.node('searchClear').hidden, false, 'le × revient avec le texte');
  assert.equal(page.node('catalogContent').textContent, 'Tape au moins 2 lettres.');
  await page.type('searchInput', 'Abba');
  await page.runTimers(300);
  assert.equal(searchUrls(page).at(-1), '/api/search?q=Abba');
  assert.match(page.node('catalogContent').textContent, /^Résultats pour « Abba »/);

  // Recherche encore en attente (« Que », quitté avant 300 ms) : abandonnée,
  // les résultats « Queen » restent affichés, sans nouvelle demande, et
  // « Que » ne part pas après coup.
  await searchQueen();
  const queenSent = searchUrls(page).length;
  await page.type('searchInput', 'Que');
  await page.click(page.node('nav-table'));
  const tableStep = page.history.index;
  await page.tap('peopleList', '[data-add-song="bruno"]');
  assertQueenKept(page, 'frappe interrompue');
  assert.equal(page.history.index, tableStep + 1, 'une seule étape ajoutée, celle du catalogue');
  assert.equal(page.history.state.term, 'Queen', 'l’étape garde le terme affiché');
  await page.runTimers(300);
  assertQueenKept(page, 'frappe interrompue, 300 ms plus tard');
  assert.ok(!searchUrls(page).includes('/api/search?q=Que'), 'la recherche « Que » n’est jamais envoyée');
  assert.equal(searchUrls(page).length, queenSent, 'résultats « Queen » encore affichés : pas redemandés');
  // Une seule lettre tapée : les résultats d'avant, pas « Tape au moins 2 lettres. ».
  await page.type('searchInput', 'Q');
  assert.equal(page.node('catalogContent').textContent, 'Tape au moins 2 lettres.');
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="alice"]');
  assertQueenKept(page, 'une lettre tapée');
  // Champ vide, donc sans × : les boutons « Playlists », « Styles »… ramènent aux sélections.
  await page.tap(page.body, '[data-catalog="playlist"]');
  assert.match(page.node('catalogContent').textContent, /^Choisis une sélection\./, '« Playlists » ramène aux sélections');

  // Titres d'une sélection ouverte : ils restent affichés, une lettre tapée comprise.
  await page.tap('catalogContent', '[data-category-index="0"]');
  const selectionKept = label => {
    assert.equal(page.node('searchInput').value, '', `${label} : champ vidé`);
    assert.match(page.node('catalogContent').textContent, /^← SélectionsAnnées 80/, `${label} : sélection ouverte`);
    assert.deepEqual(page.node('catalogContent').querySelectorAll('.song-title').map(node => node.textContent), ['Tube'], `${label} : avec ses titres`);
  };
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="alice"]');
  selectionKept('sélection ouverte');
  await page.type('searchInput', 'Z');
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="bruno"]');
  selectionKept('sélection ouverte, une lettre tapée');
  // Deux lettres en attente : la liste est encore là, elle n'est pas rechargée
  // (les pages « Voir plus » déjà lues restent).
  const songsAsked = () => page.requests.filter(request => request.url.startsWith('/api/catalog/songs?')).length;
  const asked = songsAsked();
  await page.type('searchInput', 'Zo');
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="alice"]');
  await page.runTimers(300);
  selectionKept('sélection ouverte, deux lettres en attente');
  assert.equal(songsAsked(), asked, 'sélection gardée telle quelle, sans nouvelle demande');
  assert.ok(!searchUrls(page).includes('/api/search?q=Zo'), 'la recherche « Zo » n’est jamais envoyée');
  // Sélections, une lettre tapée : les sélections reviennent.
  await page.tap(page.body, '[data-catalog="playlist"]');
  await page.type('searchInput', 'Z');
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="alice"]');
  assert.equal(page.node('searchInput').value, '', 'sélections, une lettre tapée : champ vidé');
  assert.match(page.node('catalogContent').textContent, /^Choisis une sélection\.Années 80$/, 'sélections, une lettre tapée : les sélections');
  // Nouveautés : la liste reste aussi, une lettre tapée comprise.
  await page.tap(page.body, '[data-catalog="news"]');
  const newsKept = label => {
    assert.equal(page.node('searchInput').value, '', `${label} : champ vidé`);
    assert.match(page.node('catalogContent').textContent, /^Nouveautés/, `${label} : Nouveautés affichées`);
    assert.deepEqual(page.node('catalogContent').querySelectorAll('.song-title').map(node => node.textContent), ['Nouveau tube'], `${label} : avec leurs titres`);
  };
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="alice"]');
  newsKept('Nouveautés');
  await page.type('searchInput', 'Z');
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="bruno"]');
  newsKept('Nouveautés, une lettre tapée');

  // « Choisir une chanson » (En solo) : titre ajouté à ma liste, puis
  // « Choisir une chanson » de nouveau : la recherche précédente est ouverte.
  const solo = baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, headcount: 40, activeCount: 1 } });
  solo.tablePeople = [person('zoe', 'Zoé')];
  solo.managedIds = ['zoe'];
  const single = await open({ state: solo, path: '/t/Comptoir/secret' });
  await single.tap('quickSongActions', '[data-quick-song="zoe"]');
  await single.type('searchInput', 'Queen');
  await single.runTimers(300);
  await single.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(single.node('appendSong').textContent, 'Ajouter à ma liste');
  await single.click(single.node('appendSong'));
  assert.equal(single.tabShown(), 'table');
  await single.tap('quickSongActions', '[data-quick-song="zoe"]');
  assertQueenKept(single, '« Choisir une chanson »');
  // L'onglet Catalogue (simple visite, pour personne) garde aussi le texte du champ.
  await single.type('searchInput', 'Queen');
  await single.runTimers(300);
  await single.click(single.node('nav-table'));
  await single.click(single.node('nav-catalog'));
  assert.equal(single.node('searchInput').value, 'Queen', 'l’onglet Catalogue retrouve la recherche en cours');
});

test('catalogue : « Réessayer » relance le dernier terme cherché, même champ vidé par « ＋ Chanson »', async () => {
  let failures = 1;
  const page = await open({ respond: url => (url.startsWith('/api/search?') && failures-- > 0 ? reply(502, {}) : undefined) });
  await page.tap('peopleList', '[data-add-song="alice"]');
  await page.type('searchInput', 'Queen');
  await page.runTimers(300);
  assert.equal(page.node('catalogContent').textContent, 'Une erreur est survenue.Réessayer');
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="alice"]');
  assert.equal(page.node('searchInput').value, '', 'champ vidé');
  assert.equal(page.node('catalogContent').textContent, 'Une erreur est survenue.Réessayer', 'l’échec reste affiché');
  await page.tap('catalogContent', '[data-retry]');
  assert.deepEqual(searchUrls(page), ['/api/search?q=Queen', '/api/search?q=Queen'], 'le dernier terme cherché, pas le champ vide');
  assertQueenKept(page, '« Réessayer »');
});

test('catalogue : Retour vers les résultats gardés par « ＋ Chanson » ne remplit pas le champ et ne relance pas la recherche', async () => {
  const page = await open();
  await page.tap('peopleList', '[data-add-song="alice"]');
  await page.type('searchInput', 'Queen');
  await page.runTimers(300);
  await page.click(page.node('nav-table'));
  await page.tap('peopleList', '[data-add-song="alice"]');
  assertQueenKept(page, '« ＋ Chanson »');
  assert.equal(page.history.state.catalog, 'search', 'l’étape du catalogue est celle des résultats');
  assert.equal(page.history.state.term, 'Queen');
  const sent = searchUrls(page).length;
  // « Ma table », puis le bouton Retour d'Android : retour sur ces résultats.
  await page.click(page.node('nav-table'));
  page.history.back();
  await page.settle();
  assertQueenKept(page, 'Retour');
  assert.equal(searchUrls(page).length, sent, 'pas de nouvelle recherche');
});

// Lot F : barre de lecture sous le titre sur scène, avancée seule chaque
// seconde (minuteur de 1100 ms) ; rien pour une Battle ou sans durée.
test('barre de lecture sur scène : reste en minutes traduit, pause, Battle et durée inconnue sans barre', async () => {
  const realNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  try {
    const progress = (fields = {}) => ({ elapsedSec: 102, durationSec: 237, paused: false, rate: 1, ...fields });
    const stage = { ours: false, singer: 'Client', title: 'Manuel', artist: 'X' };
    const page = await open({ state: baseState({ now: now + 3000, stage: { ...stage, progress: progress() } }) });
    const box = page.node('stageProgress');
    const text = () => box.querySelector('.stage-progress-text')?.textContent;
    const width = () => box.querySelector('.stage-progress-fill')?.getAttribute('style');
    assert.equal(box.hidden, false);
    assert.equal(text(), 'reste 2 min');
    assert.equal(width(), 'width:43.0%');
    now += 60_000;
    await page.runTimers(1100);
    assert.equal(text(), 'reste 1 min', 'avance seule entre deux lectures (horloge du serveur 3 s en avance)');
    now += 60_000;
    await page.runTimers(1100);
    assert.equal(text(), 'Bientôt fini', '15 s avant la fin');
    assert.equal(width(), 'width:93.7%');
    now += 60_000;
    await page.runTimers(1100);
    assert.equal(width(), 'width:100.0%', 'jamais au-delà de la durée');
    // Tempo +50 : le reste raccourcit.
    Object.assign(page.state, { now, stage: { ...stage, progress: progress({ elapsedSec: 0, durationSec: 300, rate: 1.5 }) } });
    await page.poll();
    assert.equal(text(), 'reste 3 min');
    Object.assign(page.state, { now, stage: { ...stage, progress: progress({ paused: true }) } });
    await page.poll();
    assert.equal(text(), 'En pause');
    now += 60_000;
    await page.runTimers(1100);
    await page.runTimers(1100);
    assert.equal(text(), 'En pause', 'figée pendant la pause');
    for (const shown of [{ ...stage, progress: progress({ durationSec: null }) }, { ...stage, kind: 'battle', progress: progress() },
      { ...stage, progress: null }, null]) {
      Object.assign(page.state, { now, stage: shown });
      await page.poll();
      assert.equal(box.hidden, true, JSON.stringify(shown));
    }
    // Sans heure du serveur : valeur reçue montrée telle quelle. En anglais.
    const english = await open({ languages: ['en-US'], state: baseState({ stage: { ...stage, progress: progress() } }) });
    now += 600_000;
    await english.runTimers(1100);
    assert.equal(english.node('stageProgress').querySelector('.stage-progress-text').textContent, '2 min left');
  } finally { Date.now = realNow; }
});

// ================================================================ retours du 4 octobre (accès solo, événement privé, tables)
// Regression: retours de la soirée du 4 octobre (docs/designs/retours-soiree-4-octobre.md,
// lots A, B, C et D). Ouvrir un QR individuel n'enregistrait rien (inscription
// au prénom seulement, 30 min après l'émission), la page retirait ensuite la
// clé de l'adresse, et un téléphone de table affichait toute la table.
const soloState = (extra = {}) => baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 3 },
  tablePeople: [], managedIds: [], soloInvitationReady: true, ...extra });
const soloPage = (search, state, respond, extra = {}) => open({ path: '/t/Comptoir/secret', search, state, respond, ...extra });
const postsTo = (page, route) => page.posts.filter(([url]) => url === route);

test('QR individuel : ouverture comptée par un seul POST, fenêtre de prénom bloquante, adresse gardée', async () => {
  const page = await soloPage('?invitation=CLE-SOLO', soloState(), (url, body, self) => {
    if (url === '/api/table/solo/open') {
      self.state.tablePeople = [person('s1', 'Solo 1', { nameRequired: true })];
      self.state.managedIds = ['s1'];
      return { id: 's1', token: 'jeton-s1', nameRequired: true };
    }
    if (url === '/api/table/person/rename') {
      if (body.name === 'Marie') return reply(400, { error: 'Ce prénom est déjà inscrit à cette table. Utilise la fiche existante ou précise le nom.', code: 'NAME_TAKEN', recoverable: true });
      if (body.name === 'Erreur') return reply(400, { error: 'Prénom limité à 24 caractères.' });
      self.state.tablePeople = [person('s1', body.name)];
      return { ok: true };
    }
    return undefined;
  });
  assert.match(page.stateRequests()[0].url, /invitation=CLE-SOLO/, 'la lecture d’état transmet seulement le QR, sans rien créer');
  assert.deepEqual(postsTo(page, '/api/table/solo/open'), [['/api/table/solo/open', { table: 'Comptoir', access: 'secret', invitation: 'CLE-SOLO' }]]);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:Comptoir:secret')), { s1: 'jeton-s1' });
  assert.equal(page.node('nameGate').hidden, false, 'fenêtre de prénom affichée');
  assert.equal(page.node('tabsNav').hidden, true, 'onglets masqués');
  assert.equal(page.node('mainContent').hidden, true, 'reste de la page masqué');
  assert.equal(page.find('nameGate', 'h2').textContent, 'Bienvenue ! Quel est ton prénom ?');
  assert.equal(page.node('nameGate').querySelector('[data-close-sheet]'), null, 'aucune croix');
  assert.equal(page.history.urls.length, 0, 'l’adresse garde ?invitation= : c’est la clé de la soirée');
  await page.poll();
  await page.poll();
  assert.equal(postsTo(page, '/api/table/solo/open').length, 1, 'jamais une deuxième ouverture');

  page.node('nameGateInput').value = '  ';
  await page.submit('nameGateForm');
  assert.equal(page.node('nameGateError').textContent, 'Indique un prénom.');
  assert.equal(page.node('nameGateError').hidden, false);
  page.dispatch(page.body, 'keydown', { key: 'Escape' });
  assert.equal(page.node('nameGate').hidden, false, 'Échap ne ferme pas la fenêtre');

  // Regression: deuxième relecture finale (RT1) — « déjà inscrit » ne parlait
  // que de l'initiale : la personne qui tapait son propre prénom s'inscrivait
  // une deuxième fois au lieu de reprendre son profil par le code.
  page.node('nameGateInput').value = 'Marie';
  await page.submit('nameGateForm');
  assert.equal(page.node('nameGateError').textContent, 'Ce prénom est déjà inscrit. Si c’est toi, touche « Déjà inscrit\u00a0? J’ai un code » ; sinon ajoute l’initiale de ton nom (ex. Marie L.).');
  assert.equal(page.node('nameGate').hidden, false);
  page.node('nameGateInput').value = 'Erreur';
  await page.submit('nameGateForm');
  assert.equal(page.node('nameGateError').textContent, 'Prénom limité à 24 caractères.');

  await page.tap('nameGateLang', '[data-lang="en"]');
  assert.equal(page.find('nameGate', 'h2').textContent, 'Welcome! What’s your first name?');
  assert.equal(page.find('nameGateLang', '[data-lang="en"]').attrs['aria-pressed'], 'true');
  assert.equal(page.node('nameGate').hidden, false, 'la langue change sans fermer la fenêtre');
  await page.tap('nameGateLang', '[data-lang="fr"]');

  page.node('nameGateInput').value = 'Marie L.';
  await page.submit('nameGateForm');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person/rename',
    { table: 'Comptoir', access: 'secret', personId: 's1', name: 'Marie L.', token: 'jeton-s1' }]);
  assert.equal(page.node('nameGate').hidden, true);
  assert.equal(page.node('nameGateError').hidden, true);
  assert.equal(page.node('tabsNav').hidden, false);
  assert.equal(page.node('mainContent').hidden, false);
  assert.equal(page.toast().text, 'Bienvenue, Marie L.\u00a0!');
  assert.equal(page.history.urls.length, 0, 'la clé reste dans l’adresse après le prénom');

  // Fenêtre ouverte au moment où la personne doit donner son prénom : elle se referme.
  const sheet = await soloPage('', soloState({ tablePeople: [person('s1', 'Léa')], managedIds: ['s1'] }));
  await sheet.tap('peopleList', '[data-rename-person="s1"]');
  assert.equal(sheet.sheetOpen(), true);
  sheet.state.tablePeople = [person('s1', 'Solo 1', { nameRequired: true })];
  await sheet.poll();
  assert.equal(sheet.sheetOpen(), false);
  assert.equal(sheet.node('nameGate').hidden, false);
  assert.equal(sheet.posts.length, 0, 'téléphone qui gère déjà sa personne : aucune ouverture');
});

test('QR individuel rouvert ailleurs : « C’est bien toi ? », récupération par la clé ; erreurs sans nouvel essai', async () => {
  let refuse = true;
  const page = await soloPage('?invitation=CLE-SOLO', soloState({ soloInvitationReady: false }), (url, body, self) => {
    if (url === '/api/table/solo/open') return { recover: { id: 'm1', name: 'Marie' } };
    if (url === '/api/table/person/claim') {
      // Réseau coupé : un refus passager (un refus définitif retire la carte,
      // voir le test suivant).
      if (refuse) { refuse = false; return new TypeError('Failed to fetch'); }
      self.state.tablePeople = [person('m1', 'Marie')];
      self.state.managedIds = ['m1'];
      return { id: 'm1', token: 'jeton-m1' };
    }
    return undefined;
  });
  assert.equal(page.node('transferBox').hidden, false);
  assert.equal(page.node('transferHeading').textContent, 'C’est bien toi, Marie ?');
  assert.match(page.node('transferText').textContent, /ce téléphone/);
  assert.equal(page.node('noSingerBox').hidden, true, 'pas de message « invitation utilisée »');
  assert.match(page.node('catalogAccessText').textContent, /Marie/);
  assert.ok(page.find('catalogAccessActions', '[data-key-claim]'), 'la récupération aussi depuis le catalogue');
  await page.tap('transferActions', '[data-key-claim]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person/claim', { table: 'Comptoir', access: 'secret', key: 'CLE-SOLO' }]);
  assert.deepEqual(page.toast(), { text: 'Connexion perdue : réessaie dans un instant.', bad: true, warn: false, hidden: false });
  assert.equal(page.node('transferBox').hidden, false, 'la carte reste après un refus passager');
  await page.tap('transferActions', '[data-key-claim]');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:Comptoir:secret')), { m1: 'jeton-m1' });
  assert.equal(page.node('transferBox').hidden, true);
  assert.equal(page.toast().text, 'Tu gères maintenant Marie sur ce téléphone.');
  assert.equal(page.history.urls.length, 0, 'la clé reste dans l’adresse après la récupération');
  assert.equal(postsTo(page, '/api/table/solo/open').length, 1);
  // Serveur indisponible (5xx, réponse sans JSON) : passager aussi, la carte reste.
  const english = await soloPage('?invitation=CLE-SOLO', soloState({ soloInvitationReady: false }),
    url => url === '/api/table/solo/open' ? { recover: { id: 'm1', name: 'Marie' } }
      : url === '/api/table/person/claim' ? reply(503) : undefined, { languages: ['en'] });
  assert.equal(english.node('transferHeading').textContent, 'Is that you, Marie?');
  assert.equal(english.find('transferActions', '[data-key-claim]').textContent, 'Recover my songs');
  await english.tap('transferActions', '[data-key-claim]');
  assert.equal(english.toast().text, 'Something went wrong.');
  assert.equal(english.node('transferBox').hidden, false, 'erreur du serveur : la carte reste');

  const used = await soloPage('?invitation=VIEUX', soloState({ soloInvitationReady: false }), url => url === '/api/table/solo/open'
    ? reply(403, { error: 'Cette invitation a déjà été utilisée ou a expiré. Demande un nouveau QR individuel au bar.', code: 'SOLO_INVITATION' }) : undefined);
  assert.equal(used.node('noSingerBox').hidden, false);
  assert.equal(used.node('noSingerText').textContent, 'Cette invitation a déjà été utilisée ou a expiré. Demande un nouveau QR individuel au bar.');
  assert.equal(used.node('fatalBox').hidden, true, 'un refus de l’invitation n’est pas un lien de table invalide');
  assert.ok(used.node('noSingerActions').querySelector('[data-entry-retry]'), 'autre refus que la clé morte : « Réessayer » reste');
  await used.poll();
  assert.equal(postsTo(used, '/api/table/solo/open').length, 1, 'refus du serveur : pas de nouvel essai');

  let offline = true;
  const network = await soloPage('?invitation=CLE-SOLO', soloState(), (url, body, self) => {
    if (url !== '/api/table/solo/open') return undefined;
    if (offline) { offline = false; return new Error('réseau coupé'); }
    self.state.tablePeople = [person('s1', 'Solo 1', { nameRequired: true })];
    self.state.managedIds = ['s1'];
    return { id: 's1', token: 'jeton-s1', nameRequired: true };
  });
  assert.equal(network.node('noSingerText').textContent, 'Un instant : ouverture de ton QR…');
  await network.poll();
  assert.equal(postsTo(network, '/api/table/solo/open').length, 2, 'réseau coupé : nouvel essai au rafraîchissement suivant');
  assert.equal(network.node('nameGate').hidden, false);

  const bare = await soloPage('', soloState({ soloInvitationReady: false }));
  assert.equal(bare.posts.length, 0, 'lien commun : rien à ouvrir');
  assert.match(bare.node('noSingerText').textContent, /^Pour t’inscrire, demande au bar un QR individuel\./);
});

test('QR personnel d’une personne déplacée, ouvert sur un autre téléphone : où elle est et quoi faire, sans « Réessayer »', async () => {
  const moved = 'Marie est maintenant à Table 5. Demande au bar un QR de reprise.';
  for (const [languages, text] of [[['fr'], moved], [['en'], 'Marie is now at Table 5. Ask the bar for a recovery QR code.']]) {
    const page = await soloPage('?invitation=CLE-SOLO', soloState({ soloInvitationReady: false }),
      url => url === '/api/table/solo/open' ? reply(409, { error: moved, code: 'PERSON_MOVED' }) : undefined, { languages });
    assert.equal(page.node('noSingerText').textContent, text);
    for (const id of ['noSingerActions', 'catalogAccessActions']) assert.ok(!page.node(id).querySelector('[data-entry-retry]'), `#${id} : réessayer ne servirait à rien`);
  }
});

// Regression: troisième passe de la relecture finale (design) — un refus
// définitif de « Récupérer mes chansons » (clé morte : SOLO_KEY_REVOKED ;
// personne marquée partie : PERSON_LEFT) ne laissait qu'un toast de 4 s : la
// carte « C’est bien toi ? » restait et invitait à réessayer en vain.
test('refus définitif pendant « C’est bien toi ? » : la carte de reprise disparaît, le refus reste affiché (sans « Réessayer » pour une clé morte)', async () => {
  const revoked = 'Ce QR personnel n’est plus valable. Demande au bar un QR de reprise.';
  const left = 'Cette personne a été marquée partie. Demande au bar de la réactiver.';
  const offer = (code, error, options) => soloPage('?invitation=CLE-SOLO', soloState({ soloInvitationReady: false }), url =>
    url === '/api/table/solo/open' ? { recover: { id: 'm1', name: 'Marie' } }
      : url === '/api/table/person/claim' ? reply(403, { error, code }) : undefined, options);
  const page = await offer('SOLO_KEY_REVOKED', revoked);
  assert.equal(page.node('transferBox').hidden, false);
  await page.tap('transferActions', '[data-key-claim]');
  assert.equal(page.node('transferBox').hidden, true, 'plus d’offre de reprise par une clé morte');
  assert.equal(page.node('noSingerBox').hidden, false);
  assert.equal(page.node('noSingerText').textContent, revoked);
  assert.equal(page.node('catalogAccessText').textContent, revoked);
  for (const id of ['noSingerActions', 'catalogAccessActions']) {
    assert.ok(!page.node(id).querySelector('[data-key-claim]'), `#${id} : plus de « Récupérer mes chansons »`);
    assert.ok(!page.node(id).querySelector('[data-entry-retry]'), `#${id} : une clé morte ne se réessaie pas`);
  }
  assert.deepEqual(page.toast(), { text: revoked, bad: true, warn: false, hidden: false });
  await page.poll();
  assert.equal(page.node('transferBox').hidden, true, 'l’offre ne revient pas au rafraîchissement');
  assert.equal(postsTo(page, '/api/table/solo/open').length, 1, 'pas de nouvelle ouverture');
  assert.equal(postsTo(page, '/api/table/person/claim').length, 1);
  // Le refus suit la langue de la page.
  const english = await offer('SOLO_KEY_REVOKED', revoked, { languages: ['en'] });
  await english.tap('transferActions', '[data-key-claim]');
  assert.equal(english.node('transferBox').hidden, true);
  assert.equal(english.node('noSingerText').textContent, 'This personal QR code is no longer valid. Ask the bar for a recovery QR code.');
  // Marquée partie entre-temps : la carte disparaît aussi ; le bar peut la
  // réactiver, « Réessayer » reste.
  const gone = await offer('PERSON_LEFT', left);
  await gone.tap('transferActions', '[data-key-claim]');
  assert.equal(gone.node('transferBox').hidden, true);
  assert.equal(gone.node('noSingerText').textContent, left);
  assert.ok(gone.node('noSingerActions').querySelector('[data-entry-retry]'), 'marquée partie : « Réessayer » reste');
  assert.ok(!gone.node('noSingerActions').querySelector('[data-key-claim]'), 'plus de « Récupérer mes chansons »');
});

// Regression: vérification de la troisième passe de la relecture finale
// (design) — un téléphone qui garde une place sans prénom (QR de l'événement
// scanné plus tôt) ouvre le QR personnel de Marie. Après un refus définitif,
// la fenêtre de prénom recouvrait la page et son message : le refus ne restait
// que 4 s dans le toast (et n'était pas montré du tout à l'ouverture d'une
// clé morte). La fenêtre l'affiche, dans la langue de la page, jusqu'à la
// première saisie.
test('place sans prénom sur ce téléphone : un refus définitif du QR personnel s’affiche dans la fenêtre de prénom', async () => {
  const revoked = 'Ce QR personnel n’est plus valable. Demande au bar un QR de reprise.';
  const left = 'Cette personne a été marquée partie. Demande au bar de la réactiver.';
  const placeholder = { soloInvitationReady: false, tablePeople: [person('p1', 'Solo 2', { nameRequired: true })], managedIds: ['p1'] };
  const storage = { storage: { 'kfPeople:Comptoir:secret': JSON.stringify({ p1: 'jeton-p1' }) } };
  const error = page => page.node('nameGateError');
  for (const [code, text] of [['SOLO_KEY_REVOKED', revoked], ['PERSON_LEFT', left]]) {
    const page = await soloPage('?invitation=CLE-SOLO', soloState(placeholder), url =>
      url === '/api/table/solo/open' ? { recover: { id: 'm1', name: 'Marie' } }
        : url === '/api/table/person/claim' ? reply(403, { error: text, code }) : undefined, storage);
    assert.deepEqual([page.node('transferBox').hidden, page.node('nameGate').hidden], [false, true], `${code} : « C’est bien toi ? » d’abord`);
    await page.tap('transferActions', '[data-key-claim]');
    assert.equal(page.node('transferBox').hidden, true, code);
    assert.equal(page.node('nameGate').hidden, false, `${code} : la place sans prénom demande son prénom`);
    assert.deepEqual([error(page).hidden, error(page).textContent], [false, text], `${code} : le refus reste affiché dans la fenêtre`);
    await page.poll();
    assert.equal(error(page).textContent, text, `${code} : toujours là après un rafraîchissement`);
    await page.type('nameGateInput', 'Mar');
    assert.equal(error(page).hidden, true, `${code} : effacé dès la saisie`);
  }
  // Ouverture d'une clé morte sur ce même téléphone : même chose, dans la langue de la page.
  const opened = await soloPage('?invitation=CLE-MORTE', soloState(placeholder), url =>
    url === '/api/table/solo/open' ? reply(403, { error: revoked, code: 'SOLO_KEY_REVOKED' }) : undefined, storage);
  assert.equal(opened.node('nameGate').hidden, false);
  assert.deepEqual([error(opened).hidden, error(opened).textContent], [false, revoked]);
  await opened.tap('nameGateLang', '[data-lang="en"]');
  assert.equal(error(opened).textContent, 'This personal QR code is no longer valid. Ask the bar for a recovery QR code.');
});

test('événement privé : un seul POST d’entrée, paramètre retiré de l’adresse, QR inactif ou complet signalé', async () => {
  const page = await soloPage('?evenement=SECRET-EV&utm=x', soloState({ soloInvitationReady: false }), (url, body, self) => {
    if (url === '/api/table/enter') {
      self.state.tablePeople = [person('s2', 'Solo 2', { nameRequired: true })];
      self.state.managedIds = ['s2'];
      return { id: 's2', token: 'jeton-s2', nameRequired: true };
    }
    return undefined;
  });
  assert.match(page.stateRequests()[0].url, /evenement=SECRET-EV/);
  assert.deepEqual(postsTo(page, '/api/table/enter'), [['/api/table/enter', { table: 'Comptoir', access: 'secret', event: 'SECRET-EV' }]]);
  assert.equal(page.history.urls.at(-1), '/t/Comptoir/secret?utm=x');
  assert.doesNotMatch(page.stateRequests().at(-1).url, /evenement/);
  assert.equal(page.node('nameGate').hidden, false, 'le prénom est demandé tout de suite');
  await page.poll();
  assert.equal(postsTo(page, '/api/table/enter').length, 1);

  // QR coupé ou renouvelé : la page demande quand même (un inscrit de ce
  // navigateur y retrouve sa place) ; le refus dit « QR plus actif ».
  const inactive = await soloPage('?evenement=VIEUX', soloState({ soloInvitationReady: false }), url => url === '/api/table/enter'
    ? reply(403, { error: 'Ce QR d’événement n’est plus actif. Demande au bar.', code: 'PRIVATE_EVENT' }) : undefined);
  assert.equal(postsTo(inactive, '/api/table/enter').length, 1);
  assert.equal(inactive.node('noSingerText').textContent, 'Ce QR d’événement n’est plus actif. Demande au bar.');

  const mine = await soloPage('?evenement=SECRET-EV', soloState({ tablePeople: [person('s2', 'Léa')], managedIds: ['s2'] }));
  assert.equal(mine.posts.length, 0, 'son chanteur est déjà sur ce téléphone');
  assert.equal(mine.history.urls.at(-1), '/t/Comptoir/secret');

  const busy = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }), url => url === '/api/table/enter'
    ? reply(429, { error: 'Trop d’inscriptions d’un coup : réessaie dans une minute.', code: 'PRIVATE_EVENT_BUSY' }) : undefined, { languages: ['en'] });
  assert.equal(busy.node('noSingerText').textContent, 'Lots of people arriving at once: trying again in a moment…');
});

// Regression: deuxième relecture finale (vérification E1(d)) — la place sans
// prénom ouverte par le QR de l'événement, retirée par « Renouveler le QR »,
// laissait sa page (et son rechargement) dire « demande au bar un QR
// individuel » : l'adresse avait déjà perdu ?evenement=.
// Regression: vérification de la troisième relecture — retirée aussi par
// « Parti » du bar, la page disait « QR plus actif » alors que rescanner le
// QR de l'événement donne une nouvelle place. La page ne distingue pas les
// deux cas : elle dit de rescanner (un QR renouvelé refusera, « QR plus actif »).
test('événement privé : place sans prénom retirée (« Parti » du bar ou QR renouvelé) = rescanner le QR, même après rechargement', async () => {
  const session = sessionMap();
  const page = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }), (url, body, self) => {
    if (url !== '/api/table/enter') return undefined;
    self.state.tablePeople = [person('s2', 'Solo 2', { nameRequired: true })];
    self.state.managedIds = ['s2'];
    return { id: 's2', token: 'jeton-s2', nameRequired: true };
  }, { session });
  assert.equal(page.node('nameGate').hidden, false);
  assert.equal(page.history.urls.at(-1), '/t/Comptoir/secret');
  // Le bar touche « Parti » sur « Solo 2 » (ou renouvelle le QR) : la place part sans trace.
  page.state.tablePeople = [];
  page.state.managedIds = [];
  await page.poll();
  assert.equal(page.node('nameGate').hidden, true);
  assert.equal(page.node('noSingerText').textContent, 'Ta place sans prénom a été retirée. Rescanne le QR de l’événement pour en avoir une nouvelle, ou demande au bar.');
  const reloaded = await soloPage('', page.state, undefined, { session, languages: ['en'] });
  assert.equal(reloaded.posts.length, 0);
  assert.equal(reloaded.node('noSingerText').textContent, 'Your spot without a name was removed. Scan the event QR code again to get a new one, or ask the bar.');

  // Place nommée puis passée sur un autre téléphone : pas un QR inactif.
  const named = sessionMap();
  const moved = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }), (url, body, self) => {
    if (url !== '/api/table/enter') return undefined;
    self.state.tablePeople = [person('s3', 'Léa')];
    self.state.managedIds = ['s3'];
    return { id: 's3', token: 'jeton-s3', nameRequired: true };
  }, { session: named });
  await moved.poll();
  moved.state.managedIds = [];
  await moved.poll();
  assert.match(moved.node('noSingerText').textContent, /^Pour t’inscrire, demande au bar un QR individuel\./);
});

// Regression: relecture finale (ADV1) — refusée parce que beaucoup d'invités
// arrivaient dans la même minute, la page restait en échec sans jamais
// réessayer ; le plafond de l'événement, lui, ne doit pas boucler.
const retryDelay = page => [...page.timers.values()].map(timer => timer.ms).find(ms => ms >= 15000 && ms <= 20000);
const eventBusy = () => reply(429, { error: 'Trop d’inscriptions d’un coup : réessaie dans une minute.', code: 'PRIVATE_EVENT_BUSY' });
test('événement privé : arrivées nombreuses = nouvel essai automatique, puis prénom', async () => {
  let busyLeft = 2;
  const page = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }), (url, body, self) => {
    if (url !== '/api/table/enter') return undefined;
    if (busyLeft-- > 0) return eventBusy();
    self.state.tablePeople = [person('s3', 'Solo 3', { nameRequired: true })];
    self.state.managedIds = ['s3'];
    return { id: 's3', token: 'jeton-s3', nameRequired: true };
  });
  assert.equal(page.node('noSingerText').textContent, 'Beaucoup d’arrivées en même temps : nouvel essai dans un instant…');
  assert.equal(page.node('noSingerTitle').textContent, 'Inscription en cours…');
  assert.equal(page.node('nameGate').hidden, true);
  await page.poll();
  assert.equal(postsTo(page, '/api/table/enter').length, 1, 'le rafraîchissement régulier ne relance pas tout de suite');
  assert.ok(retryDelay(page), 'nouvel essai prévu dans 15 à 20 s');
  await page.runTimers(retryDelay(page));
  assert.equal(postsTo(page, '/api/table/enter').length, 2);
  assert.equal(page.node('noSingerText').textContent, 'Beaucoup d’arrivées en même temps : nouvel essai dans un instant…');
  await page.runTimers(retryDelay(page));
  assert.equal(postsTo(page, '/api/table/enter').length, 3);
  assert.equal(page.node('nameGate').hidden, false, 'inscrite : le prénom est demandé');
  assert.equal(retryDelay(page), undefined, 'plus aucun essai prévu après le succès');
  await page.poll();
  assert.equal(postsTo(page, '/api/table/enter').length, 3);
});

// Regression: deuxième relecture finale (A2-2, D2-4) — quatre essais en une
// minute à peine puis un échec définitif, sans bouton pour réessayer ; le
// délai annoncé par le serveur (Retry-After) était ignoré.
test('événement privé : nouveaux essais pendant 5 minutes environ, puis « Réessayer » ; titre « Inscription en cours… »', async () => {
  const page = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }),
    url => url === '/api/table/enter' ? eventBusy() : undefined);
  assert.equal(page.node('noSingerTitle').textContent, 'Inscription en cours…');
  assert.equal(page.node('noSingerText').textContent, 'Beaucoup d’arrivées en même temps : nouvel essai dans un instant…');
  let waited = 0;
  for (let i = 0; i < 40 && retryDelay(page); i++) { waited += retryDelay(page); await page.runTimers(retryDelay(page)); }
  const tries = postsTo(page, '/api/table/enter').length;
  assert.ok(tries >= 15 && tries <= 21, `essais pendant environ 5 minutes : ${tries}`);
  assert.ok(waited <= 5 * 60000 && waited > 4 * 60000, `attente totale : ${waited} ms`);
  assert.equal(retryDelay(page), undefined, 'puis plus rien d’automatique');
  assert.equal(page.node('noSingerText').textContent, 'Trop d’inscriptions d’un coup : réessaie dans une minute.');
  assert.equal(page.node('noSingerTitle').textContent, 'Pour ajouter une chanson');
  const again = page.find('noSingerActions', '[data-entry-retry]');
  assert.equal(again.textContent, 'Réessayer');
  await page.poll();
  assert.equal(postsTo(page, '/api/table/enter').length, tries, 'le rafraîchissement ne relance pas');
  // « Réessayer » : un essai tout de suite, puis de nouveau les essais automatiques.
  await page.tap('noSingerActions', '[data-entry-retry]');
  assert.equal(postsTo(page, '/api/table/enter').length, tries + 1);
  assert.equal(page.node('noSingerTitle').textContent, 'Inscription en cours…');
  assert.ok(retryDelay(page), 'nouvelle série d’essais');
});

test('événement privé : le délai Retry-After du serveur est suivi', async () => {
  let busyLeft = 1;
  const page = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }), (url, body, self) => {
    if (url !== '/api/table/enter') return undefined;
    if (busyLeft-- > 0) return reply(429, { error: 'Trop d’inscriptions d’un coup : réessaie dans une minute.', code: 'PRIVATE_EVENT_BUSY' }, { 'Retry-After': '7' });
    self.state.tablePeople = [person('s4', 'Solo 4', { nameRequired: true })];
    self.state.managedIds = ['s4'];
    return { id: 's4', token: 'jeton-s4', nameRequired: true };
  });
  const delays = [...page.timers.values()].map(timer => timer.ms).filter(ms => ms >= 7000 && ms < 10000);
  assert.equal(delays.length, 1, `un essai prévu après 7 s (plus un écart de moins de 3 s) : ${[...page.timers.values()].map(timer => timer.ms)}`);
  assert.equal(retryDelay(page), undefined, 'pas le délai par défaut');
  await page.runTimers(delays[0]);
  assert.equal(postsTo(page, '/api/table/enter').length, 2);
  assert.equal(page.node('nameGate').hidden, false, 'inscrite : le prénom est demandé');
});

test('événement privé en anglais : titre, attente et « Try again » ; plafond atteint = message, sans essai automatique', async () => {
  const page = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }),
    url => url === '/api/table/enter' ? eventBusy() : undefined, { languages: ['en'] });
  assert.equal(page.node('noSingerTitle').textContent, 'Signing you up…');
  assert.equal(page.node('noSingerText').textContent, 'Lots of people arriving at once: trying again in a moment…');
  for (let i = 0; i < 40 && retryDelay(page); i++) await page.runTimers(retryDelay(page));
  assert.equal(page.node('noSingerText').textContent, 'Too many sign-ups at once: try again in a minute.');
  assert.equal(page.node('noSingerTitle').textContent, 'To add a song');
  assert.equal(page.find('noSingerActions', '[data-entry-retry]').textContent, 'Try again');

  for (const languages of [['fr'], ['en']]) {
    const full = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }), url => url === '/api/table/enter'
      ? reply(403, { error: 'L’événement est complet par ce QR : demande au bar un QR individuel.', code: 'PRIVATE_EVENT_FULL' }) : undefined, { languages });
    assert.equal(full.node('noSingerText').textContent, languages[0] === 'fr'
      ? 'L’événement est complet par ce QR : demande au bar un QR individuel.'
      : 'This event is full through this QR code: ask the bar for a personal QR code.');
    assert.equal(retryDelay(full), undefined, 'plafond atteint : pas de nouvel essai');
    assert.equal([...full.timers.values()].filter(timer => timer.ms > 1000).length, 0, 'aucun essai prévu');
    assert.equal(full.node('nameGate').hidden, true);
    assert.equal(full.node('fatalBox').hidden, true, 'un refus de l’inscription n’est pas un lien invalide');
    await full.poll();
    assert.equal(postsTo(full, '/api/table/enter').length, 1);
    assert.equal(full.find('noSingerActions', '[data-entry-retry]').textContent, languages[0] === 'fr' ? 'Réessayer' : 'Try again',
      'essai à la main seulement');
  }
});

// Vérification de la seconde passe de la quatrième relecture finale (adverse) :
// le serveur revérifie le plafond de l'événement au premier prénom d'une place.
// La fenêtre de prénom affiche ce refus, dans la langue du téléphone, et reste
// ouverte ; la page n'est pas un lien invalide.
test('événement privé complet au moment du prénom : la fenêtre affiche le refus (FR et EN) et reste ouverte', async () => {
  for (const languages of [['fr'], ['en']]) {
    const page = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }), (url, body, self) => {
      if (url === '/api/table/enter') {
        self.state.tablePeople = [person('s4', 'Solo 4', { nameRequired: true, viaEvent: true })];
        self.state.managedIds = ['s4'];
        return { id: 's4', token: 'jeton-s4', nameRequired: true };
      }
      return url === '/api/table/person/rename'
        ? reply(403, { error: 'L’événement est complet par ce QR : demande au bar un QR individuel.', code: 'PRIVATE_EVENT_FULL' }) : undefined;
    }, { languages });
    assert.equal(page.node('nameGate').hidden, false);
    page.node('nameGateInput').value = 'Léa';
    await page.submit('nameGateForm');
    assert.equal(page.node('nameGateError').textContent, languages[0] === 'fr'
      ? 'L’événement est complet par ce QR : demande au bar un QR individuel.'
      : 'This event is full through this QR code: ask the bar for a personal QR code.');
    assert.equal(page.node('nameGate').hidden, false, 'la fenêtre reste ouverte');
    assert.equal(page.node('fatalBox').hidden, true, 'un refus du prénom n’est pas un lien invalide');
  }
});

// Regression: relecture finale (ADV3) — sur un navigateur qui venait de
// rescanner le QR de l'événement (« Solo N » sans prénom), la fenêtre de
// prénom cachait le lien de transfert et la clé personnelle.
test('rescan : le lien de transfert et la clé personnelle passent avant la fenêtre de prénom', async () => {
  const placeholder = () => soloState({ soloInvitationReady: false, tablePeople: [person('s9', 'Solo 9', { nameRequired: true })], managedIds: ['s9'] });
  const withOffer = (offer, extra) => (url, body, self) => {
    if (url.startsWith('/api/state?')) {
      const data = JSON.parse(JSON.stringify(self.state));
      if (new URLSearchParams(url.split('?')[1]).get('reprise')) data.transferOffer = offer;
      return data;
    }
    return extra?.(url, body, self);
  };
  // « Solo 9 » ouvert dans cet onglet par le QR de l'événement.
  const session = sessionMap({ 'kfEventPlace:Comptoir:secret': 's9' });
  const page = await soloPage('?reprise=LIEN-TEST', placeholder(), withOffer({ personId: 'lea', name: 'Léa' }, (url, body, self) => {
    if (url !== '/api/table/person/claim') return undefined;
    self.state.tablePeople = [person('lea', 'Léa')];
    self.state.managedIds = ['lea'];
    return { id: 'lea', token: 'jeton-lea' };
  }), { session });
  assert.equal(page.node('nameGate').hidden, true, 'la reprise passe avant le prénom');
  assert.equal(page.node('mainContent').hidden, false);
  assert.equal(page.node('transferBox').hidden, false);
  assert.equal(page.node('transferHeading').textContent, 'Récupérer tes chansons sur ce téléphone');
  await page.tap('transferActions', '[data-transfer-claim]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person/claim', { table: 'Comptoir', access: 'secret', link: 'LIEN-TEST' }]);
  assert.equal(page.node('nameGate').hidden, true);
  assert.equal(page.toast().text, 'Tu gères maintenant Léa sur ce téléphone.');
  // Regression: deuxième relecture finale — la place « Solo 9 » retirée par la
  // reprise restait notée : Léa partie plus tard sur un autre téléphone, cet
  // onglet disait « QR d’événement plus actif » alors qu'il l'est toujours.
  assert.equal(session.getItem('kfEventPlace:Comptoir:secret'), '', 'reprise par lien : la place « Solo 9 » oubliée');
  page.state.tablePeople = [person('lea', 'Léa')];
  page.state.managedIds = [];
  await page.poll();
  assert.equal(page.node('noSingerBox').hidden, false);
  assert.doesNotMatch(page.node('noSingerText').textContent, /plus actif/, 'Léa reprise ailleurs : pas « QR plus actif »');

  // « Pas maintenant » : la fenêtre de prénom revient.
  const later = await soloPage('?reprise=LIEN-TEST', placeholder(), withOffer({ personId: 'lea', name: 'Léa' }));
  await later.tap('transferActions', '[data-transfer-dismiss]');
  assert.equal(later.node('nameGate').hidden, false);
  // Lien expiré : rien à reprendre, le prénom reste demandé.
  const expired = await soloPage('?reprise=LIEN-TEST', placeholder(), withOffer({ invalid: true }));
  assert.equal(expired.node('nameGate').hidden, false);

  // Clé personnelle d'une autre personne : « C'est bien toi ? » avant le prénom.
  const keySession = sessionMap({ 'kfEventPlace:Comptoir:secret': 's9' });
  const key = await soloPage('?invitation=CLE-CLARA', placeholder(), (url, body, self) => {
    if (url === '/api/table/solo/open') return { recover: { id: 'c1', name: 'Clara' } };
    if (url !== '/api/table/person/claim') return undefined;
    self.state.tablePeople = [person('c1', 'Clara')];
    self.state.managedIds = ['c1'];
    return { id: 'c1', token: 'jeton-c1' };
  }, { languages: ['en'], session: keySession });
  assert.deepEqual(postsTo(key, '/api/table/solo/open'), [['/api/table/solo/open', { table: 'Comptoir', access: 'secret', invitation: 'CLE-CLARA' }]]);
  assert.equal(key.node('nameGate').hidden, true);
  assert.equal(key.node('transferHeading').textContent, 'Is that you, Clara?');
  await key.tap('transferActions', '[data-key-claim]');
  assert.deepEqual(key.posts.at(-1), ['/api/table/person/claim', { table: 'Comptoir', access: 'secret', key: 'CLE-CLARA' }]);
  assert.equal(key.node('nameGate').hidden, true);
  assert.equal(keySession.getItem('kfEventPlace:Comptoir:secret'), '', 'reprise par la clé personnelle : la place « Solo 9 » oubliée');
  // Un prénom déjà donné sur ce téléphone : la clé n'est pas rouverte (inchangé).
  const named = await soloPage('?invitation=CLE-CLARA', soloState({ soloInvitationReady: false, tablePeople: [person('s9', 'Marie')], managedIds: ['s9'] }));
  assert.equal(postsTo(named, '/api/table/solo/open').length, 0);
});

test('activité : en-tête x-page-visible « 1 » page visible, « 0 » cachée ; la page cachée continue d’interroger', async () => {
  const page = await open({ hidden: true });
  assert.equal(page.stateRequests()[0].headers['x-page-visible'], '0', 'page cachée : « 0 » (sans en-tête, le serveur compte une page d’avant la mise à jour)');
  await page.poll();
  assert.equal(page.stateRequests().length, 2, 'la lecture continue en arrière-plan');
  assert.equal(page.stateRequests().at(-1).headers['x-page-visible'], '0', 'page cachée : pas une activité');
  page.document.hidden = false;
  page.document.listeners.visibilitychange.forEach(entry => entry.listener());
  await page.settle();
  assert.equal(page.stateRequests().at(-1).headers['x-page-visible'], '1', 'page revenue : activité notée tout de suite');
  const visible = await open();
  assert.equal(visible.stateRequests()[0].headers['x-page-visible'], '1');
});

test('doublon marqué parti sur ce navigateur : son QR personnel propose encore « C’est bien toi ? »', async () => {
  // Regression: la page ne demandait rien tant qu'elle « gérait » une personne,
  // même partie : le QR personnel ne pouvait plus reprendre l'ancien profil.
  const gone = soloState({ soloInvitationReady: false, tablePeople: [person('d1', 'Clara B.', { active: false })], managedIds: ['d1'] });
  const page = await soloPage('?invitation=CLE-SOLO', gone,
    url => url === '/api/table/solo/open' ? { recover: { id: 'c1', name: 'Clara' } } : undefined);
  assert.deepEqual(postsTo(page, '/api/table/solo/open'), [['/api/table/solo/open', { table: 'Comptoir', access: 'secret', invitation: 'CLE-SOLO' }]]);
  assert.equal(page.node('transferHeading').textContent, 'C’est bien toi, Clara ?');
  // Sa propre personne marquée partie : le serveur le dit, la page l'affiche.
  const left = await soloPage('?invitation=CLE-SOLO', gone, url => url === '/api/table/solo/open'
    ? reply(403, { error: 'Cette personne a été marquée partie. Demande au bar de la réactiver.', code: 'PERSON_LEFT' }) : undefined, { languages: ['en'] });
  assert.equal(left.node('noSingerText').textContent, 'This person was marked as gone. Ask the bar to bring them back.');
  // Une personne présente sur ce téléphone : rien n'est demandé (inchangé).
  const active = await soloPage('?invitation=CLE-SOLO', soloState({ soloInvitationReady: false, tablePeople: [person('d1', 'Clara B.')], managedIds: ['d1'] }));
  assert.equal(postsTo(active, '/api/table/solo/open').length, 0);
});

// Regression: troisième relecture finale (RT1) — le QR de l'événement rescanné
// par une personne marquée partie comptait sa fiche partie comme « son
// chanteur est déjà là » : ?evenement= retiré sans demande au serveur, et la
// page disait « demande au bar un QR individuel » au lieu de « marquée partie ».
test('personne marquée partie : le QR de l’événement rescanné dit « demande au bar de te réactiver » (FR/EN)', async () => {
  const gone = () => soloState({ soloInvitationReady: false,
    tablePeople: [person('d1', 'Clara B.', { viaEvent: true, active: false })], managedIds: ['d1'] });
  const left = () => reply(403, { error: 'Cette personne a été marquée partie. Demande au bar de la réactiver.', code: 'PERSON_LEFT' });
  for (const [languages, text] of [[undefined, 'Cette personne a été marquée partie. Demande au bar de la réactiver.'],
    [['en'], 'This person was marked as gone. Ask the bar to bring them back.']]) {
    const event = await soloPage('?evenement=SECRET-EV', gone(), url => url === '/api/table/enter' ? left() : undefined, { languages });
    assert.deepEqual(postsTo(event, '/api/table/enter'), [['/api/table/enter', { table: 'Comptoir', access: 'secret', event: 'SECRET-EV' }]]);
    assert.equal(event.node('noSingerText').textContent, text);
    assert.equal(event.node('catalogAccessText').textContent, text);
    // Rechargée sans ?evenement= (lien commun) : le même avis, jamais « QR individuel ».
    const bare = await soloPage('', gone(), undefined, { languages });
    assert.equal(bare.posts.length, 0);
    assert.equal(bare.node('noSingerText').textContent, text);
  }
  // Une place active sur ce téléphone : rien n'est demandé (inchangé).
  const mine = await soloPage('?evenement=SECRET-EV', soloState({
    tablePeople: [person('d1', 'Clara B.', { active: false }), person('s2', 'Léa')], managedIds: ['d1', 's2'] }));
  assert.equal(postsTo(mine, '/api/table/enter').length, 0);
});

test('navigateur intégré (Instagram, WebView…) : conseil d’ouvrir la page dans son navigateur, en solo seulement', async () => {
  const solo = soloState({ tablePeople: [person('m1', 'Marie')], managedIds: ['m1'] });
  // Son adresse garde sa clé personnelle : Safari ou Chrome la retrouvent.
  const insta = await soloPage('?invitation=CLE', solo, undefined, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile Instagram 300.0' });
  assert.equal(insta.node('inAppHint').hidden, false);
  assert.equal(insta.node('inAppHint').textContent, 'Pour retrouver cette page plus tard, ouvre-la dans ton navigateur : menu ⋯ → « Ouvrir dans le navigateur » (Safari ou Chrome).');
  const webview = await soloPage('', solo, undefined, { userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A; wv) AppleWebKit/537.36' });
  assert.equal(webview.node('inAppHint').hidden, false);
  const safari = await soloPage('', solo, undefined, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17.0 Mobile/15E148 Safari/604.1' });
  assert.equal(safari.node('inAppHint').hidden, true);
  const table = await open({ userAgent: 'Mozilla/5.0 (iPhone) Instagram 300.0' });
  assert.equal(table.node('inAppHint').hidden, true, 'téléphone de table : rien');
  const unknown = await soloPage('', solo);
  assert.equal(unknown.node('inAppHint').hidden, true, 'navigateur sans identification');
});

test('navigateur intégré, événement privé : le bandeau dit de rescanner le QR de l’événement depuis la même application', async () => {
  // Après l'inscription, l'adresse perd ?evenement= : l'ouvrir dans Safari ou
  // Chrome mène au lien commun, et un autre navigateur crée un deuxième
  // chanteur (décision D1). Seul un nouveau scan dans la même application
  // ramène la même personne.
  const insta = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile Instagram 300.0';
  const event = soloState({ tablePeople: [person('e1', 'Léa', { viaEvent: true })], managedIds: ['e1'] });
  const fr = await soloPage('', event, undefined, { userAgent: insta });
  assert.equal(fr.node('inAppHint').hidden, false);
  assert.equal(fr.node('inAppHint').textContent, 'Pour retrouver cette page, rescanne le QR de l’événement depuis la même application.');
  const en = await soloPage('', event, undefined, { userAgent: insta, languages: ['en'] });
  assert.equal(en.node('inAppHint').textContent, 'To get back to this page, scan the event QR code again from the same app.');
  // Changement de langue sur la page : le bandeau suit.
  await en.tap('langSwitch', '[data-lang="fr"]');
  assert.equal(en.node('inAppHint').textContent, 'Pour retrouver cette page, rescanne le QR de l’événement depuis la même application.');

  // QR individuel : son adresse garde la clé, l'ouvrir dans Safari ou Chrome marche.
  const personal = await soloPage('?invitation=CLE', soloState({ tablePeople: [person('p1', 'Marie')], managedIds: ['p1'] }), undefined,
    { userAgent: insta, languages: ['en'] });
  assert.equal(personal.node('inAppHint').hidden, false);
  assert.equal(personal.node('inAppHint').textContent, 'To find this page again later, open it in your browser: menu ⋯ → “Open in browser” (Safari or Chrome).');
  await personal.tap('langSwitch', '[data-lang="fr"]');
  assert.equal(personal.node('inAppHint').textContent, 'Pour retrouver cette page plus tard, ouvre-la dans ton navigateur : menu ⋯ → « Ouvrir dans le navigateur » (Safari ou Chrome).');

  // Prénom encore à saisir : la fenêtre de prénom couvre la page, rien ne change.
  const gate = await soloPage('', soloState({ tablePeople: [person('e2', 'Solo 2', { viaEvent: true, nameRequired: true })], managedIds: ['e2'] }),
    undefined, { userAgent: insta });
  assert.equal(gate.node('nameGate').hidden, false);
  assert.equal(gate.node('mainContent').hidden, true, 'bandeau caché sous la fenêtre de prénom');

  const table = await open({ state: baseState({ tablePeople: [person('alice', 'Alice', { viaEvent: true })], managedIds: ['alice'] }),
    userAgent: insta });
  assert.equal(table.node('inAppHint').hidden, true, 'téléphone de table : rien');
});

test('navigateur intégré : le bandeau suit ce qui ramène vraiment la page (personne partie, profil repris)', async () => {
  const insta = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile Instagram 300.0';
  // Regression: une personne venue par l'événement puis marquée partie
  // retrouvait le conseil Safari/Chrome, qui mène au lien commun.
  const gone = soloState({ tablePeople: [person('e1', 'Léa', { viaEvent: true, active: false })], managedIds: ['e1'] });
  for (const [languages, text] of [[undefined, 'Pour retrouver cette page, rescanne le QR de l’événement depuis la même application.'],
    [['en'], 'To get back to this page, scan the event QR code again from the same app.']]) {
    const page = await soloPage('', gone, undefined, { userAgent: insta, languages });
    assert.equal(page.node('inAppHint').hidden, false);
    assert.equal(page.node('inAppHint').textContent, text);
  }
  // Regression: un soliste repris par code ou QR de reprise n'a plus sa clé
  // dans l'adresse ; Safari ou Chrome mènerait au lien commun.
  const recovered = soloState({ tablePeople: [person('p1', 'Marie')], managedIds: ['p1'] });
  const fr = await soloPage('', recovered, undefined, { userAgent: insta });
  assert.equal(fr.node('inAppHint').textContent, 'Pour retrouver cette page, rescanne le même QR depuis la même application, ou demande au bar un QR de reprise.');
  const en = await soloPage('', recovered, undefined, { userAgent: insta, languages: ['en'] });
  assert.equal(en.node('inAppHint').textContent, 'To get back to this page, scan the same QR code again from the same app, or ask the bar for a recovery QR code.');
  // Personne sur ce téléphone (lien commun) : conseil inchangé.
  const nobody = await soloPage('', soloState(), undefined, { userAgent: insta });
  assert.equal(nobody.node('inAppHint').textContent, 'Pour retrouver cette page plus tard, ouvre-la dans ton navigateur : menu ⋯ → « Ouvrir dans le navigateur » (Safari ou Chrome).');
});

test('QR refusé : le message du serveur suit le changement de langue', async () => {
  // Regression: la page gardait le message dans la langue de l'ouverture
  // (« To add a song Cette personne a été marquée partie… »).
  const gone = soloState({ soloInvitationReady: false, tablePeople: [person('d1', 'Clara', { active: false })], managedIds: ['d1'] });
  const left = () => reply(403, { error: 'Cette personne a été marquée partie. Demande au bar de la réactiver.', code: 'PERSON_LEFT' });
  const fr = await soloPage('?invitation=CLE-SOLO', gone, url => url === '/api/table/solo/open' ? left() : undefined);
  assert.equal(fr.node('noSingerText').textContent, 'Cette personne a été marquée partie. Demande au bar de la réactiver.');
  await fr.tap('langSwitch', '[data-lang="en"]');
  assert.equal(fr.node('noSingerText').textContent, 'This person was marked as gone. Ask the bar to bring them back.');
  const en = await soloPage('?invitation=CLE-SOLO', gone, url => url === '/api/table/solo/open' ? left() : undefined, { languages: ['en'] });
  assert.equal(en.node('noSingerText').textContent, 'This person was marked as gone. Ask the bar to bring them back.');
  await en.tap('langSwitch', '[data-lang="fr"]');
  assert.equal(en.node('noSingerText').textContent, 'Cette personne a été marquée partie. Demande au bar de la réactiver.');
});

test('table : la page ne montre que les personnes du téléphone, « Voir toute la table (N) » liste tout le monde', async () => {
  const state = baseState();
  state.tablePeople.push(person('bob', 'Bob', { songs: [{ entryId: 'b1', title: 'Rock' }], inKaraFun: [{ title: 'Pop' }] }),
    person('dan', 'Dan', { active: false }));
  const page = await open({ state });
  assert.ok(page.find('peopleList', '[data-person-card="alice"]'));
  assert.equal(page.node('peopleList').querySelector('[data-person-card="bob"]'), null, 'Bob est géré par un autre téléphone');
  assert.equal(page.node('peopleHeading').textContent, 'Mes chanteurs');
  assert.equal(page.find('peopleList', '[data-person-card="alice"]').querySelector('.person-state').textContent, 'Chansons choisies');
  assert.equal(page.node('claimBox').hidden, true, 'plus de « Je suis… » sur la page principale');
  assert.equal(page.node('tableAllButton').hidden, false);
  assert.equal(page.node('tableAllButton').textContent, 'Voir toute la table (3)');
  // D15-B : la carte ne liste que ce téléphone ; l'effectif de toute la table
  // est à côté de « Voir toute la table », jamais dans l'en-tête de la carte.
  // E2 : l'intro de « Mes chanteurs » est retirée du balisage.
  assert.equal(page.$('peopleIntro'), null, 'plus d’intro sous « Mes chanteurs »');
  assert.equal(page.node('peopleCount').textContent, '1 présente · 3 inscrites à la table');
  assert.equal(page.node('tableAllRow').hidden, false);
  const cardSource = /<div class="card" id="peopleCard">([\s\S]*?)<\/div>\s*(?:<!--[\s\S]*?-->\s*)?<details class="add-person" id="addPersonBox">/.exec(fs.readFileSync(path.join(__dirname, '..', 'public', 'client.html'), 'utf8'))[1];
  assert.doesNotMatch(/<div class="table-head">[\s\S]*?<ul id="peopleList"/.exec(cardSource)[0], /peopleCount/, 'pas d’effectif de la table dans l’en-tête');
  assert.match(cardSource, /<div class="table-all-row" id="tableAllRow">\s*<button[^>]*id="tableAllButton"[^>]*><\/button>\s*<span id="peopleCount"/,
    'l’effectif suit le bouton « Voir toute la table »');
  assert.equal(page.find('addPersonBox', 'summary').textContent, 'Ajouter une personne sans téléphone');
  await page.click(page.node('tableAllButton'));
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Toute la table');
  assert.equal(page.$('tableSearch'), null, 'pas de recherche jusqu’à 8 personnes');
  const row = id => page.find('tableSheetList', `[data-sheet-person="${id}"]`);
  assert.match(row('alice').textContent, /^Alice1 titre prêtgéré par ce téléphone$/);
  assert.match(row('bob').textContent, /^Bob2 titres prêtsC’est moi$/);
  assert.match(row('dan').textContent, /^DanParti · historique conservé$/);
  assert.equal(row('dan').querySelector('[data-sheet-claim]'), null, 'personne partie : rien à reprendre');
  await page.tap('tableSheetList', '[data-sheet-claim="bob"]');
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Gérer les chansons de Bob');
  assert.ok(page.node('claimCode'), 'reprise par code, flux habituel');

  const crowd = baseState();
  crowd.table.headcount = 20;
  for (let i = 1; i <= 8; i++) crowd.tablePeople.push(person(`p${i}`, `Invité ${i}`));
  crowd.tablePeople.push(person('zoe', 'Zoé'));
  const big = await open({ state: crowd });
  assert.equal(big.node('tableAllButton').textContent, 'Voir toute la table (10)');
  await big.click(big.node('tableAllButton'));
  await big.type('tableSearch', 'zoe');
  assert.deepEqual(big.node('tableSheetList').querySelectorAll('[data-sheet-person]').map(node => node.dataset.sheetPerson), ['zoe'],
    'recherche sans accents');
  await big.type('tableSearch', 'xyz');
  assert.equal(big.node('tableSheetList').textContent, 'Aucune personne trouvée.');
  await big.type('tableSearch', '');
  assert.equal(big.node('tableSheetList').querySelectorAll('[data-sheet-person]').length, 10);

  const english = await open({ state, languages: ['en'] });
  assert.equal(english.node('tableAllButton').textContent, 'See the whole table (3)');
  assert.equal(english.node('peopleHeading').textContent, 'My singers');
  assert.equal(english.$('peopleIntro'), null);
  assert.equal(english.node('peopleCount').textContent, '1 here · 3 signed up at the table');
  await english.tap('langSwitch', '[data-lang="fr"]');
  assert.equal(english.node('peopleCount').textContent, '1 présente · 3 inscrites à la table', 'le changement de langue suit');

  // « Reprendre un chanteur inscrit » (catalogue) ouvre la liste de la table.
  const none = await open({ state: baseState({ managedIds: [] }) });
  await none.click(none.node('nav-catalog'));
  await none.tap('catalogAccessActions', '[data-access-go="claim"]');
  assert.equal(none.find('sheetPanel', 'h3').textContent, 'Toute la table');
});

test('table déjà commencée : « Rejoindre la table » en tête, puis la carte « Fais scanner ta table »', async () => {
  const state = baseState({ managedIds: [] });
  state.tablePeople.push(person('bob', 'Bob'));
  const page = await open({ state, respond: (url, body, self) => {
    if (url === '/api/join') {
      self.state.tablePeople.push(person('zoe', body.name));
      self.state.managedIds = ['zoe'];
      return { id: 'zoe', token: 'jeton-zoe' };
    }
    if (url.startsWith('/api/table/invite?')) return { url: 'http://192.168.1.20:3000/t/1/secret', qr: 'data:image/png;base64,TABLEQR' };
    return undefined;
  } });
  assert.equal(page.node('joinBox').hidden, false, 'la carte d’accueil reste en tête');
  assert.equal(page.node('joinHeading').textContent, 'Bienvenue à ta table\u00a0!');
  assert.equal(page.node('joinNameLabel').textContent, 'Ton prénom');
  assert.equal(page.node('joinSubmit').textContent, 'Rejoindre la table');
  assert.equal(page.node('joinOthers').hidden, false);
  assert.equal(page.node('tableBox').hidden, true, 'les fiches des autres ne s’affichent pas');
  await page.click(page.node('joinOthers'));
  assert.equal(page.find('sheetPanel', 'h3').textContent, 'Toute la table');
  assert.match(page.find('tableSheetList', '[data-sheet-person="alice"]').textContent, /C’est moi/);
  await page.click(page.find('sheetPanel', '[data-close-sheet]'));

  page.node('firstName').value = 'Zoé';
  await page.submit('joinForm');
  assert.deepEqual(postsTo(page, '/api/join'), [['/api/join', { table: '1', access: 'secret', name: 'Zoé' }]]);
  assert.equal(page.node('joinBox').hidden, true);
  assert.equal(page.node('inviteBox').hidden, false);
  assert.equal(page.node('invitePanel').hidden, false, 'déployée juste après la première inscription');
  assert.equal(page.node('inviteToggle').hidden, true);
  assert.equal(page.find('inviteQr', 'img').attrs.src, 'data:image/png;base64,TABLEQR');
  const inviteRequests = () => page.requests.filter(request => request.url.startsWith('/api/table/invite?'));
  assert.equal(inviteRequests().length, 1);
  assert.equal(inviteRequests()[0].url, '/api/table/invite?table=1&access=secret');
  assert.deepEqual(page.node('peopleList').querySelectorAll('[data-person-card]').map(node => node.dataset.personCard), ['zoe']);
  await page.click(page.node('inviteShare'));
  assert.deepEqual(page.copies, ['http://192.168.1.20:3000/t/1/secret'], 'sans partage du téléphone : lien copié');
  assert.equal(page.toast().text, 'Lien copié : colle-le dans ton message.');
  await page.click(page.node('inviteClose'));
  assert.equal(page.node('invitePanel').hidden, true);
  assert.equal(page.node('inviteToggle').hidden, false);
  assert.equal(page.node('inviteToggle').textContent, 'Faire scanner ma table');
  await page.poll();
  assert.equal(page.node('invitePanel').hidden, true, 'repliée ensuite');
  await page.click(page.node('inviteToggle'));
  assert.equal(page.node('invitePanel').hidden, false);
  assert.equal(inviteRequests().length, 1, 'QR déjà chargé');

  const invite = { url: 'https://karaoke.example/t/1/secret', qr: 'data:image/png;base64,QR' };
  const shared = await open({ share: true, respond: url => url.startsWith('/api/table/invite?') ? invite : undefined });
  assert.equal(shared.node('inviteBox').hidden, false, 'téléphone déjà inscrit : carte repliée');
  assert.equal(shared.node('invitePanel').hidden, true);
  await shared.click(shared.node('inviteToggle'));
  await shared.click(shared.node('inviteShare'));
  assert.deepEqual(shared.shares, [{ title: 'Karaoké', text: 'Rejoins notre table au karaoké :', url: invite.url }]);
  const failed = await open({ clipboardFails: true, respond: url => url.startsWith('/api/table/invite?') ? invite : undefined });
  await failed.click(failed.node('inviteToggle'));
  await failed.click(failed.node('inviteShare'));
  assert.deepEqual(failed.toast(), { text: `Copie impossible. Lien de la table : ${invite.url}`, bad: true, warn: false, hidden: false });
  const refused = await open({ respond: url => url.startsWith('/api/table/invite?') ? reply(400, { error: 'Une erreur est survenue.' }) : undefined });
  await refused.click(refused.node('inviteToggle'));
  assert.deepEqual(refused.toast(), { text: 'Une erreur est survenue.', bad: true, warn: false, hidden: false });
  assert.equal(refused.node('invitePanel').hidden, true, 'QR indisponible : la carte se replie');
  await refused.click(refused.node('inviteShare'));
  assert.equal(refused.copies.length, 0, 'aucun lien à partager');

  const solo = await soloPage('', soloState({ tablePeople: [person('m1', 'Marie')], managedIds: ['m1'] }));
  assert.equal(solo.node('inviteBox').hidden, true, 'pas pour « En solo »');
  assert.equal(solo.node('tableAllButton').hidden, true);
  assert.equal(solo.node('tableAllRow').hidden, true, 'solo : ni bouton ni effectif de table');
  assert.equal(solo.node('peopleCount').hidden, true);

  const empty = await open({ state: baseState({ tablePeople: [], managedIds: [] }) });
  assert.equal(empty.node('joinNameLabel').textContent, 'Prénom de la première personne');
  assert.equal(empty.node('joinSubmit').textContent, 'Commencer');
  assert.equal(empty.node('joinOthers').hidden, true, 'table vide : personne à retrouver');

  const fullState = baseState({ managedIds: [] });
  fullState.table.headcount = 1;
  const full = await open({ state: fullState });
  assert.equal(full.node('joinBox').hidden, false);
  assert.equal(full.node('joinSubmit').disabled, true);
  assert.equal(full.node('headcountNotice').hidden, false);
  assert.equal(full.node('headcountNotice').textContent, 'Table complète. Demande au bar d’ajouter une place.');
});

// ================================================================ constats QA du 8 octobre
// Regression: constat QA Q2 — le message de la fenêtre de prénom gardait
// l'ancienne langue après FR/EN, et « prénom déjà pris » restait affiché
// après un nouvel essai.
// Regression: constat QA Q9 — fenêtre de prénom ouverte, Tab atteignait les
// boutons FR/EN de l'en-tête et le contenu derrière.
test('fenêtre de prénom : message retraduit, effacé à chaque essai, reste de la page inerte', async () => {
  const page = await soloPage('?invitation=CLE-SOLO', soloState(), (url, body, self) => {
    if (url === '/api/table/solo/open') {
      self.state.tablePeople = [person('s1', 'Solo 1', { nameRequired: true })];
      self.state.managedIds = ['s1'];
      return { id: 's1', token: 'jeton-s1', nameRequired: true };
    }
    if (url === '/api/table/person/rename') {
      if (body.name === 'Marie') return reply(400, { error: 'Ce prénom est déjà inscrit à cette table. Utilise la fiche existante ou précise le nom.', code: 'NAME_TAKEN', recoverable: true });
      if (body.name === 'Erreur') return reply(400, { error: 'Prénom limité à 24 caractères.' });
      self.state.tablePeople = [person('s1', body.name)];
      return { ok: true };
    }
    return undefined;
  });
  const error = () => page.node('nameGateError');
  assert.equal(page.node('nameGate').hidden, false);
  // Q9 : tout sauf la fenêtre (et la zone d'état) est inerte, en-tête compris.
  const background = () => page.document.body.children.filter(node => node.tag !== '#text' && !['nameGate', 'toast'].includes(node.id));
  assert.ok(background().some(node => node.classList.contains('stagebox')), 'la scène fait partie du fond');
  for (const node of background()) assert.equal(node.inert, true, `${node.id || node.className} inerte`);
  assert.notEqual(page.node('nameGate').inert, true, 'la fenêtre reste utilisable');
  assert.notEqual(page.node('toast').inert, true, 'zone d’état annoncée');

  page.node('nameGateInput').value = 'Marie';
  await page.submit('nameGateForm');
  assert.equal(error().textContent, 'Ce prénom est déjà inscrit. Si c’est toi, touche « Déjà inscrit\u00a0? J’ai un code » ; sinon ajoute l’initiale de ton nom (ex. Marie L.).');
  await page.tap('nameGateLang', '[data-lang="en"]');
  assert.equal(error().textContent, 'This first name is already signed up. If it’s you, tap “Already signed up? I have a code”; otherwise add the initial of your last name (e.g. Mary L.).', 'le message suit la langue');
  assert.equal(error().hidden, false);
  for (const node of background()) assert.equal(node.inert, true, 'toujours inerte après le changement de langue');
  await page.tap('nameGateLang', '[data-lang="fr"]');
  assert.equal(error().textContent, 'Ce prénom est déjà inscrit. Si c’est toi, touche « Déjà inscrit\u00a0? J’ai un code » ; sinon ajoute l’initiale de ton nom (ex. Marie L.).');

  // Message du serveur : retraduit lui aussi.
  page.node('nameGateInput').value = 'Erreur';
  await page.submit('nameGateForm');
  assert.equal(error().textContent, 'Prénom limité à 24 caractères.');
  await page.tap('nameGateLang', '[data-lang="en"]');
  assert.equal(error().textContent, 'First names are limited to 24 characters.');
  await page.tap('nameGateLang', '[data-lang="fr"]');

  // Saisie : l'ancien message disparaît.
  await page.type('nameGateInput', 'Mar');
  assert.equal(error().hidden, true, 'effacé dès la saisie');
  assert.equal(error().textContent, '');
  // Champ vide bloqué par le navigateur (required) : l'ancien message ne reste pas.
  page.node('nameGateInput').value = 'Marie';
  await page.submit('nameGateForm');
  assert.equal(error().hidden, false);
  page.node('nameGateInput').value = '';
  page.dispatch(page.node('nameGateInput'), 'invalid');
  assert.equal(error().hidden, true, 'essai vide refusé par le navigateur : message effacé');
  // Nouvel essai : le message est remplacé, jamais empilé.
  page.node('nameGateInput').value = 'Marie';
  await page.submit('nameGateForm');
  page.node('nameGateInput').value = '   ';
  await page.submit('nameGateForm');
  assert.equal(error().textContent, 'Indique un prénom.');
  await page.tap('nameGateLang', '[data-lang="en"]');
  assert.equal(error().textContent, 'Please enter a first name.');
  await page.tap('nameGateLang', '[data-lang="fr"]');

  page.node('nameGateInput').value = 'Julie';
  await page.submit('nameGateForm');
  assert.equal(page.node('nameGate').hidden, true);
  assert.equal(error().hidden, true);
  for (const node of background()) assert.notEqual(node.inert, true, `${node.id || node.className} rendu à la page`);
});

// Regression: constat QA Q3 — « Partager le lien » ne copiait jamais sur un
// téléphone en http (ni navigator.share ni navigator.clipboard).
test('partager le lien de la table en http : copie de secours, sinon le lien dans le message', async () => {
  const invite = { url: 'http://192.0.2.2:3520/t/Les%20Pirates/secret', qr: 'data:image/png;base64,QR' };
  const respond = url => url.startsWith('/api/table/invite?') ? invite : undefined;
  const page = await open({ noClipboard: true, execCopy: true, respond });
  await page.click(page.node('inviteToggle'));
  page.node('inviteShare').focus();
  await page.click(page.node('inviteShare'));
  assert.equal(page.execCommands, 1, 'copie de secours du navigateur');
  assert.deepEqual(page.execCopied, [invite.url], 'le lien de la table était sélectionné');
  assert.equal(page.document.body.children.some(node => node.tag === 'textarea'), false, 'champ temporaire retiré');
  assert.ok(page.document.activeElement === page.node('inviteShare'), `le focus revient au bouton, pas en haut de la page (${page.document.activeElement.tag})`);
  assert.deepEqual(page.toast(), { text: 'Lien copié : colle-le dans ton message.', bad: false, warn: false, hidden: false });

  const failed = await open({ noClipboard: true, respond, languages: ['en-US'] });
  await failed.click(failed.node('inviteToggle'));
  await failed.click(failed.node('inviteShare'));
  assert.deepEqual(failed.toast(), { text: `Could not copy. Table link: ${invite.url}`, bad: true, warn: false, hidden: false });

  // Fiche « Transférer » : même chemin, sur le champ du lien affiché.
  const shareReply = { code: '4321', url: 'http://192.0.2.2:3520/t/1/secret?reprise=abc', qr: 'data:image/png;base64,T' };
  const transfer = await open({ noClipboard: true, execCopy: true, respond: url => url === '/api/table/person/share' ? shareReply : undefined });
  await transfer.tap('peopleList', '[data-share-person="alice"]');
  transfer.node('transferUrl').readOnly = true; // attribut readonly du balisage
  transfer.node('copyTransfer').focus();
  await transfer.click(transfer.node('copyTransfer'));
  assert.deepEqual(transfer.execCopied, [shareReply.url]);
  assert.equal(transfer.toast().text, 'Lien copié : colle-le dans ton message.');
  // Copié : le champ ne garde pas le focus (clavier et zoom d'iOS) et reste en lecture seule.
  assert.ok(transfer.document.activeElement === transfer.node('copyTransfer'), `focus rendu au bouton « Copier le lien » (${transfer.document.activeElement.id || transfer.document.activeElement.tag})`);
  assert.equal(transfer.node('transferUrl').readOnly, true);
});

// Regression: constat QA Q5 — le téléphone demandait les sélections alors que
// le serveur annonçait déjà le catalogue indisponible (502 dans la console).
test('catalogue annoncé indisponible : aucune demande de sélections, chargement à son retour', async () => {
  const state = baseState({ catalogAvailable: false });
  const page = await open({ state });
  const catalogCalls = () => page.requests.filter(request => request.url.startsWith('/api/catalog/'));
  await page.click(page.node('nav-catalog'));
  assert.equal(catalogCalls().length, 0, 'pas de requête vouée à l’échec');
  assert.equal(page.node('catalogContent').textContent, 'Le catalogue est momentanément indisponible. Réessaie dans un instant.');
  await page.tap(page.body, '[data-catalog="news"]');
  assert.equal(catalogCalls().length, 0, 'Nouveautés non plus');
  await page.poll();
  assert.equal(catalogCalls().length, 0);
  await page.tap(page.body, '[data-catalog="styles"]');
  page.state.catalogAvailable = true;
  // Recherche en cours de saisie quand le catalogue revient : elle n'est pas effacée.
  page.node('searchInput').value = 'que';
  await page.poll();
  assert.equal(page.node('searchInput').value, 'que');
  assert.equal(catalogCalls().length, 0);
  page.node('searchInput').value = '';
  await page.poll();
  assert.equal(catalogCalls().length, 1, 'catalogue revenu : une seule demande');
  assert.match(catalogCalls()[0].url, /^\/api\/catalog\/categories\?type=styles/);
  assert.match(page.node('catalogContent').textContent, /Années 80/);
  await page.poll();
  assert.equal(catalogCalls().length, 1, 'pas de nouvelle demande ensuite');
});

// Regression: constat QA Q10 — « Faire scanner ma table » restait proposé
// alors que la table était complète.
test('table complète : plus d’invitation à scanner la table, elle revient si une place se libère', async () => {
  const state = baseState({ tablePeople: [person('alice', 'Alice'), person('bob', 'Bob')], managedIds: ['alice'] });
  state.table.headcount = 2;
  const page = await open({ state, respond: url => url.startsWith('/api/table/invite?') ? { url: 'http://x/t/1/s', qr: 'data:image/png;base64,Q' } : undefined });
  assert.equal(page.node('inviteBox').hidden, true, 'table complète : ni bouton ni carte');
  page.state.table.headcount = 3;
  await page.poll();
  assert.equal(page.node('inviteBox').hidden, false, 'une place libre : le bouton revient');
  await page.click(page.node('inviteToggle'));
  assert.equal(page.node('invitePanel').hidden, false);
  page.state.tablePeople.push(person('chloe', 'Chloé'));
  await page.poll();
  assert.equal(page.node('inviteBox').hidden, true, 'carte ouverte puis table complète : masquée aussi');
});

// ---------------------------------------------------------------- relecture finale (affichage)
// Regression: U3 — dans la fenêtre de prénom, FR/EN (boîte inline-flex) ne
// se plaçait pas en haut à droite : justify-content n'y changeait rien.
// Regression: U5 — un titre trop long était grisé en entier (opacité .55) :
// « trop long » finissait vers 3:1 de contraste. Seuls pochette et titre pâlissent.
// Regression: U8 — « Déjà inscrit par un autre téléphone ? » : cible de moins de 44 px.
test('relecture : FR/EN en haut à droite de la fenêtre de prénom, « trop long » lisible, lien « Déjà inscrit » de 44 px', () => {
  const css = html.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = selector => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(match => match[1].split(',').map(part => part.trim()).includes(selector)).map(match => match[2]).join(';');
  const gateLang = rules('.client .name-gate-panel .lang-switch');
  assert.match(gateLang, /display:\s*flex/);
  assert.match(gateLang, /width:\s*max-content/);
  assert.match(gateLang, /margin-left:\s*auto/);
  assert.match(gateLang, /margin-bottom:\s*18px/, 'espacement gardé');
  assert.doesNotMatch(rules('.client .catalog-list .too-long'), /opacity/, 'la ligne entière ne pâlit plus');
  for (const part of ['.cover', '.song-title', 'b']) assert.match(rules(`.client .catalog-list .too-long ${part}`), /opacity:\s*\.55/, `${part} pâlit`);
  const join = rules('.client .join-others');
  assert.ok(Number(/min-height:\s*(\d+)px/.exec(join)?.[1]) >= 44, 'cible au doigt de 44 px');
  assert.match(join, /padding:/);
});

// Regression: U4 — la fenêtre de prénom s'ouvrait sans focus : rien n'était
// annoncé. Le focus va à son titre (pas au champ : pas de clavier forcé sur iOS).
test('relecture : fenêtre de prénom ouverte, le focus va au titre, jamais au champ', async () => {
  const page = await soloPage('?invitation=CLE-SOLO', soloState(), (url, body, self) => {
    if (url === '/api/table/solo/open') {
      self.state.tablePeople = [person('s1', 'Solo 1', { nameRequired: true })];
      self.state.managedIds = ['s1'];
      return { id: 's1', token: 'jeton-s1', nameRequired: true };
    }
    return undefined;
  });
  assert.equal(page.node('nameGate').hidden, false);
  assert.equal(page.node('nameGateTitle').getAttribute('tabindex'), '-1', 'titre focalisable par la page seulement');
  assert.equal(page.document.activeElement, page.node('nameGateTitle'), 'le titre est annoncé');
  assert.equal(page.node('nameGateTitle').focusCount, 1);
  assert.equal(page.node('nameGateInput').focusCount || 0, 0, 'pas de clavier forcé');
  page.node('nameGateInput').focus();
  await page.poll();
  assert.equal(page.document.activeElement, page.node('nameGateInput'), 'fenêtre déjà ouverte : le focus n’est pas repris');
  assert.equal(page.node('nameGateTitle').focusCount, 1);
});

// Regression: U7 — les « C’est moi » répétés de « Toute la table » n'avaient pas de nom distinct.
// Regression: U7 (vérification adverse) — en anglais, le nom « It’s me, Bob »
// ne contenait pas le texte visible « That’s me » (WCAG 2.5.3, nom dans le libellé).
test('relecture : chaque « C’est moi » de la fiche de la table porte le prénom (FR et EN)', async () => {
  for (const [languages, label] of [[['fr-FR'], 'C’est moi, Bob'], [['en-US'], 'That’s me, Bob']]) {
    const state = baseState();
    state.tablePeople.push(person('bob', 'Bob'));
    const page = await open({ state, languages });
    await page.click(page.node('tableAllButton'));
    const claim = page.find('tableSheetList', '[data-sheet-claim="bob"]');
    assert.equal(claim.getAttribute('aria-label'), label);
    assert.ok(claim.getAttribute('aria-label').startsWith(claim.textContent.trim()), `${languages[0]} : le nom accessible commence par le texte visible`);
  }
});

// Regression: U9 — « Partager le lien » : tout échec du partage (refus,
// partage indisponible) était avalé ; seule l'annulation reste silencieuse.
test('relecture : partage de la table refusé, le lien est copié ; partage annulé, rien de plus', async () => {
  const invite = { url: 'https://karaoke.example/t/1/secret', qr: 'data:image/png;base64,QR' };
  const respond = url => url.startsWith('/api/table/invite?') ? invite : undefined;
  const failure = name => () => { const error = new Error(name); error.name = name; throw error; };
  const refused = await open({ share: failure('NotAllowedError'), respond });
  await refused.click(refused.node('inviteToggle'));
  await refused.click(refused.node('inviteShare'));
  assert.equal(refused.shares.length, 1);
  assert.deepEqual(refused.copies, [invite.url], 'partage refusé : lien copié');
  assert.equal(refused.toast().text, 'Lien copié : colle-le dans ton message.');
  const cancelled = await open({ share: failure('AbortError'), respond });
  await cancelled.click(cancelled.node('inviteToggle'));
  await cancelled.click(cancelled.node('inviteShare'));
  assert.equal(cancelled.shares.length, 1);
  assert.deepEqual(cancelled.copies, [], 'annulé par la personne : pas de copie');
  assert.equal(cancelled.toast().hidden, true, 'ni message');
});

// ================================================================ troisième relecture finale (RT1, RT3)
// Regression: troisième relecture finale (RT1) — un soliste dont le nouveau
// navigateur avait ouvert un QR montré par le bar se retrouvait dans la
// fenêtre de prénom (« Solo 2 »), sans accès au code à 4 chiffres : redonner
// son prénom répondait « déjà inscrit », et il finissait inscrit deux fois.
test('fenêtre de prénom : « Déjà inscrit ? J’ai un code » reprend son profil par le code, la fenêtre se ferme (FR et EN)', async () => {
  let refuse = true;
  const respond = (url, body, self) => {
    if (url === '/api/table/enter') {
      self.state.tablePeople = [person('s2', 'Solo 2', { nameRequired: true })];
      self.state.managedIds = ['s2'];
      return { id: 's2', token: 'jeton-s2', nameRequired: true };
    }
    if (url === '/api/table/person/claim') {
      if (refuse) { refuse = false; return reply(400, { error: 'Code de partage incorrect.' }); }
      self.state.tablePeople = [person('c1', 'Clara')];
      self.state.managedIds = ['c1'];
      self.state.recoveryPeople = [];
      return { id: 'c1', token: 'jeton-c1' };
    }
    return undefined;
  };
  const session = sessionMap();
  const page = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false,
    recoveryPeople: [person('c1', 'Clara'), person('d1', 'Dan')] }), respond, { session });
  assert.equal(page.node('nameGate').hidden, false);
  assert.equal(page.node('claimBox').hidden, false, 'une place sans prénom ne cache pas la reprise');
  const link = page.node('nameGateClaimLink');
  assert.equal(link.hidden, false);
  assert.equal(link.textContent, 'Déjà inscrit\u00a0? J’ai un code');
  assert.equal(page.node('nameGateClaim').hidden, true);
  await page.click(link);
  assert.equal(page.node('nameGateForm').hidden, true, 'le prénom laisse la place au code');
  assert.equal(page.node('nameGateClaimLink').hidden, true);
  assert.equal(page.node('nameGateClaim').hidden, false);
  assert.equal(page.document.activeElement, page.node('nameGateTitle'));
  assert.equal(page.find('nameGateClaim', '[data-gate-claim-person="c1"]').textContent, 'Je suis Clara · reprendre mes chansons');
  // Retour : du choix du prénom à la fenêtre de prénom.
  await page.tap('nameGateClaim', '[data-gate-claim-back]');
  assert.equal(page.node('nameGateForm').hidden, false);
  assert.equal(page.node('nameGateClaim').hidden, true);
  await page.click(page.node('nameGateClaimLink'));
  await page.tap('nameGateClaim', '[data-gate-claim-person="c1"]');
  assert.match(page.node('nameGateClaim').textContent, /Tu es Clara\u00a0\? Demande le code au bar ou à ton ancien téléphone\./);
  const code = page.node('nameGateClaimCode');
  assert.equal(code.getAttribute('inputmode'), 'numeric');
  assert.equal(page.document.activeElement, code);
  // Un rafraîchissement ne vide pas le code en cours de saisie.
  code.value = '12';
  await page.poll();
  assert.equal(page.node('nameGateClaimCode').value, '12');
  page.node('nameGateClaimCode').value = '1234';
  await page.submit('nameGateClaimForm');
  assert.deepEqual(page.posts.at(-1), ['/api/table/person/claim', { table: 'Comptoir', access: 'secret', personId: 'c1', code: '1234' }]);
  assert.deepEqual(page.toast(), { text: 'Code de partage incorrect.', bad: true, warn: false, hidden: false });
  assert.equal(page.node('nameGate').hidden, false, 'refusé : la fenêtre reste');
  await page.submit('nameGateClaimForm');
  assert.equal(JSON.parse(page.storage.get('kfPeople:Comptoir:secret')).c1, 'jeton-c1');
  assert.equal(page.node('nameGate').hidden, true, 'repris : la fenêtre de prénom se ferme');
  assert.equal(page.node('mainContent').hidden, false);
  assert.equal(page.node('tableName').textContent, 'Clara');
  assert.equal(page.toast().text, 'Tu gères maintenant Clara sur ce téléphone.');
  assert.equal(session.getItem('kfEventPlace:Comptoir:secret'), '', 'la place « Solo 2 » retirée n’est pas un « QR plus actif »');

  // Aucun code demandé pour l'instant : la marche à suivre.
  const none = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false }), respond);
  await none.click(none.node('nameGateClaimLink'));
  assert.equal(none.node('nameGateClaim').querySelector('[data-gate-claim-person]'), null);
  assert.match(none.node('nameGateClaim').textContent, /Demande d’abord au bar ou à ton ancien téléphone un code de reprise à 4 chiffres : ton prénom apparaîtra ici\./);
  // Le code demandé entre-temps : son prénom apparaît au rafraîchissement suivant.
  none.state.recoveryPeople = [person('c1', 'Clara')];
  await none.poll();
  assert.ok(none.find('nameGateClaim', '[data-gate-claim-person="c1"]'));

  // En anglais, et la langue change sans perdre l'étape.
  const english = await soloPage('?evenement=SECRET-EV', soloState({ soloInvitationReady: false,
    recoveryPeople: [person('c1', 'Clara')] }), respond, { languages: ['en'] });
  assert.equal(english.node('nameGateClaimLink').textContent, 'Already signed up? I have a code');
  await english.click(english.node('nameGateClaimLink'));
  assert.equal(english.node('nameGateTitle').textContent, 'Recover my songs');
  assert.equal(english.find('nameGateClaim', '[data-gate-claim-person="c1"]').textContent, 'I am Clara · recover my songs');
  await english.tap('nameGateClaim', '[data-gate-claim-person="c1"]');
  assert.equal(english.find('nameGateClaim', '[data-gate-claim-back]').textContent, 'Back');
  english.node('nameGateClaimCode').value = '98';
  await english.tap('nameGateLang', '[data-lang="fr"]');
  assert.equal(english.node('nameGateClaimCode').value, '98', 'le code tapé reste');
  assert.equal(english.find('nameGateClaim', 'label').textContent, 'Code de reprise à 4 chiffres');
  // Retour depuis le code : le choix du prénom.
  await english.tap('nameGateClaim', '[data-gate-claim-back]');
  assert.ok(english.find('nameGateClaim', '[data-gate-claim-person="c1"]'));
});

// Regression: troisième relecture finale (RT3) — après « Renouveler le QR »
// ou le mode coupé, la page d'un inscrit qui avait perdu son jeton ne
// demandait plus rien (QR « plus actif ») : le serveur la retrouve par son
// cookie, la page doit donc envoyer sa demande.
test('événement privé : QR renouvelé ou coupé, un inscrit de ce navigateur retrouve sa place', async () => {
  const page = await soloPage('?evenement=VIEUX', soloState({ soloInvitationReady: false }), (url, body, self) => {
    if (url !== '/api/table/enter') return undefined;
    self.state.tablePeople = [person('l1', 'Léa')];
    self.state.managedIds = ['l1'];
    return { id: 'l1', token: 'jeton-l1', nameRequired: false, resumed: true };
  });
  assert.deepEqual(postsTo(page, '/api/table/enter'), [['/api/table/enter', { table: 'Comptoir', access: 'secret', event: 'VIEUX' }]]);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:Comptoir:secret')), { l1: 'jeton-l1' });
  assert.equal(page.node('tableName').textContent, 'Léa');
  assert.equal(page.node('nameGate').hidden, true);
  assert.equal(page.node('noSingerBox').hidden, true);
  assert.equal(page.history.urls.at(-1), '/t/Comptoir/secret');

  // Refusé : « QR plus actif », sans « Réessayer » ni nouvel essai.
  const refused = await soloPage('?evenement=VIEUX', soloState({ soloInvitationReady: false }), url => url === '/api/table/enter'
    ? reply(403, { error: 'Ce QR d’événement n’est plus actif. Demande au bar.', code: 'PRIVATE_EVENT' }) : undefined, { languages: ['en'] });
  assert.equal(refused.node('noSingerText').textContent, 'This event QR code is no longer active. Ask the bar.');
  assert.equal(refused.node('noSingerTitle').textContent, 'To add a song');
  assert.equal(refused.node('noSingerActions').querySelector('[data-entry-retry]'), null);
  await refused.poll();
  assert.equal(postsTo(refused, '/api/table/enter').length, 1);
});

// ================================================================ troisième passe finale (E3, E5, E6)
// Regression: troisième relecture finale (A3-1) — « prénom déjà pris »
// renvoyait toujours vers « J’ai un code », même quand la personne de ce
// prénom ne peut pas être reprise d'ici (partie, autre groupe) : la liste
// restait vide et le bar ne peut pas donner de code à une personne partie.
test('prénom déjà pris : « J’ai un code » seulement si le serveur dit la personne reprenable d’ici, sinon l’initiale et le bar (FR et EN)', async () => {
  const taken = recoverable => reply(400, { error: 'Ce prénom est déjà inscrit ce soir. Ajoute l’initiale de ton nom (ex. Marie L.).', code: 'NAME_TAKEN',
    ...(recoverable === undefined ? {} : { recoverable }) });
  const respond = (url, body, self) => {
    if (url === '/api/table/solo/open') {
      self.state.tablePeople = [person('s1', 'Solo 1', { nameRequired: true })];
      self.state.managedIds = ['s1'];
      return { id: 's1', token: 'jeton-s1', nameRequired: true };
    }
    if (url === '/api/table/person/rename') return taken({ Marie: true, Zoé: false }[body.name]);
    return undefined;
  };
  const page = await soloPage('?invitation=CLE-SOLO', soloState(), respond);
  const error = () => page.node('nameGateError').textContent;
  const typed = async name => { page.node('nameGateInput').value = name; await page.submit('nameGateForm'); };
  await typed('Marie');
  assert.equal(error(), 'Ce prénom est déjà inscrit. Si c’est toi, touche « Déjà inscrit ? J’ai un code » ; sinon ajoute l’initiale de ton nom (ex. Marie L.).');
  for (const name of ['Zoé', 'Inconnu']) {
    await typed(name);
    assert.equal(error(), 'Ce prénom est déjà inscrit. Ajoute l’initiale de ton nom (ex. Marie L.). Si c’est bien toi, demande au bar.', name);
  }
  await page.tap('nameGateLang', '[data-lang="en"]');
  assert.equal(error(), 'This first name is already signed up. Add the initial of your last name (e.g. Mary L.). If it really is you, ask the bar.');
  const english = await soloPage('?invitation=CLE-SOLO', soloState(), respond, { languages: ['en'] });
  english.node('nameGateInput').value = 'Zoé';
  await english.submit('nameGateForm');
  assert.equal(english.node('nameGateError').textContent, 'This first name is already signed up. Add the initial of your last name (e.g. Mary L.). If it really is you, ask the bar.');
});

// Regression: troisième relecture finale (D3-3) — en reprise par code, la
// fenêtre gardait le titre « Bienvenue ! Quel est ton prénom ? » au-dessus de
// « Récupérer mes chansons » : un seul titre, celui de l'étape.
test('fenêtre de prénom : en reprise par code, un seul titre « Récupérer mes chansons », rendu par « Retour » (FR et EN)', async () => {
  const respond = (url, body, self) => {
    if (url !== '/api/table/enter') return undefined;
    self.state.tablePeople = [person('s2', 'Solo 2', { nameRequired: true })];
    self.state.managedIds = ['s2'];
    return { id: 's2', token: 'jeton-s2', nameRequired: true };
  };
  const state = () => soloState({ soloInvitationReady: false, recoveryPeople: [person('c1', 'Clara')] });
  const page = await soloPage('?evenement=SECRET-EV', state(), respond);
  const title = () => page.node('nameGateTitle').textContent;
  const headings = () => page.node('nameGate').querySelectorAll('h2, h3').filter(node => !node.hidden);
  assert.equal(title(), 'Bienvenue\u00a0! Quel est ton prénom\u00a0?');
  await page.click(page.node('nameGateClaimLink'));
  assert.equal(title(), 'Récupérer mes chansons');
  assert.deepEqual(headings().map(node => node.textContent), ['Récupérer mes chansons'], 'un seul titre');
  assert.equal(page.document.activeElement, page.node('nameGateTitle'), 'le titre de l’étape est annoncé');
  await page.tap('nameGateClaim', '[data-gate-claim-person="c1"]');
  assert.equal(title(), 'Récupérer mes chansons');
  await page.poll();
  assert.equal(title(), 'Récupérer mes chansons', 'un rafraîchissement garde le titre');
  await page.tap('nameGateLang', '[data-lang="en"]');
  assert.equal(title(), 'Recover my songs', 'la langue change sans revenir au prénom');
  await page.tap('nameGateClaim', '[data-gate-claim-back]');
  assert.equal(title(), 'Recover my songs', 'retour au choix du prénom : toujours la reprise');
  await page.tap('nameGateClaim', '[data-gate-claim-back]');
  assert.equal(title(), 'Welcome! What’s your first name?', '« Retour » rend le titre de la fenêtre');
  assert.equal(page.document.activeElement, page.node('nameGateTitle'));
  await page.tap('nameGateLang', '[data-lang="fr"]');
  assert.equal(title(), 'Bienvenue\u00a0! Quel est ton prénom\u00a0?');
  const english = await soloPage('?evenement=SECRET-EV', state(), respond, { languages: ['en'] });
  await english.click(english.node('nameGateClaimLink'));
  assert.equal(english.node('nameGateTitle').textContent, 'Recover my songs');
});

// Regression: troisième relecture finale (ADV F2) — le téléphone d'un
// soliste marqué parti qui ouvre un QR personnel neuf (sa page ne le gère
// plus) affiche « marquée partie, demande au bar » (PERSON_LEFT), FR et EN.
test('QR personnel neuf sur le téléphone d’un soliste marqué parti : le message PERSON_LEFT (FR et EN)', async () => {
  const left = url => url === '/api/table/solo/open'
    ? reply(403, { error: 'Cette personne a été marquée partie. Demande au bar de la réactiver.', code: 'PERSON_LEFT' }) : undefined;
  const fr = await soloPage('?invitation=CLE-NEUVE', soloState(), left);
  assert.deepEqual(postsTo(fr, '/api/table/solo/open'), [['/api/table/solo/open', { table: 'Comptoir', access: 'secret', invitation: 'CLE-NEUVE' }]]);
  assert.equal(fr.node('noSingerText').textContent, 'Cette personne a été marquée partie. Demande au bar de la réactiver.');
  assert.equal(fr.node('nameGate').hidden, true);
  const en = await soloPage('?invitation=CLE-NEUVE', soloState(), left, { languages: ['en'] });
  assert.equal(en.node('noSingerText').textContent, 'This person was marked as gone. Ask the bar to bring them back.');
  await en.poll();
  assert.equal(postsTo(en, '/api/table/solo/open').length, 1, 'refus du serveur : pas de nouvel essai');
});

// Regression: quatrième relecture finale (décision D2 « La clé meurt ») — le
// QR personnel d'une personne marquée partie puis réactivée ne l'ouvre plus
// (SOLO_KEY_REVOKED) : la page dit de demander un QR de reprise, FR et EN.
test('QR personnel mort (personne réactivée après un départ) : la page dit de demander un QR de reprise (FR et EN)', async () => {
  const revoked = url => url === '/api/table/solo/open'
    ? reply(403, { error: 'Ce QR personnel n’est plus valable. Demande au bar un QR de reprise.', code: 'SOLO_KEY_REVOKED' }) : undefined;
  const fr = await soloPage('?invitation=CLE-MORTE', soloState({ soloInvitationReady: false }), revoked);
  assert.deepEqual(postsTo(fr, '/api/table/solo/open'), [['/api/table/solo/open', { table: 'Comptoir', access: 'secret', invitation: 'CLE-MORTE' }]]);
  assert.equal(fr.node('noSingerText').textContent, 'Ce QR personnel n’est plus valable. Demande au bar un QR de reprise.');
  assert.equal(fr.node('nameGate').hidden, true);
  // Troisième passe de la relecture finale (design) : une clé morte ne se
  // réessaie pas, rien à toucher sinon demander le QR de reprise.
  for (const id of ['noSingerActions', 'catalogAccessActions']) {
    assert.ok(!fr.node(id).querySelector('[data-entry-retry]'), `#${id} : pas de « Réessayer » pour une clé morte`);
  }
  const en = await soloPage('?invitation=CLE-MORTE', soloState({ soloInvitationReady: false }), revoked, { languages: ['en'] });
  assert.equal(en.node('noSingerText').textContent, 'This personal QR code is no longer valid. Ask the bar for a recovery QR code.');
  await en.poll();
  assert.equal(postsTo(en, '/api/table/solo/open').length, 1, 'refus du serveur : pas de nouvel essai');
});

// Retours du 11 octobre : « Duos uniquement » réglé au bar pour une soirée chargée.
test('duos uniquement : pas de « ＋ Chanson », la fiche d’un titre ne propose que le duo', async () => {
  const catalog = [{ songId: 9, title: 'Tube', artist: 'Groupe', duration: 237 }];
  const respond = url => url.startsWith('/api/catalog/songs?') ? { songs: catalog, total: 1 }
    : url.startsWith('/api/search?') ? catalog : undefined;
  const page = await open({ state: baseState({ rules: { duoOnly: true } }), respond });
  assert.doesNotMatch(page.node('peopleList').innerHTML, /data-add-song=/, 'pas de bouton « ＋ Chanson »');
  assert.match(page.node('peopleList').innerHTML, /class="btn add-duo primary" data-duet-song="alice"/, 'le duo reste proposé, en bouton principal');
  assert.match(page.node('infoBar').textContent, /Ce soir, le bar ne prend que des duos\./, 'info d’une ligne (E2)');
  const solo = await open({ state: baseState({ rules: { duoOnly: true }, soloInvitationReady: false,
    table: { id: 'Comptoir', name: 'En solo', individual: true, count: 3 } }), path: '/t/Comptoir/secret' });
  assert.equal(solo.node('quickSongActions').textContent, 'Choisir un duo', 'le bouton dit ce qu’il ouvre');
  assert.doesNotMatch(solo.node('peopleList').innerHTML, /add-duo primary/, 'téléphone solo : un seul bouton principal (« Choisir un duo »)');
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-category-index="0"]');
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.match(page.sheetHtml(), /Ce soir, le bar ne prend que des duos : choisis avec qui tu chantes\./);
  assert.equal(page.$('appendSong').hidden, true, 'pas d’ajout en solo');
  assert.equal(page.$('replaceSong').hidden, true);
  assert.equal(page.$('duetSongChoice').hidden, false);
  assert.match(page.$('duetSongChoice').className, /primary/);
  assert.doesNotMatch(page.sheetHtml(), /ne peut plus être remplacée/, 'pas d’explication d’un bouton absent');
  // Invitée d'un duo de la même table : elle ne le change pas en solo (l'auteur
  // peut retirer le titre) ; invitée d'une autre table : elle peut se retirer.
  const guestState = rules => {
    const state = baseState({ rules });
    state.tablePeople.push(person('bob', 'Bob', { songs: [{ entryId: 'b1', songId: 2, title: 'Duo', duet: { partnerId: 'alice', state: 'accepted' } }] }));
    state.tablePeople[0].guestDuos = [{ ownerId: 'bob', entryId: 'b1', fromName: 'Bob', song: { title: 'Duo' } },
      { ownerId: 'zoe', entryId: 'z1', fromName: 'Zoé', song: { title: 'Autre duo' } }];
    return state;
  };
  const strictGuest = await open({ state: guestState({ duoOnly: true }), respond });
  assert.deepEqual(strictGuest.find('peopleList', '[data-person-card="alice"]').querySelectorAll('[data-duet-leave]').map(button => button.dataset.ownerId), ['zoe']);
  const freeGuest = await open({ state: guestState({}), respond });
  assert.deepEqual(freeGuest.find('peopleList', '[data-person-card="alice"]').querySelectorAll('[data-duet-leave]').map(button => button.dataset.ownerId), ['bob', 'zoe']);
  // Message « duo ajouté par ta table » : avant la règle de la soirée, sans
  // « Je ne chante pas ce duo » en mode duos (le serveur le refuserait).
  const noticeState = rules => {
    const state = guestState(rules);
    state.tablePeople[0].inbox = [{ id: 'n1', kind: 'duoAdded', params: { name: 'Bob', fromId: 'bob', title: 'Duo', entryId: 'b1' }, at: Date.now() }];
    return state;
  };
  const strictNotice = await open({ state: noticeState({ duoOnly: true }), respond });
  const infoTexts = strictNotice.node('infoBar').querySelectorAll('.info-item').map(item => item.textContent);
  assert.match(infoTexts[0], /Bob/, 'le message passe avant la règle');
  assert.ok(infoTexts.slice(1).some(text => /ne prend que des duos\./.test(text)) ||
    strictNotice.node('infoBar').querySelector('[data-info-more]'), 'la règle suit');
  assert.equal(strictNotice.node('infoBar').querySelector('[data-info-leave]'), null);
  const freeNotice = await open({ state: noticeState({}), respond });
  assert.ok(freeNotice.node('infoBar').querySelector('[data-info-leave="notice:n1"]'), 'hors mode duos : le bouton reste');
  // Règle fermée (×), coupée puis rallumée par le bar : annoncée de nouveau.
  const rule = await open({ state: baseState({ rules: { duoOnly: true } }), respond });
  await rule.tap('infoBar', '[data-info-dismiss="duo-only"]');
  assert.doesNotMatch(rule.node('infoBar').textContent, /ne prend que des duos/);
  rule.state.rules = { duoOnly: false };
  await rule.poll();
  rule.state.rules = { duoOnly: true };
  await rule.poll();
  assert.match(rule.node('infoBar').textContent, /ne prend que des duos/, 'règle rallumée : annoncée de nouveau');
  // Même chose avec un rechargement de l'onglet entre les deux : la fermeture
  // oubliée quand le bar coupe la règle l'est aussi dans le stockage de l'onglet.
  const session = sessionMap();
  const tab = await open({ state: baseState({ rules: { duoOnly: true } }), respond, session });
  await tab.tap('infoBar', '[data-info-dismiss="duo-only"]');
  tab.state.rules = { duoOnly: false };
  await tab.poll();
  const reloaded = await open({ state: baseState({ rules: { duoOnly: true } }), respond, session });
  assert.match(reloaded.node('infoBar').textContent, /ne prend que des duos/, 'rechargée après la coupure : règle annoncée de nouveau');
  // Option coupée : la fiche habituelle.
  const free = await open({ state: baseState(), respond });
  assert.match(free.node('peopleList').innerHTML, /data-add-song="alice"/);
  await free.click(free.node('nav-catalog'));
  await free.tap('catalogContent', '[data-category-index="0"]');
  await free.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(free.$('appendSong').hidden, false);
  assert.doesNotMatch(free.sheetHtml(), /que des duos/);
});

// ================================================================ duo ouvert
// « Qui veut chanter en duo avec moi ? » (spec du 26 octobre 2026, F1 ;
// candidatures, demande du 6 décembre 2026) : une seule carte non bloquante
// en haut de la page pour tous les duos ouverts des autres (un bandeau par
// appel n'en laissait voir que deux ou trois), « Postuler » puis le niveau
// en étoiles (★☆☆ « Un peu », ★★☆ « Moyen », ★★★ « Beaucoup ») ; l'auteur,
// qui ne donne pas de niveau (retours d'essai du 7 décembre 2026), choisit
// parmi les candidats. Chaque appel neuf ou rouvert est signalé (une vibration et un
// son par relevé, une notification par appel si la page est cachée).
// Repliée, la carte passe après ce qui presse pour ce téléphone, toujours
// atteignable (mise en page en vrai navigateur : client-open-duo-layout.test.js).
const openDuet = (entryId, name, title, extra = {}) => ({ ownerId: `o-${entryId}`, ownerName: name, ownerLabel: `${name} · Table 2`,
  entryId, openedAt: 1000, song: { songId: 50, title, artist: 'Artiste' }, volunteerIds: ['alice'], ...extra });
// Candidature d'une personne de ce téléphone, telle que le serveur la décrit.
const application = (open, level) => ({ open: true, ownerId: open.ownerId, ownerName: open.ownerName, entryId: open.entryId,
  song: { title: open.song.title }, level, at: 2000 });
const levelChoices = page => page.node('sheetPanel').querySelectorAll('[data-level]').map(button => [button.dataset.level, button.textContent]);
const sheetTitle = page => page.node('sheetPanel').querySelector('h3').textContent;

test('duo ouvert : une seule carte pour tous les appels, une vibration et un son, chaque appel notifié page cachée, « Postuler » puis le niveau', async () => {
  let refusal = null;
  const page = await open({ state: baseState({ openDuets: [openDuet('o1', 'Léa', 'Titre'), openDuet('o2', 'Max', 'Rock'),
    openDuet('o3', 'Zoé', 'Slow'), openDuet('o4', 'Ugo', 'Trop')] }), hidden: true, secure: true, audio: {},
    notification: { permission: 'granted' }, storage: { kfAlerts: '1' }, session: sessionMap(),
    respond: url => url === '/api/table/duet/join' && refusal ? reply(409, { error: refusal }) : undefined });
  const cards = () => page.node('infoBar').querySelectorAll('.info-item');
  const rows = () => page.node('infoBar').querySelectorAll('.open-calls li').map(row => row.querySelector('.open-what').textContent);
  assert.equal(page.node('infoBar').hidden, false);
  assert.equal(cards().length, 1, 'une seule carte pour les quatre appels');
  assert.equal(cards()[0].querySelector('p').textContent, '4 duos cherchent un partenaire');
  assert.deepEqual(rows(), ['Léa · Table 2 · « Titre » (Artiste)', 'Max · Table 2 · « Rock » (Artiste)', 'Zoé · Table 2 · « Slow » (Artiste)', 'Ugo · Table 2 · « Trop » (Artiste)'],
    'du plus récent au plus ancien, comme le serveur les envoie');
  assert.deepEqual(page.node('infoBar').querySelectorAll('[data-open-join]').map(button => [button.textContent, button.getAttribute('aria-label')]),
    [['Postuler', 'Postuler pour chanter avec Léa'], ['Postuler', 'Postuler pour chanter avec Max'],
      ['Postuler', 'Postuler pour chanter avec Zoé'], ['Postuler', 'Postuler pour chanter avec Ugo']]);
  assert.equal(page.node('infoBar').querySelector('[data-info-more]'), null, 'rien de replié');
  assert.equal(page.node('attention').hidden, true, 'rien ne bloque la page');
  assert.deepEqual(page.vibrations, [[120]], 'une seule vibration');
  assert.equal(page.audio.oscillators.length, 2, 'un son');
  assert.deepEqual(page.notifications.map(n => [n.title, n.body]), [['Karaoké : duo ouvert', 'Léa · Table 2 cherche un partenaire pour « Titre » (Artiste)'],
    ['Karaoké : duo ouvert', 'Max · Table 2 cherche un partenaire pour « Rock » (Artiste)'], ['Karaoké : duo ouvert', 'Zoé · Table 2 cherche un partenaire pour « Slow » (Artiste)'],
    ['Karaoké : duo ouvert', 'Ugo · Table 2 cherche un partenaire pour « Trop » (Artiste)']], 'chaque appel notifié');
  // Critère 1 : un téléphone relit la file toutes les 4 s, donc voit un appel en moins de 5 s.
  assert.match(script, /setInterval\(poll, 4000\)/);
  await page.poll();
  assert.deepEqual(page.vibrations, [[120]], 'déjà signalés : rien de plus');
  page.state.openDuets = [openDuet('o5', 'Nina', 'Neuf'), ...page.state.openDuets.slice(0, 2)];
  await page.poll();
  assert.deepEqual(page.vibrations, [[120], [120]], 'un nouvel appel : une vibration de plus');
  assert.equal(page.notifications.length, 5);
  assert.equal(cards()[0].querySelector('p').textContent, '3 duos cherchent un partenaire');
  assert.match(rows()[0], /^Nina/, 'le plus récent en tête');
  // « Postuler » : seule personne sur ce téléphone, la fiche du niveau
  // s'ouvre tout de suite ; rien ne part avant le niveau.
  await page.tap('infoBar', '[data-open-join="o1"]');
  assert.equal(page.sheetOpen(), true);
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/join'), 'rien n’est envoyé avant le niveau');
  assert.equal(sheetTitle(page), 'Chanter « Titre » avec Léa ?');
  assert.match(page.sheetHtml(), /Léa choisit son partenaire parmi les candidats ; Alice garde ses propres chansons\./);
  assert.equal(page.find('sheetPanel', '[id="levelQuestion"]').textContent, 'Alice la connaît :');
  assert.equal(page.find('sheetPanel', '.level-choices').getAttribute('aria-labelledby'), 'levelQuestion', 'les trois réponses nommées par la question');
  assert.deepEqual(levelChoices(page), [['1', '★☆☆ Un peu'], ['2', '★★☆ Moyen'], ['3', '★★★ Beaucoup']]);
  assert.ok(page.node('sheetPanel').querySelectorAll('[data-level] .stars').every(stars => stars.getAttribute('aria-hidden') === 'true'),
    'les étoiles doublent le mot, qui nomme seul le bouton');
  await page.tap('sheetPanel', '[data-level="2"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join', { table: '1', access: 'secret', personId: 'alice', ownerId: 'o-o1', entryId: 'o1', level: 2 }]);
  assert.equal(page.sheetOpen(), false);
  assert.deepEqual(page.toast(), { text: 'Candidature envoyée : Léa choisit son partenaire avant son passage.', bad: false, warn: false, hidden: false });
  // Partenaire déjà choisi entre-temps : le refus prévu, et la page se met à jour.
  refusal = 'Ce titre est déjà prévu en duo.';
  const reads = page.stateRequests().length;
  await page.tap('infoBar', '[data-open-join="o2"]');
  await page.tap('sheetPanel', '[data-level="3"]');
  assert.deepEqual(page.toast(), { text: 'Ce titre est déjà prévu en duo.', bad: true, warn: false, hidden: false });
  assert.ok(page.stateRequests().length > reads, 'état relu aussitôt');
  await page.tap('sheetPanel', '[data-close-sheet]');
  // Plus de duo ouvert : plus de carte.
  page.state.openDuets = [];
  await page.poll();
  assert.equal(page.node('infoBar').hidden, true);
  // En anglais, un seul appel : sa ligne et ses candidats ; un niveau
  // d'auteur (serveur d'avant le 7 décembre 2026) n'est plus montré ; refus
  // du serveur compris.
  const english = await open({ languages: ['en'], state: baseState({ openDuets: [openDuet('o1', 'Léa', 'Titre', { level: 3, applicants: 2 })] }),
    respond: url => url === '/api/table/duet/join' ? reply(409, { error: 'Ta candidature est déjà envoyée.' }) : undefined });
  assert.ok(english.node('infoBar').querySelector('p').textContent.startsWith('Léa · Table 2 is looking for a duet partner for “Titre” (Artiste)'));
  assert.equal(english.find('infoBar', '.open-what-sub').textContent, '2 applicants');
  assert.equal(english.find('infoBar', '[data-open-join="o1"]').textContent, 'Apply');
  await english.tap('infoBar', '[data-open-join="o1"]');
  assert.equal(sheetTitle(english), 'Sing “Titre” with Léa?');
  assert.equal(english.find('sheetPanel', '[id="levelQuestion"]').textContent, 'Alice knows it:');
  assert.deepEqual(levelChoices(english), [['1', '★☆☆ A little'], ['2', '★★☆ Somewhat'], ['3', '★★★ Very well']]);
  await english.tap('sheetPanel', '[data-level="1"]');
  assert.equal(english.toast().text, 'Your application has already been sent.');
});

// Relecture : trois duos ouverts s'affichaient toujours, avant l'annonce du
// passage de ce téléphone, qui sortait de l'écran. Une seule carte depuis le
// 6 décembre 2026 : × la range jusqu'au prochain appel.
test('duo ouvert : l’annonce du passage de ce téléphone passe avant la carte des appels ; × la range, un nouvel appel la ramène', async () => {
  const now = Date.now();
  const page = await open({ state: baseState({ next: { ours: true, ids: ['alice'], song: { entryId: 'e1' }, title: 'Mon titre' },
    closing: { at: now + 3600000, full: false, passed: false },
    openDuets: [openDuet('o1', 'Léa', 'Titre'), openDuet('o2', 'Max', 'Rock'), openDuet('o3', 'Zoé', 'Slow')] }) });
  const texts = () => page.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent);
  const hot = 'Alice chante la prochaine chanson : prépare-toi !';
  const closing = `Fermeture du bar à ${timeOf(now + 3600000)}`;
  assert.deepEqual(texts(), [hot, '3 duos cherchent un partenaire']);
  assert.equal(page.find('infoBar', '[data-info-more]').textContent, '+1 autre message');
  await page.tap('infoBar', '[data-info-more]');
  assert.deepEqual(texts().slice(2), [closing], 'dépliés : les messages de la salle');
  // × : la carte quitte la tête ; ses appels absents de « La file », elle
  // reste derrière « +N », en dernier et sans ×.
  await page.tap('infoBar', '[data-info-less]');
  await page.tap('infoBar', '[data-info-dismiss="opens"]');
  assert.deepEqual(texts(), [hot, closing]);
  assert.equal(page.find('infoBar', '[data-info-more]').textContent, '+1 autre message');
  await page.tap('infoBar', '[data-info-more]');
  assert.equal(texts().at(-1), '3 duos cherchent un partenaire', 'dépliée : la carte rangée, en dernier');
  assert.equal(page.node('infoBar').querySelectorAll('.info-item').at(-1).querySelector('[data-info-dismiss]'), null, 'sans second ×');
  assert.equal(page.node('infoBar').classList.contains('expanded'), true, 'hauteur bornée, défilement');
  // Un nouvel appel : la carte revient à sa place, avec son ×.
  await page.tap('infoBar', '[data-info-less]');
  page.state.openDuets = [openDuet('o4', 'Ugo', 'Neuf'), ...page.state.openDuets];
  await page.poll();
  assert.deepEqual(texts(), [hot, '4 duos cherchent un partenaire']);
  assert.ok(page.node('infoBar').querySelector('[data-info-dismiss="opens"]'));
});

// La carte masquée par × revenait dès qu'un de ses appels partait : la clé
// du masquage nommait l'ensemble des appels, et un ensemble plus petit était
// « nouveau ». Seul un appel que × n'a pas vu la ramène.
test('duo ouvert : la carte masquée ou rangée par × ne revient pas quand un de ses appels s’en va ; un appel neuf la ramène', async () => {
  const line = open => ({ source: 'helper', id: open.ownerId, ids: [open.ownerId], name: open.ownerName, pos: 1, title: open.song.title,
    song: { entryId: open.entryId, songId: 50, title: open.song.title, duet: { state: 'open', kind: 'duo' } } });
  const calls = [openDuet('o1', 'Léa', 'Titre'), openDuet('o2', 'Max', 'Rock'), openDuet('o3', 'Zoé', 'Slow')];
  // Appels présents dans « La file » : × masque la carte.
  const page = await open({ state: baseState({ queue: calls.map(line), openDuets: calls }) });
  assert.equal(page.node('infoBar').querySelector('.info-item p').textContent, '3 duos cherchent un partenaire');
  await page.tap('infoBar', '[data-info-dismiss="opens"]');
  assert.equal(page.node('infoBar').hidden, true);
  page.state.openDuets = calls.slice(0, 2);
  page.state.queue = calls.slice(0, 2).map(line);
  await page.poll();
  assert.equal(page.node('infoBar').hidden, true, 'un appel parti : la carte reste masquée');
  page.state.openDuets = [openDuet('o4', 'Ugo', 'Neuf'), ...page.state.openDuets];
  page.state.queue = page.state.openDuets.map(line);
  await page.poll();
  assert.equal(page.node('infoBar').querySelector('.info-item p').textContent, '3 duos cherchent un partenaire', 'un appel neuf la ramène');
  assert.ok(page.node('infoBar').querySelector('[data-info-dismiss="opens"]'));
  // Appels retenus hors de « La file » (« Duos uniquement ») : × range la
  // carte derrière « +N » ; un appel parti ne la remet pas en tête.
  const held = await open({ state: baseState({ rules: { duoOnly: true }, queue: [], openDuets: calls.slice(0, 2) }) });
  await held.tap('infoBar', '[data-info-dismiss="opens"]');
  held.state.openDuets = calls.slice(0, 1);
  await held.poll();
  assert.equal(held.node('infoBar').querySelector('[data-open-join]'), null, 'toujours rangée : rien en tête');
  assert.equal(held.find('infoBar', '[data-info-more]').textContent, '+1 autre message');
  await held.tap('infoBar', '[data-info-more]');
  assert.equal(held.find('infoBar', '[data-open-join="o1"]').closest('.info-item').querySelector('[data-info-dismiss]'), null, 'sans second ×');
});

// Relecture (passe 8, design) : seul message, un duo ouvert rangé par × :
// la barre ne montrait qu'une pastille « +1 autre message », sans message
// dont il serait « l'autre ». Elle dit ce qu'elle replie.
test('duo ouvert rangé par ×, plus rien d’autre : la pastille dit « 1 message masqué »', async () => {
  for (const [languages, label] of [[undefined, '1 message masqué'], [['en'], '1 hidden message']]) {
    const page = await open({ ...(languages ? { languages } : {}), state: baseState({ openDuets: [openDuet('o1', 'Léa', 'Titre')] }) });
    await page.tap('infoBar', '[data-info-dismiss="opens"]');
    assert.equal(page.node('infoBar').querySelectorAll('.info-item').length, 0, 'replié : aucun message affiché');
    assert.equal(page.find('infoBar', '[data-info-more]').textContent, label);
    await page.tap('infoBar', '[data-info-more]');
    assert.equal(page.node('infoBar').querySelectorAll('.info-item').length, 1, 'déplié : la carte rangée');
  }
});

// Relecture (passe 3) : le duo ouvert d'une autre table avait une place
// garantie devant les messages de ce téléphone ; « titre retiré : présence
// non confirmée » ou « X rejoint ton duo » passaient derrière « +N » dès qu'un
// duo ouvert existait dans la salle, alors que le téléphone vibrait pour eux.
test('infos : les messages de ce téléphone passent avant le duo ouvert d’une autre table, qui reste derrière « +N »', async () => {
  const now = Date.now();
  const closing = { at: now + 3600000, full: false, passed: false, fitCount: 10 };
  const state = baseState({ closing, openDuets: [openDuet('x1', 'Max', 'Rock')] });
  state.tablePeople[0].inbox = [{ id: 'n1', kind: 'openAccepted', params: { name: 'Léa', title: 'Mon titre' }, at: now },
    { id: 'n2', kind: 'presenceRemoved', params: { title: 'Autre titre', skips: 2 }, at: now }];
  const page = await open({ state });
  const texts = () => page.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent);
  assert.deepEqual(texts(), ['Léa rejoint Alice en duo sur « Mon titre ».',
    '« Autre titre » est retiré de la liste d’Alice : présence non confirmée 2 fois. Vois avec le bar si besoin.'],
  'repliés : les deux messages de ce téléphone');
  assert.equal(page.find('infoBar', '[data-info-more]').textContent, '+2 autres messages');
  await page.tap('infoBar', '[data-info-more]');
  assert.deepEqual(texts().slice(2), ['Max · Table 2 cherche un partenaire pour « Rock » (Artiste)', `Fermeture du bar à ${timeOf(now + 3600000)}`],
    'dépliés : le duo ouvert, toujours joignable, puis les messages de la salle');
  assert.ok(page.node('infoBar').querySelector('[data-open-join="x1"]'), '« Postuler » atteignable');
  // Un seul message de ce téléphone : le duo ouvert garde la seconde place, devant la fermeture.
  await page.tap('infoBar', '[data-info-less]');
  await page.tap('infoBar', '[data-info-dismiss="notice:n2"]');
  assert.deepEqual(texts(), ['Léa rejoint Alice en duo sur « Mon titre ».', 'Max · Table 2 cherche un partenaire pour « Rock » (Artiste)']);
  // Ce qui presse (passage imminent) reste devant tout.
  page.state.next = { ours: true, ids: ['alice'], song: { entryId: 'e1' }, title: 'Mon titre' };
  await page.poll();
  assert.deepEqual(texts(), ['Alice chante la prochaine chanson : prépare-toi !', 'Léa rejoint Alice en duo sur « Mon titre ».']);
});

test('duo ouvert : un téléphone qui gère plusieurs personnes choisit qui postule, jamais par défaut ; la candidature se voit et se retire ; l’auteur ne voit rien', async () => {
  const call = openDuet('o1', 'Léa', 'Titre', { volunteerIds: ['alice', 'bob'] });
  const state = baseState({ openDuets: [call] });
  state.tablePeople.push(person('bob', 'Bob'));
  state.managedIds = ['alice', 'bob'];
  const page = await open({ state });
  const sent = () => page.posts.filter(([url]) => url === '/api/table/duet/join');
  await page.tap('infoBar', '[data-open-join="o1"]');
  assert.deepEqual(sent(), [], 'rien n’est envoyé avant le choix');
  assert.equal(sheetTitle(page), 'Qui postule pour chanter « Titre » avec Léa ?');
  assert.deepEqual(page.node('sheetPanel').querySelectorAll('[data-open-as]').map(button => button.textContent), ['Alice', 'Bob']);
  await page.tap('sheetPanel', '[data-open-as="bob"]');
  assert.equal(sheetTitle(page), 'Chanter « Titre » avec Léa ?');
  assert.match(page.sheetHtml(), /Léa choisit son partenaire parmi les candidats ; Bob garde ses propres chansons\./);
  assert.equal(page.find('sheetPanel', '[id="levelQuestion"]').textContent, 'Bob la connaît :');
  assert.deepEqual(sent(), [], 'ni avant le niveau');
  await page.tap('sheetPanel', '[data-level="3"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join', { table: '1', access: 'secret', personId: 'bob', ownerId: 'o-o1', entryId: 'o1', level: 3 }]);
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.toast().text, 'Candidature envoyée : Léa choisit son partenaire avant son passage.');
  // Candidature reçue par le serveur : la carte la montre ; Alice peut encore
  // postuler, Bob retirer la sienne.
  page.state.openDuets = [{ ...call, applicants: 1 }];
  page.state.tablePeople[1].sentJoinRequests = [application(call, 3)];
  await page.poll();
  assert.equal(page.find('infoBar', '.open-what-sub').textContent, '1 candidat · Bob a postulé ★★★');
  assert.deepEqual([page.find('infoBar', '.open-what-sub .stars').getAttribute('role'), page.find('infoBar', '.open-what-sub .stars').getAttribute('aria-label')],
    ['img', 'connaît : Beaucoup'], 'les étoiles se lisent en mots');
  assert.deepEqual(page.node('infoBar').querySelectorAll('.info-actions button').map(button => [button.textContent, button.getAttribute('aria-label')]),
    [['Postuler', 'Postuler pour chanter avec Léa'], ['Retirer Bob', 'Retirer Bob des candidats'], ['×', 'Masquer ce message']]);
  await page.tap('infoBar', '[data-open-join="o1"]');
  assert.equal(page.find('sheetPanel', '[id="levelQuestion"]').textContent, 'Alice la connaît :', 'seule Alice peut encore postuler : sa fiche du niveau, sans choix');
  await page.tap('sheetPanel', '[data-close-sheet]');
  assert.equal(sent().length, 1, 'fermée : rien de plus');
  await page.tap('infoBar', '[data-open-withdraw="o1"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join/cancel', { table: '1', access: 'secret', personId: 'bob', ownerId: 'o-o1', entryId: 'o1' }]);
  assert.equal(page.toast().text, 'Candidature retirée.');
  // « Ma table » : la candidature de Bob, son niveau en étoiles, et « Retirer sa candidature ».
  const bob = page.find('peopleList', '[data-person-card="bob"]');
  assert.match(bob.textContent, /Candidature envoyée à Léa pour « Titre » ★★★\. Léa choisit son partenaire avant son passage\./);
  assert.equal(bob.querySelector('.stars').getAttribute('aria-label'), 'connaît : Beaucoup');
  await page.tap(bob, '[data-join-cancel="o-o1"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join/cancel', { table: '1', access: 'secret', personId: 'bob', ownerId: 'o-o1', entryId: 'o1' }]);
  assert.equal(page.toast().text, 'Candidature retirée.');
  // Une seule personne sur le téléphone : « Me retirer », nommé par le duo visé.
  const one = baseState({ openDuets: [{ ...openDuet('o1', 'Léa', 'Titre'), applicants: 1 }] });
  one.tablePeople[0].sentJoinRequests = [application(openDuet('o1', 'Léa', 'Titre'), 1)];
  const single = await open({ state: one });
  assert.equal(single.find('infoBar', '.open-what-sub').textContent, '1 candidat · Candidature envoyée ★☆☆');
  assert.equal(single.node('infoBar').querySelector('[data-open-join]'), null, 'plus rien à postuler');
  assert.deepEqual([single.find('infoBar', '[data-open-withdraw="o1"]').textContent, single.find('infoBar', '[data-open-withdraw="o1"]').getAttribute('aria-label')],
    ['Me retirer', 'Me retirer du duo avec Léa']);
  // Seul l'auteur sur ce téléphone (ou une place sans prénom) : pas de carte.
  const author = await open({ state: baseState({ openDuets: [openDuet('o1', 'Léa', 'Titre', { volunteerIds: ['lea'] })] }) });
  assert.equal(author.node('infoBar').hidden, true);
  const unnamed = baseState({ openDuets: [openDuet('o1', 'Léa', 'Titre')] });
  unnamed.tablePeople[0].nameRequired = true;
  assert.equal((await open({ state: unnamed })).node('infoBar').querySelector('[data-open-join]'), null);
});

// Relecture (passe 12) : le prénom d'un candidat géré par ce téléphone reste
// du texte sur la carte d'un appel, seul ou parmi plusieurs (openCallParts).
test('duo ouvert : le prénom d’un candidat reste du texte, sur la carte d’un appel comme dans la liste de plusieurs', async () => {
  const call = openDuet('o1', 'Léa', 'Titre', { volunteerIds: ['alice', 'bob'] });
  for (const calls of [[call], [call, openDuet('o2', 'Max', 'Autre', { volunteerIds: ['alice', 'bob'] })]]) {
    const state = baseState({ openDuets: calls.map(open => ({ ...open, applicants: open === call ? 1 : 0 })) });
    state.tablePeople.push(person('bob', '<i>Bo</i>', { sentJoinRequests: [application(call, 3)] }));
    state.managedIds = ['alice', 'bob'];
    const page = await open({ state });
    const sub = calls.length === 1 ? page.find('infoBar', '.open-what-sub') : page.find('infoBar', '.open-calls small');
    assert.equal(sub.textContent, '1 candidat · <i>Bo</i> a postulé ★★★', `${calls.length} appel(s)`);
    assert.ok(!page.node('infoBar').innerHTML.includes('<i>'), `${calls.length} appel(s) : prénom échappé`);
  }
});

// Candidatures (demande du 6 décembre 2026) : l'auteur choisit parmi les
// candidats, chacun avec son niveau en étoiles, dans une fenêtre par titre
// qui revient quand un candidat s'ajoute, même remise à plus tard, mais pas
// quand l'un d'eux est refusé ou se retire. Retours d'essai du 7 décembre
// 2026 : un appel dure souvent 10 à 15 minutes, « Plus tard » ne la fait plus
// revenir chaque minute, seulement quand un candidat s'ajoute ou que le titre
// devient le prochain envoyé à KaraFun (le choix d'office approche) ; les
// candidats non choisis ne sont pas prévenus ; « Changer de partenaire »
// demande confirmation.
test('candidatures : la fenêtre de l’auteur les range par niveau puis par arrivée, « Choisir » répond ; « Plus tard » jusqu’au prochain candidat ou au tour du titre ; « Changer de partenaire » et « Chanter seul » ensuite', async () => {
  const row = (fromId, fromName, table, level, at) => ({ open: true, fromId, fromName, fromLabel: `${fromName} · ${table}`, entryId: 'e1',
    song: { title: 'Mon titre' }, level, at });
  const stateWith = (requests, extra = {}) => {
    const state = baseState(extra);
    state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
    state.tablePeople[0].joinRequests = requests;
    return state;
  };
  const three = [row('max', 'Max', 'Table 2', 1, 1000), row('zoe', 'Zoé', 'Table 3', 3, 2000), row('gus', 'Gus', 'Table 4', 3, 3000)];
  const page = await open({ state: stateWith(three), respond: (url, body, self) => {
    const alice = self.state.tablePeople[0];
    if (url === '/api/table/duet/join/answer' && !body.accept) alice.joinRequests = alice.joinRequests.filter(item => item.fromId !== body.fromId);
    if (url === '/api/table/duet/join/answer' && body.accept) {
      alice.songs[0].duet = { state: 'accepted', kind: 'duo', partnerName: 'Zoé', call: true, excludedNames: ['Max'] };
      alice.joinRequests = [];
    }
    return undefined;
  } });
  const choices = () => page.node('attentionChoices').querySelectorAll('button').map(button => [button.textContent, button.dataset.attn, button.dataset.from]);
  assert.equal(page.node('attention').hidden, false, 'la fenêtre s’ouvre');
  assert.equal(page.node('attentionTitle').textContent, '3 personnes veulent chanter « Mon titre » avec Alice');
  assert.equal(page.node('attentionText').textContent, 'Choisis le partenaire d’Alice avant son passage : sinon, la personne qui connaît le mieux la chanson est prise, parmi celles qui peuvent chanter à ce moment-là.');
  assert.deepEqual(choices(), [['Zoé · Table 3 ★★★', 'pick', 'zoe'], ['Gus · Table 4 ★★★', 'pick', 'gus'],
    ['Max · Table 2 ★☆☆', 'pick', 'max'], ['Plus tard', 'later', undefined]], 'du niveau le plus haut au plus bas, puis par arrivée');
  assert.ok(page.node('attentionChoices').querySelectorAll('[data-attn="pick"]').every(button => button.getAttribute('aria-label') == null),
    'chaque bouton nommé par son texte visible');
  assert.deepEqual(page.node('attentionChoices').querySelectorAll('[data-attn="pick"] .stars').map(stars => [stars.getAttribute('role'), stars.getAttribute('aria-label')]),
    [['img', 'connaît : Beaucoup'], ['img', 'connaît : Beaucoup'], ['img', 'connaît : Un peu']], 'les étoiles se lisent en mots');
  assert.deepEqual(page.posts.filter(([url]) => url === '/api/table/duet/seen').map(([, body]) => body.fromId).sort(), ['gus', 'max', 'zoe'],
    'chaque candidature vue une fois');
  // « Plus tard » : la fenêtre se ferme ; « Ma table » garde les candidatures, dans le même ordre.
  await page.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(page.node('attention').hidden, true);
  const card = () => page.find('peopleList', '[data-person-card="alice"]');
  assert.match(card().textContent, /3 candidatures pour « Mon titre »/);
  assert.deepEqual(card().querySelectorAll('.applicants li').map(item => item.querySelector('span').textContent),
    ['Zoé · Table 3 ★★★', 'Gus · Table 4 ★★★', 'Max · Table 2 ★☆☆']);
  // Remise à plus tard : ni une minute, ni une demi-heure plus tard, tant que rien ne change.
  await later(60000 + 1000, () => page.poll());
  await later(30 * 60000, () => page.poll());
  assert.equal(page.node('attention').hidden, true, 'pas de retour à la minute');
  // « Refuser » écarte le candidat de l'appel pour de bon : la page demande
  // confirmation, en le nommant, avant d'envoyer (relecture de 281cf3b).
  const refusals = () => page.posts.filter(([url, body]) => url === '/api/table/duet/join/answer' && body.accept === false).length;
  await page.tap(card(), '[data-join-answer="no"][data-join-from="max"]');
  assert.equal(refusals(), 0, 'rien ne part avant la confirmation');
  assert.equal(page.node('attentionTitle').textContent, 'Refuser Max · Table 2 pour « Mon titre »\u00a0?', 'nommé avec sa table, comme la liste');
  assert.equal(page.node('attentionText').textContent, 'Max ne verra plus cet appel et ne pourra plus y postuler.');
  assert.deepEqual(page.node('attentionChoices').querySelectorAll('button').map(button => button.textContent), ['Oui, refuser', 'Annuler']);
  assert.ok(page.document.activeElement === page.find('attentionChoices', '[data-attn="cancel"]'), 'le focus sur « Annuler » : le refus est sans retour');
  await page.tap('attentionChoices', '[data-attn="cancel"]');
  assert.equal(refusals(), 0, 'annulée : rien d’envoyé');
  assert.equal(page.node('attention').hidden, true, 'annulée : la fenêtre remise à plus tard ne revient pas');
  await page.tap(card(), '[data-join-answer="no"][data-join-from="max"]');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.equal(refusals(), 1);
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join/answer', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1', fromId: 'max', accept: false }]);
  assert.equal(page.toast().text, 'Candidature refusée.');
  assert.equal(page.node('attention').hidden, true, 'un candidat de moins ne rouvre pas la fenêtre');
  // Un nouveau candidat : la fenêtre revient, même remise à plus tard.
  page.state.tablePeople[0].joinRequests = [...page.state.tablePeople[0].joinRequests, row('ana', 'Ana', 'Table 5', 2, 4000)];
  await page.poll();
  assert.equal(page.node('attention').hidden, false, 'un candidat de plus la fait revenir');
  assert.deepEqual(choices().map(([text]) => text), ['Zoé · Table 3 ★★★', 'Gus · Table 4 ★★★', 'Ana · Table 5 ★★☆', 'Plus tard']);
  // Remise à plus tard de nouveau : elle revient quand le titre devient le
  // prochain envoyé à KaraFun, une fois ; pas pour un autre titre.
  await page.tap('attentionChoices', '[data-attn="later"]');
  const line = (entryId, extra = {}) => ({ source: 'helper', id: 'alice', ids: ['alice'], name: 'Alice', pos: 1, title: 'Mon titre',
    song: { entryId, songId: 1, title: 'Mon titre', duet: { state: 'open', kind: 'duo' } }, ...extra });
  page.state.queue = [{ ...line('k1'), source: 'karafun' }, line('x9', { id: 'max', ids: ['max'], name: 'Max' }), line('e1')];
  await page.poll();
  assert.equal(page.node('attention').hidden, true, 'un autre titre part avant : elle attend');
  page.state.queue = [{ ...line('k1'), source: 'karafun' }, line('e1'), line('x9', { id: 'max', ids: ['max'], name: 'Max' })];
  await page.poll();
  assert.equal(page.node('attention').hidden, false, 'le titre part au prochain envoi : elle revient');
  await page.tap('attentionChoices', '[data-attn="later"]');
  await page.poll();
  assert.equal(page.node('attention').hidden, true, 'remise à plus tard une seconde fois : elle reste fermée');
  assert.equal(page.node('navTableBadge').textContent, '1', 'la pastille de « Ma table » la garde');
  // Confirmation périmée (relecture de e375fe2) : Ana retire sa candidature
  // pendant que la confirmation de son refus est ouverte ; à la mise à jour,
  // elle se ferme avec un mot, sans rien envoyer.
  const anaRefuse = card().querySelector('[data-join-answer="no"][data-join-from="ana"]');
  anaRefuse.focus();
  await page.click(anaRefuse);
  assert.equal(page.node('attentionTitle').textContent, 'Refuser Ana · Table 5 pour « Mon titre »\u00a0?');
  page.state.tablePeople[0].joinRequests = page.state.tablePeople[0].joinRequests.filter(item => item.fromId !== 'ana');
  await page.poll();
  assert.equal(page.node('attention').hidden, true, 'la confirmation périmée se ferme');
  assert.equal(page.toast().text, 'Cette candidature n’est plus en attente.');
  assert.equal(refusals(), 1, 'rien d’envoyé pour Ana');
  // Ana partie : le focus va à la première action de la fiche, pas au
  // « Refuser » d'une autre candidature, sans faire défiler la page
  // (relecture de 4c6c2af).
  assert.ok(page.document.activeElement === card().querySelector('.person-actions button'), 'Ana partie : la première action de la fiche');
  assert.equal(page.document.activeElement.focusOptions?.preventScroll, true, 'sans faire défiler la page');
  await page.tap(card(), '[data-join-answer="yes"][data-join-from="zoe"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join/answer', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1', fromId: 'zoe', accept: true }]);
  assert.equal(page.node('attention').hidden, true);
  assert.equal(page.toast().text, 'Duo avec Zoé.', 'les autres candidats ne sont pas prévenus');
  page.state.queue = [];
  await page.poll();
  // Duo né de l'appel : « Changer de partenaire » demande confirmation, en
  // nommant Zoé et Max, refusé plus tôt, puis rouvre l'appel à toute la salle,
  // sauf à eux deux ; « Chanter seul » l'annule.
  assert.match(card().textContent, /duo avec Zoé/);
  const change = page.find('peopleList', '[data-duet-reopen="e1"]');
  assert.deepEqual([visibleText(change), change.getAttribute('aria-label')], ['Changer de partenaire', 'Changer de partenaire pour Mon titre']);
  await page.tap('peopleList', '[data-duet-reopen="e1"]');
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/open/reopen'), 'rien ne part avant la confirmation');
  assert.equal(page.node('attentionTitle').textContent, 'Changer de partenaire pour « Mon titre »\u00a0?');
  assert.equal(page.node('attentionText').textContent, 'Toute la salle pourra postuler, sauf Zoé et Max, et Alice choisira avec qui chanter.');
  assert.deepEqual(page.node('attentionChoices').querySelectorAll('button').map(button => button.textContent), ['Oui, changer', 'Annuler']);
  await page.tap('attentionChoices', '[data-attn="cancel"]');
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/open/reopen'), 'annulée : rien d’envoyé');
  await page.tap('peopleList', '[data-duet-reopen="e1"]');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open/reopen', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1' }]);
  assert.equal(page.toast().text, 'Duo ouvert : toute la salle peut postuler pour chanter avec Alice.');
  await page.tap('peopleList', '[data-duet-cancel="e1"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/cancel', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1' }]);
  assert.equal(page.toast().text, 'Duo annulé.');
  // Choisi depuis la fenêtre : même message que « Ma table ».
  const fromPopup = await open({ state: stateWith(three.slice(0, 1)) });
  await fromPopup.tap('attentionChoices', '[data-attn="pick"][data-from="max"]');
  assert.equal(fromPopup.toast().text, 'Duo avec Max.');
  // QR individuel : « Changer de partenaire » parle à la personne ; « Duos
  // uniquement » : le titre attendra son nouveau partenaire.
  const paired = (extra = {}, excludedNames = null) => {
    const state = baseState(extra);
    state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi',
      duet: { state: 'accepted', kind: 'duo', partnerName: 'Zoé', call: true, ...(excludedNames ? { excludedNames } : {}) } }];
    return state;
  };
  const mine = await open({ state: paired({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 2 } }) });
  await mine.tap('peopleList', '[data-duet-reopen="e1"]');
  assert.equal(mine.node('attentionText').textContent, 'Toute la salle pourra postuler, sauf Zoé, et tu choisiras avec qui tu chantes.');
  const held = await open({ state: paired({ rules: { duoOnly: true } }) });
  await held.tap('peopleList', '[data-duet-reopen="e1"]');
  assert.equal(held.node('attentionText').textContent,
    'Toute la salle pourra postuler, sauf Zoé, et Alice choisira avec qui chanter. Ce soir, le bar ne prend que des duos : ce titre attendra un partenaire pour passer.');
  const heldEnglish = await open({ state: paired({ rules: { duoOnly: true } }), languages: ['en'] });
  await heldEnglish.tap('peopleList', '[data-duet-reopen="e1"]');
  assert.equal(heldEnglish.node('attentionTitle').textContent, 'Change partner for “Mon titre”?');
  assert.equal(heldEnglish.node('attentionText').textContent,
    'Anyone in the room can apply except Zoé, and Alice will choose who to sing with. Tonight the bar only takes duets: this song will wait for a partner before it goes up.');
  assert.deepEqual(heldEnglish.node('attentionChoices').querySelectorAll('button').map(button => button.textContent), ['Yes, change', 'Cancel']);
  await heldEnglish.tap('attentionChoices', '[data-attn="yes"]');
  assert.equal(heldEnglish.toast().text, 'Open duet: anyone in the room can apply to sing with Alice.');
  // En anglais : la confirmation nomme toutes les personnes écartées, et celle
  // du refus d'un candidat.
  const listed = await open({ state: paired({}, ['Max', 'Gus']), languages: ['en'] });
  await listed.tap('peopleList', '[data-duet-reopen="e1"]');
  assert.equal(listed.node('attentionText').textContent, 'Anyone in the room can apply except Zoé, Max and Gus, and Alice will choose who to sing with.');
  // Partenaire et personne écartée du même prénom : tous deux avec leur table
  // (relecture de 4c6c2af).
  const twins = paired({}, ['Léa · Table 3']);
  Object.assign(twins.tablePeople[0].songs[0].duet, { partnerName: 'Léa', partnerLabel: 'Léa · Table 2' });
  const namesakes = await open({ state: twins });
  await namesakes.tap('peopleList', '[data-duet-reopen="e1"]');
  assert.equal(namesakes.node('attentionText').textContent, 'Toute la salle pourra postuler, sauf Léa · Table 2 et Léa · Table 3, et Alice choisira avec qui chanter.');
  const declineEnglish = await open({ state: stateWith(three.slice(0, 1)), languages: ['en'] });
  await declineEnglish.tap('attentionChoices', '[data-attn="later"]');
  await declineEnglish.tap(declineEnglish.find('peopleList', '[data-person-card="alice"]'), '[data-join-answer="no"][data-join-from="max"]');
  assert.equal(declineEnglish.node('attentionTitle').textContent, 'Decline Max · Table 2 for “Mon titre”?');
  assert.equal(declineEnglish.node('attentionText').textContent, 'Max will no longer see this call and can’t apply to it again.');
  assert.deepEqual(declineEnglish.node('attentionChoices').querySelectorAll('button').map(button => button.textContent), ['Yes, decline', 'Cancel']);
  await declineEnglish.tap('attentionChoices', '[data-attn="yes"]');
  assert.deepEqual(declineEnglish.posts.at(-1), ['/api/table/duet/join/answer', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1', fromId: 'max', accept: false }]);
  assert.equal(declineEnglish.toast().text, 'Application declined.');
  // QR individuel, « Duos uniquement », en anglais.
  const solo = await open({ state: stateWith(three.slice(0, 1), { table: { id: 'Comptoir', name: 'En solo', individual: true, count: 2 } }) });
  assert.equal(solo.node('attentionTitle').textContent, '1 personne veut chanter « Mon titre » avec Alice');
  assert.equal(solo.node('attentionText').textContent, 'Choisis ton partenaire avant ton passage : sinon, la personne qui connaît le mieux la chanson est prise, parmi celles qui peuvent chanter à ce moment-là.');
  const strict = await open({ state: stateWith(three.slice(0, 1), { rules: { duoOnly: true } }) });
  assert.equal(strict.node('attentionText').textContent, 'Ce soir, le bar ne prend que des duos : le titre d’Alice passe une fois son partenaire choisi.');
  // Personne n'y est choisi d'office et le titre attend hors de la file, ses
  // titres suivants derrière lui : remise à plus tard, la fenêtre revient
  // dans dix minutes (relecture, passe 12 : douze heures sans rappel).
  assert.equal(strict.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard (10 min)');
  await strict.tap('attentionChoices', '[data-attn="later"]');
  const calm = strict.vibrations.length;
  await later(9 * 60000, () => strict.poll());
  assert.equal(strict.node('attention').hidden, true, 'pas avant dix minutes');
  await later(10 * 60000 + 1000, () => strict.poll());
  assert.equal(strict.node('attention').hidden, false, 'de retour au bout de dix minutes');
  assert.deepEqual(strict.vibrations.slice(calm), [ACTION_BUZZ], 'en sonnant (relecture de f33419d)');
  // « Plus tard » d'une soirée ordinaire, sur la même page : douze heures,
  // puis la fenêtre revient en sonnant (relecture de f33419d).
  const ordinary = await open({ state: stateWith(three.slice(0, 1)) });
  await ordinary.tap('attentionChoices', '[data-attn="later"]');
  const still = ordinary.vibrations.length;
  await later(12 * 3600000 - 60000, () => ordinary.poll());
  assert.equal(ordinary.node('attention').hidden, true, 'pas avant douze heures');
  await later(12 * 3600000 + 1000, () => ordinary.poll());
  assert.equal(ordinary.node('attention').hidden, false, 'de retour au bout de douze heures');
  assert.equal(ordinary.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard');
  assert.deepEqual(ordinary.vibrations.slice(still), [ACTION_BUZZ], 'en sonnant');
  // « Plus tard » d'une soirée ordinaire (douze heures), puis « Duos
  // uniquement » allumé par le bar : le titre attend désormais hors de la
  // file, la fenêtre revient aussitôt, avec « Plus tard (10 min) » ; coupé de
  // nouveau, la remise à plus tard ordinaire tient encore (relecture, passe
  // 12 : cachée jusqu'au candidat suivant).
  const switched = await open({ state: stateWith(three.slice(0, 1)) });
  await switched.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(switched.node('attention').hidden, true, 'remise à plus tard');
  const quiet = switched.vibrations.length;
  switched.state.rules = { duoOnly: true };
  await switched.poll();
  assert.equal(switched.node('attention').hidden, false, '« Duos uniquement » allumé : la fenêtre revient');
  // Le motif, pas le nombre : le message « Duos uniquement » vibre aussi,
  // brièvement (relecture de 0074278).
  assert.deepEqual(switched.vibrations.slice(quiet), [ACTION_BUZZ], 'en sonnant, comme une demande qui revient');
  assert.equal(switched.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard (10 min)');
  switched.state.rules = {};
  await switched.poll();
  assert.equal(switched.node('attention').hidden, true, 'coupé : la remise à plus tard ordinaire tient');
  // Fenêtre ouverte quand le bar coupe « Duos uniquement » : redessinée, son
  // « Plus tard » suit la règle du moment (relecture, passe 12 : libellé de
  // l'ancienne règle, remise à plus tard de la nouvelle).
  const open10 = await open({ state: stateWith(three.slice(0, 1), { rules: { duoOnly: true } }) });
  assert.equal(open10.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard (10 min)');
  open10.state.rules = {};
  await open10.poll();
  assert.equal(open10.node('attention').hidden, false);
  assert.equal(open10.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard', 'coupé : plus de dix minutes');
  assert.equal(open10.node('attentionText').textContent, 'Choisis le partenaire d’Alice avant son passage : sinon, la personne qui connaît le mieux la chanson est prise, parmi celles qui peuvent chanter à ce moment-là.');
  const english = await open({ state: stateWith(three), languages: ['en'] });
  assert.equal(english.node('attentionTitle').textContent, '3 people want to sing “Mon titre” with Alice');
  assert.equal(english.node('attentionText').textContent, 'Choose Alice’s partner before their turn: otherwise, the person who knows the song best is picked, among those who can sing at that point.');
  assert.deepEqual(english.node('attentionChoices').querySelectorAll('button').map(button => button.textContent),
    ['Zoé · Table 3 ★★★', 'Gus · Table 4 ★★★', 'Max · Table 2 ★☆☆', 'Later']);
  assert.equal(english.find('attentionChoices', '[data-from="max"] .stars').getAttribute('aria-label'), 'knows it: A little');
});

// Relecture de e375fe2 : un prénom n'est unique qu'à sa table ; la
// confirmation du refus nomme la table, comme la liste. Un refus qui échoue
// alors que la candidature est encore affichée garde son message jusqu'à
// « Annuler ». Une demande « Duo ? » reçue se refuse toujours d'un appui.
test('candidatures : refus nommé avec sa table, refus en échec gardé jusqu’à « Annuler » ; « Duo ? » refusé d’un appui', async () => {
  const row = (fromId, table, level, at) => ({ open: true, fromId, fromName: 'Léa', fromLabel: `Léa · ${table}`, entryId: 'e1', song: { title: 'Mon titre' }, level, at });
  const state = baseState();
  state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
  state.tablePeople[0].joinRequests = [row('lea2', 'Table 2', 3, 1000), row('lea3', 'Table 3', 1, 2000)];
  const page = await open({ state, respond: url => url === '/api/table/duet/join/answer' ? reply(400, { error: 'Cette demande de duo n’est plus valable.' }) : undefined });
  await page.tap('attentionChoices', '[data-attn="later"]');
  // Focus rendu : la liste redessinée pendant la confirmation, « Annuler »
  // rend le focus au « Refuser » du même candidat (revue transversale).
  const refuse = () => page.find('peopleList', '[data-person-card="alice"]').querySelector('[data-join-answer="no"][data-join-from="lea3"]');
  const before = refuse();
  // Boutons nommés avec la table, comme la liste (relecture de 4c6c2af), et
  // avec le titre (relecture de 80e4e33).
  assert.equal(before.getAttribute('aria-label'), 'Refuser Léa · Table 3 pour « Mon titre »');
  assert.equal(page.find('peopleList', '[data-person-card="alice"]').querySelector('[data-join-answer="yes"][data-join-from="lea3"]').getAttribute('aria-label'), 'Choisir Léa · Table 3 pour « Mon titre »');
  before.focus();
  await page.click(before);
  assert.equal(page.node('attentionTitle').textContent, 'Refuser Léa · Table 3 pour « Mon titre »\u00a0?');
  await page.poll();
  assert.equal(page.document.contains(before), false, 'liste redessinée pendant la confirmation');
  assert.equal(page.node('attention').hidden, false, 'candidature toujours là : la confirmation reste');
  assert.ok(page.document.activeElement === page.find('attentionChoices', '[data-attn="cancel"]'), 'focus toujours sur « Annuler »');
  await page.tap('attentionChoices', '[data-attn="cancel"]');
  assert.ok(page.document.activeElement === refuse(), 'le focus revient au « Refuser » de Léa · Table 3');
  assert.equal(page.document.activeElement.focusOptions?.preventScroll, true, 'sans faire défiler la page');
  await page.click(refuse());
  assert.equal(page.node('attentionText').textContent, 'Léa ne verra plus cet appel et ne pourra plus y postuler.');
  await page.tap('attentionChoices', '[data-attn="yes"]');
  await page.poll();
  assert.equal(page.node('attention').hidden, false, 'candidature encore affichée : la confirmation reste');
  assert.equal(page.node('attentionError').textContent, 'Cette demande de duo n’est plus valable.');
  await page.tap('attentionChoices', '[data-attn="cancel"]');
  assert.equal(page.node('attention').hidden, true, '« Annuler » la ferme');
  const ask = baseState();
  ask.tablePeople[0].joinRequests = [{ entryId: 'e1', fromId: 'max', fromName: 'Max', song: { title: 'Mon titre' } }];
  const asked = await open({ state: ask });
  await asked.tap('attentionChoices', '[data-attn="later"]');
  await asked.tap(asked.find('peopleList', '[data-person-card="alice"]'), '[data-join-answer="no"][data-join-from="max"]');
  assert.deepEqual(asked.posts.filter(([url]) => url === '/api/table/duet/join/answer'),
    [['/api/table/duet/join/answer', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1', fromId: 'max', accept: false }]], 'part d’un appui');
  assert.equal(asked.node('attention').hidden, true, 'aucune confirmation');
  assert.equal(asked.toast().text, 'Demande refusée.');
  // Deux appels sur la même fiche, Léa · Table 3 candidate aux deux : la liste
  // redessinée pendant la confirmation, « Annuler » rend le focus au « Refuser »
  // de Léa sur le même titre, pas sur le premier venu (relecture de 4c6c2af).
  const two = baseState();
  two.tablePeople[0].songs = [
    { entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } },
    { entryId: 'e2', songId: 2, title: 'Autre titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
  two.tablePeople[0].joinRequests = [row('lea3', 'Table 3', 1, 2000), { ...row('lea3', 'Table 3', 2, 3000), entryId: 'e2', song: { title: 'Autre titre' } }];
  const both = await open({ state: two });
  for (let i = 0; i < 3 && !both.node('attention').hidden; i++) await both.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(both.node('attention').hidden, true);
  // La même candidate sur deux appels : ses boutons s'annoncent avec leur
  // titre, « Choisir » agissant d'un appui (relecture de 80e4e33).
  const names = answer => [...both.find('peopleList', '[data-person-card="alice"]').querySelectorAll(`[data-join-answer="${answer}"][data-join-from="lea3"]`)].map(node => node.getAttribute('aria-label'));
  assert.deepEqual(names('yes'), ['Choisir Léa · Table 3 pour « Mon titre »', 'Choisir Léa · Table 3 pour « Autre titre »']);
  assert.deepEqual(names('no'), ['Refuser Léa · Table 3 pour « Mon titre »', 'Refuser Léa · Table 3 pour « Autre titre »']);
  const second = () => both.find('peopleList', '[data-person-card="alice"]').querySelector('[data-join-answer="no"][data-join-from="lea3"][data-join-entry="e2"]');
  const used = second();
  used.focus();
  await both.click(used);
  assert.equal(both.node('attentionTitle').textContent, 'Refuser Léa · Table 3 pour « Autre titre » ?');
  await both.poll();
  assert.ok(!both.document.contains(used), 'liste redessinée pendant la confirmation');
  await both.tap('attentionChoices', '[data-attn="cancel"]');
  assert.ok(both.document.activeElement === second(), 'le focus revient au « Refuser » de Léa sur « Autre titre »');
  // Seul candidat refusé et confirmé, demande « Duo ? » de Bob sur un autre
  // titre : le focus va à la première action de la fiche, jamais au « Refuser »
  // de Bob, qui partirait d'un appui (relecture de 4c6c2af ; sonde QA C6).
  const mixed = baseState();
  mixed.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } },
    { entryId: 'e2', songId: 2, title: 'Autre titre', artist: 'Moi' }];
  mixed.tablePeople[0].joinRequests = [{ open: true, fromId: 'ana', fromName: 'Ana', fromLabel: 'Ana · Table 5', entryId: 'e1', song: { title: 'Mon titre' }, level: 2, at: 1000 },
    { entryId: 'e2', fromId: 'bob', fromName: 'Bob', song: { title: 'Autre titre' } }];
  const lone = await open({ state: mixed, respond: (url, body, self) => {
    if (url === '/api/table/duet/join/answer') self.state.tablePeople[0].joinRequests = self.state.tablePeople[0].joinRequests.filter(item => item.fromId !== body.fromId);
    return undefined;
  } });
  for (let i = 0; i < 3 && !lone.node('attention').hidden; i++) await lone.tap('attentionChoices', '[data-attn="later"]');
  const loneCard = () => lone.find('peopleList', '[data-person-card="alice"]');
  const anaRefuse = loneCard().querySelector('[data-join-answer="no"][data-join-from="ana"]');
  anaRefuse.focus();
  await lone.click(anaRefuse);
  await lone.tap('attentionChoices', '[data-attn="yes"]');
  assert.equal(lone.toast().text, 'Candidature refusée.');
  assert.equal(lone.node('attention').hidden, true);
  assert.ok(lone.document.activeElement !== loneCard().querySelector('[data-join-answer="no"][data-join-from="bob"]'), 'jamais le « Refuser » de Bob');
  assert.ok(lone.document.activeElement === loneCard().querySelector('.person-actions button'), 'la première action de la fiche');
  // Gestion d'Alice passée sur un autre téléphone pendant la confirmation :
  // elle se ferme sans mot, et le message du transfert reste ; rien ne part
  // (relecture de 4c6c2af).
  const moved = baseState();
  moved.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
  moved.tablePeople[0].joinRequests = [row('lea3', 'Table 3', 1, 2000)];
  const handed = await open({ state: moved, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a' }) } });
  await handed.tap('attentionChoices', '[data-attn="later"]');
  await handed.tap(handed.find('peopleList', '[data-person-card="alice"]'), '[data-join-answer="no"][data-join-from="lea3"]');
  assert.equal(handed.node('attention').hidden, false);
  handed.state.managedIds = [];
  await handed.poll();
  assert.equal(handed.node('attention').hidden, true, 'la confirmation se ferme');
  assert.equal(handed.toast().text, 'La gestion d’Alice est passée sur un autre téléphone.', 'le message du transfert reste');
  assert.equal(handed.posts.filter(([url]) => url === '/api/table/duet/join/answer').length, 0, 'rien d’envoyé');
  // Refus en cours d'envoi, candidature disparue entre-temps : la confirmation
  // reste jusqu'à la réponse (exemption de l'envoi, relecture de 4c6c2af).
  let release;
  const busy = baseState();
  busy.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
  busy.tablePeople[0].joinRequests = [row('lea3', 'Table 3', 1, 2000)];
  const sending = await open({ state: busy, respond: url => url === '/api/table/duet/join/answer' ? new Promise(resolve => { release = () => resolve({ ok: true }); }) : undefined });
  await sending.tap('attentionChoices', '[data-attn="later"]');
  await sending.tap(sending.find('peopleList', '[data-person-card="alice"]'), '[data-join-answer="no"][data-join-from="lea3"]');
  await sending.tap('attentionChoices', '[data-attn="yes"]');
  sending.state.tablePeople[0].joinRequests = [];
  await sending.poll();
  assert.equal(sending.node('attention').hidden, false, 'pendant l’envoi, la confirmation reste');
  release();
  await sending.settle();
  assert.equal(sending.toast().text, 'Candidature refusée.');
});

// Relecture de 80e4e33 : la confirmation du refus se ferme au relevé même qui
// annonce le transfert d'une autre personne du téléphone ; le message du
// transfert garde sa place, suivi du mot de la confirmation, au lieu d'être
// écrasé par lui.
test('candidatures : confirmation du refus fermée au relevé qui annonce le transfert d’une autre personne, le message du transfert puis le mot', async () => {
  const state = baseState();
  state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
  state.tablePeople[0].joinRequests = [{ open: true, fromId: 'lea3', fromName: 'Léa', fromLabel: 'Léa · Table 3', entryId: 'e1', song: { title: 'Mon titre' }, level: 1, at: 2000 }];
  state.tablePeople.push(person('bob', 'Bob'));
  state.managedIds = ['alice', 'bob'];
  const page = await open({ state, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) } });
  await page.tap('attentionChoices', '[data-attn="later"]');
  await page.tap(page.find('peopleList', '[data-person-card="alice"]'), '[data-join-answer="no"][data-join-from="lea3"]');
  assert.equal(page.node('attention').hidden, false);
  // Au même relevé : la gestion de Bob passe sur un autre téléphone et la
  // candidature de Léa disparaît.
  page.state.managedIds = ['alice'];
  page.state.tablePeople[0].joinRequests = [];
  await page.poll();
  assert.equal(page.node('attention').hidden, true, 'la confirmation se ferme');
  assert.equal(page.toast().text, 'La gestion de Bob est passée sur un autre téléphone. Cette candidature n’est plus en attente.');
  assert.equal(page.posts.filter(([url]) => url === '/api/table/duet/join/answer').length, 0, 'rien d’envoyé');
});

// Relecture de 80e4e33 : l'auteur marqué parti reste géré par ce téléphone
// (`managedIds`, pas `managedPeople`) ; la confirmation se ferme avec son mot.
test('candidatures : auteur marqué parti pendant la confirmation du refus, fermée avec un mot', async () => {
  const state = baseState();
  state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
  state.tablePeople[0].joinRequests = [{ open: true, fromId: 'lea3', fromName: 'Léa', fromLabel: 'Léa · Table 3', entryId: 'e1', song: { title: 'Mon titre' }, level: 1, at: 2000 }];
  const page = await open({ state });
  await page.tap('attentionChoices', '[data-attn="later"]');
  await page.tap(page.find('peopleList', '[data-person-card="alice"]'), '[data-join-answer="no"][data-join-from="lea3"]');
  assert.equal(page.node('attention').hidden, false);
  Object.assign(page.state.tablePeople[0], { active: false, joinRequests: [] });
  await page.poll();
  assert.equal(page.node('attention').hidden, true, 'la confirmation se ferme');
  assert.equal(page.toast().text, 'Cette candidature n’est plus en attente.');
});

// Relecture (passe 12) : la fenêtre des candidats remise à plus tard quand
// son titre est déjà le prochain envoyé ne revient pas quand il est repoussé
// (« Pas prêt », un titre placé devant), ni quand l'onglet est rechargé, même
// après le retrait du candidat le plus récent ; ouverte, elle ne sonne pas
// de nouveau quand son titre est repoussé.
test('candidatures : « Plus tard » tient quand le titre est repoussé ou l’onglet rechargé, même après un retrait ; ouverte, pas de sonnerie au recul', async () => {
  const row = (fromId, fromName, level, at) => ({ open: true, fromId, fromName, fromLabel: `${fromName} · Table 2`, entryId: 'e1',
    song: { title: 'Mon titre' }, level, at });
  const line = (entryId, extra = {}) => ({ source: 'helper', id: 'alice', ids: ['alice'], name: 'Alice', pos: 1, title: 'Mon titre',
    song: { entryId, songId: 1, title: 'Mon titre', duet: { state: 'open', kind: 'duo' } }, ...extra });
  const other = line('x9', { id: 'max', ids: ['max'], name: 'Max' });
  const stateWith = (queue, requests = [row('zoe', 'Zoé', 3, 1000), row('gus', 'Gus', 2, 2000)]) => {
    const state = baseState({ queue });
    state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
    state.tablePeople[0].joinRequests = requests;
    return state;
  };
  const session = sessionMap();
  const page = await open({ state: stateWith([line('e1'), other]), session });
  assert.equal(page.node('attention').hidden, false, 'le titre est déjà le prochain : la fenêtre s’ouvre');
  const rung = page.vibrations.length;
  await page.tap('attentionChoices', '[data-attn="later"]');
  page.state.queue = [other, line('e1')];
  await page.poll();
  assert.equal(page.node('attention').hidden, true, 'titre repoussé : elle ne revient pas');
  page.state.queue = [line('e1'), other];
  await page.poll();
  assert.equal(page.node('attention').hidden, true, 'de nouveau le prochain : déjà remise à plus tard à ce moment-là');
  // Gus, le candidat le plus récent, se retire ; l'onglet est rechargé, le titre repoussé.
  page.state.tablePeople[0].joinRequests = [row('zoe', 'Zoé', 3, 1000)];
  await page.poll();
  assert.equal(page.node('attention').hidden, true, 'un candidat de moins ne la rouvre pas');
  assert.equal(page.vibrations.length, rung, 'aucune sonnerie de plus');
  const reloaded = await open({ state: stateWith([other, line('e1')], [row('zoe', 'Zoé', 3, 1000)]), session });
  assert.equal(reloaded.node('attention').hidden, true, 'onglet rechargé : toujours remise à plus tard');
  assert.deepEqual(reloaded.vibrations, []);
  // Un nouveau candidat la fait revenir, même après le rechargement.
  reloaded.state.tablePeople[0].joinRequests = [row('zoe', 'Zoé', 3, 1000), row('ana', 'Ana', 1, 3000)];
  await reloaded.poll();
  assert.equal(reloaded.node('attention').hidden, false, 'un candidat de plus');
  // Fenêtre ouverte : elle sonne quand son titre devient le prochain, pas quand il est repoussé.
  const shown = await open({ state: stateWith([other, line('e1')]) });
  shown.state.queue = [line('e1'), other];
  await shown.poll();
  const atNext = shown.vibrations.length;
  shown.state.queue = [other, line('e1')];
  await shown.poll();
  assert.equal(shown.node('attention').hidden, false);
  assert.equal(shown.vibrations.length, atNext, 'titre repoussé : pas de nouvelle sonnerie');
  // Remise à plus tard, revenue quand son titre devient le prochain, sans
  // réponse, puis titre repoussé : l'onglet rechargé la garde ouverte. La
  // mémoire des candidats est gardée dès qu'elle change, pas seulement au
  // prochain geste (relecture, passe 12 : rechargée, elle reprenait la clé
  // déjà remise à plus tard).
  const kept = sessionMap();
  const back = await open({ state: stateWith([other, line('e1')]), session: kept });
  await back.tap('attentionChoices', '[data-attn="later"]');
  back.state.queue = [line('e1'), other];
  await back.poll();
  assert.equal(back.node('attention').hidden, false, 'prochain envoyé : elle revient');
  back.state.queue = [other, line('e1')];
  await back.poll();
  assert.equal(back.node('attention').hidden, false, 'repoussé : toujours ouverte');
  const backReloaded = await open({ state: stateWith([other, line('e1')]), session: kept });
  assert.equal(backReloaded.node('attention').hidden, false, 'onglet rechargé : toujours ouverte');
});

// Fenêtre des candidats d'Alice (un candidat), avec les règles du bar données.
const pickState = (rules = {}) => {
  const state = baseState({ rules });
  state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
  state.tablePeople[0].joinRequests = [{ open: true, fromId: 'max', fromName: 'Max', fromLabel: 'Max · Table 2', entryId: 'e1',
    song: { title: 'Mon titre' }, level: 1, at: 1000 }];
  return state;
};

// Relecture (passe 12) : « Duos uniquement » fait partie de la clé de la
// fenêtre des candidats (`:duo`), pas de son annonce. Le bar qui bascule ce
// mode la redessine avec le « Plus tard » de la règle du moment, sans la
// refaire sonner ni vibrer : chaque bascule la signalait comme une nouvelle
// demande, et une page cachée recevait une deuxième notification.
test('candidatures : « Duos uniquement » basculé par le bar, la fenêtre ouverte est redessinée sans sonner de nouveau', async () => {
  const page = await open({ state: pickState({ duoOnly: true }) });
  assert.equal(page.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard (10 min)');
  // Le motif, pas le nombre : le message « Duos uniquement » vibre aussi,
  // brièvement (relecture de f33419d).
  assert.deepEqual(page.vibrations, [ACTION_BUZZ], 'la fenêtre a sonné à son arrivée');
  const rung = page.vibrations.length;
  page.state.rules = {};
  await page.poll();
  assert.equal(page.node('attention').hidden, false);
  assert.equal(page.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard', 'coupé : redessinée');
  assert.equal(page.vibrations.length, rung, 'coupé : la même demande ne vibre pas deux fois');
  page.state.rules = { duoOnly: true };
  await page.poll();
  assert.equal(page.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard (10 min)', 'rallumé : redessinée');
  assert.equal(page.vibrations.length, rung, 'rallumé : pas de nouvelle vibration');
  // Page cachée : aucune seconde notification ; avec `renotify`, elle
  // sonnerait de nouveau (relecture de f33419d).
  const alerts = { hidden: true, notification: { permission: 'granted' }, storage: { kfAlerts: '1' } };
  for (const worker of [false, true]) {
    const hidden = await open({ ...alerts, ...(worker ? { secure: true, serviceWorker: 'active' } : {}), state: pickState({ duoOnly: true }) });
    await hidden.settle();
    hidden.state.rules = {};
    await hidden.poll();
    hidden.state.rules = { duoOnly: true };
    await hidden.poll();
    assert.deepEqual(hidden.notifications.map(n => n.tag), ['pick:alice:e1-1'],
      `${worker ? 'service worker' : 'notification de la page'} : l’arrivée seulement, rien aux deux bascules`);
  }
});

// Relecture (passe 12) : « Plus tard (10 min) » en « Duos uniquement » tient
// jusqu'à son terme quand le bar coupe ce mode (la fenêtre revenait aussitôt,
// en sonnant), puis la fenêtre revient avec le « Plus tard » d'une soirée
// ordinaire. Rechargé, l'onglet garde la même remise à plus tard.
test('candidatures : « Plus tard (10 min) » tient quand le bar coupe « Duos uniquement » ou que l’onglet est rechargé', async () => {
  const relaxed = await open({ state: pickState({ duoOnly: true }) });
  await relaxed.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(relaxed.node('attention').hidden, true, 'remise à plus tard');
  relaxed.state.rules = {};
  await relaxed.poll();
  assert.equal(relaxed.node('attention').hidden, true, 'coupé : la remise à plus tard de dix minutes tient');
  await later(10 * 60000 + 1000, () => relaxed.poll());
  assert.equal(relaxed.node('attention').hidden, false, 'de retour au bout de dix minutes');
  assert.equal(relaxed.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard');
  const kept = sessionMap();
  await (await open({ state: pickState({ duoOnly: true }), session: kept })).tap('attentionChoices', '[data-attn="later"]');
  const reloaded = await open({ state: pickState({ duoOnly: true }), session: kept });
  assert.equal(reloaded.node('attention').hidden, true, 'onglet rechargé : toujours remise à plus tard');
  await later(10 * 60000 + 1000, () => reloaded.poll());
  assert.equal(reloaded.node('attention').hidden, false, 'de retour au bout de dix minutes');
});

// Relecture de 0074278 : coupé puis rallumé par le bar avant son terme, le
// « Plus tard (10 min) » tient jusqu'au bout, sans sonner.
test('candidatures : « Plus tard (10 min) » tient quand le bar coupe puis rallume « Duos uniquement »', async () => {
  const bounce = await open({ state: pickState({ duoOnly: true }) });
  await bounce.tap('attentionChoices', '[data-attn="later"]');
  const rung = bounce.vibrations.length;
  bounce.state.rules = {};
  await bounce.poll();
  bounce.state.rules = { duoOnly: true };
  await later(5 * 60000, () => bounce.poll());
  assert.equal(bounce.node('attention').hidden, true, 'coupé puis rallumé : la remise à plus tard tient');
  assert.equal(bounce.vibrations.length, rung, 'sans sonner');
  await later(10 * 60000 + 1000, () => bounce.poll());
  assert.equal(bounce.node('attention').hidden, false, 'de retour au bout de dix minutes');
  assert.equal(bounce.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard (10 min)');
});

// Relecture de 0074278 : la moitié « rechargement » de l'essai précédent
// rechargeait avec « Duos uniquement » encore allumé. Coupé par le bar puis
// l'onglet rechargé, le « Plus tard (10 min) » tient aussi, sans sonner.
test('candidatures : « Plus tard (10 min) » tient quand le bar coupe « Duos uniquement » puis que l’onglet est rechargé', async () => {
  const kept = sessionMap();
  await (await open({ state: pickState({ duoOnly: true }), session: kept })).tap('attentionChoices', '[data-attn="later"]');
  const cut = await open({ state: pickState(), session: kept });
  assert.equal(cut.node('attention').hidden, true, 'coupé, onglet rechargé : toujours remise à plus tard');
  assert.deepEqual(cut.vibrations, [], 'sans sonner');
  await later(10 * 60000 + 1000, () => cut.poll());
  assert.equal(cut.node('attention').hidden, false, 'de retour au bout de dix minutes');
  assert.equal(cut.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard');
  // L'inverse (relecture de f33419d) : « Plus tard » d'une soirée ordinaire,
  // puis « Duos uniquement » allumé et l'onglet rechargé : le titre attend
  // désormais le choix de son auteur, la fenêtre revient dès le chargement.
  const ordinary = sessionMap();
  await (await open({ state: pickState(), session: ordinary })).tap('attentionChoices', '[data-attn="later"]');
  const on = await open({ state: pickState({ duoOnly: true }), session: ordinary });
  assert.equal(on.node('attention').hidden, false, 'allumé, onglet rechargé : la fenêtre revient');
  assert.equal(on.find('attentionChoices', '[data-attn="later"]').textContent, 'Plus tard (10 min)');
  assert.deepEqual(on.vibrations, [ACTION_BUZZ], 'en sonnant');
});

// Relecture de 0074278 : la fenêtre des candidats qui revient (remise à plus
// tard puis « Duos uniquement » allumé par le bar, ou terme des dix minutes)
// reprend l'étiquette de sa première notification, une seule par fenêtre dans
// le volet. Sans `renotify`, la notification encore affichée était remplacée
// sans son ni vibration, et une page cachée ne vibre pas.
test('candidatures : remise à plus tard, la fenêtre revient en alertant sur une page cachée, sous l’étiquette de sa première notification', async () => {
  const alerts = { hidden: true, notification: { permission: 'granted' }, storage: { kfAlerts: '1' } };
  for (const worker of [false, true]) {
    const page = await open({ ...alerts, ...(worker ? { secure: true, serviceWorker: 'active' } : {}), state: pickState() });
    const hide = async hidden => { page.document.hidden = hidden; page.dispatch(page.document, 'visibilitychange'); await page.settle(); };
    // Arrivée, téléphone verrouillé ; ouvert depuis les applications récentes
    // (la notification reste dans le volet), remis à plus tard, reverrouillé.
    await page.settle();
    await hide(false);
    await page.tap('attentionChoices', '[data-attn="later"]');
    await hide(true);
    page.state.rules = { duoOnly: true };
    await page.poll();
    // De nouveau remis à plus tard (dix minutes), puis revenu à leur terme.
    await hide(false);
    await page.tap('attentionChoices', '[data-attn="later"]');
    await hide(true);
    await later(10 * 60000 + 1000, () => page.poll());
    const tag = 'pick:alice:e1-1';
    assert.deepEqual(page.notifications.map(n => [n.tag, n.renotify, !!n.worker]), [[tag, true, worker], [tag, true, worker], [tag, true, worker]],
      `${worker ? 'service worker' : 'notification de la page'} : arrivée, retour au basculement, retour au terme, chacun en alertant`);
  }
});

test('notifications : un nouveau candidat remplace la notification de l’appel, en alertant, au lieu de s’y ajouter', async () => {
  const page = await open({ hidden: true, notification: { permission: 'granted' }, storage: { kfAlerts: '1' }, state: pickState() });
  await page.settle();
  const requests = page.state.tablePeople[0].joinRequests;
  requests.push({ ...requests[0], fromId: 'lea', fromName: 'Léa', at: 5000 });
  await page.poll();
  assert.deepEqual(page.notifications.map(n => [n.tag, n.renotify]), [['pick:alice:e1-1', true], ['pick:alice:e1-1', true]]);
});

// Relecture de f33419d, complétée par celle de 0524e65 : `renotify` sert
// toute demande qui revient sous son étiquette, pas seulement la fenêtre des
// candidats. Une invitation, une demande « Duo ? » ou un vote Battle remis à
// plus tard (une minute), et « Je suis là » du tour suivant, reprennent celle
// de leur première notification ; un `renotify` réservé à certaines étiquettes
// laisserait de nouveau passer ces retours sans son ni vibration sur un
// téléphone verrouillé.
test('notifications : invitation, « Duo ? » et vote Battle remis à plus tard, « Je suis là » du tour suivant reviennent sous leur étiquette, en alertant', async () => {
  const alerts = { hidden: true, notification: { permission: 'granted' }, storage: { kfAlerts: '1' } };
  const snoozed = async (state, tag, what) => {
    for (const worker of [false, true]) {
      const page = await open({ ...alerts, ...(worker ? { secure: true, serviceWorker: 'active' } : {}), state: state() });
      const hide = async hidden => { page.document.hidden = hidden; page.dispatch(page.document, 'visibilitychange'); await page.settle(); };
      await page.settle();
      await hide(false);
      await page.tap('attentionChoices', '[data-attn="later"]');
      await hide(true);
      await later(30000, () => page.poll());
      assert.equal(page.notifications.length, 1, `${what} : pas avant la minute`);
      await later(61000, () => page.poll());
      assert.deepEqual(page.notifications.map(n => [n.tag, n.renotify, !!n.worker]), [[tag, true, worker], [tag, true, worker]],
        `${what}, ${worker ? 'service worker' : 'notification de la page'} : arrivée, puis retour au bout d’une minute`);
    }
  };
  await snoozed(() => invitedState(), 'invite:alice:x1-1', 'invitation');
  await snoozed(() => {
    const join = baseState();
    join.tablePeople[0].joinRequests = [{ entryId: 'e1', fromId: 'marc', fromName: 'Marc', song: { title: 'Mon titre' } }];
    return join;
  }, 'join:alice:e1:marc-1', '« Duo ? »');
  await snoozed(() => baseState({ battle: { id: 'b1', phase: 'voting', mode: 'yesno', eligiblePersonIds: ['alice'], votedPersonIds: [],
    closesAt: Date.now() + 120000, eligible: 4, threshold: 2, minVoters: 2, registered: 4 } }), 'battle:b1:alice-1', 'vote Battle');
  const turn = await open({ ...alerts });
  for (const needConfirm of [true, false, true]) { turn.state.tablePeople[0].needConfirm = needConfirm; await turn.poll(); }
  assert.deepEqual(turn.notifications.map(n => [n.tag, n.renotify]), [['presence:alice-1', true], ['presence:alice-1', true]],
    '« Je suis là » : ce tour-ci, puis le suivant');
});

// Avant : la nouvelle demande qui suit un manque n'était annoncée que si le
// téléphone avait vu la précédente s'effacer, quelques secondes entre deux
// lectures (une par minute dans Chrome en arrière-plan). Au troisième manque
// silencieux, le titre est retiré.
test('« Je suis là » redemandé après un manque : chaque demande sonne et se notifie, même sans l’avoir vue s’effacer', async () => {
  const page = await open({ hidden: true, notification: { permission: 'granted' }, storage: { kfAlerts: '1' } });
  const alice = page.state.tablePeople[0];
  Object.assign(alice, { needConfirm: true, presenceAsk: 'e1:0' });
  await page.poll();
  await page.poll();
  assert.equal(page.notifications.length, 1, 'une même demande n’est annoncée qu’une fois');
  alice.presenceAsk = 'e1:1';
  await page.poll();
  alice.presenceAsk = 'e1:2';
  await page.poll();
  assert.deepEqual(page.notifications.map(n => [n.tag, n.renotify]), Array(3).fill(['presence:alice-1', true]),
    'même étiquette : la nouvelle remplace l’ancienne en sonnant');
});

test('duo ouvert : proposé depuis le catalogue ou la liste sans niveau de son auteur, plusieurs à la fois, fermé par son auteur, repéré dans la file, avis à l’auteur', async () => {
  const page = await open({ respond: url => url === '/api/table/duet/open' ? { ok: true, entryId: 'e9' } : undefined });
  await page.click(page.node('nav-catalog'));
  await pickCatalogSong(page);
  assert.equal(page.node('openDuetChoice').textContent, 'Qui veut chanter en duo avec moi ?');
  assert.equal(page.node('openDuetChoice').hidden, false);
  await page.click(page.node('openDuetChoice'));
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/open'), 'rien ne part avant la confirmation');
  assert.equal(sheetTitle(page), 'Chercher un duo pour « Tube » ?');
  assert.equal(page.node('sheetPanel').querySelectorAll('[data-level]').length, 0, 'pas de niveau : ce sont les candidats qui le donnent');
  assert.equal(page.find('sheetPanel', '[data-open-call]').textContent, 'Lancer l’appel');
  await page.tap('sheetPanel', '[data-open-call]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice',
    song: { songId: 9, title: 'Tube', artist: 'Groupe' } }]);
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.tabShown(), 'table');
  assert.equal(page.toast().text, 'Duo ouvert : toute la salle peut postuler pour chanter avec Alice.');
  // Titre de la liste, sans duo : « Chercher un duo », puis « Lancer l'appel » (test plus bas).
  await page.tap('peopleList', '[data-duet-open="e1"]');
  await page.tap('sheetPanel', '[data-open-call]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1' }]);
  // Appel ouvert : repère, conséquence à son tour, « Fermer la demande » ;
  // un autre titre peut chercher un partenaire en même temps.
  page.state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', duet: { state: 'open', kind: 'duo' } },
    { entryId: 'e2', songId: 2, title: 'Second' }];
  await page.poll();
  const card = page.node('peopleList').innerHTML;
  assert.match(card, /duo ouvert, en attente d’un partenaire/);
  assert.match(card, /Sans choix avant son tour, la personne qui connaît le mieux la chanson est prise, parmi celles qui peuvent chanter à ce moment-là ; sinon, Alice chantera seul\./);
  assert.deepEqual(page.node('peopleList').querySelectorAll('[data-duet-open]').map(button => button.dataset.duetOpen), ['e2'], 'plusieurs appels à la fois, un par titre');
  assert.doesNotMatch(card, /data-duet-cancel="e1"/, 'pas « Annuler duo » : « Fermer la demande »');
  await page.tap('peopleList', '[data-duet-close="e1"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open/close', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1' }]);
  assert.equal(page.toast().text, 'Demande fermée : le titre reste en solo.');
  await page.click(page.node('nav-catalog'));
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.equal(page.node('openDuetChoice').hidden, false, 'catalogue : un autre appel reste possible');
  // « Duos uniquement » : le titre attend un partenaire, la demande ne se ferme pas.
  page.state.rules = { duoOnly: true };
  await page.poll();
  assert.match(page.node('peopleList').innerHTML, /Ce soir, le bar ne prend que des duos : ce titre attend un partenaire pour passer\./);
  assert.doesNotMatch(page.node('peopleList').innerHTML, /data-duet-close=/);
  // File : l'appel d'un autre porte son repère et « Postuler … », jamais
  // « Duo ? » ; candidature envoyée : un badge.
  page.state.rules = {};
  page.state.queue = [{ source: 'helper', id: 'lea', ids: ['lea'], name: 'Léa', pos: 1, title: 'Titre',
    song: { entryId: 'o1', songId: 50, title: 'Titre', duet: { state: 'open', kind: 'duo' } } }];
  page.state.openDuets = [openDuet('o1', 'Léa', 'Titre')];
  await page.poll();
  const line = () => page.node('queueList').innerHTML;
  assert.match(line(), /duo ouvert/);
  assert.match(line(), /data-open-join="o1" aria-label="Postuler pour chanter avec Léa">Postuler</);
  assert.doesNotMatch(line(), /data-join-request/);
  page.state.tablePeople[0].sentJoinRequests = [application(openDuet('o1', 'Léa', 'Titre'), 2)];
  await page.poll();
  assert.doesNotMatch(line(), /data-open-join/);
  assert.match(line(), /<span class="badge">Candidature envoyée<\/span>/);
  // Avis à l'auteur : rejoint, parti en solo faute de candidat, candidat
  // pris d'office faute de choix.
  page.state.tablePeople[0].sentJoinRequests = [];
  page.state.tablePeople[0].inbox = [{ id: 'n1', kind: 'openAccepted', params: { name: 'Max', title: 'Mon titre' }, at: Date.now() },
    { id: 'n2', kind: 'openUnanswered', params: { title: 'Second' }, at: Date.now() },
    { id: 'n3', kind: 'openAutoChosen', params: { name: 'Zoé', title: 'Tube', level: 3 }, at: Date.now() }];
  page.state.openDuets = [];
  await page.poll();
  if (page.node('infoBar').querySelector('[data-info-more]')) await page.tap('infoBar', '[data-info-more]');
  const texts = page.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent);
  assert.ok(texts.includes('Max rejoint Alice en duo sur « Mon titre ».'), texts.join(' | '));
  assert.ok(texts.includes('Personne n’a rejoint le duo d’Alice sur « Second » : Alice le chante en solo.'), texts.join(' | '));
  assert.ok(texts.includes('Alice n’a pas choisi à temps : Zoé chante « Tube » avec Alice (connaît la chanson : ★★★ Beaucoup).'), texts.join(' | '));
});

// Demande du 20 décembre 2026 : l'auteur d'un appel peut dire en quelques
// mots ce qu'il cherche (« une voix féminine »), sans y être obligé. Le mot
// part avec l'appel, du catalogue comme de la liste ; vide ou fait d'espaces,
// rien ne part.
test('duo ouvert : la fiche propose un mot facultatif pour la salle, envoyé seulement s’il est rempli, du catalogue comme de la liste', async () => {
  for (const [languages, label, hint] of [[undefined, 'Un mot pour la salle (facultatif, 80 caractères au plus)', 'Ex. je cherche une voix féminine'],
    [['en'], 'A note for the room (optional, 80 characters max)', 'e.g. looking for a female voice']]) {
    const page = await open({ ...(languages ? { languages } : {}), respond: url => url === '/api/table/duet/open' ? { ok: true, entryId: 'e9' } : undefined });
    await page.click(page.node('nav-catalog'));
    await pickCatalogSong(page);
    await page.click(page.node('openDuetChoice'));
    const field = page.node('openNote');
    assert.equal(field.getAttribute('maxlength'), '80', 'la borne du serveur, dès la saisie');
    assert.equal(field.getAttribute('placeholder'), hint);
    assert.equal(field.value, '', 'vide au départ : le mot est facultatif');
    assert.equal(page.find('sheetPanel', 'label').getAttribute('for'), 'openNote');
    assert.equal(page.find('sheetPanel', 'label').textContent, label);
    await page.type('openNote', '  cherche une voix féminine ');
    await page.tap('sheetPanel', '[data-open-call]');
    assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice',
      song: { songId: 9, title: 'Tube', artist: 'Groupe' }, note: 'cherche une voix féminine' }]);
    // Titre de la liste : une fiche neuve repart d'un champ vide ; des espaces ne sont pas un mot.
    await page.tap('peopleList', '[data-duet-open="e1"]');
    assert.equal(page.node('openNote').value, '');
    await page.type('openNote', '   ');
    await page.tap('sheetPanel', '[data-open-call]');
    assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1' }]);
    await page.tap('peopleList', '[data-duet-open="e1"]');
    await page.type('openNote', 'voix grave');
    await page.tap('sheetPanel', '[data-open-call]');
    assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1', note: 'voix grave' }]);
  }
});

// Même demande : ceux qui reçoivent l'appel ne voyaient que le titre, et deux
// titres peuvent porter le même nom ; l'artiste suit le titre. Le mot de
// l'auteur se lit partout où l'on peut postuler, entre guillemets, et reste
// du texte : une balise tapée par l'auteur s'affiche telle quelle.
test('duo ouvert : ceux qui reçoivent l’appel lisent l’artiste et le mot de son auteur (carte, liste d’appels, file, fiche du niveau), en texte', async () => {
  const note = 'cherche <b>une voix</b> féminine';
  const line = open => ({ source: 'helper', id: open.ownerId, ids: [open.ownerId], name: open.ownerName, pos: 1, title: open.song.title, artist: open.song.artist,
    song: { entryId: open.entryId, songId: 50, title: open.song.title, artist: open.song.artist, duet: { state: 'open', kind: 'duo', ...(open.note ? { note: open.note } : {}) } } });
  const noted = openDuet('o1', 'Léa', 'Titre', { note });
  const plain = openDuet('o2', 'Max', 'Rock');
  const unknown = { ...openDuet('o3', 'Zoé', 'Slow'), song: { songId: 51, title: 'Slow' } };
  for (const [languages, sentence, quoted, says] of [
    [undefined, 'Léa · Table 2 cherche un partenaire pour « Titre » (Artiste)', `« ${note} »`, `Léa précise : « ${note} »`],
    [['en'], 'Léa · Table 2 is looking for a duet partner for “Titre” (Artiste)', `“${note}”`, `Léa says: “${note}”`]]) {
    const page = await open({ ...(languages ? { languages } : {}), state: baseState({ queue: [line(noted)], openDuets: [noted] }), hidden: true, secure: true,
      audio: {}, notification: { permission: 'granted' }, storage: { kfAlerts: '1' }, session: sessionMap() });
    const notes = id => page.node(id).querySelectorAll('.open-note');
    // Un seul appel : sa phrase avec l'artiste, puis le mot de l'auteur.
    assert.ok(page.node('infoBar').querySelector('.info-item p').textContent.startsWith(sentence));
    assert.deepEqual(notes('infoBar').map(node => node.textContent), [quoted]);
    assert.equal(page.node('infoBar').querySelectorAll('.info-item b').length, 0, 'carte : le mot reste du texte');
    assert.deepEqual(page.notifications.map(n => n.body), [sentence], 'notification : le titre et son artiste');
    // « La file » : le mot à côté de « Postuler ».
    assert.deepEqual(notes('queueList').map(node => node.textContent), [quoted]);
    assert.equal(page.node('queueList').querySelectorAll('.queue-open b').length, 0, 'file : le mot reste du texte');
    // Fiche du niveau, dernière étape avant de postuler : le mot, attribué à son auteur.
    await page.tap('infoBar', '[data-open-join="o1"]');
    assert.deepEqual(notes('sheetPanel').map(node => node.textContent), [says]);
    assert.equal(notes('sheetPanel')[0].querySelectorAll('b').length, 0, 'fiche : le mot reste du texte');
    await page.tap('sheetPanel', '[data-close-sheet]');
    // Plusieurs appels : l'artiste après le titre quand il est connu, le mot sous sa ligne.
    page.state.openDuets = [noted, plain, unknown];
    page.state.queue = [line(noted), line(plain), line(unknown)];
    await page.poll();
    const rows = page.node('infoBar').querySelectorAll('.open-calls li .open-what');
    assert.ok(rows[0].textContent.startsWith('Léa · Table 2 · « Titre » (Artiste)'), rows[0].textContent);
    assert.deepEqual(rows.slice(1).map(row => row.textContent), ['Max · Table 2 · « Rock » (Artiste)', 'Zoé · Table 2 · « Slow »']);
    assert.deepEqual(notes('infoBar').map(node => node.textContent), [quoted], 'un appel sans mot n’en montre pas');
    assert.equal(rows[0].querySelectorAll('b').length, 1, 'liste : seul le prénom est en gras');
    assert.deepEqual(notes('queueList').map(node => node.textContent), [quoted]);
    // Un appel sans mot : rien dans la fiche non plus.
    await page.tap('infoBar', '[data-open-join="o2"]');
    assert.equal(notes('sheetPanel').length, 0);
  }
});

// L'auteur relit ce qu'il a écrit : il ne peut pas le corriger, seulement
// fermer la demande et la relancer.
test('duo ouvert : son auteur relit sous son titre le mot écrit pour la salle', async () => {
  for (const [languages, own] of [[undefined, 'Mot pour la salle : « voix <i>grave</i> »'], [['en'], 'Note for the room: “voix <i>grave</i>”']]) {
    const state = baseState();
    state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo', note: 'voix <i>grave</i>' } },
      { entryId: 'e2', songId: 2, title: 'Second', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
    const page = await open({ ...(languages ? { languages } : {}), state });
    const notes = page.node('peopleList').querySelectorAll('.open-note');
    assert.deepEqual(notes.map(node => node.textContent), [own], 'un appel sans mot n’en montre pas');
    assert.equal(notes[0].querySelectorAll('i').length, 0, 'du texte, jamais du balisage');
  }
});

// Seconde relecture : en « Duos uniquement », un duo ouvert retenu n'est pas
// dans « La file » ; sa carte est le seul moyen d'y postuler, et × la faisait
// disparaître pour tout l'onglet, rechargements compris.
test('duo ouvert : × range derrière « +N » la carte d’appels absents de « La file », où l’on postule encore ; présents dans la file, elle se masque', async () => {
  const session = sessionMap();
  const held = () => baseState({ rules: { duoOnly: true }, queue: [], openDuets: [openDuet('o1', 'Léa', 'Titre')] });
  const page = await open({ state: held(), session });
  const texts = () => page.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent);
  assert.deepEqual(texts(), ['Léa · Table 2 cherche un partenaire pour « Titre » (Artiste)', 'Ce soir, le bar ne prend que des duos.']);
  await page.tap('infoBar', '[data-info-dismiss="opens"]');
  assert.deepEqual(texts(), ['Ce soir, le bar ne prend que des duos.'], 'plus en tête');
  assert.equal(page.find('infoBar', '[data-info-more]').textContent, '+1 autre message', 'rangée derrière « +N »');
  // Plus tard (relectures de l'état, onglet rechargé) : toujours là, et l'on y postule.
  await page.poll();
  const later = await open({ state: held(), session });
  assert.equal(later.find('infoBar', '[data-info-more]').textContent, '+1 autre message');
  assert.equal(later.node('infoBar').querySelector('[data-open-join]'), null, 'repliée : rien en tête');
  await later.tap('infoBar', '[data-info-more]');
  const item = later.find('infoBar', '[data-open-join="o1"]').closest('.info-item');
  assert.equal(item.querySelector('[data-info-dismiss]'), null, 'déjà rangée : pas de second ×');
  await later.tap('infoBar', '[data-open-join="o1"]');
  await later.tap('sheetPanel', '[data-level="2"]');
  assert.deepEqual(later.posts.at(-1), ['/api/table/duet/join', { table: '1', access: 'secret', personId: 'alice', ownerId: 'o-o1', entryId: 'o1', level: 2 }]);
  // Seule la carte rangée : la barre reste, réduite à une pastille qui dit
  // ce qu'elle replie (relecture, passe 8 : « +1 autre message », sans
  // message dont il serait l'autre).
  later.state.rules = {};
  await later.poll();
  await later.tap('infoBar', '[data-info-less]');
  assert.equal(later.node('infoBar').hidden, false);
  assert.deepEqual(later.node('infoBar').querySelectorAll('.info-item').length, 0);
  assert.equal(later.find('infoBar', '[data-info-more]').textContent, '1 message masqué');
  // Le même appel dans « La file » (« Postuler … » sur sa ligne) : × masque la carte.
  later.state.queue = [{ source: 'helper', id: 'o-o1', ids: ['o-o1'], name: 'Léa', pos: 1, title: 'Titre',
    song: { entryId: 'o1', songId: 50, title: 'Titre', duet: { state: 'open', kind: 'duo' } } }];
  await later.poll();
  assert.equal(later.node('infoBar').hidden, true, 'joignable depuis la file : plus de carte');
  assert.match(later.node('queueList').innerHTML, /data-open-join="o1" aria-label="Postuler pour chanter avec Léa">Postuler</);
  // Un appel de plus : la carte revient, avec les deux.
  later.state.openDuets = [openDuet('o2', 'Max', 'Rock'), ...later.state.openDuets];
  await later.poll();
  assert.equal(later.node('infoBar').querySelector('.info-item p').textContent, '2 duos cherchent un partenaire');
});

// Seconde relecture : un titre du catalogue que quelqu'un a ouvert en duo
// proposait « Proposer un duo à Léa », toujours refusé par le serveur, avec
// une fiche qui promettait « Léa accepte ou refuse ta demande ».
test('duo ouvert : choisi dans le catalogue, il propose « Postuler pour chanter avec … », jamais « Proposer un duo »', async () => {
  const openLine = { source: 'helper', id: 'o-o1', ids: ['o-o1'], name: 'Léa', pos: 1, title: 'Tube',
    song: { entryId: 'o1', songId: 9, title: 'Tube', artist: 'Groupe', duet: { state: 'open', kind: 'duo' } } };
  const notice = { playedAt: null, queued: [{ pos: 1, name: 'Léa', ownerId: 'o-o1', entryId: 'o1' }] };
  const respond = url => url.startsWith('/api/song/notice?') ? { notice } : undefined;
  const page = await open({ state: baseState({ queue: [openLine], openDuets: [openDuet('o1', 'Léa', 'Tube')] }), respond });
  await page.click(page.node('nav-catalog'));
  await pickCatalogSong(page);
  assert.equal(page.node('songNotice').textContent,
    '⚠ Il est déjà prévu dans la file (n°1, Léa). Ce titre cherche un partenaire de duo : tu peux postuler pour chanter avec Léa, l’ajouter quand même ou choisir un autre titre.');
  assert.equal(page.node('songJoinOffer').hidden, false);
  assert.equal(page.find('songJoinOffer', '[data-open-join="o1"]').textContent, 'Postuler pour chanter avec Léa');
  assert.equal(page.node('songJoinOffer').querySelector('[data-join-request]'), null, 'pas de demande « Duo ? », toujours refusée');
  // La fiche du niveau prend la place de celle du titre ; la candidature part avec son niveau.
  await page.tap('songJoinOffer', '[data-open-join="o1"]');
  assert.equal(sheetTitle(page), 'Chanter « Tube » avec Léa ?');
  await page.tap('sheetPanel', '[data-level="1"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join', { table: '1', access: 'secret', personId: 'alice', ownerId: 'o-o1', entryId: 'o1', level: 1 }]);
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.toast().text, 'Candidature envoyée : Léa choisit son partenaire avant son passage.');
  // Personne de ce téléphone ne peut postuler (ici, place sans prénom) : aucune action de duo.
  const unnamed = baseState({ queue: [openLine], openDuets: [openDuet('o1', 'Léa', 'Tube')] });
  unnamed.tablePeople[0].nameRequired = true;
  const none = await open({ state: unnamed, respond });
  await none.click(none.node('nav-catalog'));
  await pickCatalogSong(none);
  assert.equal(none.node('songNotice').textContent, '⚠ Il est déjà prévu dans la file (n°1, Léa). Tu peux l’ajouter quand même ou choisir un autre titre.');
  assert.equal(none.node('songJoinOffer').hidden, true);
  // Duo ouvert en cours d'envoi à KaraFun (absent de la liste des duos
  // ouverts, encore ouvert dans la file) : pas de demande non plus. Un autre
  // titre identique, sans duo ouvert, garde « Proposer un duo ».
  const both = { ...notice, queued: [...notice.queued, { pos: 2, name: 'Gus', ownerId: 'gus', entryId: 'g1' }] };
  const sending = await open({ state: baseState({ queue: [openLine, { source: 'helper', id: 'gus', ids: ['gus'], name: 'Gus', pos: 2, title: 'Tube',
    song: { entryId: 'g1', songId: 9, title: 'Tube', artist: 'Groupe' } }], openDuets: [] }),
  respond: url => url.startsWith('/api/song/notice?') ? { notice: both } : undefined });
  await sending.click(sending.node('nav-catalog'));
  await pickCatalogSong(sending);
  assert.equal(sending.node('songJoinOffer').querySelector('[data-open-join]'), null);
  assert.equal(sending.find('songJoinOffer', '[data-join-request]').dataset.joinRequest, 'gus');
  assert.equal(sending.find('songJoinOffer', '[data-join-request]').textContent, 'Proposer un duo à Gus');
  // En anglais.
  const english = await open({ languages: ['en'], state: baseState({ queue: [openLine], openDuets: [openDuet('o1', 'Léa', 'Tube')] }), respond });
  await english.click(english.node('nav-catalog'));
  await pickCatalogSong(english);
  assert.match(english.node('songNotice').textContent, /This song is looking for a duet partner: you can apply to sing with Léa, add it anyway or choose another song\.$/);
  assert.equal(english.find('songJoinOffer', '[data-open-join="o1"]').textContent, 'Apply to sing with Léa');
});

// Relecture (passe 3) : la fiche « Duo sur … » (« ＋ Duo », « Chanter en duo »,
// seul moyen d'ajouter en « Duos uniquement ») annonçait le duo ouvert de Léa
// sans aucun bouton pour le rejoindre : le geste évident ouvrait un second
// appel sur le même titre.
test('duo ouvert : la fiche du choix du partenaire propose « Postuler pour chanter avec … » qu’elle annonce, en français et en anglais', async () => {
  const openLine = { source: 'helper', id: 'o-o1', ids: ['o-o1'], name: 'Léa', pos: 1, title: 'Tube',
    song: { entryId: 'o1', songId: 9, title: 'Tube', artist: 'Groupe', duet: { state: 'open', kind: 'duo' } } };
  const notice = { playedAt: null, queued: [{ pos: 1, name: 'Léa', ownerId: 'o-o1', entryId: 'o1' }] };
  const respond = url => url.startsWith('/api/song/notice?') ? { notice }
    : url.startsWith('/api/duo/partners?') ? partners : undefined;
  const stateWith = () => baseState({ rules: { duoOnly: true }, queue: [openLine], openDuets: [openDuet('o1', 'Léa', 'Tube')] });
  const page = await open({ state: stateWith(), respond });
  await page.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(page);
  assert.match(page.sheetHtml(), /Duo sur « Tube »/);
  assert.equal(page.node('duoNotice').textContent,
    '⚠ Il est déjà prévu dans la file (n°1, Léa). Ce titre cherche un partenaire de duo : tu peux postuler pour chanter avec Léa, l’ajouter quand même ou choisir un autre titre.');
  assert.equal(page.node('duoJoinOffer').hidden, false, 'l’action promise par le texte est dans la fiche');
  assert.equal(page.find('duoJoinOffer', '[data-open-join="o1"]').textContent, 'Postuler pour chanter avec Léa');
  await page.tap('duoJoinOffer', '[data-open-join="o1"]');
  await page.tap('sheetPanel', '[data-level="2"]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/join', { table: '1', access: 'secret', personId: 'alice', ownerId: 'o-o1', entryId: 'o1', level: 2 }]);
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.toast().text, 'Candidature envoyée : Léa choisit son partenaire avant son passage.');
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/open' || url === '/api/table/duet'), 'ni second appel, ni autre duo');
  // Titre que personne d'autre n'a prévu : ni avis, ni action.
  const free = await open({ respond: url => url.startsWith('/api/duo/partners?') ? partners : undefined });
  await free.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(free);
  assert.equal(free.node('duoNotice').hidden, true);
  assert.equal(free.node('duoJoinOffer').hidden, true);
  // En anglais.
  const english = await open({ languages: ['en'], state: stateWith(), respond });
  await english.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(english);
  assert.match(english.node('duoNotice').textContent, /This song is looking for a duet partner: you can apply to sing with Léa, add it anyway or choose another song\.$/);
  assert.equal(english.find('duoJoinOffer', '[data-open-join="o1"]').textContent, 'Apply to sing with Léa');
});

test('duo ouvert : proposé aussi depuis le choix du partenaire (« Duos uniquement »), sans niveau, en anglais', async () => {
  const page = await open({ state: baseState({ rules: { duoOnly: true } }), languages: ['en'],
    respond: url => url.startsWith('/api/duo/partners?') ? partners : url === '/api/table/duet/open' ? { ok: true } : undefined });
  await page.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(page);
  assert.equal(page.node('openDuetInstead').textContent, 'Who wants to sing a duet with me?');
  await page.click(page.node('openDuetInstead'));
  assert.equal(sheetTitle(page), 'Find a duet partner for “Tube”?');
  assert.match(page.sheetHtml(), /Tonight the bar only takes duets: this song will wait for a partner before it goes up\. This phone can no longer switch it back to solo, only remove it\./);
  assert.equal(page.node('sheetPanel').querySelectorAll('[data-level]').length, 0, 'pas de niveau');
  assert.equal(page.find('sheetPanel', '[data-open-call]').textContent, 'Start the call');
  await page.tap('sheetPanel', '[data-open-call]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice',
    song: { songId: 9, title: 'Tube', artist: 'Groupe' } }]);
  assert.equal(page.toast().text, 'Open duet: anyone in the room can apply to sing with Alice.');
  // Appel déjà ouvert pour Alice : la fiche en propose encore un, sur un autre titre.
  page.state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', duet: { state: 'open', kind: 'duo' } }];
  await page.poll();
  assert.match(page.node('peopleList').innerHTML, /open duet, waiting for a partner/);
  assert.match(page.node('peopleList').innerHTML, /Tonight the bar only takes duets: this song waits for a partner before it goes up\./);
  await page.tap('peopleList', '[data-duet-song="alice"]');
  await page.tap('catalogContent', '[data-song-index="0"]');
  assert.ok(page.$('openDuetInstead'), 'plusieurs appels à la fois');
});

test('duo ouvert : un seul signal par auteur en cinq minutes, aucun sur le téléphone qui gère l’auteur ; un appel rouvert est un nouvel appel ; la carte reste', async () => {
  const loud = { hidden: true, secure: true, audio: {}, notification: { permission: 'granted' }, storage: { kfAlerts: '1' } };
  // Téléphone de la table de Léa, qui gère aussi Alice : Alice peut
  // postuler, mais le téléphone où Léa vient d'ouvrir son appel ne sonne pas.
  const state = baseState({ openDuets: [openDuet('o1', 'Léa', 'Titre', { ownerId: 'lea' })] });
  state.tablePeople.push(person('lea', 'Léa'));
  state.managedIds = ['alice', 'lea'];
  const same = await open({ state, ...loud, session: sessionMap() });
  assert.equal(same.node('infoBar').querySelectorAll('[data-open-join]').length, 1, 'carte affichée');
  assert.deepEqual([same.vibrations, same.audio.oscillators.length, same.notifications.length], [[], 0, 0], 'ni vibration, ni son, ni notification');
  // Ailleurs : Léa retire son titre et le repropose (nouvel appel) : la carte le montre, pas de nouveau signal.
  const page = await open({ state: baseState({ openDuets: [openDuet('o1', 'Léa', 'Titre')] }), ...loud, session: sessionMap() });
  assert.deepEqual(page.vibrations, [[120]]);
  assert.equal(page.notifications.length, 1);
  page.state.openDuets = [openDuet('o2', 'Léa', 'Titre', { ownerId: 'o-o1' })];
  await page.poll();
  assert.deepEqual(page.node('infoBar').querySelectorAll('[data-open-join]').map(button => button.dataset.openJoin), ['o2'], 'le nouvel appel s’affiche');
  assert.deepEqual(page.vibrations, [[120]], 'même auteur en moins de cinq minutes : silence');
  assert.equal(page.notifications.length, 1);
  // Un autre auteur : signalé.
  page.state.openDuets = [openDuet('o3', 'Max', 'Rock'), ...page.state.openDuets];
  await page.poll();
  assert.deepEqual(page.vibrations, [[120], [120]]);
  assert.equal(page.notifications.length, 2);
  // Cinq minutes plus tard, Léa peut de nouveau faire signaler un appel.
  page.state.openDuets = [openDuet('o4', 'Léa', 'Slow', { ownerId: 'o-o1' }), ...page.state.openDuets];
  await later(5 * 60000 + 1000, () => page.poll());
  assert.deepEqual(page.vibrations, [[120], [120], [120]]);
  assert.deepEqual(page.notifications.at(-1).body, 'Léa · Table 2 cherche un partenaire pour « Slow » (Artiste)');
  // Appel rouvert (même titre, nouvelle heure) : un nouvel appel, signalé
  // passé le délai de son auteur.
  page.state.openDuets = [openDuet('o4', 'Léa', 'Slow', { ownerId: 'o-o1', openedAt: 9000 }), ...page.state.openDuets.slice(1)];
  await later(10 * 60000 + 2000, () => page.poll());
  assert.deepEqual(page.vibrations, [[120], [120], [120], [120]]);
  assert.equal(page.notifications.length, 4);
});

// Regression: relecture (passe 5) — seule personne de ce téléphone à pouvoir
// se proposer, le premier appui rejoignait le duo : la mise en garde (déjà
// invitée d'autres duos, ce duo pourra attendre le tour suivant) n'arrivait
// qu'après, dans un toast neutre de 4 s. Elle s'affiche dans la fiche du
// niveau, avant que la candidature parte, pour la personne qui postule.
test('duo ouvert : un candidat déjà invité d’un duo lit dans la fiche du niveau que celui-ci pourra attendre', async () => {
  const planned = [{ entryId: 'g1', ownerId: 'gil', fromName: 'Gil', song: { entryId: 'g1', title: 'Hit' } },
    { entryId: 'g2', ownerId: 'max', fromName: 'Max', song: { entryId: 'g2', title: 'Rock' } }];
  const stateWith = guestDuos => {
    const state = baseState({ openDuets: [openDuet('o1', 'Zoé', 'Titre')] });
    state.tablePeople[0].guestDuos = guestDuos;
    return state;
  };
  const applications = page => page.posts.filter(([url]) => url === '/api/table/duet/join');
  const page = await open({ state: stateWith(planned) });
  await page.tap('infoBar', '[data-open-join="o1"]');
  assert.deepEqual(applications(page), [], 'rien n’est envoyé avant le niveau');
  assert.equal(page.find('sheetPanel', '.notice.warn').textContent,
    'Alice a déjà 2 duos prévus. Trois autres chansons passent entre deux montées sur scène, quand c’est possible : ce duo pourra attendre.');
  // Fermée sans choisir : rien n'est envoyé.
  await page.tap('sheetPanel', '[data-close-sheet]');
  assert.equal(page.sheetOpen(), false);
  assert.deepEqual(applications(page), []);
  // Niveau choisi : la candidature part.
  await page.tap('infoBar', '[data-open-join="o1"]');
  await page.tap('sheetPanel', '[data-level="2"]');
  assert.deepEqual(applications(page), [['/api/table/duet/join', { table: '1', access: 'secret', personId: 'alice', ownerId: 'o-o1', entryId: 'o1', level: 2 }]]);
  assert.equal(page.sheetOpen(), false);
  // Aucun autre duo prévu : pas de mise en garde.
  const free = await open({ state: stateWith([]) });
  await free.tap('infoBar', '[data-open-join="o1"]');
  assert.equal(free.node('sheetPanel').querySelector('.notice.warn'), null);
  // Plusieurs personnes sur ce téléphone : chacune lit la sienne, une fois choisie.
  const several = () => {
    const state = baseState({ openDuets: [openDuet('o1', 'Léa', 'Titre', { volunteerIds: ['alice', 'bob'] })] });
    state.tablePeople.push(person('bob', 'Bob', { guestDuos: planned }));
    state.managedIds = ['alice', 'bob'];
    return state;
  };
  const table = await open({ state: several() });
  await table.tap('infoBar', '[data-open-join="o1"]');
  await table.tap('sheetPanel', '[data-open-as="bob"]');
  assert.match(table.sheetHtml(), /Bob a déjà 2 duos prévus\. Trois autres chansons passent entre deux montées sur scène, quand c’est possible : ce duo pourra attendre\./);
  const alice = await open({ state: several() });
  await alice.tap('infoBar', '[data-open-join="o1"]');
  await alice.tap('sheetPanel', '[data-open-as="alice"]');
  assert.equal(alice.node('sheetPanel').querySelector('.notice.warn'), null, 'Alice n’a pas d’autre duo prévu');
  // En anglais.
  const english = await open({ state: stateWith(planned.slice(0, 1)), languages: ['en'] });
  await english.tap('infoBar', '[data-open-join="o1"]');
  assert.deepEqual(applications(english), []);
  assert.equal(english.find('sheetPanel', '.notice.warn').textContent,
    'Alice already has 1 duet planned. Three other songs go between two turns on stage when possible: this duet may have to wait.');
});

// Regression: relecture (passe 4) — « Chercher un duo » et « Fermer la
// demande » portaient un aria-label aux mots différents (« Chercher un
// partenaire de duo pour … », « Ne plus chercher de partenaire pour … ») :
// « Touchez Chercher un duo » de la commande vocale ne trouvait rien (WCAG
// 2.5.3, l'étiquette visible dans le nom accessible). Chaque bouton à texte
// d'un titre de « Ma table » a un nom accessible qui commence par ce texte,
// « Changer de partenaire » et « Chanter seul » d'un duo compris.
// Lot E (E1) : toutes les actions d'un titre sont des boutons à texte de la
// rangée du « ⋯ » ; le ♪ de « ♪ Paroles » est caché aux lecteurs d'écran.
test('Ma table : le nom accessible des boutons à texte d’un titre commence par leur texte visible, en français et en anglais', async () => {
  const state = baseState();
  state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } },
    { entryId: 'e2', songId: 2, title: 'Second', artist: 'Moi', duet: { state: 'pending', kind: 'duo', partnerName: 'Max', seen: true } }];
  const other = baseState();
  other.tablePeople[0].songs.push({ entryId: 'e2', songId: 2, title: 'Second', artist: 'Moi' });
  const called = baseState();
  called.tablePeople[0].songs[0].duet = { state: 'accepted', kind: 'duo', partnerName: 'Max', call: true };
  for (const languages of [['fr'], ['en']]) {
    const seen = [];
    for (const one of [state, other, called]) {
      const page = await open({ state: structuredClone(one), languages });
      for (const button of page.node('peopleList').querySelectorAll('.song-menu button, .song-actions button')) {
        const text = visibleText(button);
        if (!/\p{L}/u.test(text)) continue;
        const name = button.getAttribute('aria-label') ?? text;
        seen.push(text);
        assert.ok(name.toLocaleLowerCase().startsWith(text.toLocaleLowerCase()), `${languages[0]} : « ${text} » au début de « ${name} »`);
      }
    }
    assert.deepEqual([...new Set(seen)].sort(), languages[0] === 'fr'
      ? ['Annuler duo', 'Changer de partenaire', 'Changer l’ordre', 'Chanter seul', 'Chercher un duo', 'Fermer la demande', 'Paroles', 'Retirer', 'Réglages']
      : ['Cancel duet', 'Change order', 'Change partner', 'Close the request', 'Find a duet', 'Lyrics', 'Remove', 'Settings', 'Sing solo'], `${languages[0]} : boutons vérifiés`);
  }
});

// Regression: relecture (passe 4) — la mise en garde de « Duos uniquement »
// doit dire ce que fait l'ordonnanceur. Depuis le 6 décembre 2026, le titre
// attend le choix de son auteur (pas de choix d'office), et un partenaire
// qui quitte un duo né de l'appel rouvre l'appel : le titre attend un autre
// partenaire au lieu de partir en solo.
test('duo ouvert : en « Duos uniquement », « Chercher un duo » prévient d’abord : ce téléphone ne le repasse plus en solo ; le titre attend le choix de son auteur, un partenaire qui le quitte rouvre l’appel', async () => {
  const sched = new Scheduler();
  sched.duoOnlyRule = () => true;
  const zoe = sched.join({ tableId: '1', name: 'Zoé', headcount: 1 });
  const gil = sched.join({ tableId: '2', name: 'Gil', headcount: 1 });
  const song = sched.openDuet(zoe, { song: { songId: 1001, title: 'Tube', artist: 'Groupe' } });
  assert.equal(sched.select(), null, 'sans partenaire, le titre attend');
  sched.requestDuetJoin(gil, zoe.id, song.entryId, 3);
  assert.equal(sched.select({ sending: true }), null, 'un candidat ne suffit pas : pas de choix d’office, le titre attend celui de son auteur');
  sched.answerDuetJoin(zoe, song.entryId, gil.id, true);
  assert.deepEqual([...(sched.select()?.ids || [])].sort(), [zoe.id, gil.id].sort(), 'partenaire choisi : le duo peut partir');
  sched.leaveDuet(gil, zoe.id, song.entryId);
  assert.equal(song.duet?.state, 'open', 'son partenaire le quitte : l’appel est rouvert');
  assert.equal(sched.select(), null, 'et le titre attend un autre partenaire');
  const page = await open({ state: baseState({ rules: { duoOnly: true } }), respond: url => url === '/api/table/duet/open' ? { ok: true } : undefined });
  await page.tap('peopleList', '[data-duet-open="e1"]');
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/open'), 'rien n’est envoyé avant la confirmation');
  assert.equal(sheetTitle(page), 'Chercher un duo pour « Mon titre » ?');
  assert.equal(page.find('sheetPanel', 'p.muted').textContent,
    'Ce soir, le bar ne prend que des duos : ce titre attendra un partenaire pour passer. Ce téléphone ne pourra plus le repasser en solo, seulement le retirer.');
  await page.tap('sheetPanel', '[data-close-sheet]');
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/open'), 'fermée : rien d’envoyé');
  await page.tap('peopleList', '[data-duet-open="e1"]');
  await page.tap('sheetPanel', '[data-open-call]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1' }]);
  assert.equal(page.toast().text, 'Duo ouvert : toute la salle peut postuler pour chanter avec Alice.');
  // En anglais, la mise en garde est traduite.
  const english = await open({ state: baseState({ rules: { duoOnly: true } }), languages: ['en'] });
  await english.tap('peopleList', '[data-duet-open="e1"]');
  assert.equal(sheetTitle(english), 'Find a duet partner for “Mon titre”?');
  assert.equal(english.find('sheetPanel', 'p.muted').textContent,
    'Tonight the bar only takes duets: this song will wait for a partner before it goes up. This phone can no longer switch it back to solo, only remove it.');
});

// Regression: relecture (passe 6) — un seul appui sur « Chercher un duo »
// ouvrait le duo à toute la salle (bandeau, vibration et son sur les autres
// téléphones) sans rien demander. La fiche de confirmation dit que toute la
// salle sera prévenue, et rien ne part avant « Lancer l'appel » (l'auteur ne
// donne plus de niveau : retours d'essai du 7 décembre 2026).
test('Chercher un duo : rien ne part vers la salle avant « Lancer l’appel », hors Duos uniquement aussi', async () => {
  const page = await open({ respond: url => url === '/api/table/duet/open' ? { ok: true } : undefined });
  await page.tap('peopleList', '[data-duet-open="e1"]');
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/open'), 'un appui ne prévient pas encore la salle');
  assert.equal(sheetTitle(page), 'Chercher un duo pour « Mon titre » ?');
  assert.equal(page.find('sheetPanel', 'p.muted').textContent,
    'Les téléphones de toute la salle seront prévenus : chacun peut postuler, et Alice choisit avec qui chanter. Sans choix avant son tour, la personne qui connaît le mieux la chanson est prise, parmi celles qui peuvent chanter à ce moment-là ; sinon, Alice chante seul.');
  assert.equal(page.node('sheetPanel').querySelectorAll('[data-level]').length, 0, 'pas de niveau à donner');
  assert.deepEqual(page.node('sheetPanel').querySelectorAll('[data-open-call]').map(button => [button.textContent, button.className]), [['Lancer l’appel', 'btn primary']]);
  await page.tap('sheetPanel', '[data-close-sheet]');
  assert.ok(!page.posts.some(([url]) => url === '/api/table/duet/open'), 'fermée : rien d’envoyé');
  await page.tap('peopleList', '[data-duet-open="e1"]');
  await page.tap('sheetPanel', '[data-open-call]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice', entryId: 'e1' }]);
  assert.equal(page.sheetOpen(), false);
  assert.equal(page.toast().text, 'Duo ouvert : toute la salle peut postuler pour chanter avec Alice.');
  // QR individuel : la personne lit « tu » ; en anglais, le texte est traduit.
  const solo = baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 2 } });
  const mine = await open({ state: solo });
  await mine.tap('peopleList', '[data-duet-open="e1"]');
  assert.equal(mine.find('sheetPanel', 'p.muted').textContent,
    'Les téléphones de toute la salle seront prévenus : chacun peut postuler, et tu choisis avec qui tu chantes. Sans choix avant ton tour, la personne qui connaît le mieux la chanson est prise, parmi celles qui peuvent chanter à ce moment-là ; sinon, tu chantes seul.');
  const english = await open({ languages: ['en'] });
  await english.tap('peopleList', '[data-duet-open="e1"]');
  assert.ok(!english.posts.some(([url]) => url === '/api/table/duet/open'));
  assert.equal(sheetTitle(english), 'Find a duet partner for “Mon titre”?');
  assert.equal(english.find('sheetPanel', 'p.muted').textContent,
    'Phones across the whole room will be alerted: anyone can apply, and Alice chooses who to sing with. Without a choice before their turn, the person who knows the song best is picked, among those who can sing at that point; otherwise, Alice sings solo.');
  assert.equal(english.find('sheetPanel', '[data-open-call]').textContent, 'Start the call');
  const englishSolo = await open({ state: structuredClone(solo), languages: ['en'] });
  await englishSolo.tap('peopleList', '[data-duet-open="e1"]');
  assert.equal(englishSolo.find('sheetPanel', 'p.muted').textContent,
    'Phones across the whole room will be alerted: anyone can apply, and you choose who sings with you. Without a choice before your turn, the person who knows the song best is picked, among those who can sing at that point; otherwise, you sing solo.');
});

// Lot E (E1) : « Chercher un duo » est un bouton à texte de la rangée du
// « ⋯ » ; les lignes d'aide de ⇅ et de « Chercher un duo » ont disparu. Pas de
// bouton sur un titre qui cherche déjà un partenaire, ni sur un titre déjà en
// duo ; les autres titres le gardent (plusieurs appels à la fois, 6 décembre 2026).
test('E1 : « Chercher un duo » à texte dans le « ⋯ », sans ligne d’aide, en français et en anglais', async () => {
  const two = baseState();
  two.tablePeople[0].songs.push({ entryId: 'e2', songId: 2, title: 'Second' });
  for (const [languages, label] of [[['fr'], 'Chercher un duo'], [['en'], 'Find a duet']]) {
    const page = await open({ state: structuredClone(two), languages });
    assert.equal(page.node('peopleList').querySelector('.duo-hint'), null, 'plus de ligne « Chercher un duo »');
    assert.equal(page.node('peopleList').querySelector('.order-hint'), null, 'plus de ligne ⇅');
    const button = page.find('peopleList', '.song-menu [data-duet-open="e1"]');
    assert.equal(visibleText(button), label);
    assert.equal(button.querySelector('svg'), null, 'un texte, plus une icône');
  }
  const opened = baseState();
  opened.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', duet: { state: 'open', kind: 'duo' } },
    { entryId: 'e2', songId: 2, title: 'Second' }];
  assert.deepEqual((await open({ state: opened })).node('peopleList').querySelectorAll('[data-duet-open]').map(button => button.dataset.duetOpen), ['e2'],
    'un titre qui cherche déjà un partenaire n’a plus le bouton ; l’autre titre le garde');
  const paired = baseState();
  paired.tablePeople[0].songs[0].duet = { state: 'accepted', kind: 'duo', partnerName: 'Max' };
  assert.equal((await open({ state: paired })).node('peopleList').querySelector('[data-duet-open]'), null, 'titre déjà en duo');
  // Personne partie : son titre n'a plus que ♪, gardé à sa place, sans « ⋯ ».
  const left = baseState();
  left.tablePeople[0].active = false;
  const gone = await open({ state: left });
  assert.equal(gone.node('peopleList').querySelector('[data-song-more]'), null, 'une seule action : pas de « ⋯ »');
  assert.ok(gone.find('peopleList', '.song-actions [data-lyrics-title="Mon titre"]'), '♪ à sa place');
});

test('duo ouvert : personne d’autre pour un duo (début de soirée), le titre peut quand même chercher un partenaire', async () => {
  const page = await open({ state: baseState({ rules: { duoOnly: true } }),
    respond: url => url.startsWith('/api/duo/partners?') ? [{ id: 'alice', name: 'Alice', tableId: '1', table: 'Table 1' }]
      : url === '/api/table/duet/open' ? { ok: true } : undefined });
  await page.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(page);
  // Regression: relecture (passe 4) — un toast d'erreur rouge se posait sur la
  // fiche et cachait son titre et son explication pendant 4 s : la fiche dit
  // elle-même qu'il n'y a personne (client-open-duo-layout.test.js mesure).
  assert.equal(page.toast().hidden, true, 'pas de toast d’erreur par-dessus la fiche');
  assert.equal(page.sheetOpen(), true, 'et une fiche plutôt qu’un simple refus');
  assert.equal(page.find('sheetPanel', '[data-duo-alone]').textContent, 'Aucun partenaire disponible pour l’instant.');
  assert.match(page.sheetHtml(), /Ce soir, le bar ne prend que des duos : ce titre attend un partenaire pour passer\./);
  assert.equal(page.node('openDuetInstead').textContent, 'Qui veut chanter en duo avec moi ?');
  await page.click(page.node('openDuetInstead'));
  await page.tap('sheetPanel', '[data-open-call]');
  assert.deepEqual(page.posts.at(-1), ['/api/table/duet/open', { table: '1', access: 'secret', personId: 'alice',
    song: { songId: 9, title: 'Tube', artist: 'Groupe' } }]);
  assert.equal(page.toast().text, 'Duo ouvert : toute la salle peut postuler pour chanter avec Alice.');
  // Hors « Duos uniquement » : il partira en solo sans partenaire, c'est dit.
  const free = await open({ respond: url => url.startsWith('/api/duo/partners?') ? [] : undefined });
  await free.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(free);
  assert.match(free.sheetHtml(), /Sans partenaire avant son tour, Alice chantera seul\./);
  // Un appel déjà ouvert pour Alice : la même fiche, un second appel reste possible.
  const busy = baseState();
  busy.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', duet: { state: 'open', kind: 'duo' } }];
  const taken = await open({ state: busy, respond: url => url.startsWith('/api/duo/partners?') ? [] : undefined });
  await taken.tap('peopleList', '[data-duet-song="alice"]');
  await pickCatalogSong(taken);
  assert.equal(taken.sheetOpen(), true);
  assert.equal(taken.toast().hidden, true);
  assert.ok(taken.$('openDuetInstead'), 'plusieurs appels à la fois');
});

// ------------------------------------------------------------------ lot B
// Refus de duo motivé (plan du 8 novembre, B3 et B4) : étape « Que dire à
// {from} ? », petit mot de 80 points de code, messages chez l'invitant et
// notifications des messages de duo par le service worker.
const invitedState = (invite = { entryId: 'x1', fromName: 'Zoé', song: { title: 'Hit' } }, extra = {}) => {
  const state = baseState();
  state.tablePeople[0] = person('alice', 'Alice', { invites: [invite], ...extra });
  return state;
};
const answerRoute = (url, body, self) => {
  if (url === '/api/table/duet/answer') self.state.tablePeople[0].invites = self.state.tablePeople[0].invites.filter(i => i.entryId !== body.entryId);
  return undefined;
};
const declineChoices = page => page.node('attentionChoices').querySelectorAll('button').map(button => [button.textContent.trim(), button.className, button.dataset.attn]);

test('B3 : « Refuser » ouvre « Que dire à Zoé ? » : six commandes dans l’ordre et leurs classes, focus sur la première réponse, libellé et compteur reliés au champ', async () => {
  const page = await open({ state: invitedState(), respond: answerRoute });
  assert.equal(page.node('attentionCount').textContent, '', 'une seule invitation : pas de « 1 / 2 »');
  await page.tap('attentionChoices', '[data-attn="no"]');
  assert.equal(page.node('attentionTitle').textContent, 'Que dire à Zoé ?');
  assert.equal(page.node('attentionTitle').getAttribute('tabindex'), '-1');
  assert.deepEqual(declineChoices(page), [
    ['🤔 Je ne la connais pas bien', 'btn', 'reason'], ['😅 Trop dur pour moi', 'btn', 'reason'], ['🙏 Pas cette fois, merci !', 'btn', 'reason'],
    ['Envoyer', 'btn primary', 'note'], ['Refuser sans rien dire', 'btn ghost later', 'plain'], ['Retour', 'btn ghost later', 'back']]);
  const answers = page.node('attentionChoices').querySelectorAll('[data-attn="reason"]');
  assert.ok(answers.every(button => button.querySelector('span').getAttribute('aria-hidden') === 'true'), 'émoji caché aux lecteurs d’écran');
  assert.ok(page.document.activeElement === answers[0], 'focus sur la première réponse, jamais sur le champ');
  assert.equal(page.node('attentionChoices').querySelector('label').getAttribute('for'), 'declineNote');
  assert.equal(page.node('attentionChoices').querySelector('label').textContent, 'Ou écris un petit mot (80 caractères au plus)');
  assert.equal(page.node('declineNote').getAttribute('aria-describedby'), 'declineCount');
  assert.equal(page.node('declineCount').textContent, '0 / 80');
  assert.equal(page.node('declineCount').getAttribute('aria-live'), null, 'aucune région vivante');
  assert.match(page.node('declineCount').className, /\btiny\b.*\bmuted\b/);
  assert.equal(page.node('attentionCount').textContent, '', 'l’étape ne compte pas en plus de son invitation');
  // « Envoyer » : inactif vide ou fait d'espaces, actif dès un caractère visible.
  const send = () => page.find('attentionChoices', '[data-attn="note"]');
  assert.equal(send().disabled, true);
  await page.type('declineNote', '   ');
  assert.equal(send().disabled, true);
  await page.type('declineNote', 'a');
  assert.equal(send().disabled, false);
  assert.equal(page.node('declineCount').textContent, '1 / 80');
  // Sans prénom d'invitant : « Que répondre ? ».
  const anonymous = await open({ state: invitedState({ entryId: 'x1', fromName: '', song: { title: 'Hit' } }) });
  await anonymous.tap('attentionChoices', '[data-attn="no"]');
  assert.equal(anonymous.node('attentionTitle').textContent, 'Que répondre ?');
});

test('B3 : réponse toute faite seule ou avec le petit mot, petit mot seul par « Envoyer » ou Entrée, « Refuser sans rien dire » : corps envoyés et toast', async () => {
  const cases = [
    [async page => page.tap('attentionChoices', '[data-reason="tooHard"]'), { reason: 'tooHard' }],
    [async page => { await page.type('declineNote', 'Une autre fois ?'); await page.tap('attentionChoices', '[data-reason="notNow"]'); }, { reason: 'notNow', message: 'Une autre fois ?' }],
    [async page => { await page.type('declineNote', 'Bientôt'); await page.tap('attentionChoices', '[data-attn="note"]'); }, { message: 'Bientôt' }],
    [async page => { await page.type('declineNote', 'Par Entrée'); page.dispatch(page.node('declineNote'), 'keydown', { key: 'Enter' }); page.dispatch(page.node('declineNote'), 'keydown', { key: 'Enter' }); await page.settle(); }, { message: 'Par Entrée' }],
    [async page => { await page.type('declineNote', 'brouillon ignoré'); await page.tap('attentionChoices', '[data-attn="plain"]'); }, {}],
  ];
  for (const [act, extra] of cases) {
    const page = await open({ state: invitedState(), respond: answerRoute });
    await page.tap('attentionChoices', '[data-attn="no"]');
    await act(page);
    const sent = page.posts.filter(([url]) => url === '/api/table/duet/answer');
    assert.equal(sent.length, 1, `une seule requête : ${JSON.stringify(extra)}`);
    assert.deepEqual(sent[0][1], { table: '1', access: 'secret', personId: 'alice', entryId: 'x1', accept: false, ...extra });
    assert.equal(page.toast().text, 'Invitation refusée.');
    assert.equal(page.node('attention').hidden, true);
  }
  // Entrée sur un champ vide ou fait d'espaces : rien.
  const empty = await open({ state: invitedState(), respond: answerRoute });
  await empty.tap('attentionChoices', '[data-attn="no"]');
  await empty.type('declineNote', '  ');
  empty.dispatch(empty.node('declineNote'), 'keydown', { key: 'Enter' });
  await empty.settle();
  assert.equal(empty.posts.filter(([url]) => url === '/api/table/duet/answer').length, 0);
  // Une demande « Duo ? » se refuse toujours d'un appui, sans étape.
  const join = baseState();
  join.tablePeople[0] = person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre' }],
    joinRequests: [{ entryId: 'e1', fromId: 'marc', fromName: 'Marc', song: { title: 'Mon titre' } }] });
  const asked = await open({ state: join, respond: (url, body, self) => { if (url === '/api/table/duet/join/answer') self.state.tablePeople[0].joinRequests = []; } });
  await asked.tap('attentionChoices', '[data-attn="no"]');
  assert.deepEqual(asked.posts.filter(([url]) => url !== '/api/table/duet/seen').at(-1), ['/api/table/duet/join/answer',
    { table: '1', access: 'secret', personId: 'alice', entryId: 'e1', fromId: 'marc', accept: false }]);
});

test('B3 : petit mot de 80 points de code au plus, émojis compris, compteur à 80 / 80 ; sans Intl.Segmenter, la saisie marche', async () => {
  for (const noSegmenter of [false, true]) {
    const page = await open({ state: invitedState(), noSegmenter });
    await page.tap('attentionChoices', '[data-attn="no"]');
    await page.type('declineNote', 'a'.repeat(79) + '😀😀');
    assert.equal([...page.node('declineNote').value].length, 80, `81e point de code refusé (sans Segmenter : ${noSegmenter})`);
    assert.equal(page.node('declineCount').textContent, '80 / 80');
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    await page.type('declineNote', 'a'.repeat(78) + family);
    assert.equal(page.node('declineNote').value, noSegmenter ? 'a'.repeat(78) + '\u{1F468}‍' : 'a'.repeat(78),
      noSegmenter ? 'par points de code' : 'l’émoji de plusieurs points de code n’est pas coupé');
    await page.type('declineNote', 'é');
    assert.equal(page.node('declineCount').textContent, '1 / 80', '« é » composé (NFC) compte pour un');
  }
});

// Relecture de 4c6c2af : deux invitations sur la fiche, liste redessinée. Le
// focus revient au bouton de la même invitation, jamais à celui de l'autre,
// qui partirait d'un appui (focusMark, findMark : `data-invite-entry`).
test('B3 : deux invitations sur la fiche, liste redessinée : le focus revient au bouton de la même invitation, jamais à celui de l’autre', async () => {
  const state = invitedState();
  state.tablePeople[0].invites.push({ entryId: 'x2', fromName: 'Max', song: { title: 'Autre' } });
  const page = await open({ state, respond: answerRoute });
  for (let i = 0; i < 3 && !page.node('attention').hidden; i++) await page.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(page.node('attention').hidden, true);
  const button = (answer, entry) => page.find('peopleList', `[data-duet-answer="${answer}"][data-invite-entry="${entry}"]`);
  const pressed = button('no', 'x2');
  pressed.focus();
  await page.click(pressed);
  assert.match(page.node('attentionTitle').textContent, /Max/);
  await page.poll();
  assert.ok(!page.document.contains(pressed), 'liste redessinée pendant l’étape');
  await page.tap('attentionChoices', '[data-attn="back"]');
  assert.equal(page.node('attention').hidden, true);
  assert.ok(page.document.activeElement === button('no', 'x2'), 'le focus revient au « Refuser » de l’invitation de Max');
  // « Accepter » l'invitation de Zoé : elle disparaît, le focus ne passe pas à
  // l'« Accepter » de l'invitation de Max.
  const accept = button('yes', 'x1');
  accept.focus();
  await page.click(accept);
  assert.equal(page.toast().text, 'Duo accepté.');
  assert.ok(page.document.activeElement !== button('yes', 'x2'), 'jamais l’« Accepter » de l’invitation de Max');
});

// Relecture de 80e4e33 : un bouton de retrait (« Retirer sa candidature »,
// « Annuler la demande ») n'a pas de `data-join-from` ; sa demande se
// reconnaît à son titre. Deux candidatures au même auteur : le focus reste au
// « Retirer » du même titre, jamais à celui de l'autre, qui retire d'un appui.
test('retrait : deux candidatures au même auteur, le focus reste au « Retirer » du même titre, jamais à celui de l’autre', async () => {
  const sent = (entryId, title) => ({ open: true, ownerId: 'lea', ownerName: 'Léa', entryId, song: { title }, level: 2, at: 2000 });
  const state = baseState();
  state.tablePeople[0].sentJoinRequests = [sent('o1', 'Titre'), sent('o2', 'Autre')];
  const page = await open({ state, respond: (url, body, self) => {
    if (url === '/api/table/duet/join/cancel') self.state.tablePeople[0].sentJoinRequests = self.state.tablePeople[0].sentJoinRequests.filter(row => row.entryId !== body.entryId);
  } });
  const withdraw = entry => page.find('peopleList', '[data-person-card="alice"]').querySelector(`[data-join-cancel="lea"][data-join-entry="${entry}"]`);
  const pressed = withdraw('o2');
  pressed.focus();
  await page.poll();
  assert.ok(!page.document.contains(pressed), 'liste redessinée');
  assert.ok(page.document.activeElement === withdraw('o2'), 'relevé de 4 s : le focus reste au « Retirer » de « Autre »');
  await page.click(withdraw('o2'));
  assert.ok(withdraw('o1'), 'la candidature sur « Titre » reste');
  assert.ok(page.document.activeElement !== withdraw('o1'), 'jamais le « Retirer » de « Titre »');
});

// Relecture de 80e4e33 : relevé de 4 s pendant un geste, le bouton désactivé
// ayant perdu le focus (`heldFocus`) : le focus revient au bouton de la même
// invitation ; l'invitation partie, il ne va nulle part, jamais à l'autre.
test('B3 : geste en cours, bouton sans focus : le relevé rend le focus à la même invitation ; partie, jamais à l’autre', async () => {
  const state = invitedState();
  state.tablePeople[0].invites.push({ entryId: 'x2', fromName: 'Max', song: { title: 'Autre' } });
  let release;
  const page = await open({ state, respond: (url, body, self) => url === '/api/table/duet/answer'
    ? new Promise(resolve => { release = () => { answerRoute(url, body, self); resolve({ ok: true }); }; }) : undefined });
  for (let i = 0; i < 3 && !page.node('attention').hidden; i++) await page.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(page.node('attention').hidden, true);
  const accept = entry => page.find('peopleList', `[data-duet-answer="yes"][data-invite-entry="${entry}"]`);
  accept('x1').focus();
  await page.click(accept('x1'));
  // Le navigateur retire le focus au bouton désactivé pendant le geste.
  page.document.activeElement = page.document.body;
  await page.poll();
  assert.ok(page.document.activeElement === accept('x1'), 'le focus revient à l’« Accepter » de l’invitation de Zoé');
  page.document.activeElement = page.document.body;
  release();
  await page.settle();
  assert.equal(page.toast().text, 'Duo accepté.');
  assert.ok(page.document.activeElement !== accept('x2'), 'jamais l’« Accepter » de l’invitation de Max');
});

// Relecture de 80e4e33 : relevé de 4 s, focus sur le « Refuser » d'un
// candidat ; il y reste, que la liste garde son ordre ou que les niveaux la
// réordonnent.
test('candidatures : relevé de 4 s, le focus reste au « Refuser » du même candidat, même quand les niveaux réordonnent la liste', async () => {
  const row = (fromId, table, level, at) => ({ open: true, fromId, fromName: 'Léa', fromLabel: `Léa · ${table}`, entryId: 'e1', song: { title: 'Mon titre' }, level, at });
  const state = baseState();
  state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre', artist: 'Moi', duet: { state: 'open', kind: 'duo' } }];
  state.tablePeople[0].joinRequests = [row('lea2', 'Table 2', 3, 1000), row('lea3', 'Table 3', 1, 2000)];
  const page = await open({ state });
  await page.tap('attentionChoices', '[data-attn="later"]');
  const refuses = () => [...page.find('peopleList', '[data-person-card="alice"]').querySelectorAll('[data-join-answer="no"][data-join-open]')];
  const refuse = from => refuses().find(node => node.getAttribute('data-join-from') === from);
  assert.deepEqual(refuses().map(node => node.getAttribute('data-join-from')), ['lea2', 'lea3']);
  const pressed = refuse('lea3');
  pressed.focus();
  await page.poll();
  assert.ok(!page.document.contains(pressed), 'liste redessinée');
  assert.ok(page.document.activeElement === refuse('lea3'), 'même ordre : le « Refuser » de Léa · Table 3');
  page.state.tablePeople[0].joinRequests = [row('lea2', 'Table 2', 1, 1000), row('lea3', 'Table 3', 3, 2000)];
  await page.poll();
  assert.deepEqual(refuses().map(node => node.getAttribute('data-join-from')), ['lea3', 'lea2'], 'niveaux inversés : liste réordonnée');
  assert.ok(page.document.activeElement === refuse('lea3'), 'liste réordonnée : toujours le « Refuser » de Léa · Table 3');
});

// Relecture de 80e4e33 : « Refuser » d'une demande « Duo ? » en échec, le
// bouton désactivé ayant perdu le focus pendant l'envoi : le focus revient au
// « Refuser » de la même demande, jamais à celui de l'autre demande du titre.
test('demandes « Duo ? » : refus en échec, le focus revient au « Refuser » de la même demande', async () => {
  const state = baseState();
  state.tablePeople[0].joinRequests = [{ entryId: 'e1', fromId: 'bob', fromName: 'Bob', song: { title: 'Mon titre' } },
    { entryId: 'e1', fromId: 'max', fromName: 'Max', song: { title: 'Mon titre' } }];
  const page = await open({ state, respond: (url, body, self) => {
    if (url !== '/api/table/duet/join/answer') return undefined;
    // Le navigateur retire le focus au bouton désactivé pendant l'envoi.
    self.document.activeElement = self.document.body;
    return reply(400, { error: 'Cette demande de duo n’est plus valable.' });
  } });
  for (let i = 0; i < 3 && !page.node('attention').hidden; i++) await page.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(page.node('attention').hidden, true);
  const refuse = from => page.find('peopleList', `[data-join-answer="no"][data-join-from="${from}"]`);
  refuse('max').focus();
  await page.click(refuse('max'));
  assert.equal(page.toast().text, 'Cette demande de duo n’est plus valable.');
  assert.ok(page.document.activeElement === refuse('max'), 'le focus revient au « Refuser » de Max');
  assert.ok(page.document.activeElement !== refuse('bob'), 'jamais le « Refuser » de Bob');
});

test('B3 : Retour depuis la fenêtre (invitation rendue, brouillon gardé), depuis la fiche (fenêtre fermée, focus rendu) ; invitation disparue : l’étape se ferme', async () => {
  const page = await open({ state: invitedState(), respond: answerRoute });
  await page.tap('attentionChoices', '[data-attn="no"]');
  await page.type('declineNote', 'brouillon');
  await page.tap('attentionChoices', '[data-attn="back"]');
  assert.equal(page.node('attention').hidden, false);
  assert.equal(page.node('attentionTitle').textContent, 'Zoé propose un duo à Alice');
  await page.tap('attentionChoices', '[data-attn="no"]');
  assert.equal(page.node('declineNote').value, 'brouillon', 'le brouillon est rendu');
  assert.equal(page.node('declineCount').textContent, '9 / 80');
  // Depuis la fiche, invitation remise à plus tard : Retour ferme la fenêtre et rend le focus.
  await page.tap('attentionChoices', '[data-attn="back"]');
  await page.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(page.node('attention').hidden, true);
  const refuse = page.find('peopleList', '[data-duet-answer="no"]');
  refuse.focus();
  await page.click(refuse);
  assert.equal(page.node('attention').hidden, false, 'la fiche ouvre l’étape dans la fenêtre des demandes');
  assert.equal(page.node('attentionTitle').textContent, 'Que dire à Zoé ?');
  assert.equal(page.node('declineNote').value, 'brouillon');
  assert.equal(page.posts.filter(([url]) => url === '/api/table/duet/answer').length, 0, 'aucune réponse envoyée');
  await page.tap('attentionChoices', '[data-attn="back"]');
  assert.equal(page.node('attention').hidden, true);
  assert.ok(page.document.activeElement === refuse, 'le focus revient au bouton de la fiche');
  // Invitation disparue pendant l'étape (expirée) : l'étape se ferme.
  await page.click(page.find('peopleList', '[data-duet-answer="no"]'));
  page.state.tablePeople[0].invites = [];
  await page.poll();
  assert.equal(page.node('attention').hidden, true);
});

test('B3 : pendant l’envoi tout est inactif ; panne réseau, invitation expirée et mise à jour dans #attentionError, brouillon gardé, « Envoyer » selon le champ', async () => {
  for (const [failure, text] of [[new TypeError('Failed to fetch'), 'Connexion perdue : réessaie dans un instant.'],
    [reply(409, { error: 'Invitation expirée.' }), 'Invitation expirée.'],
    [reply(503, { error: 'Mise à jour en cours : réessaie dans une minute.', code: 'SERVER_UPDATING' }), null]]) {
    let fail = true;
    const page = await open({ state: invitedState(), respond: (url, body, self) => {
      if (url === '/api/table/duet/answer' && fail) return failure;
      return answerRoute(url, body, self);
    } });
    await page.tap('attentionChoices', '[data-attn="no"]');
    await page.type('declineNote', 'mon mot');
    await page.tap('attentionChoices', '[data-reason="tooHard"]');
    assert.equal(page.node('attentionError').hidden, false);
    if (text) assert.equal(page.node('attentionError').textContent, text);
    assert.equal(page.node('declineNote').value, 'mon mot', 'brouillon gardé');
    assert.ok(declineChoices(page).every((choice, i) => page.node('attentionChoices').querySelectorAll('button')[i].disabled === false), 'boutons rendus');
    await page.type('declineNote', '');
    assert.equal(page.find('attentionChoices', '[data-attn="note"]').disabled, true, '« Envoyer » suit le champ');
    fail = false;
    await page.tap('attentionChoices', '[data-attn="plain"]');
    assert.equal(page.toast().text, 'Invitation refusée.');
  }
  // Deux touchers sur une réponse pendant l'envoi : une seule requête.
  let release;
  const slow = await open({ state: invitedState(), respond: (url, body, self) => {
    if (url === '/api/table/duet/answer') return new Promise(resolve => { release = () => { answerRoute(url, body, self); resolve({ ok: true }); }; });
    return undefined;
  } });
  await slow.tap('attentionChoices', '[data-attn="no"]');
  const first = slow.find('attentionChoices', '[data-reason="notNow"]');
  slow.dispatch(first, 'click');
  slow.dispatch(first, 'click');
  await slow.settle();
  assert.ok(slow.node('attentionChoices').querySelectorAll('button').every(button => button.disabled), 'tout est inactif pendant l’envoi');
  release();
  await slow.settle();
  assert.equal(slow.posts.filter(([url]) => url === '/api/table/duet/answer').length, 1);
});

test('B3 : pendant la saisie, deux relevés ne recréent pas le champ, ni son ni vibration ; une présence qui passe devant prend le focus au titre, puis l’étape revient avec son brouillon', async () => {
  const page = await open({ state: invitedState(), respond: (url, body, self) => {
    if (url === '/api/table/confirm') self.state.tablePeople[0].needConfirm = false;
    return answerRoute(url, body, self);
  } });
  await page.tap('attentionChoices', '[data-attn="no"]');
  const field = page.node('declineNote');
  field.focus();
  await page.type('declineNote', 'en cours');
  const vibrations = page.vibrations.length;
  await page.poll();
  await page.poll();
  assert.ok(page.node('declineNote') === field, 'même champ');
  assert.equal(field.value, 'en cours');
  assert.ok(page.document.activeElement === field, 'focus gardé');
  assert.equal(page.vibrations.length, vibrations, 'ni vibration ni son de plus');
  assert.equal(page.document.title, '(1) Karaoké — ma table', 'la demande comptée une seule fois');
  // Présence demandée pendant la saisie : elle passe devant, focus au titre.
  page.state.tablePeople[0].needConfirm = true;
  page.state.tablePeople[0].songs = [{ entryId: 'e1', songId: 1, title: 'Mon titre' }];
  await page.poll();
  assert.match(page.node('attentionTitle').textContent, /bientôt au tour/);
  assert.ok(page.document.activeElement === page.node('attentionTitle'), 'focus au titre, pas à « Je suis là »');
  await page.tap('attentionChoices', '[data-attn="confirm"]');
  assert.equal(page.node('attentionTitle').textContent, 'Que dire à Zoé ?', 'l’étape revient');
  assert.equal(page.node('declineNote').value, 'en cours', 'avec son brouillon');
  assert.equal(page.node('declineCount').textContent, '8 / 80');
});

test('B3 : messages chez l’invitant, quatre cas en français et en anglais, petit mot échappé ; duoAccepted', async () => {
  const notice = (id, params, kind = 'duoRefused') => ({ id, kind, params: { name: 'Léa', title: 'Toxic', ...params }, at: Date.now() });
  const state = baseState();
  state.tablePeople[0] = person('alice', 'Alice', { inbox: [notice('n1', { why: 'tooHard' }), notice('n2', { message: '<b>Une autre fois ?</b>' }),
    notice('n3', { why: 'notNow', message: 'Bientôt' }), notice('n4', { why: 'constructor' }), notice('n5', {}, 'duoAccepted')] });
  const page = await open({ state });
  await page.tap('infoBar', '[data-info-more]');
  // Espaces insécables de la typographie française ramenées à une espace simple.
  const texts = () => page.node('infoBar').querySelectorAll('.info-item p')
    .map(p => p.textContent.replace(/[  ]/g, ' ').replace(/ {2,}/g, ' '));
  assert.deepEqual(texts().slice(0, 5), [
    'Léa ne chantera pas « Toxic » avec Alice : « Trop dur pour moi ». Alice le chantera en solo.',
    'Léa ne chantera pas « Toxic » avec Alice : « <b>Une autre fois ?</b> ». Alice le chantera en solo.',
    'Léa ne chantera pas « Toxic » avec Alice : « Pas cette fois, merci ! » · « Bientôt ». Alice le chantera en solo.',
    'Léa ne chantera pas « Toxic » avec Alice : Alice le chantera en solo.',
    'Léa accepte de chanter « Toxic » avec Alice.']);
  assert.ok(!page.node('infoBar').innerHTML.includes('<b>'), 'petit mot échappé');
  await page.tap('langSwitch', '[data-lang="en"]');
  assert.deepEqual(texts().slice(0, 5), [
    'Léa won’t sing “Toxic” with Alice: “Too hard for me”. Alice will sing it solo.',
    'Léa won’t sing “Toxic” with Alice: “<b>Une autre fois ?</b>”. Alice will sing it solo.',
    'Léa won’t sing “Toxic” with Alice: “Not this time, thanks!” · “Bientôt”. Alice will sing it solo.',
    'Léa won’t sing “Toxic” with Alice: Alice will sing it solo.',
    'Léa agrees to sing “Toxic” with Alice.']);
});

test('B3 : notifications des quatorze messages de duo et des titres retirés : inscription /sw.js en contexte sûr, showNotification si active (titre, texte, tag, data.url sans paramètres), sinon new Notification ; une seule par message ; rechargement sans renotifier ; les autres messages non', async () => {
  const DUO = ['duoRefused', 'duoAccepted', 'duoCancelled', 'duoLeft', 'duoAdded', 'joinAccepted', 'joinRefused', 'joinMissed',
    'joinExpired', 'inviteExpired', 'inviteUnanswered', 'openAccepted', 'openUnanswered', 'openAutoChosen'];
  const REMOVED = ['presenceRemoved', 'tooLongRemoved', 'closingPulled'];
  const OTHERS = ['tableMoved'];
  const withNotices = kinds => {
    const state = baseState();
    state.tablePeople[0] = person('alice', 'Alice', { inbox: kinds.map((kind, i) => ({ id: `n${i}`, kind, params: { name: 'Léa', title: 'Toxic', fromId: 'autre' }, at: Date.now() })) });
    return state;
  };
  const alerts = { secure: true, hidden: true, notification: { permission: 'granted' }, search: '?invitation=jeton', storage: { kfAlerts: '1' } };
  // Mémoire de l'onglet (messages déjà signalés) : sessionStorage, gardé au rechargement.
  const tab = new Map();
  const session = { getItem: key => tab.has(key) ? tab.get(key) : null, setItem: (key, value) => tab.set(key, String(value)), removeItem: key => tab.delete(key) };
  // Inscription active : chaque message de duo passe par showNotification.
  const page = await open({ ...alerts, session, serviceWorker: 'active', state: withNotices([...DUO, ...REMOVED, ...OTHERS]) });
  assert.deepEqual(page.workerRegistrations, [['/sw.js', { scope: '/t/' }]]);
  await page.settle();
  assert.deepEqual(page.notifications.map(n => [n.title, n.worker, n.tag, n.data?.url]),
    [...DUO, ...REMOVED].map((kind, i) => [DUO.includes(kind) ? 'Karaoké : duo' : 'Karaoké : titre retiré', true, `notice:n${i}-1`, '/t/1/secret']), 'sans paramètres dans data.url');
  assert.ok(page.notifications.every(n => n.body && !n.body.includes('undefined')), 'texte du message');
  // Rechargement avec le même stockage : rien de nouveau.
  const again = await open({ ...alerts, session, serviceWorker: 'active', state: withNotices([...DUO, ...REMOVED, ...OTHERS]), storage: Object.fromEntries(page.storage) });
  await again.settle();
  assert.equal(again.notifications.length, 0);
  // Page visible : aucune notification. Hors contexte sûr : pas d'inscription.
  const visible = await open({ ...alerts, hidden: false, serviceWorker: 'active', state: withNotices(['duoRefused']) });
  await visible.settle();
  assert.equal(visible.notifications.length, 0);
  const plainHttp = await open({ ...alerts, secure: false, serviceWorker: 'active', state: withNotices([]) });
  assert.deepEqual(plainHttp.workerRegistrations, []);
  // Sans service worker, ou inscription refusée : new Notification, sans erreur.
  for (const serviceWorker of [undefined, 'refused']) {
    const fallback = await open({ ...alerts, ...(serviceWorker ? { serviceWorker } : {}), state: withNotices(['duoAccepted']) });
    await fallback.settle();
    assert.deepEqual(fallback.notifications.map(n => [n.title, n.worker, n.tag]), [['Karaoké : duo', undefined, 'notice:n0-1']], String(serviceWorker));
  }
  // Inscription en cours, prête avant 3 s : la notification attend, puis passe par le service worker.
  const pending = await open({ ...alerts, serviceWorker: 'pending', state: withNotices(['duoLeft']) });
  await pending.settle();
  assert.equal(pending.notifications.length, 0, 'en attente de l’inscription');
  pending.activateWorker();
  await pending.settle();
  assert.deepEqual(pending.notifications.map(n => n.worker), [true]);
  // Jamais prête : au minuteur de 3 s, une seule par new Notification, sans erreur s'il lève.
  for (const throws of [false, true]) {
    const stuck = await open({ ...alerts, notification: { permission: 'granted', throws }, serviceWorker: 'pending', state: withNotices(['joinRefused']) });
    await stuck.settle();
    await stuck.runTimers(3000);
    assert.deepEqual(stuck.notifications.map(n => n.worker), throws ? [] : [undefined], `repli (constructeur qui lève : ${throws})`);
    stuck.activateWorker();
    await stuck.settle();
    assert.equal(stuck.notifications.length, throws ? 0 : 1, 'prête après le repli : pas de seconde');
  }
  // Page redevenue visible pendant l'attente : aucune notification.
  const back = await open({ ...alerts, serviceWorker: 'pending', state: withNotices(['openAccepted']) });
  await back.settle();
  back.document.hidden = false;
  await back.runTimers(3000);
  assert.equal(back.notifications.length, 0);
});


// ================================================================ déplacement de table (plan du 8 novembre, C3)
const RELOCATED = (personId, name, table) => ({ personId, name, table });
const ANNIV = { id: 'Anniv Julie', name: 'Anniv Julie', individual: false };
const SOLO = { id: 'Comptoir', name: 'En solo', individual: true };
const followUrl = id => `/t/${encodeURIComponent(id)}/acces-neuf`;
const infoTexts = page => page.node('infoBar').querySelectorAll('.info-item').map(item => item.querySelector('p').textContent.replace(/[\u00a0\u202f]/g, ' '));
const follows = page => page.posts.filter(([url]) => url === '/api/table/person/follow');

test('C3 : personne seule déplacée : un seul follow, jeton recopié sous la nouvelle table, page ouverte dans cet onglet', async () => {
  const state = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', ANNIV)] });
  const page = await open({ state, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a' }), kfAlerts: '1' },
    respond: url => url === '/api/table/person/follow' ? { url: followUrl('Anniv Julie'), personId: 'alice' } : undefined });
  assert.deepEqual(follows(page).map(([, body]) => body), [{ table: '1', access: 'secret', token: 'jeton-a' }]);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:Anniv Julie:acces-neuf')), { alice: 'jeton-a' });
  assert.equal(page.storage.get('kfAlerts'), '1', 'notifications : un seul choix par téléphone, rien à recopier');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {}, 'jeton oublié pour cette table');
  assert.deepEqual(page.assigned, ['/t/Anniv%20Julie/acces-neuf']);
  assert.equal(page.node('infoBar').attrs['aria-atomic'], 'false');
});

// Relecture (passe 15) : la fiche de l'application s'ouvre d'elle-même, parfois
// sur un téléphone posé là. Retenu sur une page qui ne gère plus personne, il
// ne montrerait pas « Je suis là ».
test('C3 : fiche de l’application ouverte : la page suit quand même la personne déplacée ; installation en cours : à la fin', async () => {
  for (const installing of [false, true]) {
    const { page } = await alertsPage({ ...UNASKED, respond: url => url === '/api/table/person/follow' ? { url: followUrl('Anniv Julie'), personId: 'alice' } : undefined });
    if (installing) await page.fire('beforeinstallprompt', installInvite('accepted'));
    await page.runTimers(2500);
    if (installing) await page.tap('sheetPanel', '[data-app="install"]');
    page.state = baseState({ managedIds: [], tablePeople: [], relocated: [RELOCATED('alice', 'Alice', ANNIV)] });
    await page.poll();
    assert.deepEqual([appStep(page), page.assigned], installing ? ['wait', []] : ['alerts', ['/t/Anniv%20Julie/acces-neuf']]);
    if (!installing) continue;
    for (let i = 0; i < 2; i++) await page.fire('appinstalled');
    await page.poll();
    assert.deepEqual(page.assigned, ['/t/Anniv%20Julie/acces-neuf']);
  }
});

// L'icône ouvre toujours la table où elle a été posée : le bar en a peut-être
// fait partir la personne depuis.
test('application ouverte sur la table que sa personne a quittée ce soir : un bouton mène à sa place', async () => {
  const state = baseState({ managedIds: [], place: '/t/5/ce-soir' });
  let over = false;
  const page = await open({ state, installed: true, respond: url => over && url.startsWith('/api/state?') ? DEAD_ACCESS() : undefined });
  const link = page.find('infoBar', 'a');
  assert.deepEqual([infoTexts(page), link.textContent, link.attrs.href], [['Ta place et tes chansons de ce soir sont ailleurs.'], 'Ouvrir ma place', '/t/5/ce-soir']);
  assert.deepEqual([page.node('joinBox').hidden, page.replaced], [false, []], 'sans y aller d’office : on peut vouloir inscrire quelqu’un ici');
  assert.equal((await open({ state })).node('infoBar').hidden, true, 'dans le navigateur, rien de neuf');
  over = true;
  await page.poll();
  assert.deepEqual([page.node('fatalBox').hidden, page.node('infoBar').hidden], [false, true], 'soirée close : cette adresse est morte aussi');
});

test('C3 : notifications activées : le suivi dit au serveur quel téléphone le fait', async () => {
  const { page } = await alertsPage({ storage: { ...ON, kfAlertsId: 'abonne-1' }, state: baseState({ managedIds: [], alerts: true, relocated: [RELOCATED('alice', 'Alice', ANNIV)] }),
    respond: url => url === '/api/table/person/follow' ? { url: followUrl('Anniv Julie'), personId: 'alice' } : undefined });
  const [follow] = page.requests.filter(({ url }) => url === '/api/table/person/follow');
  assert.equal(JSON.parse(follow.headers['x-alerts']).id, 'abonne-1');
});

// Relecture (passe 12) : la mémoire des candidats vus (`picks`) suit la
// personne déplacée, comme ses « Plus tard » : sa fenêtre des candidats
// remise à plus tard ne revient pas en sonnant sur la page de sa nouvelle table.
test('C3 : personne déplacée : la mémoire des candidats suit dans la mémoire de l’onglet', async () => {
  const picks = { 'alice:e1': { newest: 2000, next: true } };
  const session = sessionMap({ 'kfAttention:1:secret': JSON.stringify({ snoozed: {}, dismissed: [], seen: [], picks }) });
  const state = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', ANNIV)] });
  const page = await open({ state, session, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a' }) },
    respond: url => url === '/api/table/person/follow' ? { url: followUrl('Anniv Julie'), personId: 'alice' } : undefined });
  assert.deepEqual(page.assigned, ['/t/Anniv%20Julie/acces-neuf']);
  assert.deepEqual(JSON.parse(session.map.get('kfAttention:Anniv Julie:acces-neuf')).picks, picks);
});

// Relecture de 0074278 : « Plus tard » de douze heures ou de dix minutes
// (« Duos uniquement »), puis la personne déplacée : sa fenêtre reste cachée
// sur la page de sa nouvelle table jusqu'au terme, que le bar ait coupé ce
// mode ou non. Relecture de f33419d : mode toujours allumé (il vaut pour
// toute la soirée), et « Plus tard » ordinaire quand le bar l'allume : le
// titre attend alors le choix de son auteur, la fenêtre revient aussitôt.
test('C3 : personne déplacée : sa fenêtre des candidats remise à plus tard suit « Duos uniquement » sur la page de sa nouvelle table', async () => {
  const cases = [
    // Nom, règles au « Plus tard », règles sur la nouvelle page, terme (0 : ne tient pas), vibrations au chargement.
    ['dix minutes, mode coupé', { duoOnly: true }, {}, 10 * 60000, []],
    ['dix minutes, mode toujours allumé', { duoOnly: true }, { duoOnly: true }, 10 * 60000, [[120]]],
    ['douze heures', {}, {}, 12 * 3600000, []],
    ['douze heures, mode allumé', {}, { duoOnly: true }, 0, [ACTION_BUZZ]],
  ];
  for (const [name, before, after, term, buzz] of cases) {
    const session = sessionMap();
    const page = await open({ state: pickState(before), session, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a' }) },
      respond: url => url === '/api/table/person/follow' ? { url: followUrl('Anniv Julie'), personId: 'alice' } : undefined });
    await page.tap('attentionChoices', '[data-attn="later"]');
    page.state = { ...page.state, managedIds: [], relocated: [RELOCATED('alice', 'Alice', ANNIV)] };
    await page.poll();
    assert.deepEqual(page.assigned, ['/t/Anniv%20Julie/acces-neuf']);
    const moved = await open({ state: pickState(after), session, path: '/t/Anniv%20Julie/acces-neuf' });
    const label = after.duoOnly ? 'Plus tard (10 min)' : 'Plus tard';
    assert.deepEqual(moved.vibrations, buzz, `${name} : vibrations au chargement (le message « Duos uniquement » vibre brièvement)`);
    if (!term) {
      assert.equal(moved.node('attention').hidden, false, `${name} : la remise à plus tard ordinaire ne tient pas`);
      assert.equal(moved.find('attentionChoices', '[data-attn="later"]').textContent, label);
      continue;
    }
    assert.equal(moved.node('attention').hidden, true, `${name} : nouvelle table, toujours remise à plus tard`);
    await later(term - 60000, () => moved.poll());
    assert.equal(moved.node('attention').hidden, true, `${name} : pas avant le terme`);
    await later(term + 1000, () => moved.poll());
    assert.equal(moved.node('attention').hidden, false, `${name} : de retour au terme`);
    assert.equal(moved.find('attentionChoices', '[data-attn="later"]').textContent, label);
  }
});

test('C3 : une personne déplacée parmi deux : « Ouvrir sa page », sans × avant le premier usage, onglet nommé, repli dans cet onglet', async () => {
  const state = baseState({ relocated: [RELOCATED('bob', 'Bob', { id: '5', name: 'Table 5', individual: false })] });
  for (const blocked of [false, true]) {
    const page = await open({ state, openBlocked: blocked, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
      respond: url => url === '/api/table/person/follow' ? { url: followUrl('5'), personId: 'bob' } : undefined });
    assert.equal(follows(page).length, 1);
    assert.deepEqual(page.assigned, [], 'Alice reste gérée ici : pas d’ouverture d’office');
    assert.deepEqual(infoTexts(page), ['Bob est maintenant à Table 5 : ses demandes (duo, « Je suis là ») s’affichent sur sa page.']);
    const line = page.node('infoBar').querySelector('[data-follow-open="bob"]').parent.parent;
    assert.equal(line.querySelector('[data-info-dismiss]'), null, 'pas de × avant « Ouvrir sa page »');
    await page.tap('infoBar', '[data-follow-open="bob"]');
    assert.deepEqual(page.opened, [['/t/5/acces-neuf', 'kf-person-bob']]);
    assert.deepEqual(page.assigned, blocked ? ['/t/5/acces-neuf'] : [], blocked ? 'onglet refusé : ouverte dans cet onglet' : 'nouvel onglet');
    assert.ok(page.node('infoBar').querySelector('[data-info-dismiss]'), '× après le premier usage');
    await page.poll();
    assert.equal(follows(page).length, 1, 'un seul follow');
  }
});

test('C3 : follow refusé (403) : jeton oublié au relevé suivant, QR de reprise ; panne réseau : jeton gardé, nouvel essai, QR de reprise au troisième', async () => {
  const state = baseState({ relocated: [RELOCATED('bob', 'Bob', { id: '5', name: 'Table 5', individual: false })] });
  let answer = reply(403, { error: 'Ce téléphone ne peut pas reprendre cette personne : demande au bar son QR de reprise.', code: 'FOLLOW_REFUSED' });
  const page = await open({ state, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url === '/api/table/person/follow' ? answer : undefined });
  // Le refus n'oublie pas le jeton d'après l'état d'avant la requête : le
  // relevé suivant tranche (Bob n'est pas revenu ici).
  await page.poll();
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), { alice: 'jeton-a' });
  assert.deepEqual(infoTexts(page), ['Bob est maintenant à Table 5. Demande au bar son QR de reprise.']);
  answer = new Error('réseau');
  const fresh = await open({ state, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url === '/api/table/person/follow' ? answer : undefined });
  assert.deepEqual(JSON.parse(fresh.storage.get('kfPeople:1:secret')), { alice: 'jeton-a', bob: 'jeton-b' }, 'jeton gardé pendant le suivi');
  assert.deepEqual(infoTexts(fresh), ['Bob est maintenant à Table 5.']);
  answer = reply(503, { error: 'Mise à jour en cours. Réessaie dans quelques instants.', code: 'SERVER_UPDATING' });
  await fresh.poll(); await fresh.poll();
  assert.deepEqual(infoTexts(fresh), ['Bob est maintenant à Table 5.'], 'une mise à jour ne compte pas');
  answer = new Error('réseau');
  await fresh.poll(); await fresh.poll();
  assert.deepEqual(infoTexts(fresh), ['Bob est maintenant à Table 5. Demande au bar son QR de reprise.'], 'trois échecs');
  answer = { url: followUrl('5'), personId: 'bob' };
  await fresh.poll();
  assert.deepEqual(infoTexts(fresh), ['Bob est maintenant à Table 5 : ses demandes (duo, « Je suis là ») s’affichent sur sa page.']);
});

test('C3 : deux personnes de ce téléphone vers « En solo » : « Qui le garde ? » sans ×, aucun follow avant le choix, un seul après', async () => {
  const state = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', SOLO)] });
  const session = sessionMap();
  const page = await open({ state, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) }, session,
    respond: url => url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined });
  await page.poll();
  assert.equal(follows(page).length, 0);
  assert.deepEqual(infoTexts(page), ['Alice et Bob passent en solo : ce téléphone ne garde qu’une personne. Qui le garde ?']);
  assert.equal(page.node('infoBar').querySelector('[data-info-dismiss]'), null);
  assert.equal(page.node('infoBar').querySelector('[data-follow-keep="alice"]').attrs['aria-label'], 'Alice garde ce téléphone');
  await page.tap('infoBar', '[data-follow-keep="alice"]');
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a']);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:Comptoir:acces-neuf')), { alice: 'jeton-a' });
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf'], 'ce téléphone ne gère plus personne ici : la page gardée s’ouvre');
  // Mémoire de l'onglet : l'avis de Bob suit sur la page d'Alice, pas celui d'Alice (même page).
  const carried = JSON.parse(session.map.get('kfFollow:Comptoir:acces-neuf') || 'null');
  assert.deepEqual(Object.keys(carried?.follows || {}), ['bob'], 'seul l’avis de Bob suit');
  assert.equal(carried.follows.bob.status, 'refused');
});

test('C3 : « Qui le garde ? » puis Bob ramené par le bar : question retirée, Alice seule suivie, jeton de Bob gardé', async () => {
  let current = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) :
      url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined });
  await page.poll();
  assert.deepEqual(infoTexts(page), ['Alice et Bob passent en solo : ce téléphone ne garde qu’une personne. Qui le garde ?']);
  // Le bar ramène Bob à cette table avant le choix : la question n'a plus lieu d'être.
  current = baseState({ managedIds: ['bob'], tablePeople: [person('bob', 'Bob')], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  await page.poll();
  await page.settle();
  assert.ok(!infoTexts(page).some(text => /Qui le garde|Bob est maintenant/.test(text)), infoTexts(page).join(' | '));
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'Alice seule suivie');
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, 'jeton-b', 'Bob reste géré par ce téléphone');
});

test('C3 : « Qui le garde ? » répondu avant le relevé qui voit Bob ramené : jeton de Bob gardé, aucun avis pour lui', async () => {
  let current = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) :
      url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined });
  await page.poll();
  // Le bar ramène Bob ici ; « Alice » est touché avant que la page ne le relise.
  current = baseState({ managedIds: ['bob'], tablePeople: [person('bob', 'Bob')], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  await page.tap('infoBar', '[data-follow-keep="alice"]');
  await page.settle();
  await page.poll();
  assert.deepEqual(page.assigned, [], 'Bob est revenu ici : la page reste');
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, 'jeton-b', 'Bob reste géré par ce téléphone');
  assert.ok(!infoTexts(page).some(text => /Bob/.test(text)), infoTexts(page).join(' | '));
});

test('C3 : relevé de 4 s pendant le follow : le succès va à l’entrée suivie, page ouverte, aucun « QR de reprise »', async () => {
  let release = null;
  const held = new Promise(resolve => { release = resolve; });
  const page = await open({ state: baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', ANNIV)] }),
    storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a' }) },
    respond: url => url === '/api/table/person/follow' ? held : undefined });
  await page.poll();
  release({ url: followUrl('Anniv Julie'), personId: 'alice' });
  await page.settle();
  assert.deepEqual(page.assigned, ['/t/Anniv%20Julie/acces-neuf'], 'sa page s’ouvre');
  assert.ok(!infoTexts(page).some(text => /QR de reprise/.test(text)), infoTexts(page).join(' | '));
});

// Jeton d'une personne que ce téléphone ne suit pas (« Qui le garde ? », 403) :
// oublié avant de quitter la page, même source fermée, jamais d'après un relevé
// parti avant le refus ; le refus est gardé à côté des jetons (onglet neuf).
const BOTH_SOLO = extra => baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', SOLO)], ...extra });
const FOLLOW_REFUSED = () => reply(403, { error: 'Ce téléphone ne peut pas reprendre cette personne : demande au bar son QR de reprise.', code: 'FOLLOW_REFUSED' });

test('C3 : « Qui le garde ? » puis départ : jeton de Bob oublié avant d’ouvrir la page d’Alice', async () => {
  const page = await open({ state: BOTH_SOLO(), storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined });
  await page.poll();
  await page.tap('infoBar', '[data-follow-keep="alice"]');
  await page.settle();
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf'], 'la page d’Alice s’ouvre');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {}, 'plus aucun jeton sous la table quittée');
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'Bob n’est pas suivi');
});

test('C3 : source fermée, suivi refusé (403) : jeton oublié avant la fin des relevés', async () => {
  const closed = { relocated: [RELOCATED('bob', 'Bob', { id: '5', name: 'Table 5', individual: false })], tableClosed: true };
  const page = await open({ storage: { 'kfPeople:1:secret': JSON.stringify({ bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? closed : url === '/api/table/person/follow' ? FOLLOW_REFUSED() : undefined });
  await page.poll();
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {}, 'jeton oublié');
  assert.deepEqual(infoTexts(page), ['Bob est maintenant à Table 5. Demande au bar son QR de reprise.']);
  const before = page.requests.length;
  await page.poll(); await page.poll();
  assert.ok(page.requests.length - before <= 1, 'plus de relevé une fois le suivi tranché');
});

test('C3 : refus gardé à côté des jetons : un onglet neuf ne relance pas le suivi de la personne non gardée', async () => {
  const state = BOTH_SOLO({ managedIds: ['carol'], tablePeople: [person('carol', 'Carol')] });
  const respond = url => url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined;
  const page = await open({ state, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b', carol: 'jeton-c' }) }, respond });
  await page.poll();
  await page.tap('infoBar', '[data-follow-keep="alice"]');
  await page.settle();
  assert.deepEqual(page.assigned, [], 'Carol est gérée ici : la page reste');
  // Onglet fermé avant le relevé suivant, puis QR rescanné : même stockage, mémoire de l'onglet vide.
  const fresh = await open({ state, storage: Object.fromEntries(page.storage), respond });
  await fresh.poll();
  assert.deepEqual(follows(fresh), [], 'aucun suivi de Bob depuis l’onglet neuf');
  assert.deepEqual(Object.keys(JSON.parse(fresh.storage.get('kfPeople:1:secret'))), ['carol'], 'jeton de Bob oublié par le relevé');
  assert.deepEqual(infoTexts(fresh).filter(text => /Bob/.test(text)), ['Bob est maintenant en solo. Demande au bar son QR de reprise.']);
});

test('C3 : relevé parti avant « Qui le garde ? » : il ne tranche pas ; Bob ramené ici garde son jeton, sans avis', async () => {
  const before = BOTH_SOLO({ managedIds: ['carol'], tablePeople: [person('carol', 'Carol')] });
  let current = before;
  let held = null;
  const page = await open({ state: before, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b', carol: 'jeton-c' }) },
    respond: url => {
      if (url.startsWith('/api/state?')) return held ? new Promise(resolve => { held.release = resolve; }) : JSON.parse(JSON.stringify(current));
      return url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined;
    } });
  await page.poll();
  // Un relevé part et tarde ; le bar ramène Bob ici ; « Alice » est touché ensuite.
  held = {};
  await page.poll();
  const stale = held;
  held = null;
  current = baseState({ managedIds: ['carol', 'bob'], tablePeople: [person('carol', 'Carol'), person('bob', 'Bob')], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  await later(5, () => page.tap('infoBar', '[data-follow-keep="alice"]'));
  stale.release(JSON.parse(JSON.stringify(before)));
  await page.settle();
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, 'jeton-b', 'le relevé d’avant le choix ne tranche pas');
  await later(10, () => page.poll());
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, 'jeton-b', 'Bob ramené ici : son jeton reste');
  assert.ok(!infoTexts(page).some(text => /Bob/.test(text)), infoTexts(page).join(' | '));
});

const SOLO_DEVICE_USED = () => reply(403, { error: 'Ce téléphone a déjà un prénom inscrit. Chacun utilise son propre téléphone.', code: 'SOLO_DEVICE_USED' });

// « Qui le garde ? » et suivis vers « En solo » : la question est posée dès que
// deux personnes y passent sans suivi parti, un suivi « En solo » en cours la
// suspend, son succès tranche pour les autres.
const KEEP_BUTTONS = page => page.node('infoBar').querySelectorAll('[data-follow-keep]').map(button => button.textContent);
const BOB_CAROL_HERE = extra => baseState({ managedIds: ['bob', 'carol'], tablePeople: [person('bob', 'Bob'), person('carol', 'Carol')], ...extra });
const THREE = { alice: 'jeton-a', bob: 'jeton-b', carol: 'jeton-c' };

test('C3 : suivi d’Alice vers « En solo » en cours quand Bob y passe aussi : pas de question, Bob non suivi, page d’Alice ouverte', async () => {
  let release = null;
  const held = new Promise(resolve => { release = resolve; });
  let current = baseState({ managedIds: ['bob'], tablePeople: [person('bob', 'Bob')], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: (url, body) => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url !== '/api/table/person/follow' ? undefined
      : body.token === 'jeton-a' ? held : SOLO_DEVICE_USED() });
  // Le suivi d'Alice est parti ; le bar passe aussi Bob « En solo ».
  current = BOTH_SOLO();
  await page.poll();
  assert.ok(!infoTexts(page).some(text => /Qui le garde/.test(text)), infoTexts(page).join(' | '));
  release({ url: followUrl('Comptoir'), personId: 'alice' });
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'ce téléphone garde Alice : Bob n’est pas suivi');
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf'], 'la page d’Alice s’ouvre');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {});
});

test('C3 : suivi d’Alice vers « En solo » en cours puis refusé (403), Bob et Carol y passent aussi : « Qui le garde ? », aucun suivi enchaîné', async () => {
  let refuse = null;
  let current = BOB_CAROL_HERE({ relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify(THREE) },
    respond: (url, body) => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url !== '/api/table/person/follow' ? undefined
      : body.token === 'jeton-a' ? reply(403, new Promise(resolve => { refuse = () => resolve({ error: 'refus', code: 'FOLLOW_REFUSED' }); }))
        : { url: followUrl('Comptoir'), personId: 'bob' } });
  current = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', SOLO), RELOCATED('carol', 'Carol', SOLO)] });
  await page.poll();
  assert.deepEqual(KEEP_BUTTONS(page), [], 'suivi d’Alice en cours : pas de question');
  const buzzes = page.vibrations.length;
  refuse();
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'aucun suivi enchaîné');
  assert.deepEqual(KEEP_BUTTONS(page), ['Bob', 'Carol']);
  assert.equal(page.vibrations.length - buzzes, 1, 'question posée hors d’un relevé : elle alerte aussi');
});

test('C3 : suivi d’Alice vers « En solo » en panne, Bob y passe aussi : « Qui le garde ? » au relevé suivant', async () => {
  let current = baseState({ managedIds: ['bob'], tablePeople: [person('bob', 'Bob')], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url === '/api/table/person/follow' ? new Error('réseau') : undefined });
  current = BOTH_SOLO();
  await page.poll();
  assert.deepEqual(infoTexts(page), ['Alice et Bob passent en solo : ce téléphone ne garde qu’une personne. Qui le garde ?']);
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'un essai, puis la question');
});

test('C3 : suivi d’Alice vers « En solo » en cours, Bob en attente, puis nouveau QR de la table : Bob non suivi, page d’Alice ouverte', async () => {
  let release = null;
  const held = new Promise(resolve => { release = resolve; });
  let current = baseState({ managedIds: ['bob'], tablePeople: [person('bob', 'Bob')], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? (current[REPLY] ? current : JSON.parse(JSON.stringify(current)))
      : url === '/api/table/person/follow' ? held : undefined });
  current = BOTH_SOLO();
  await page.poll();
  current = DEAD_ACCESS();
  await page.poll();
  release({ url: followUrl('Comptoir'), personId: 'alice' });
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a']);
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf'], 'la page d’Alice s’ouvre');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {});
  assert.equal(page.storage.get('kfRefused:1:secret'), undefined);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:Comptoir:acces-neuf')), { alice: 'jeton-a' }, 'le suivi en cours garde son jeton jusqu’à la copie');
});

test('C3 : soliste déjà gardé, Bob et Carol « En solo » ensuite : « Qui le garde ? », le choix bute sur le soliste (SOLO_DEVICE_USED), page du soliste ouverte', async () => {
  let current = BOB_CAROL_HERE({ relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify(THREE) },
    respond: (url, body) => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url !== '/api/table/person/follow' ? undefined
      : body.token === 'jeton-a' ? { url: followUrl('Comptoir'), personId: 'alice' } : SOLO_DEVICE_USED() });
  assert.deepEqual(page.assigned, [], 'Bob et Carol restent ici : la page reste');
  current = baseState({ managedIds: [], relocated: [RELOCATED('bob', 'Bob', SOLO), RELOCATED('carol', 'Carol', SOLO)] });
  await page.poll();
  assert.deepEqual(KEEP_BUTTONS(page), ['Bob', 'Carol']);
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'aucun suivi avant le choix');
  await page.tap('infoBar', '[data-follow-keep="bob"]');
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a', 'jeton-b']);
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf'], 'la page du soliste gardé s’ouvre');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {});
});

test('C3 : soliste d’avant parti, Bob et Carol « En solo » : « Qui le garde ? », Bob choisi et suivi, Carol non suivie', async () => {
  let current = BOB_CAROL_HERE({ relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify(THREE) },
    respond: (url, body) => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url !== '/api/table/person/follow' ? undefined
      : body.token === 'jeton-c' ? SOLO_DEVICE_USED() : { url: followUrl('Comptoir'), personId: body.token === 'jeton-a' ? 'alice' : 'bob' } });
  current = baseState({ managedIds: [], relocated: [RELOCATED('bob', 'Bob', SOLO), RELOCATED('carol', 'Carol', SOLO)] });
  await page.poll();
  assert.deepEqual(KEEP_BUTTONS(page), ['Bob', 'Carol'], 'un suivi « fait » plus tôt ne retient pas la question');
  await page.tap('infoBar', '[data-follow-keep="bob"]');
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a', 'jeton-b'], 'Carol n’est pas suivie');
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf']);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {});
});

test('C3 : « Qui le garde ? » ouverte, Carol passe aussi « En solo » : elle rejoint la question, aucun suivi', async () => {
  let current = BOTH_SOLO({ managedIds: ['carol'], tablePeople: [person('carol', 'Carol')] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify(THREE) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'carol' } : undefined });
  assert.deepEqual(KEEP_BUTTONS(page), ['Alice', 'Bob']);
  current = BOTH_SOLO({ relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', SOLO), RELOCATED('carol', 'Carol', SOLO)] });
  await page.poll();
  assert.deepEqual(follows(page), [], 'aucun suivi avant le choix');
  assert.deepEqual(KEEP_BUTTONS(page), ['Alice', 'Bob', 'Carol']);
  assert.equal(infoTexts(page)[0], 'Alice, Bob et Carol passent en solo : ce téléphone ne garde qu’une personne. Qui le garde ?');
});

test('C3 : nouveau QR de la table pendant « Qui le garde ? » : question retirée, QR de reprise pour chacun, aucun suivi', async () => {
  let current = BOTH_SOLO();
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? (current[REPLY] ? current : JSON.parse(JSON.stringify(current))) : url === '/api/table/person/follow' ? FOLLOW_REFUSED() : undefined });
  assert.deepEqual(KEEP_BUTTONS(page), ['Alice', 'Bob']);
  current = DEAD_ACCESS();
  await page.poll();
  assert.deepEqual(KEEP_BUTTONS(page), [], 'plus de choix');
  assert.equal(infoTexts(page).filter(text => /QR de reprise/.test(text)).length, 2, infoTexts(page).join(' | '));
  assert.deepEqual(follows(page), []);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {});
});

test('C3 : suivi refusé (403) puis Bob ramené par le bar : plus d’avis, jeton gardé', async () => {
  let current = baseState({ managedIds: ['alice'], tablePeople: [person('alice', 'Alice')],
    relocated: [RELOCATED('bob', 'Bob', { id: '5', name: 'Table 5', individual: false })] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url === '/api/table/person/follow' ? FOLLOW_REFUSED() : undefined });
  assert.deepEqual(infoTexts(page), ['Bob est maintenant à Table 5. Demande au bar son QR de reprise.']);
  current = baseState({ managedIds: ['alice', 'bob'], tablePeople: [person('alice', 'Alice'), person('bob', 'Bob')] });
  await later(5, () => page.poll());
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, 'jeton-b');
  assert.ok(!infoTexts(page).some(text => /Bob/.test(text)), infoTexts(page).join(' | '));
});

test('C3 : suivi refusé (403), Bob ramené puis redéplacé : refus effacé à son retour, suivi de nouveau', async () => {
  const t5 = { id: '5', name: 'Table 5', individual: false };
  let current = baseState({ managedIds: ['alice'], tablePeople: [person('alice', 'Alice')], relocated: [RELOCATED('bob', 'Bob', t5)] });
  let answer = FOLLOW_REFUSED();
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url === '/api/table/person/follow' ? answer : undefined });
  current = baseState({ managedIds: ['alice', 'bob'], tablePeople: [person('alice', 'Alice'), person('bob', 'Bob')] });
  await page.poll();
  assert.equal(page.storage.get('kfRefused:1:secret'), undefined, 'refus effacé au retour de Bob');
  answer = { url: followUrl('5'), personId: 'bob' };
  current = baseState({ managedIds: ['alice'], tablePeople: [person('alice', 'Alice')], relocated: [RELOCATED('bob', 'Bob', t5)] });
  await page.poll();
  assert.equal(follows(page).length, 2, 'Bob suivi de nouveau');
});

test('C3 : refus noté avec une horloge en avance : un seul relevé avant d’ouvrir la page suivie', async () => {
  let release = null;
  const held = new Promise(resolve => { release = resolve; });
  const page = await open({ state: BOTH_SOLO(), storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url === '/api/table/person/follow' ? held : undefined });
  await page.poll();
  // « Alice » touché pendant que l'horloge du téléphone avance de 2 s, puis elle se recale.
  await later(2000, () => page.tap('infoBar', '[data-follow-keep="alice"]'));
  const before = page.stateRequests().length;
  release({ url: followUrl('Comptoir'), personId: 'alice' });
  await page.settle();
  assert.ok(page.stateRequests().length - before <= 1, `${page.stateRequests().length - before} relevés enchaînés`);
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf']);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {});
});

test('C3 : refus relu du stockage, même daté dans le futur : tranché par le premier relevé, sans rafale', async () => {
  const page = await open({ state: BOTH_SOLO(), storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }),
    'kfRefused:1:secret': JSON.stringify({ bob: { at: Date.now() + 1500, kept: true } }) },
    respond: url => url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined });
  assert.ok(page.stateRequests().length <= 2, `${page.stateRequests().length} relevés`);
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'Bob n’est pas suivi');
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf']);
});

test('C3 : relevé d’avant le départ refusé (nouveau QR de la table) : jeton refusé oublié, page suivie ouverte', async () => {
  let current = BOTH_SOLO();
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? (current[REPLY] ? current : JSON.parse(JSON.stringify(current)))
      : url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined });
  await page.poll();
  // Le bar imprime un nouveau QR pour la table 1 : l'ancien accès ne répond plus.
  current = reply(403, { error: 'Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.', code: 'TABLE_ACCESS', place: '/t/8/autre' });
  await page.tap('infoBar', '[data-follow-keep="alice"]');
  await page.settle();
  await page.poll();
  assert.deepEqual([page.assigned, page.replaced], [['/t/Comptoir/acces-neuf'], []], 'la page d’Alice s’ouvre');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {}, 'jeton de Bob oublié');
  assert.equal(page.storage.get('kfRefused:1:secret'), undefined, 'refus effacé avec le jeton');
});

// Refus 403 d'un suivi : relevé parti avant, départ, onglet neuf, accès mort ;
// personne non gardée et source fermée.
const T5 = { id: '5', name: 'Table 5', individual: false };
const BOB_AT_T5 = () => baseState({ managedIds: ['alice'], tablePeople: [person('alice', 'Alice')], relocated: [RELOCATED('bob', 'Bob', T5)] });

test('C3 : relevé parti avant un refus 403 : il ne tranche pas ; le suivant oublie le jeton', async () => {
  let refuse = null;
  let held = null;
  const page = await open({ state: BOB_AT_T5(), storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => {
      if (url.startsWith('/api/state?')) return held ? new Promise(resolve => { held.release = resolve; }) : BOB_AT_T5();
      return url === '/api/table/person/follow' ? reply(403, new Promise(resolve => { refuse = () => resolve({ error: 'refus', code: 'FOLLOW_REFUSED' }); })) : undefined;
    } });
  // Un relevé part et tarde, puis le 403 du suivi arrive.
  held = {};
  await page.poll();
  const stale = held;
  held = null;
  refuse();
  await page.settle();
  stale.release(BOB_AT_T5());
  await page.settle();
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, 'jeton-b', 'le relevé parti avant le refus ne tranche pas');
  await page.poll();
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, undefined, 'le relevé suivant oublie le jeton');
});

test('C3 : suivi refusé (403) d’une personne, l’autre suivie : la page reste avec le QR de reprise, un relevé de plus, jeton oublié', async () => {
  const page = await open({ state: baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', ANNIV), RELOCATED('bob', 'Bob', T5)] }),
    storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: (url, body) => url !== '/api/table/person/follow' ? undefined : body.token === 'jeton-a' ? { url: followUrl('Anniv Julie'), personId: 'alice' } : FOLLOW_REFUSED() });
  assert.deepEqual(page.assigned, [], 'refus non gardé : la page reste pour dire quoi faire');
  assert.ok(infoTexts(page).includes('Bob est maintenant à Table 5. Demande au bar son QR de reprise.'), infoTexts(page).join(' | '));
  const before = page.stateRequests().length;
  await page.poll();
  assert.equal(page.stateRequests().length - before, 1, 'aucun relevé forcé');
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, undefined, 'jeton de Bob oublié au relevé suivant');
});

test('C3 : refus 403 gardé : un onglet neuf ne relance pas le suivi, son premier relevé oublie le jeton', async () => {
  const respond = url => url === '/api/table/person/follow' ? FOLLOW_REFUSED() : undefined;
  const page = await open({ state: BOB_AT_T5(), storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) }, respond });
  assert.equal(follows(page).length, 1);
  // Onglet neuf avant le relevé suivant : même stockage, mémoire de l'onglet vide.
  const fresh = await open({ state: BOB_AT_T5(), storage: Object.fromEntries(page.storage), respond });
  assert.deepEqual(follows(fresh), [], 'aucun nouveau suivi de Bob');
  assert.deepEqual(Object.keys(JSON.parse(fresh.storage.get('kfPeople:1:secret'))), ['alice']);
  assert.ok(infoTexts(fresh).includes('Bob est maintenant à Table 5. Demande au bar son QR de reprise.'), infoTexts(fresh).join(' | '));
});

test('C3 : refus 403 puis nouveau QR de la table : jeton et refus oubliés, la page reste avec le QR de reprise', async () => {
  let current = BOB_AT_T5();
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? (current[REPLY] ? current : JSON.parse(JSON.stringify(current))) : url === '/api/table/person/follow' ? FOLLOW_REFUSED() : undefined });
  current = DEAD_ACCESS();
  await page.poll();
  assert.deepEqual(Object.keys(JSON.parse(page.storage.get('kfPeople:1:secret'))), ['alice']);
  assert.equal(page.storage.get('kfRefused:1:secret'), undefined);
  assert.deepEqual(page.assigned, []);
  assert.ok(infoTexts(page).includes('Bob est maintenant à Table 5. Demande au bar son QR de reprise.'), infoTexts(page).join(' | '));
});

test('C3 : source fermée, « Qui le garde ? » répondu : jeton de la personne non gardée oublié, page de la personne gardée ouverte', async () => {
  const closed = { relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', SOLO)], tableClosed: true };
  const page = await open({ storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? closed : url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined });
  assert.deepEqual(infoTexts(page), ['Alice et Bob passent en solo : ce téléphone ne garde qu’une personne. Qui le garde ?']);
  assert.equal(page.vibrations.length, 1, 'la question alerte aussi à une source fermée');
  await page.tap('infoBar', '[data-follow-keep="alice"]');
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a']);
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf']);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {});
});

// Suivi « En solo » en cours : nouveau QR, SOLO_DEVICE_USED, panne ; suivis
// qui attendent derrière lui ; second geste séparé ; question plus annoncée.
for (const [what, failure] of [['erreur du serveur', [503, { error: 'Sauvegarde impossible : réessaie dans un instant.' }]],
  ['mise à jour du serveur', [503, { error: 'Mise à jour en cours. Réessaie dans quelques instants.', code: 'SERVER_UPDATING' }]],
  ['refus 403', [403, { error: 'refus', code: 'FOLLOW_REFUSED' }]]]) {
  test(`C3 : Carol suivie, suivi d’Alice vers « En solo » en cours, nouveau QR de la table, puis ${what} : refus gardé, jeton oublié, page de Carol ouverte`, async () => {
    let answer = null;
    let current = baseState({ managedIds: [], relocated: [RELOCATED('carol', 'Carol', ANNIV), RELOCATED('alice', 'Alice', SOLO)] });
    const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', carol: 'jeton-c' }) },
      respond: (url, body) => url.startsWith('/api/state?') ? (current[REPLY] ? current : JSON.parse(JSON.stringify(current)))
        : url !== '/api/table/person/follow' ? undefined : body.token === 'jeton-c' ? { url: followUrl('Anniv Julie'), personId: 'carol' }
          : reply(failure[0], new Promise(resolve => { answer = () => resolve(failure[1]); })) });
    current = DEAD_ACCESS();
    await page.poll();
    answer();
    await page.settle();
    assert.ok(infoTexts(page).includes('Alice est maintenant en solo. Demande au bar son QR de reprise.'), infoTexts(page).join(' | '));
    assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {}, 'aucun relevé ne tranchera : jeton oublié aussitôt');
    assert.equal(page.storage.get('kfRefused:1:secret'), undefined);
    assert.deepEqual(page.assigned, ['/t/Anniv%20Julie/acces-neuf'], 'la page de Carol s’ouvre');
  });
}

test('C3 : suivi d’Alice vers « En solo » en cours refusé SOLO_DEVICE_USED, Bob et Carol y passent aussi : refus gardé, « Qui le garde ? » pour eux (l’un d’eux peut être le soliste de ce téléphone)', async () => {
  let refuse = null;
  let current = BOB_CAROL_HERE({ relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify(THREE) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url !== '/api/table/person/follow' ? undefined
      : reply(403, new Promise(resolve => { refuse = () => resolve({ error: 'Ce téléphone a déjà un prénom inscrit.', code: 'SOLO_DEVICE_USED' }); })) });
  current = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', SOLO), RELOCATED('carol', 'Carol', SOLO)] });
  await page.poll();
  refuse();
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'aucun suivi enchaîné');
  assert.deepEqual(KEEP_BUTTONS(page), ['Bob', 'Carol']);
  assert.deepEqual(JSON.parse(page.storage.get('kfRefused:1:secret')), { alice: { kept: true } });
});

test('C3 : « Qui le garde ? » sans Array.prototype.at (Safari 14, Chrome 85), page cachée : question, notification « réponse attendue »', async () => {
  const page = await open({ noArrayAt: true, state: BOTH_SOLO(), hidden: true, notification: { permission: 'granted' }, audio: {},
    storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }), kfAlerts: '1' } });
  assert.deepEqual(KEEP_BUTTONS(page), ['Alice', 'Bob']);
  assert.notEqual(page.node('conn').textContent, 'Hors ligne');
  assert.deepEqual(page.notifications.map(notice => [notice.title, String(notice.body).replace(/[  ]/g, ' ')]),
    [['Karaoké : réponse attendue', 'Alice et Bob passent en solo : ce téléphone ne garde qu’une personne. Qui le garde ?']]);
});

test('C3 : suivi d’Alice vers « En solo » en cours quand Bob y passe, puis en panne : rien d’enchaîné, « Qui le garde ? » au relevé suivant', async () => {
  let fail = null;
  let current = baseState({ managedIds: ['bob'], tablePeople: [person('bob', 'Bob')], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url === '/api/table/person/follow'
      ? reply(503, new Promise(resolve => { fail = () => resolve({ error: 'Sauvegarde impossible : réessaie dans un instant.' }); })) : undefined });
  current = BOTH_SOLO();
  await page.poll();
  fail();
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'Bob n’est pas suivi après la panne');
  await page.poll();
  assert.deepEqual(KEEP_BUTTONS(page), ['Alice', 'Bob']);
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a']);
});

test('C3 : deux gestes séparés vers « En solo » : Alice suivie, puis Bob refusé SOLO_DEVICE_USED : QR de reprise, page d’Alice ouverte avec ce message', async () => {
  let current = baseState({ managedIds: ['bob'], tablePeople: [person('bob', 'Bob')], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  const session = sessionMap();
  const page = await open({ state: current, session, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: (url, body) => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url !== '/api/table/person/follow' ? undefined
      : body.token === 'jeton-a' ? { url: followUrl('Comptoir'), personId: 'alice' } : SOLO_DEVICE_USED() });
  assert.deepEqual(page.assigned, [], 'Bob est encore ici : la page reste');
  current = baseState({ managedIds: [], relocated: [RELOCATED('bob', 'Bob', SOLO)] });
  await page.poll();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a', 'jeton-b']);
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf'], 'la page d’Alice s’ouvre');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), {}, 'jeton de Bob oublié avant de partir');
  assert.equal(JSON.parse(session.map.get('kfFollow:Comptoir:acces-neuf')).follows.bob.status, 'refused', 'son message suit');
});

test('C3 : suivi d’Alice vers « En solo » réussi, Bob vers Table 5 en attente : Bob suivi quand même, page d’Alice ouverte', async () => {
  let release = null;
  const held = new Promise(resolve => { release = resolve; });
  const session = sessionMap();
  const page = await open({ state: baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', T5)] }), session,
    storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: (url, body) => url !== '/api/table/person/follow' ? undefined : body.token === 'jeton-a' ? held : { url: followUrl('5'), personId: 'bob' } });
  release({ url: followUrl('Comptoir'), personId: 'alice' });
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a', 'jeton-b'], 'un suivi vers une table n’est pas tranché par le soliste');
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf']);
  assert.equal(JSON.parse(session.map.get('kfFollow:Comptoir:acces-neuf')).follows.bob.status, 'done');
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:5:acces-neuf')), { bob: 'jeton-b' });
});

test('C3 : suivi d’Alice vers « En solo » en cours, Bob vers Table 5 en attente, nouveau QR de la table : Bob non suivi, jeton oublié aussitôt, page d’Alice ouverte avec son message', async () => {
  let release = null;
  const held = new Promise(resolve => { release = resolve; });
  let current = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO), RELOCATED('bob', 'Bob', T5)] });
  const session = sessionMap();
  const page = await open({ state: current, session, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: (url, body) => url.startsWith('/api/state?') ? (current[REPLY] ? current : JSON.parse(JSON.stringify(current)))
      : url !== '/api/table/person/follow' ? undefined : body.token === 'jeton-a' ? held : { url: followUrl('5'), personId: 'bob' } });
  current = DEAD_ACCESS();
  await page.poll();
  assert.equal(JSON.parse(page.storage.get('kfPeople:1:secret')).bob, undefined, 'aucun relevé ne tranchera : jeton de Bob oublié aussitôt');
  assert.ok(infoTexts(page).includes('Bob est maintenant à Table 5. Demande au bar son QR de reprise.'), infoTexts(page).join(' | '));
  release({ url: followUrl('Comptoir'), personId: 'alice' });
  await page.settle();
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a'], 'Bob n’est pas suivi');
  assert.deepEqual(page.assigned, ['/t/Comptoir/acces-neuf'], 'la page d’Alice s’ouvre');
  assert.equal(JSON.parse(session.map.get('kfFollow:Comptoir:acces-neuf')).follows.bob.status, 'refused', 'son message suit');
});

test('C3 : « Qui le garde ? » puis Bob plus annoncé : question retirée, Alice suivie', async () => {
  let current = BOTH_SOLO();
  const page = await open({ state: current, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url.startsWith('/api/state?') ? JSON.parse(JSON.stringify(current)) : url === '/api/table/person/follow' ? { url: followUrl('Comptoir'), personId: 'alice' } : undefined });
  current = baseState({ managedIds: [], relocated: [RELOCATED('alice', 'Alice', SOLO)] });
  await page.poll();
  assert.deepEqual(KEEP_BUTTONS(page), []);
  assert.deepEqual(follows(page).map(([, body]) => body.token), ['jeton-a']);
});

test('C3 : source fermée : seulement la barre d’infos du suivi sur l’écran du lien périmé, puis plus de relevé ; message tableMoved', async () => {
  let closed = { relocated: [RELOCATED('alice', 'Alice', { id: '5', name: 'Table 5', individual: false })], tableClosed: true };
  let followAnswer = new Error('réseau');
  const page = await open({ storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a' }) },
    respond: url => url.startsWith('/api/state?') ? closed : url === '/api/table/person/follow' ? followAnswer : undefined });
  assert.equal(page.node('fatalBox').hidden, false);
  assert.equal(page.node('stageWho').textContent, 'Lien périmé');
  assert.deepEqual(infoTexts(page), ['Alice est maintenant à Table 5.']);
  followAnswer = { url: followUrl('5'), personId: 'alice' };
  await page.poll();
  assert.deepEqual(page.assigned, ['/t/5/acces-neuf']);
  closed = reply(403, { error: 'Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.', code: 'TABLE_ACCESS' });
  const before = page.requests.length;
  await page.poll(); await page.poll();
  assert.ok(page.requests.length - before <= 1, 'plus de relevé une fois le lien périmé');
  // Message tableMoved, sur la page qui gère désormais la personne.
  const moved = baseState();
  moved.tablePeople[0].inbox = [{ id: 'n1', kind: 'tableMoved', at: Date.now(), params: { table: 'Table 1', individual: false } },
    { id: 'n2', kind: 'tableMoved', at: Date.now(), params: { table: 'En solo', individual: true } }];
  const target = await open({ state: moved });
  assert.deepEqual(infoTexts(target), ['Le bar a déplacé Alice à Table 1, avec ses chansons.', 'Le bar a mis Alice en solo, avec ses chansons.']);
});

test('C3 : barre d’infos rendue ligne par ligne : « Ouvrir sa page » focalisé, une autre info arrive, même nœud et focus gardé', async () => {
  const state = baseState({ relocated: [RELOCATED('bob', 'Bob', { id: '5', name: 'Table 5', individual: false })] });
  const page = await open({ state, storage: { 'kfPeople:1:secret': JSON.stringify({ alice: 'jeton-a', bob: 'jeton-b' }) },
    respond: url => url === '/api/table/person/follow' ? { url: followUrl('5'), personId: 'bob' } : undefined });
  const button = page.node('infoBar').querySelector('[data-follow-open="bob"]');
  button.focus();
  page.state.closing = { at: Date.now() + 3600000 };
  page.state.tablePeople[0].inbox = [{ id: 'n1', kind: 'inviteExpired', at: Date.now(), params: { name: 'Zoé', title: 'Toxic' } },
    { id: 'n2', kind: 'inviteExpired', at: Date.now(), params: { name: 'Max', title: 'Halo' } }];
  await page.poll();
  // Nœuds comparés par identité : un échec n'imprime pas toute la page simulée.
  assert.ok(page.node('infoBar').querySelector('[data-follow-open="bob"]') === button, 'même nœud');
  assert.ok(page.document.activeElement === button, 'focus gardé');
  assert.ok(page.node('infoBar').querySelector('[data-info-more]'), '« +N autres messages »');
});

// ---------------------------------------------------------------- lot E, E1
// Un « ⋯ » par titre, qui déplie une rangée de boutons à texte ; la liste est
// réécrite toutes les 4 s : état déplié et focus gardés par titre. Nœuds
// comparés par identité (assert.ok) : un échec n'imprime pas la page simulée.
const songToggle = (page, key) => page.node('peopleList').querySelectorAll('[data-song-more]').find(node => node.dataset.songMore === key);
const songRow = (page, key) => page.$(songToggle(page, key).getAttribute('aria-controls'));

test('E1 : « ⋯ » d’un titre : un seul déplié, second toucher et Échap, noms en français et en anglais, gardé au relevé de 4 s, titre déjà prêt', async () => {
  const state = tuneState();
  state.tablePeople[0].songs.push({ entryId: 'e2', songId: 4, title: 'Second', artist: 'Moi' });
  const page = await open({ state });
  const first = songToggle(page, 'r:alice:e1');
  assert.equal(first.getAttribute('aria-expanded'), 'false');
  assert.equal(first.getAttribute('aria-label'), 'Actions pour « Mon titre »');
  assert.ok(songRow(page, 'r:alice:e1').hidden === true, 'rangée repliée');
  // La rangée suit le « ⋯ » dans le balisage : Tab va du « ⋯ » à ses boutons.
  assert.ok(first.parent.children.indexOf(songRow(page, 'r:alice:e1')) === first.parent.children.indexOf(first) + 1, 'rangée juste après le « ⋯ »');
  await page.click(first);
  assert.equal(first.getAttribute('aria-expanded'), 'true');
  assert.ok(songRow(page, 'r:alice:e1').hidden === false, 'rangée dépliée');
  assert.ok(page.document.activeElement === first, 'focus sur le « ⋯ »');
  const row = songRow(page, 'r:alice:e1');
  assert.deepEqual(row.querySelectorAll('button').map(visibleText), ['Paroles', 'Réglages', 'Changer l’ordre', 'Chercher un duo', 'Retirer']);
  assert.equal(row.querySelector('[data-lyrics-title]').textContent.trim(), '♪ Paroles');
  assert.equal(row.querySelector('[data-lyrics-title] span').getAttribute('aria-hidden'), 'true', '♪ caché aux lecteurs d’écran');
  assert.ok(row.querySelectorAll('button').at(-1).classList.contains('danger'), '« Retirer » en dernier, en style danger');
  // Un autre « ⋯ » déplié : le premier se replie.
  const second = songToggle(page, 'r:alice:e2');
  await page.click(second);
  assert.equal(first.getAttribute('aria-expanded'), 'false');
  assert.ok(songRow(page, 'r:alice:e1').hidden === true, 'un seul déplié sur la page');
  // Second toucher : replié, le focus reste sur le « ⋯ ».
  await page.click(second);
  assert.equal(second.getAttribute('aria-expanded'), 'false');
  assert.ok(page.document.activeElement === second, 'focus resté sur le « ⋯ »');
  // Titre déjà prêt dans la file : le même « ⋯ ».
  const sent = songToggle(page, 's:alice:k1');
  assert.ok(sent, 'titre déjà prêt : un « ⋯ »');
  await page.click(sent);
  assert.deepEqual(songRow(page, 's:alice:k1').querySelectorAll('button').map(visibleText), ['Paroles', 'Réglages']);
  // Échap, le focus dans la rangée : replié, focus revenu sur le « ⋯ ».
  songRow(page, 's:alice:k1').querySelector('[data-song-settings]').focus();
  page.dispatch(page.document.activeElement, 'keydown', { key: 'Escape' });
  await page.settle();
  assert.equal(sent.getAttribute('aria-expanded'), 'false');
  assert.ok(page.document.activeElement === sent, 'Échap : focus sur le « ⋯ »');
  // Relevé de 4 s : liste réécrite, le titre reste déplié, focus sur le même bouton.
  await page.click(first);
  songRow(page, 'r:alice:e1').querySelector('[data-reorder-song]').focus();
  await page.poll();
  assert.ok(songToggle(page, 'r:alice:e1') !== first, 'liste réécrite');
  assert.equal(songToggle(page, 'r:alice:e1').getAttribute('aria-expanded'), 'true', 'toujours déplié');
  assert.ok(page.document.activeElement === songRow(page, 'r:alice:e1').querySelector('[data-reorder-song]'), 'focus rendu au même bouton');
  assert.equal(page.document.activeElement.focusOptions?.preventScroll, true, 'focus rendu sans faire défiler la page');
  // En anglais : le nom du « ⋯ » et ceux des boutons, qui disent le titre.
  const english = await open({ state: tuneState(), languages: ['en'] });
  const toggle = songToggle(english, 'r:alice:e1');
  assert.equal(toggle.getAttribute('aria-label'), 'Actions for “Mon titre”');
  await english.click(toggle);
  assert.deepEqual(songRow(english, 'r:alice:e1').querySelectorAll('button').map(button => button.getAttribute('aria-label')),
    ['Lyrics of Mon titre', 'Settings for Mon titre', 'Find a duet for Mon titre', 'Remove Mon titre']);
});

test('E1 : fenêtre ouverte depuis la rangée puis fermée après le relevé, « Retirer » refusé, titre parti vers KaraFun, position', async () => {
  const state = tuneState();
  state.tablePeople[0].songs.push({ entryId: 'e2', songId: 4, title: 'Second', artist: 'Moi' });
  const page = await open({ state, respond: url => url === '/api/table/song/remove'
    ? reply(409, { error: 'Cette chanson est déjà prête dans KaraFun.' }) : undefined });
  const inRow = selector => songRow(page, 'r:alice:e1').querySelector(selector);
  await page.click(songToggle(page, 'r:alice:e1'));
  // Réglages, puis ♪ Paroles : la liste est réécrite pendant que la fenêtre est ouverte.
  for (const selector of ['[data-song-settings]', '[data-lyrics-title]']) {
    inRow(selector).focus();
    await page.click(inRow(selector));
    assert.ok(page.sheetOpen(), `${selector} : fenêtre ouverte`);
    await page.poll();
    await page.click(page.find('sheetPanel', '[data-close-sheet]'));
    assert.ok(page.document.activeElement === inRow(selector), `${selector} : focus rendu à son bouton`);
  }
  // « Retirer » refusé : message d'erreur, rangée dépliée, focus sur le bouton, même après le relevé.
  inRow('[data-remove-song]').focus();
  await page.click(inRow('[data-remove-song]'));
  assert.deepEqual(page.toast(), { text: 'Cette chanson est déjà prête dans KaraFun.', bad: true, warn: false, hidden: false });
  assert.equal(songToggle(page, 'r:alice:e1').getAttribute('aria-expanded'), 'true');
  assert.ok(page.document.activeElement === inRow('[data-remove-song]'), 'focus sur « Retirer »');
  await page.poll();
  assert.equal(songToggle(page, 'r:alice:e1').getAttribute('aria-expanded'), 'true', 'toujours dépliée après le relevé');
  assert.ok(page.document.activeElement === inRow('[data-remove-song]'), 'focus encore sur « Retirer »');
  // Le titre part vers KaraFun pendant que sa rangée a le focus : focus sur « ＋ Chanson », état oublié.
  const alice = page.state.tablePeople[0];
  alice.inKaraFun.push({ ...alice.songs.shift(), canAdjust: false });
  await page.poll();
  assert.equal(songToggle(page, 'r:alice:e1'), undefined, 'titre parti de sa liste');
  assert.ok(page.document.activeElement === page.find('peopleList', '[data-add-song="alice"]'), 'focus sur « ＋ Chanson » de sa fiche');
  assert.equal(page.node('peopleList').querySelectorAll('[aria-expanded="true"]').length, 0, 'état déplié oublié');
  // « Duos uniquement » : le premier bouton de la fiche est « ＋ Duo ».
  const strict = tuneState({ rules: { duoOnly: true } });
  strict.tablePeople[0].songs.push({ entryId: 'e2', songId: 4, title: 'Second', artist: 'Moi' });
  const duo = await open({ state: strict });
  await duo.click(songToggle(duo, 'r:alice:e1'));
  songRow(duo, 'r:alice:e1').querySelector('[data-remove-song]').focus();
  duo.state.tablePeople[0].songs.shift();
  await duo.poll();
  assert.ok(duo.document.activeElement === duo.find('peopleList', '[data-duet-song="alice"]'), '« ＋ Duo » en « Duos uniquement »');
  // Position (E1) : `turn` quand l'état donne la position, `on-stage` sur scène, rien sinon.
  const line = async extra => (await open({ state: extra })).find('peopleList', '.person-state');
  const ranked = await line(baseState({ queue: [{ pos: 3, source: 'helper', id: 'alice', ids: ['alice'], name: 'Alice', title: 'Mon titre', song: { entryId: 'e1', title: 'Mon titre' } }] }));
  assert.ok(ranked.classList.contains('turn') && !ranked.classList.contains('on-stage'), `position : ${ranked.textContent}`);
  assert.match(ranked.textContent, /dans la file/);
  const stagedState = baseState();
  stagedState.tablePeople[0].onStage = true;
  const staged = await line(stagedState);
  assert.ok(staged.classList.contains('on-stage') && !staged.classList.contains('turn'), 'sur scène');
  assert.equal(staged.textContent, 'Sur scène');
  const idle = await line(baseState());
  assert.ok(!idle.classList.contains('turn') && !idle.classList.contains('on-stage'), `autre état : ${idle.textContent}`);
  const leftState = baseState();
  leftState.tablePeople[0].active = false;
  const gone = await line(leftState);
  assert.ok(!gone.classList.contains('turn') && !gone.classList.contains('on-stage'), 'personne partie');
});

// ---------------------------------------------------------------- lot E, E2 à E7
test('E2, E7 : textes courts en français et en anglais : intro absente, inscription, duo invité, présence, « Duos uniquement », invitation à une table et en solo', async () => {
  for (const [languages, words] of [[['fr'], {
    join: 'Inscris-toi, puis choisis tes chansons.', guest: 'Alice chantera aussi en duo avec Marc sur « Hit ».',
    presence: 'Confirme sa présence. Sans réponse à son tour, la chanson laisse passer la suivante et revient juste après. Pour un duo, une réponse suffit.',
    duoOnly: 'Ce soir, le bar ne prend que des duos.', table: 'Sur « Slow ». Alice garde ses propres chansons. Réponds avant le tour d’Emma.',
    solo: 'Sur « Slow ». Tu gardes tes propres chansons. Réponds avant le tour d’Emma.' }], [['en'], {
    join: 'Sign up, then pick your songs.', guest: 'Alice will also sing a duet with Marc on “Hit”.',
    presence: 'Confirm they’re here. With no answer by their turn, the song lets the next one go first and comes back right after. For a duet, one answer is enough.',
    duoOnly: 'Tonight the bar only takes duets.', table: 'On “Slow”. Alice keeps their own songs. Answer before Emma’s turn.',
    solo: 'On “Slow”. You keep your own songs. Answer before Emma’s turn.' }]]) {
    const lang = languages[0];
    const newcomer = await open({ state: baseState({ managedIds: [], tablePeople: [] }), languages });
    assert.equal(newcomer.node('joinIntro').textContent, words.join, `${lang} : #joinIntro`);
    const guest = baseState();
    guest.tablePeople[0].guestDuos = [{ entryId: 'g1', ownerId: 'marc', fromName: 'Marc', song: { title: 'Hit' } }];
    const page = await open({ state: guest, languages });
    assert.equal(page.$('peopleIntro'), null, `${lang} : plus d’intro sous « Mes chanteurs »`);
    const notice = page.find('peopleList', '.notice.ok').textContent;
    assert.ok(notice.startsWith(words.guest), `${lang} : avis du duo invité : ${notice}`);
    assert.doesNotMatch(notice, /propres chansons|own songs/, `${lang} : sans la seconde phrase`);
    const ready = baseState();
    ready.tablePeople[0].needConfirm = true;
    assert.equal((await open({ state: ready, languages })).node('attentionText').textContent, words.presence, `${lang} : présence`);
    const strict = await open({ state: baseState({ rules: { duoOnly: true } }), languages });
    assert.ok(strict.node('infoBar').querySelectorAll('.info-item p').some(p => p.textContent === words.duoOnly), `${lang} : « Duos uniquement » d’une ligne`);
    const invited = baseState();
    invited.tablePeople[0].invites = [{ entryId: 'x1', fromName: 'Emma', song: { title: 'Slow' } }];
    assert.equal((await open({ state: invited, languages })).node('attentionText').textContent, words.table, `${lang} : invitation à une table`);
    const soloState = baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 3 } });
    soloState.tablePeople[0].invites = [{ entryId: 'x1', fromName: 'Emma', song: { title: 'Slow' } }];
    const solo = await open({ state: soloState, path: '/t/Comptoir/secret', languages });
    assert.equal(solo.node('attentionText').textContent, words.solo, `${lang} : invitation en solo`);
    assert.equal(solo.$('peopleIntro'), null, `${lang} : en solo non plus`);
  }
});

test('E7 : pastille de « Ma table » : demandes remises à plus tard comprises, l’étape du refus pas en plus, à 0, 1 et 2, en français et en anglais, en solo', async () => {
  const two = () => {
    const state = baseState();
    state.tablePeople = [person('alice', 'Alice', { invites: [{ entryId: 'x1', fromName: 'Léa', song: { title: 'Slow' } }] }),
      person('bob', 'Bob', { invites: [{ entryId: 'x2', fromName: 'Max', song: { title: 'Rock' } }] })];
    state.managedIds = ['alice', 'bob'];
    return state;
  };
  const page = await open({ state: two() });
  const badge = () => page.node('navTableBadge');
  const name = () => page.node('nav-table').getAttribute('aria-label');
  assert.equal(badge().textContent, '2');
  assert.equal(badge().hidden, false);
  assert.equal(badge().getAttribute('aria-hidden'), 'true', 'le chiffre est dans le nom de l’onglet');
  assert.equal(name(), 'Ma table, 2 demandes en attente');
  await page.tap('attentionChoices', '[data-attn="later"]');
  assert.equal(page.node('attention').hidden, false, 'la seconde demande s’affiche');
  assert.equal(badge().textContent, '2', 'remise à plus tard : encore comptée');
  await page.tap('attentionChoices', '[data-attn="no"]');
  assert.match(page.node('attentionTitle').textContent, /Que dire à Max/, 'étape du refus');
  assert.equal(badge().textContent, '2', 'l’étape du refus ne compte pas en plus');
  page.state.tablePeople[1].invites = [];
  await page.poll();
  assert.equal(badge().textContent, '1');
  assert.equal(name(), 'Ma table, 1 demande en attente');
  page.state.tablePeople[0].invites = [];
  await page.poll();
  assert.equal(badge().hidden, true, 'à 0 : masquée');
  assert.equal(name(), 'Ma table');
  const english = await open({ state: two(), languages: ['en'] });
  assert.equal(english.node('nav-table').getAttribute('aria-label'), 'My table, 2 pending requests');
  english.state.tablePeople[1].invites = [];
  await english.poll();
  assert.equal(english.node('nav-table').getAttribute('aria-label'), 'My table, 1 pending request');
  const soloState = baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 3 } });
  soloState.tablePeople[0].invites = [{ entryId: 'x1', fromName: 'Léa', song: { title: 'Slow' } }];
  for (const [languages, label, empty] of [[['fr'], 'Mes titres, 1 demande en attente', 'Mes titres'], [['en'], 'My songs, 1 pending request', 'My songs']]) {
    const solo = await open({ state: structuredClone(soloState), path: '/t/Comptoir/secret', languages });
    assert.equal(solo.node('nav-table').getAttribute('aria-label'), label);
    solo.state.tablePeople[0].invites = [];
    await solo.poll();
    assert.equal(solo.node('nav-table').getAttribute('aria-label'), empty);
    assert.equal(solo.node('navTableBadge').hidden, true);
  }
});

test('E7 : pastille de connexion masquée à « À jour », visible à « Connexion… », « Hors ligne » et « Lien périmé »', async () => {
  let answer;
  const page = boot({ respond: url => url.startsWith('/api/state?') ? answer : undefined });
  assert.equal(page.node('conn').textContent, 'Connexion…');
  assert.equal(page.node('conn').hidden, false, 'au chargement');
  await page.settle();
  assert.equal(page.node('conn').textContent, 'À jour');
  assert.equal(page.node('conn').hidden, true, 'à jour : masquée');
  answer = new TypeError('Failed to fetch');
  await page.poll();
  assert.equal(page.node('conn').textContent, 'Hors ligne');
  assert.equal(page.node('conn').hidden, false);
  answer = undefined;
  await page.poll();
  assert.equal(page.node('conn').hidden, true);
  answer = reply(403, { error: 'Lien de table refusé.', code: 'TABLE_ACCESS' });
  await page.poll();
  assert.equal(page.node('conn').textContent, 'Lien périmé');
  assert.equal(page.node('conn').hidden, false);
});

test('E5 : fiche d’un titre : « Plus de choix » replié, masqué quand aucun de ses boutons n’est visible, rendu au changement de chanteur', async () => {
  const page = await open();
  await page.click(page.node('nav-catalog'));
  await pickCatalogSong(page);
  const panel = page.node('sheetPanel');
  assert.deepEqual(panel.querySelectorAll('.sheet-actions button').filter(button => !button.closest('details')).map(button => button.id),
    ['appendSong', 'duetSongChoice', 'songLyrics'], 'Ajouter, puis Chanter en duo et Voir les paroles');
  const more = page.node('songMoreChoices');
  assert.equal(more.hidden, false);
  assert.equal(more.open, undefined, 'replié');
  assert.equal(more.querySelector('summary').textContent, 'Plus de choix');
  assert.ok(more.querySelector('[id="replaceSong"]') && more.querySelector('[id="openDuetChoice"]'), 'Remplacer et duo ouvert dans le repli');
  // « Duos uniquement », pas de Battle possible : « Remplacer » masqué. Un duo
  // ouvert déjà en cours n'empêche plus d'en chercher un autre (plusieurs
  // appels à la fois, demande du 6 décembre 2026) : le repli garde ce bouton.
  const strict = baseState({ rules: { duoOnly: true }, battle: { phase: 'cooldown', eligiblePersonIds: [], votedPersonIds: [], minVoters: 2, registered: 4 } });
  strict.tablePeople = [person('alice', 'Alice', { songs: [{ entryId: 'e1', songId: 1, title: 'Mon titre', duet: { state: 'open', kind: 'duo' } }] }),
    person('bob', 'Bob')];
  strict.managedIds = ['alice', 'bob'];
  const duo = await open({ state: strict });
  await duo.click(duo.node('nav-catalog'));
  await pickCatalogSong(duo);
  assert.equal(duo.node('songPerson').value, 'alice');
  assert.equal(duo.$('songBattle'), null, 'pas de Battle possible');
  assert.equal(duo.node('replaceSong').hidden, true, '« Duos uniquement » : pas de remplacement');
  assert.equal(duo.node('openDuetChoice').hidden, false, 'Alice peut chercher un duo sur un deuxième titre');
  assert.equal(duo.node('songMoreChoices').hidden, false);
  assert.ok(duo.node('duetSongChoice').classList.contains('primary'), 'le duo reste le bouton principal');
  // Chanteur introuvable (place disparue depuis l'ouverture de la fiche) :
  // aucun bouton du repli visible, « Plus de choix » masqué.
  await duo.change('songPerson', 'partie');
  assert.equal(duo.node('openDuetChoice').hidden, true);
  assert.equal(duo.node('songMoreChoices').hidden, true, 'aucun bouton visible : « Plus de choix » masqué');
  await duo.change('songPerson', 'bob');
  assert.equal(duo.node('openDuetChoice').hidden, false);
  assert.equal(duo.node('songMoreChoices').hidden, false, 'Bob peut chercher un duo : « Plus de choix » revient');
});

test('E3, E4 : Battle au repos repliée sous « Comment ça marche ? » ; carte « Sur scène » masquée au Catalogue sauf avec « Rejoindre la Battle »', async () => {
  const page = await open();
  assert.equal(page.node('battleBox').hidden, false);
  assert.ok(page.find('battleVotes', '[data-battle-propose]'), '« Proposer une Battle » visible');
  assert.equal(page.node('battleIntro').hidden, true);
  assert.equal(page.node('battleText').hidden, true);
  const help = page.node('battleHelp');
  assert.equal(help.hidden, false);
  assert.equal(help.open, undefined, 'replié');
  assert.match(help.querySelector('summary').textContent, /^Comment ça marche\s\?$/);
  assert.match(page.node('battleHelpText').textContent, /^Le bar lance un titre collectif\..*Propose jusqu’à trois titres/);
  page.state.battle = { ...page.state.battle, phase: 'voting', mode: 'songs', songOptions: [{ songId: 9, title: 'Tube', artist: 'Groupe', votes: 0 }],
    eligiblePersonIds: ['alice'], closesAt: Date.now() + 60000 };
  await page.poll();
  assert.equal(page.node('battleHelp').hidden, true, 'vote : comme avant');
  assert.equal(page.node('battleIntro').hidden, false);
  assert.match(page.node('battleText').textContent, /Choisis un titre/);
  // Carte « Sur scène » : Ma table et La file oui, Catalogue non, sauf avec « Rejoindre la Battle ».
  const stage = await open();
  assert.equal(stage.node('stageBox').hidden, false);
  await stage.click(stage.node('nav-queue'));
  assert.equal(stage.node('stageBox').hidden, false, 'La file');
  await stage.click(stage.node('nav-catalog'));
  assert.equal(stage.node('stageBox').hidden, true, 'Catalogue : masquée');
  stage.state.battle = { ...stage.state.battle, phase: 'requested', id: 'b1', joinUrl: 'https://www.karafun.fr/1234/' };
  await stage.poll();
  assert.equal(stage.node('battleJoin').hidden, false, '« Rejoindre la Battle » affiché');
  assert.equal(stage.node('stageBox').hidden, false, 'Catalogue avec « Rejoindre la Battle » : visible');
  stage.state.battle = { ...stage.state.battle, phase: 'cooldown', joinUrl: '' };
  await stage.poll();
  assert.equal(stage.node('battleJoin').hidden, true);
  assert.equal(stage.node('stageBox').hidden, true, 'le lien part : masquée de nouveau');
  await stage.click(stage.node('nav-table'));
  assert.equal(stage.node('stageBox').hidden, false);
});

test('E2 : Catalogue : une phrase, exemple « Titre ou artiste », libellé en .sr-only relié au champ, sans titre « Choisir une chanson », en français et en anglais', async () => {
  const markup = fs.readFileSync(path.join(root, 'public', 'client.html'), 'utf8');
  const catalog = markup.slice(markup.indexOf('<section id="tab-catalog"'), markup.indexOf('</section>', markup.indexOf('<section id="tab-catalog"')));
  assert.doesNotMatch(catalog, /<h2[^>]*>Choisir une chanson<\/h2>/, 'plus de titre dans l’onglet');
  assert.match(fs.readFileSync(path.join(root, 'public', 'app.css'), 'utf8'), /^\.sr-only \{/m, 'règle commune aux deux pages');
  for (const [languages, sentence, example, label, tab] of [[['fr'], 'Touche une chanson pour l’ajouter.', 'Titre ou artiste', 'Rechercher un titre ou un artiste', 'Catalogue'],
    [['en'], 'Tap a song to add it.', 'Title or artist', 'Search for a song or an artist', 'Catalogue']]) {
    const page = await open({ languages });
    await page.click(page.node('nav-catalog'));
    assert.equal(page.node('catalogTarget').textContent, sentence);
    assert.equal(page.node('searchInput').getAttribute('placeholder'), example);
    const field = page.find('tab-catalog', 'label[for="searchInput"]');
    assert.ok(field.classList.contains('sr-only'), 'masqué à l’écran');
    assert.equal(field.hidden, false, 'jamais hidden');
    assert.equal(field.textContent, label);
    assert.equal(page.node('nav-catalog').textContent, tab, 'onglet « Catalogue » (G5)');
  }
  const solo = await open({ state: baseState({ table: { id: 'Comptoir', name: 'En solo', individual: true, count: 3 } }), path: '/t/Comptoir/secret' });
  assert.equal(solo.find('quickSongActions', '[data-quick-song]').textContent, 'Choisir une chanson', 'le bouton du solo garde son texte');
});

test('E6 : « Faire scanner ma table » replié en lien, focus au titre puis rendu ; « Ajouter une personne sans téléphone » déplié avant le focus ; défilements sans animation avec « moins de mouvement »', async () => {
  const page = await open({ respond: url => url.startsWith('/api/table/invite?') ? { url: 'https://chant.example.test/t/1/secret', qr: 'data:image/png;base64,AA' } : undefined });
  const toggle = page.node('inviteToggle');
  assert.ok(toggle.classList.contains('link-btn'), 'replié : un lien');
  assert.ok(page.node('inviteBox').classList.contains('folded'), 'replié : sans cadre');
  await page.click(toggle);
  assert.equal(page.node('invitePanel').hidden, false);
  assert.ok(!page.node('inviteBox').classList.contains('folded'), 'déplié : la carte');
  assert.ok(page.document.activeElement === page.node('inviteHeading'), 'focus sur « Fais scanner ta table »');
  await page.tap('inviteBox', '[id="inviteClose"]');
  assert.ok(page.document.activeElement === page.node('inviteToggle'), '✕ : focus rendu à « Faire scanner ma table »');
  for (const [reducedMotion, behavior] of [[false, 'smooth'], [true, 'auto']]) {
    const access = await open({ reducedMotion });
    await access.click(access.node('nav-catalog'));
    const register = Object.assign(new Element(access, 'button', { 'data-access-go': 'register' }), { parent: access.node('catalogAccessActions') });
    access.dispatch(register, 'click');
    await access.settle();
    const box = access.node('addPersonBox');
    assert.equal(box.open, true, 'déplié');
    assert.equal(box.openAtScroll, true, 'déplié avant le défilement');
    assert.equal(box.scrolled.behavior, behavior, `défilement ${behavior}`);
    assert.ok(access.document.activeElement === access.node('newName'), 'focus dans le champ du repli ouvert');
    await access.click(access.node('nav-table'));
    const scrolls = access.scrolls.length;
    // « Choisir une chanson » d'une fiche : défilement en haut du Catalogue.
    await access.tap('peopleList', '[data-add-song="alice"]');
    const animated = access.scrolls.slice(scrolls).filter(scroll => 'behavior' in scroll);
    assert.ok(animated.length && animated.every(scroll => scroll.behavior === behavior), `scrollTo ${behavior}`);
  }
});

test('E7 : petits écrans : une info puis « +N » sous 600 px de haut, deux au-dessus ; un changement redessine sans requête ; le focus passe à « +N »', async () => {
  const held = () => baseState({ rules: { duoOnly: true }, queue: [], openDuets: [openDuet('o1', 'Léa', 'Titre')] });
  const page = await open({ state: held(), shortScreen: true, secure: true, notification: { permission: 'granted' }, audio: {} });
  const texts = () => page.node('infoBar').querySelectorAll('.info-item p').map(p => p.textContent);
  const more = () => page.node('infoBar').querySelector('[data-info-more]');
  assert.deepEqual(texts(), ['Léa · Table 2 cherche un partenaire pour « Titre » (Artiste)']);
  assert.equal(more()?.textContent, '+1 autre message');
  await page.click(more());
  assert.equal(texts().length, 2, '« +N » déplie toutes les infos');
  await page.tap('infoBar', '[data-info-less]');
  assert.equal(texts().length, 1);
  const requests = page.requests.length, vibrations = page.vibrations.length, notifications = page.notifications.length;
  await page.setMedia('(max-height: 599.98px)', false);
  assert.equal(texts().length, 2, 'fenêtre agrandie : deux infos');
  assert.equal(page.requests.length, requests, 'sans lire /api/state');
  assert.equal(page.vibrations.length, vibrations, 'sans vibration');
  assert.equal(page.notifications.length, notifications, 'sans notification');
  await page.setMedia('(max-height: 599.98px)', true);
  assert.equal(texts().length, 1);
  // « Postuler » focalisé, puis un message du serveur : la carte des duos ouverts passe derrière « +N », qui reçoit le focus.
  page.find('infoBar', '[data-open-join="o1"]').focus();
  page.state.tablePeople[0].inbox = [{ id: 'n1', kind: 'joinExpired', params: { name: 'Zoé', title: 'Hit', reason: 'sent' }, at: Date.now() }];
  await page.poll();
  assert.equal(page.node('infoBar').querySelector('[data-open-join="o1"]'), null, 'le duo est replié');
  assert.ok(page.document.activeElement === more(), 'focus sur « +N »');
  assert.equal(more().focusOptions?.preventScroll, true, '« +N » pris sans faire défiler la page');
  assert.equal(more().textContent, '+2 autres messages');
});

// Demande du 30 novembre 2026 : la file visible de tous montre le premier
// passage de la soirée d'un chanteur, pour qu'on comprenne pourquoi il passe
// devant (« Ah, c'est la première fois qu'il chante »). Demande du 18 décembre
// 2026 : « pas assez visible » ; pastille dorée « ✦ 1re fois » et ligne
// marquée (classe first : liseré, numéro et pochette dorés), la même pastille
// dans l'explication au-dessus de la file.
test('file : « 1re fois » sur un premier passage, en français et en anglais', async () => {
  const state = baseState({ queue: [
    { pos: 1, source: 'karafun', ours: true, queueId: 'k1', ids: ['zoe'], singer: 'Zoé', name: 'Zoé', title: 'Neuf', isNew: true },
    { pos: 2, source: 'helper', id: 'bruno', ids: ['bruno'], name: 'Bruno', title: 'Tube', song: { entryId: 'b1', title: 'Tube' } }] });
  const page = await open({ state });
  const html = page.node('queueList').innerHTML;
  assert.match(html, /Zoé <span class="badge new"><svg [^>]*aria-hidden="true"[^>]*>.*?<\/svg>1re fois<\/span>/);
  assert.equal((html.match(/1re fois/g) || []).length, 1, 'pas de repère sur un chanteur qui a déjà chanté');
  const rows = page.node('queueList').querySelectorAll('li');
  assert.deepEqual(rows.map(row => row.classList.contains('first')), [true, false], 'seule la ligne d’un premier passage est marquée');
  // Explication en clair sous la file : un téléphone n'affiche pas d'infobulle.
  const legend = page.node('queueLegend');
  assert.equal(legend.hidden, false);
  assert.equal(legend.querySelector('.badge.new').textContent, '1re fois', 'la même pastille que dans la file');
  assert.equal(legend.querySelector('[data-i18n]').textContent, 'Pas encore chanté ce soir : passe en priorité.');
  const english = await open({ state, languages: ['en'] });
  assert.match(english.node('queueList').innerHTML, /<span class="badge new"><svg [^>]*>.*?<\/svg>1st time<\/span>/);
  assert.equal(english.node('queueLegend').querySelector('.badge.new').textContent, '1st time');
  assert.equal(english.node('queueLegend').querySelector('[data-i18n]').textContent, 'Hasn’t sung yet tonight: goes first.');
  const none = await open({ state: baseState({ queue: [state.queue[1]] }) });
  assert.equal(none.node('queueLegend').hidden, true, 'pas de légende sans « 1re fois »');
  // Modes par tours : pas de phrase sur l'ordre de la file, ni d'avance en minutes.
  for (const turns of [page, await open({ state: { ...state, rules: { waitLine: false, lineHeadStartMin: 45 } } })]) {
    assert.equal(turns.node('queueRule').hidden, true);
    assert.equal(turns.node('queueRule').textContent, '');
    assert.equal(turns.node('queueLegendLine').hidden, true);
    assert.equal(turns.node('queueLegendLine').textContent, '');
    assert.equal(turns.node('queueLegend').querySelector('[data-i18n]').hidden, false);
  }
});

// Soirée du 18 décembre 2026 : personne ne comprenait l'ordre de la file.
// File d'attente (réglage d'origine du bar, v4.0.0) : la règle tient en une
// phrase au-dessus de la file. « 1re fois » n'y est plus une priorité : la
// légende dit seulement que la personne n'a pas encore chanté, sans minutes
// d'avance (décision du gérant du 19 décembre 2026 : « passe comme après
// 45 min d’attente » n'était compris de personne). Aucune attente d'une autre
// personne n'est affichée : un geste du bar en faveur de quelqu'un ne doit pas
// se lire sur les téléphones. La phrase suit les deux réglages de la file
// (demande du gérant du 20 décembre 2026) : les tables alternent, d'origine ;
// les premières chansons d'abord, au choix du bar, et « 1re fois » redevient
// alors une priorité.
test('file d’attente : la règle en une phrase et « 1re fois » sans priorité ni minutes, en français et en anglais', async () => {
  const queue = [
    { pos: 1, source: 'karafun', ours: true, queueId: 'k1', ids: ['zoe'], singer: 'Zoé', name: 'Zoé', title: 'Neuf', isNew: true },
    { pos: 2, source: 'helper', id: 'bruno', ids: ['bruno'], name: 'Bruno', title: 'Tube', song: { entryId: 'b1', title: 'Tube' } }];
  const line = (rules, list = queue) => baseState({ queue: list, rules: { waitLine: true, lineHeadStartMin: 45, ...rules } });
  const page = await open({ state: line() });
  assert.equal(page.node('queueRule').hidden, false);
  assert.equal(page.node('queueRule').textContent, 'Ordre de la file : qui attend depuis le plus longtemps chante d’abord ; à attente presque égale, les tables alternent. Le bar peut adapter l’ordre.');
  const legend = page.node('queueLegend');
  assert.equal(legend.hidden, false);
  assert.equal(legend.querySelector('.badge.new').textContent, '1re fois');
  assert.equal(legend.querySelector('[data-i18n]').hidden, true, '« passe en priorité » ne vaut que dans les modes par tours');
  assert.equal(page.node('queueLegendLine').hidden, false);
  assert.equal(page.node('queueLegendLine').textContent, 'Pas encore chanté ce soir.');
  assert.doesNotMatch(page.node('queueList').innerHTML, /\d+ min/, 'aucune attente affichée par personne');
  const english = await open({ state: line({ lineHeadStartMin: 30 }), languages: ['en'] });
  assert.equal(english.node('queueRule').textContent, 'Queue order: whoever has waited the longest sings first; when waits are almost equal, tables take turns. The bar may adjust the order.');
  assert.equal(english.node('queueLegendLine').textContent, 'Hasn’t sung yet tonight.');
  // Alternance des tables coupée par le bar : la phrase ne la promet plus.
  const alone = await open({ state: line({ lineTableTurn: false }) });
  assert.equal(alone.node('queueRule').textContent, 'Ordre de la file : qui attend depuis le plus longtemps chante d’abord. Le bar peut adapter l’ordre.');
  assert.equal(alone.node('queueLegendLine').textContent, 'Pas encore chanté ce soir.');
  assert.equal((await open({ state: line({ lineTableTurn: false }), languages: ['en'] })).node('queueRule').textContent,
    'Queue order: whoever has waited the longest sings first. The bar may adjust the order.');
  // Premiers passages d'abord : la phrase le dit, et « 1re fois » est de nouveau une priorité.
  for (const [rules, french, englishText] of [
    [{ lineFirstFirst: true }, 'Ordre de la file : les premières chansons de la soirée d’abord, puis qui attend depuis le plus longtemps ; à attente presque égale, les tables alternent. Le bar peut adapter l’ordre.',
      'Queue order: first songs of the night go first, then whoever has waited the longest; when waits are almost equal, tables take turns. The bar may adjust the order.'],
    [{ lineFirstFirst: true, lineTableTurn: false }, 'Ordre de la file : les premières chansons de la soirée d’abord, puis qui attend depuis le plus longtemps. Le bar peut adapter l’ordre.',
      'Queue order: first songs of the night go first, then whoever has waited the longest. The bar may adjust the order.']]) {
    const first = await open({ state: line(rules) });
    assert.equal(first.node('queueRule').textContent, french);
    assert.equal(first.node('queueLegend').querySelector('[data-i18n]').hidden, false);
    assert.equal(first.node('queueLegend').querySelector('[data-i18n]').textContent, 'Pas encore chanté ce soir : passe en priorité.');
    assert.equal(first.node('queueLegendLine').hidden, true);
    assert.equal(first.node('queueLegendLine').textContent, '');
    const firstEnglish = await open({ state: line(rules), languages: ['en'] });
    assert.equal(firstEnglish.node('queueRule').textContent, englishText);
    assert.equal(firstEnglish.node('queueLegend').querySelector('[data-i18n]').textContent, 'Hasn’t sung yet tonight: goes first.');
  }
  // Avance réglée à 0 par le bar : la pastille reste dans la file, sa légende aussi.
  const zero = await open({ state: line({ lineHeadStartMin: 0 }) });
  assert.equal(zero.node('queueRule').hidden, false);
  assert.equal(zero.node('queueLegend').hidden, false);
  assert.equal(zero.node('queueLegendLine').textContent, 'Pas encore chanté ce soir.');
  // Personne dans la file : rien à expliquer. Sans « 1re fois » : la règle seule.
  assert.equal((await open({ state: line({}, []) })).node('queueRule').hidden, true);
  const regulars = await open({ state: line({}, [queue[1]]) });
  assert.equal(regulars.node('queueRule').hidden, false);
  assert.equal(regulars.node('queueLegend').hidden, true);
});

// Demande du 18 décembre 2026 : un prénom par téléphone aux tables. Au-delà de
// ce que le bar permet (un seul prénom d'office), le prénom part en demande au
// bar ; sa réponse revient sur la page : accordée, la personne est ajoutée
// toute seule ; refusée, la page le dit. Une reprise (code, lien) refusée faute
// de place propose la même demande.
const phoneState = (phone, extra = {}) => baseState({ phone: { managed: ['Alice'], limit: 1, request: null, ...phone }, ...extra });
test('un prénom par téléphone : demande au bar, réponse affichée, ajout fait tout seul', async () => {
  const page = await open({ state: phoneState(), respond: (url, body, self) => {
    if (url === '/api/table/phone/request') {
      self.state.phone.request = { name: body.name, kind: 'add', status: 'pending' };
      return { request: self.state.phone.request };
    }
    if (url === '/api/table/person') {
      self.state.tablePeople.push(person('zoe', 'Zoé'));
      self.state.managedIds.push('zoe');
      self.state.phone = { managed: ['Alice', 'Zoé'], limit: 2, request: null };
      return { id: 'zoe', token: 'jeton-zoe' };
    }
    return undefined;
  } });
  assert.equal(page.node('addPersonForm').hidden, false, 'le prénom se saisit toujours');
  assert.equal(page.node('addPersonSubmit').textContent, 'Demander au bar');
  assert.equal(page.node('phoneLimitNotice').hidden, false);
  assert.equal(page.node('phoneLimitNotice').textContent, 'Ce téléphone gère déjà Alice. Les autres s’inscrivent avec leur propre téléphone, en scannant le QR de la table. Pour quelqu’un sans téléphone, le bar doit d’abord accepter.');
  assert.equal(page.node('phoneRequestNotice').hidden, true);

  page.node('newName').value = 'Zoé';
  await page.submit('addPersonForm');
  assert.deepEqual(page.posts, [['/api/table/phone/request', { table: '1', access: 'secret', name: 'Zoé' }]], 'demande au bar, sans ajout');
  assert.equal(page.node('newName').value, '', 'champ vidé');
  assert.equal(page.toast().text, 'Demande envoyée au bar pour Zoé.');
  assert.equal(page.node('addPersonForm').hidden, true, 'une demande à la fois');
  assert.equal(page.node('phoneLimitNotice').hidden, true);
  assert.equal(page.node('phoneRequestNotice').hidden, false);
  assert.equal(page.node('phoneRequestText').textContent, 'Demande envoyée au bar pour Zoé. Garde cette page ouverte : la réponse s’affiche ici.');

  // Le bar accepte jusqu'à 2 personnes : la page ajoute Zoé, une seule fois.
  page.state.phone = { managed: ['Alice'], limit: 2, request: { name: 'Zoé', kind: 'add', status: 'granted', limit: 2 } };
  await page.poll();
  assert.deepEqual(page.posts.slice(1), [['/api/table/person', { table: '1', access: 'secret', name: 'Zoé', noPhone: true }]]);
  assert.deepEqual(JSON.parse(page.storage.get('kfPeople:1:secret')), { zoe: 'jeton-zoe' });
  assert.equal(page.toast().text, 'Le bar accepte : Zoé a rejoint la table.');
  assert.ok(page.find('peopleList', '[data-person-card="zoe"]'), 'Zoé apparaît parmi les chanteurs du téléphone');
  assert.equal(page.node('phoneRequestNotice').hidden, true);
  await page.poll();
  assert.equal(page.posts.length, 2, 'pas de second ajout');
  assert.equal(page.node('addPersonSubmit').textContent, 'Demander au bar', 'deux sur deux : la suivante se demande aussi');

  // Place rendue entre-temps (le bar a déjà accepté ailleurs) : l'ajout se fait aussitôt.
  const room = await open({ state: phoneState(), respond: url => url === '/api/table/phone/request' ? { room: true }
    : url === '/api/table/person' ? { id: 'zoe', token: 'jeton-zoe' } : undefined });
  room.node('newName').value = 'Zoé';
  await room.submit('addPersonForm');
  assert.deepEqual(room.posts.map(([url]) => url), ['/api/table/phone/request', '/api/table/person']);
  assert.equal(room.toast().text, 'Zoé a rejoint la table.');

  // Anglais.
  const english = await open({ state: phoneState(), languages: ['en'] });
  assert.equal(english.node('addPersonSubmit').textContent, 'Ask the bar');
  assert.equal(english.node('phoneLimitNotice').textContent, 'This phone already manages Alice. Everyone else signs up on their own phone by scanning the table’s QR code. For someone without a phone, the bar has to agree first.');
  // Sans limite connue (ancien serveur) ou avec de la place : « Ajouter », sans avertissement.
  const free = await open({ state: phoneState({ limit: 2 }) });
  assert.equal(free.node('addPersonSubmit').textContent, 'Ajouter');
  assert.equal(free.node('phoneLimitNotice').hidden, true);
  assert.equal((await open({ state: baseState() })).node('addPersonSubmit').textContent, 'Ajouter');
});

test('un prénom par téléphone : refus du bar, annulation, refus du serveur et reprise sans place', async () => {
  const pending = { name: 'Zoé', kind: 'add', status: 'pending' };
  const cancelled = self => { self.state.phone.request = null; return { ok: true }; };
  // Refus du bar : la page le dit, une fois, et efface la demande.
  const refused = await open({ state: phoneState({ request: { ...pending, status: 'refused' } }),
    respond: (url, body, self) => url === '/api/table/phone/request/cancel' ? cancelled(self) : undefined });
  assert.deepEqual(refused.toast(), { text: 'Le bar n’a pas accepté Zoé sur ce téléphone.', bad: true, warn: false, hidden: false });
  assert.deepEqual(refused.posts, [['/api/table/phone/request/cancel', { table: '1', access: 'secret' }]]);
  assert.equal(refused.node('addPersonForm').hidden, false, 'le formulaire revient');
  await refused.poll();
  assert.equal(refused.posts.length, 1);

  // « Annuler la demande ».
  const cancel = await open({ state: phoneState({ request: pending }),
    respond: (url, body, self) => url === '/api/table/phone/request/cancel' ? cancelled(self) : undefined });
  assert.equal(cancel.node('phoneRequestNotice').hidden, false);
  await cancel.click(cancel.node('phoneRequestCancel'));
  assert.deepEqual(cancel.posts, [['/api/table/phone/request/cancel', { table: '1', access: 'secret' }]]);
  assert.equal(cancel.node('phoneRequestNotice').hidden, true);
  assert.equal(cancel.node('addPersonForm').hidden, false);

  // Un autre onglet du même téléphone a pris la place : refus du serveur, page relue.
  const limit = 'Ce téléphone gère déjà Alice et Bob. Chacun s’inscrit avec son propre téléphone ; pour quelqu’un sans téléphone, demande l’accord du bar.';
  const raced = await open({ state: phoneState({ limit: 2 }), respond: (url, body, self) => {
    if (url !== '/api/table/person') return undefined;
    self.state.phone.managed = ['Alice', 'Bob'];
    return reply(409, { error: limit, code: 'PHONE_LIMIT' });
  } });
  raced.node('newName').value = 'Zoé';
  await raced.submit('addPersonForm');
  assert.deepEqual(raced.toast(), { text: limit, bad: true, warn: false, hidden: false });
  assert.equal(raced.node('addPersonSubmit').textContent, 'Demander au bar', 'la page relue montre la limite');
  assert.equal(raced.node('newName').value, 'Zoé', 'le prénom saisi reste');
  const english = await open({ state: phoneState({ limit: 2 }), languages: ['en'], respond: url => url === '/api/table/person'
    ? reply(409, { error: limit.replace('Alice et Bob', 'Alice'), code: 'PHONE_LIMIT' }) : undefined });
  english.node('newName').value = 'Zoé';
  await english.submit('addPersonForm');
  assert.equal(english.toast().text, 'This phone already manages Alice. Everyone signs up on their own phone; for someone without a phone, ask the bar.');

  // Reprise par code refusée faute de place : le code n'est pas perdu, la demande est proposée.
  const full = 'Ce téléphone gère déjà Alice : pour gérer aussi Bob, demande l’accord du bar.';
  const claim = await open({ state: { ...otherPhoneState('Bob'), phone: { managed: ['Alice'], limit: 1, request: null } }, respond: (url, body, self) => {
    if (url === '/api/table/person/claim') return reply(409, { error: full, code: 'PHONE_LIMIT' });
    if (url === '/api/table/phone/request') {
      self.state.phone.request = { name: 'Bob', kind: 'claim', status: 'pending' };
      return { request: self.state.phone.request };
    }
    if (url === '/api/table/phone/request/cancel') return cancelled(self);
    return undefined;
  } });
  await claim.click(claim.node('tableAllButton'));
  await claim.tap('tableSheetList', '[data-sheet-claim="other"]');
  claim.node('claimCode').value = '1234';
  await claim.submit('claimForm');
  assert.equal(claim.find('sheetPanel', 'h3').textContent, 'Demander au bar');
  assert.equal(claim.find('sheetPanel', 'p.small').textContent, full);
  await claim.click(claim.node('phoneAskClaim'));
  assert.deepEqual(claim.posts.at(-1), ['/api/table/phone/request', { table: '1', access: 'secret', personId: 'other' }]);
  assert.equal(claim.sheetOpen(), false);
  assert.equal(claim.toast().text, 'Demande envoyée au bar pour Bob.');
  assert.equal(claim.node('phoneRequestText').textContent, 'Demande envoyée au bar pour Bob. Garde cette page ouverte : la réponse s’affiche ici.');
  // Le bar accepte : la reprise se refait avec le code.
  claim.state.phone = { managed: ['Alice'], limit: 2, request: { name: 'Bob', kind: 'claim', status: 'granted', limit: 2 } };
  await claim.poll();
  assert.equal(claim.toast().text, 'Le bar accepte : tu peux maintenant reprendre Bob sur ce téléphone.');
  assert.deepEqual(claim.posts.at(-1), ['/api/table/phone/request/cancel', { table: '1', access: 'secret' }]);
  assert.equal(claim.node('phoneRequestNotice').hidden, true);

  // Lien de transfert refusé faute de place : même proposition, le lien reste.
  const link = await transferPage({ personId: 'bob', name: 'Bob' }, { state: { phone: { managed: ['Alice'], limit: 1, request: null } },
    respond: url => url === '/api/table/person/claim' ? reply(409, { error: full, code: 'PHONE_LIMIT' })
      : url === '/api/table/phone/request' ? { room: true } : undefined });
  await link.tap('transferActions', '[data-transfer-claim]');
  assert.equal(link.find('sheetPanel', 'p.small').textContent, full);
  assert.equal(link.history.urls.length, 0, 'le lien n’est pas oublié');
  await link.click(link.node('phoneAskClaim'));
  assert.deepEqual(link.posts.at(-1), ['/api/table/phone/request', { table: '1', access: 'secret', personId: 'bob' }]);
  assert.equal(link.toast().text, 'Ce téléphone a de la place : reprends Bob maintenant.');
  assert.equal(link.node('transferBox').hidden, false, '« Récupérer Bob » reste proposé');

  // « Rejoindre la table » depuis un téléphone qui tient déjà une place « En solo » : même demande, par le prénom.
  const solo = 'Ce téléphone gère déjà Sam. Chacun s’inscrit avec son propre téléphone ; pour quelqu’un sans téléphone, demande l’accord du bar.';
  const joinAsk = async room => {
    const page = await open({ state: phoneState({ managed: ['Sam'] }, { managedIds: [] }), respond: (url, body, self) => {
      if (url === '/api/join') return reply(409, { error: solo, code: 'PHONE_LIMIT' });
      if (url !== '/api/table/phone/request') return undefined;
      if (room) return { room: true };
      self.state.phone.request = { name: body.name, kind: 'add', status: 'pending' };
      return { request: self.state.phone.request };
    } });
    page.node('firstName').value = 'Zoé';
    await page.submit('joinForm');
    assert.equal(page.find('sheetPanel', 'p.small').textContent, solo);
    await page.click(page.node('phoneAskClaim'));
    assert.deepEqual(page.posts.at(-1), ['/api/table/phone/request', { table: '1', access: 'secret', name: 'Zoé' }]);
    assert.equal(page.sheetOpen(), false);
    return page.toast().text;
  };
  assert.equal(await joinAsk(false), 'Demande envoyée au bar pour Zoé.');
  assert.equal(await joinAsk(true), 'Ce téléphone a de la place : inscris Zoé maintenant.');
});
