'use strict';
// Notifications des téléphones (demande du gérant du 25 décembre 2026 : « que
// les notifications se fassent comme une application, pour qu'il ne loupe
// rien »). La page d'un chanteur interroge le serveur toutes les 4 s, mais le
// téléphone l'endort dès qu'elle est réduite ou qu'il se verrouille. Ce module
// regarde alors à sa place ce qu'elle annoncerait, et l'envoie au téléphone
// (lib/web-push.js) : mêmes demandes, mêmes mots, mêmes rappels qu'elle
// (public/alerts.js).
//
// Une page visible n'est jamais doublée : ce qu'elle a affiché est noté, et
// seul ce qui arrive ensuite part. Rien ici ne touche à la soirée : un service
// de notifications en panne ne retarde ni la file ni les pages.
const crypto = require('node:crypto');
const { writeSmallFile } = require('./durable-write');
const webPush = require('./web-push');
const ALERTS = require('../public/alerts');
const ENGLISH = require('../public/client-i18n').CLIENT_TRANSLATIONS.en;

const AWAY_MS = 10000;     // page visible sans nouvelles depuis : réduite, fermée ou téléphone verrouillé
const LEAVING_MS = 5000;   // page qui se dit cachée : le temps qu'un autre onglet d'elle se dise visible
const LOOK_MS = 4000;      // entre deux regards à la place d'une page, comme ses propres relevés
const REMIND_MS = 60000;   // demande affichée puis laissée sans réponse, page refermée : un rappel
const ROOM_MS = 3600000;   // page jamais rouverte depuis : plus d'appels à toute la salle (rentré chez soi)
const RETRY_MS = [15000, 60000, 300000]; // après un envoi manqué, de plus en plus espacés
const QUIET_LOG_MS = 60000;
const HELLO_PER_MINUTE = 60;             // confirmations d'activation, tous téléphones réunis
const PHONES_MAX = 2000, PHONES_PER_PERSON = 5, PAGES_PER_PHONE = 10;
const LATER_MAX = 20, TOLD_MAX = 300;    // par page
// Au-delà, le service oublie un message non remis (téléphone éteint) : secondes.
const TTL = { presence: 300, next: 300, request: 600, news: 3600 };

const list = value => Array.isArray(value) ? value : [];
const digest = text => crypto.createHash('sha256').update(String(text)).digest('base64url');
const language = value => value === 'en' ? 'en' : 'fr';
const turn = () => new Promise(resolve => { setImmediate(resolve); });
// Les plus anciens partent : abonnements périmés, essais en boucle.
function trim(map, max) {
  for (const old of map.keys()) { if (map.size <= max) return; map.delete(old); }
}

// En-tête `x-alerts` d'un relevé : { id, lang, got, later }, ou null. `got` :
// l'heure (`now`) de la dernière vue affichée ; `later` : les « Plus tard »
// encore valables de la page, clé de la demande → heure de son retour.
function readHeader(text) {
  let value = null;
  try { value = JSON.parse(String(text || 'null')); } catch { return null; }
  if (!value || typeof value.id !== 'string') return null;
  const later = Object.entries(value.later && typeof value.later === 'object' ? value.later : {})
    .filter(([, until]) => Number.isFinite(until)).slice(0, LATER_MAX);
  return { id: value.id, lang: language(value.lang), got: Number(value.got) || 0, later: Object.fromEntries(later) };
}

// `views(page)` : ce que la page { table, access, people } afficherait
// maintenant, [{ state, path }], une vue par table où sont les personnes
// qu'elle gère encore ; `site()` : l'adresse publique du serveur ; `icon()` :
// chemin de l'icône tirée du logo du bar, ou null. `now` et `send` : pour les essais.
function createPhoneAlerts({ file, disk, persistent = true, log = () => {}, views, site, icon = () => null, now = Date.now, send = webPush.send }) {
  const phones = new Map(); // empreinte de l'abonnement → téléphone, le plus récent en dernier
  const startedAt = now();
  let keys = null, hellos = [], complainedAt = -Infinity, looking = false;

  // `people` : personnes gérées, id → empreinte de leur jeton ; `told` :
  // annonces faites, clé → { once, by: 'page' | 'phone' } ; `shown` : celles de
  // la dernière vue rendue à la page visible, pas encore confirmée.
  const newPage = (table, access, people = {}) => ({ table, access, people, visibleAt: now(), lookedAt: -Infinity,
    shown: null, told: new Map(), later: {}, picks: {}, battle: null });
  const newPhone = (id, fields) => ({ id, ...fields, pages: new Map(), calls: new Map(), failures: 0, retryAt: 0 });
  const pageKey = (table, access) => `${table} ${access}`;
  function addPage(phone, table, access) {
    const page = newPage(table, access);
    phone.pages.set(pageKey(table, access), page);
    trim(phone.pages, PAGES_PER_PHONE);
    return page;
  }
  // Chaque personne n'est suivie que par la dernière page qui la connaît.
  function hold(phone, page, person, token) {
    for (const other of phone.pages.values()) delete other.people[person];
    page.people[person] = token;
  }

  // Une ligne par minute au plus : en panne, chaque téléphone la redirait.
  function complain(message) {
    if (now() - complainedAt < QUIET_LOG_MS) return;
    complainedAt = now();
    log(`Notifications : ${message}`);
  }

  // Clés du serveur et abonnements ; jamais un jeton, seulement son empreinte.
  // Illisible, le fichier est refait, et chaque page se réabonne d'elle-même.
  function load() {
    if (!persistent || !disk.existsSync(file)) return;
    try {
      const saved = JSON.parse(disk.readFileSync(file, 'utf8'));
      keys = webPush.readKeys(saved.keys);
      if (!keys) throw new Error('clés abîmées');
      for (const { endpoint, p256dh, auth, lang, person, pages } of list(saved.phones)) {
        const subscription = webPush.checkSubscription({ endpoint, keys: { p256dh, auth } });
        if (!subscription) continue;
        const phone = newPhone(digest(endpoint), { ...subscription, lang: language(lang), person });
        for (const { table, access, people } of list(pages)) phone.pages.set(pageKey(table, access), newPage(table, access, { ...people }));
        phones.set(phone.id, phone);
      }
    } catch (error) { log(`Notifications : data/phone-alerts.json illisible, refait (${error.message}).`); }
  }
  function save() {
    if (!persistent) return;
    const saved = [...phones.values()].map(({ endpoint, p256dh, auth, lang, person, pages }) => ({ endpoint, p256dh, auth, lang, person,
      pages: [...pages.values()].map(({ table, access, people }) => ({ table, access, people })) }));
    try { writeSmallFile(file, JSON.stringify({ version: 1, keys, phones: saved }), { disk }); }
    catch (error) { complain(`data/phone-alerts.json non écrit (${error.code || error.message}).`); }
  }
  function serverKeys() {
    if (!keys) { keys = webPush.newKeys(); save(); }
    return keys;
  }

  // Ce que la page annonce devant ces vues, une entrée par annonce. `once` :
  // une fois pour la soirée ; une demande, elle, sonne de nouveau si elle
  // revient. `room` : appel à toute la salle, pas à cette personne.
  function announcements(page, seen) {
    const out = new Map();
    const add = (key, item) => { if (!out.has(key)) out.set(key, { key, ttl: TTL.news, ...item, tag: `${item.tag || key}-${page.table}` }); };
    for (const { state, path } of seen) {
      const managed = new Set(list(state.managedIds).map(String));
      const people = list(state.tablePeople).filter(person => person.active !== false && managed.has(String(person.id)));
      for (const item of ALERTS.requests(state, people, page.picks)) {
        add(item.ring || item.key, { path, tag: item.tag, room: item.kind === 'battle', ttl: item.kind === 'presence' ? TTL.presence : TTL.request,
          later: ALERTS.snoozedUntil(item, page.later, state), text: words => words.askingNotice(item) });
      }
      for (const person of people) {
        // « Je suis là » demandé en même temps : une seule notification, la sienne.
        const next = person.needConfirm ? '' : ALERTS.nextKey(state, person);
        if (next) add(next, { path, once: true, ttl: TTL.next, text: words => words.nextNotice(person, state) });
        for (const notice of list(person.inbox)) {
          // Duo ajouté depuis ce même téléphone : rien à apprendre.
          if (notice.kind === 'duoAdded' && managed.has(String(notice.params?.fromId))) continue;
          add(`notice:${notice.id}`, { path, once: true, at: notice.at,
            text: words => ({ title: words.noticeTitle(notice.kind), body: words.noticeText(notice, person) }) });
        }
      }
      for (const open of list(state.openDuets)) {
        if (!ALERTS.volunteers(open, people).length || managed.has(String(open.ownerId))) continue;
        add(ALERTS.callKey(open), { path, once: true, room: true, at: open.openedAt, ttl: TTL.request,
          owner: String(open.ownerId), text: words => words.callNotice(open) });
      }
      // Battle (client.html, renderBattleJoin) : son lien arrive, puis s'en va ;
      // finie seulement si elle a été vue sur scène. KaraFun coupé : rien à conclure.
      const { joinUrl, id } = state.battle || {};
      if (joinUrl) {
        page.battle = { id, staged: state.stage?.kind === 'battle' || (page.battle?.id === id && page.battle.staged) };
        add(`battle-start-${id}`, { path, once: true, room: true, ttl: TTL.next, text: words => words.battleStartNotice() });
      } else if (page.battle && state.karafun?.ready !== false) {
        if (page.battle.staged) add(`battle-end-${page.battle.id}`, { path, once: true, room: true, ttl: TTL.request, text: words => words.battleEndNotice() });
        else page.battle = null;
      }
    }
    return [...out.values()];
  }

  async function push(phone, { title, body, tag, path, ttl }) {
    const base = site(), logo = icon();
    const message = { web_push: 8030, notification: { title, body, tag, lang: phone.lang, navigate: new URL(path, base).href,
      ...(logo ? { icon: new URL(logo, base).href } : {}) } };
    let status = 0;
    try {
      status = await send(phone, message, { keys: serverKeys(), ttl, topic: tag,
        subject: base.startsWith('https:') ? new URL(base).origin : 'https://localhost' });
    } catch (error) { complain(`envoi impossible (${error.message}).`); }
    if (webPush.isGone(status)) { if (phones.get(phone.id) === phone) { phones.delete(phone.id); save(); } return false; }
    if (status >= 200 && status < 300) { phone.failures = 0; phone.retryAt = 0; return true; }
    // Plusieurs envois partis ensemble : un seul échec.
    if (phone.retryAt <= now()) phone.retryAt = now() + RETRY_MS[Math.min(++phone.failures, RETRY_MS.length) - 1];
    complain(`${new URL(phone.endpoint).hostname} ${status ? `refuse (code ${status})` : 'ne répond pas'}, nouvel essai plus tard.`);
    return false;
  }
  const wordsOf = phone => ALERTS.wording(ALERTS.translator(ENGLISH, () => phone.lang));

  // Page endormie ou fermée : ce qu'elle annoncerait part au téléphone, une
  // fois par demande. Un envoi manqué n'est pas annoncé : il repart tant que
  // la demande attend.
  function announce(phone, page) {
    page.lookedAt = now();
    const items = announcements(page, views(page));
    // Demande disparue : oubliée, elle s'annoncera de nouveau si elle revient.
    const current = new Set(items.map(item => item.key));
    for (const [key, { once }] of page.told) if (!once && !current.has(key)) page.told.delete(key);
    trim(page.told, TOLD_MAX);
    const sending = [];
    for (const item of items) {
      const { key, once = false, owner } = item;
      // « Plus tard » : à son terme, la demande revient en sonnant.
      if (item.later > now()) { page.told.delete(key); continue; }
      const told = page.told.get(key);
      if (told && (once || told.by === 'phone' || now() - page.visibleAt < REMIND_MS)) continue;
      page.told.set(key, { once, by: 'phone' });
      // Message d'avant ce démarrage : déjà envoyé, ou affiché. Même auteur
      // d'appels à duo : pas deux fois en cinq minutes, comme sur la page.
      if (once && item.at < startedAt) continue;
      if (item.room && now() - page.visibleAt > ROOM_MS) continue;
      if (owner && now() - (phone.calls.get(owner) ?? -Infinity) < ALERTS.CALL_QUIET_MS) continue;
      const { title, body } = item.text(wordsOf(phone));
      if (!title || !body) continue;
      if (owner) phone.calls.set(owner, now());
      sending.push(push(phone, { ...item, title, body }).then(sent => {
        if (!sent) { page.told.delete(key); phone.calls.delete(owner); }
      }));
    }
    return sending;
  }

  // Annonces affichées par la page elle-même.
  function tellShown(phone, page, items) {
    for (const { key, once = false, owner } of items) {
      if (page.told.has(key)) continue;
      page.told.set(key, { once, by: 'page' });
      if (owner) phone.calls.set(owner, now());
    }
  }

  return {
    start: load,
    // Clé publique à donner au navigateur qui s'abonne.
    key: () => serverKeys().publicKey,

    // Abonnement d'un navigateur, au nom d'une personne qu'il gère. Rend son
    // numéro, que chaque relevé de la page redonne (poll).
    add({ subscription, lang, person }) {
      const checked = webPush.checkSubscription(subscription);
      if (!checked) {
        const endpoint = String(subscription?.endpoint);
        complain(`abonnement refusé (${URL.canParse(endpoint) ? new URL(endpoint).hostname.slice(0, 80) : 'adresse illisible'}).`);
        throw new Error('Ce navigateur ne permet pas de recevoir les notifications.');
      }
      const id = digest(checked.endpoint);
      const phone = phones.get(id) || newPhone(id);
      Object.assign(phone, checked, { lang: language(lang), person, failures: 0, retryAt: 0 });
      phones.delete(id);
      phones.set(id, phone);
      for (const old of [...phones.values()].filter(other => other.person === person).slice(0, -PHONES_PER_PERSON)) phones.delete(old.id);
      trim(phones, PHONES_MAX);
      save();
      return id;
    },

    // Notification de confirmation, au geste de la personne, pour la page
    // { table, path } : vrai si le service l'a prise, faux s'il refuse ou ne
    // répond pas.
    async hello(id, { table, path }) {
      const phone = phones.get(id);
      hellos = hellos.filter(at => now() - at < 60000);
      if (!phone || hellos.length >= HELLO_PER_MINUTE) return false;
      hellos.push(now());
      return push(phone, { ...wordsOf(phone).helloNotice(), tag: `hello-${table}`, path, ttl: TTL.presence });
    },

    // Relevé d'une page abonnée, avec ce qu'elle va afficher (`state`). Vrai :
    // ce serveur notifie, la page se tait ; faux : les envois échouent, elle
    // notifie elle-même tant qu'elle tourne ; null : abonnement inconnu, elle
    // se réabonne.
    poll({ id, lang, got, later }, { table, access, visible, people, state }) {
      const phone = phones.get(id);
      if (!phone) return null;
      const announced = page => announcements(page, [{ state, path: '' }]);
      let page = phone.pages.get(pageKey(table, access)), changed = phone.lang !== lang;
      // Page nouvelle : elle montrait déjà cet état avant de s'abonner.
      if (!page) {
        page = addPage(phone, table, access);
        tellShown(phone, page, announced(page));
      }
      phone.lang = lang;
      page.later = later;
      for (const [person, token] of Object.entries(people)) {
        if (page.people[person] === token) continue;
        hold(phone, page, person, token);
        changed = true;
      }
      if (changed) save();
      // Une vue compte comme affichée quand la page le confirme : partie juste
      // avant la mise en veille, elle n'a peut-être jamais été vue.
      if (page.shown && got >= page.shown.at) { tellShown(phone, page, page.shown.items); page.shown = null; }
      if (visible) {
        page.visibleAt = now();
        page.shown = { at: state.now, items: announced(page).filter(item => !(item.later > now()))
          .map(({ key: shown, once, owner }) => ({ key: shown, once, owner })) };
      } else page.visibleAt = Math.min(page.visibleAt, now() - AWAY_MS + LEAVING_MS);
      return !phone.failures;
    },

    // Le téléphone `id` vient de suivre une personne à sa nouvelle table : ses
    // demandes mènent à la page de celle-ci, seule à la connaître désormais,
    // même pas encore ouverte (l'ancienne reste à l'écran pour quelqu'un d'autre).
    follow(id, person, { table, access }) {
      const phone = phones.get(id);
      const from = phone && [...phone.pages.values()].find(page => page.people[person]);
      if (!from) return;
      const page = phone.pages.get(pageKey(table, access)) || Object.assign(addPage(phone, table, access), { visibleAt: from.visibleAt });
      for (const [key, told] of from.told) if (!page.told.has(key)) page.told.set(key, told);
      page.later = { ...from.later, ...page.later };
      hold(phone, page, person, from.people[person]);
      save();
    },
    // Personnes que le téléphone `id` ne garde pas (un seul soliste par
    // téléphone) : elles ne le font plus sonner.
    forget(id, refused) {
      const phone = phones.get(id);
      if (!phone) return;
      for (const { people } of phone.pages.values()) {
        for (const person of Object.keys(people)) if (refused(person)) delete people[person];
      }
      save();
    },

    // Chaque seconde : les pages à regarder, l'une après l'autre, sans jamais
    // bloquer les autres demandes au serveur. Rend la fin des envois (essais).
    async tick() {
      if (looking) return;
      looking = true;
      const sending = [];
      try {
        for (const phone of [...phones.values()]) {
          for (const page of phone.pages.values()) {
            if (phone.retryAt > now() || now() - page.visibleAt < AWAY_MS || now() - page.lookedAt < LOOK_MS) continue;
            try { sending.push(...announce(phone, page)); } catch (error) { complain(`page non regardée (${error.message}).`); }
            await turn();
          }
        }
      } finally { looking = false; }
      await Promise.all(sending);
    },

    // Fin de soirée : aucun abonnement ne la suit.
    clear() { if (phones.size) { phones.clear(); save(); } },
    get size() { return phones.size; },
  };
}

module.exports = { createPhoneAlerts, readHeader, digest };
