'use strict';
// Mode hébergé : un hébergeur fait tourner l'application pour le bar et dépose
// ses réglages dans KARAOKE_HOST_DIR/hebergeur.json. Le fichier est relu pendant
// que l'application tourne ; elle n'y écrit jamais. Sans la variable, rien n'est
// lu et rien ne change. Le contenu est une donnée : textes nettoyés et bornés,
// adresses https seulement. Une valeur abîmée est écartée seule ; un fichier
// illisible laisse les derniers réglages lus ; un fichier absent les retire.
const path = require('node:path');
const { REF } = require('./song-allowance');

const FILE = 'hebergeur.json';
const MAX_FILE_BYTES = 16 * 1024;
const REREAD_MS = 1000;
const NAME_MAX = 40, LINK_MAX = 40, MESSAGE_MAX = 300, URL_MAX = 500;
// La fin de service s'annonce une heure avant, et se tait douze heures après :
// une date oubliée par l'hébergeur ne reste pas à l'écran.
const NOTICE_BEFORE_MS = 60 * 60 * 1000;
const NOTICE_AFTER_MS = 12 * 60 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const NOTHING = Object.freeze({ appName: null, barName: null, backLink: null, staffPhoneLink: null, message: null, serviceEndsAt: null, clientAccess: null, closeEveningLink: null, clientLink: null, oneNight: null, assistance: null, songAllowance: null, karafunPages: null });

const plainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

// Une seule ligne ; trop longue, elle est coupée sans casser un emoji.
function line(value, max) {
  if (typeof value !== 'string') throw new Error('texte attendu');
  const text = value.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if (!text) throw new Error('texte vide');
  if (text.length <= max) return text;
  let cut = '';
  for (const char of text) { if (cut.length + char.length > max - 1) break; cut += char; }
  return `${cut.trimEnd()}…`;
}

// `http://localhost` sert aux essais de l'hébergeur sur son propre poste.
const LOCAL_URL = /^http:\/\/localhost(:\d+)?(\/|$)/i;
function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > URL_MAX || !/^https:\/\//i.test(value) && !LOCAL_URL.test(value)) throw new Error('adresse https:// attendue');
  let url;
  try { url = new URL(value); } catch { throw new Error('adresse illisible'); }
  if (url.username || url.password) throw new Error('adresse avec identifiants');
  return url.href;
}

function link(value) {
  if (!plainObject(value)) throw new Error('texte et adresse attendus');
  return { text: line(value.text, LINK_MAX), url: httpsUrl(value.url) };
}

function isoDate(value) {
  const at = typeof value === 'string' && DATE.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) throw new Error('date ISO 8601 avec fuseau attendue');
  return at;
}

function yesOrNo(value) {
  if (typeof value !== 'boolean') throw new Error('true ou false attendu');
  return value;
}

// Chansons permises hors d'une soirée (lib/song-allowance.js).
const SONGS_MAX = 99;
function wholeNumber(value, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error('nombre entier attendu');
  return value;
}

// Lectures de la page de KaraFun permises à ce bar, dans une heure pleine : les
// bars d'une même adresse Internet se partagent celles que KaraFun accepte
// (karafun.js, _pageRules).
const PAGES_MAX = 12, HOUR_MS = 60 * 60 * 1000;
function readPages(value, field) {
  if (!plainObject(value)) throw new Error('objet attendu');
  const hour = isoDate(value.hour);
  if (hour % HOUR_MS) throw new Error('hour : heure pleine attendue');
  return { hour, max: wholeNumber(value.max, PAGES_MAX), until: field(value, 'until', isoDate, 'karafunPages.until') };
}
// Réglage présent mais abîmé : cet hébergeur compte pour plusieurs bars. Aucune
// heure ne lui correspond : le bar garde les deux lectures d'une heure inconnue.
const PAGES_UNREADABLE = Object.freeze({ hour: 0, max: 0, until: null });

// Rend les réglages valables et les raisons d'écarter les autres. Une clé
// inconnue est ignorée : un hébergeur peut écrire pour une version plus récente.
function readSettings(data) {
  if (!plainObject(data)) throw new Error('objet JSON attendu');
  const problems = [];
  const field = (source, key, read, label = key) => {
    if (source[key] == null) return null;
    try { return read(source[key]); }
    catch (error) { problems.push(`${label} (${error.message})`); return null; }
  };
  const message = field(data, 'message', value => {
    if (!plainObject(value)) throw new Error('objet attendu');
    return { level: field(value, 'level', level => {
      if (level !== 'info' && level !== 'alert') throw new Error('info ou alert attendu');
      return level;
    }, 'message.level') || 'info', text: line(value.text, MESSAGE_MAX), link: field(value, 'link', link, 'message.link') };
  });
  // Les téléphones des clients atteignent-ils l'application ? Sans réponse claire, oui.
  const clientAccess = field(data, 'clientAccess', value => {
    if (!plainObject(value)) throw new Error('objet attendu');
    if (typeof value.open !== 'boolean') throw new Error('open : true ou false attendu');
    return { open: value.open, until: field(value, 'until', isoDate, 'clientAccess.until'), link: field(value, 'link', link, 'clientAccess.link') };
  });
  // Quelqu'un regarde la page du bar, ou agit, jusqu'à `until` : le bar le sait.
  const assistance = field(data, 'assistance', value => {
    if (!plainObject(value)) throw new Error('objet attendu');
    if (value.mode !== 'view' && value.mode !== 'act') throw new Error('mode : view ou act attendu');
    return { mode: value.mode, until: isoDate(value.until), link: field(value, 'link', link, 'assistance.link') };
  });
  // Ligne en bas de « Ma table », sur le téléphone des chanteurs (lib/client-link.js).
  const clientLink = field(data, 'clientLink', value => ({ ...link(value), textEn: field(value, 'textEn', text => line(text, LINK_MAX), 'clientLink.textEn') }));
  const songAllowance = field(data, 'songAllowance', value => {
    if (!plainObject(value)) throw new Error('objet attendu');
    if (typeof value.ref !== 'string' || !REF.test(value.ref)) throw new Error('ref : 1 à 64 signes A-Z a-z 0-9 _ - attendus');
    return { ref: value.ref, max: wholeNumber(value.max, SONGS_MAX), used: field(value, 'used', used => wholeNumber(used), 'songAllowance.used') || 0,
      link: field(value, 'link', link, 'songAllowance.link') };
  });
  const karafunPages = data.karafunPages == null ? null :
    field(data, 'karafunPages', value => readPages(value, field)) || PAGES_UNREADABLE;
  return { problems, settings: { clientAccess, assistance, clientLink, songAllowance, karafunPages, appName: field(data, 'appName', value => line(value, NAME_MAX)),
    barName: field(data, 'barName', value => line(value, NAME_MAX)), backLink: field(data, 'backLink', link),
    staffPhoneLink: field(data, 'staffPhoneLink', link),
    closeEveningLink: field(data, 'closeEveningLink', link),
    message, serviceEndsAt: field(data, 'serviceEndsAt', isoDate),
    oneNight: field(data, 'oneNight', yesOrNo) } };
}

function createHosted({ directory, disk, now = Date.now, log = () => {} }) {
  const enabled = typeof directory === 'string' && !!directory.trim();
  const file = enabled ? path.join(path.resolve(directory.trim()), FILE) : null;
  let settings = NOTHING, raw = null, readAt = null, told = '';

  // Une ligne au journal par problème nouveau, pas une par lecture.
  function tell(problem) {
    if (problem && problem !== told) log(`Réglages de l’hébergeur (${FILE}) : ${problem}.`);
    told = problem;
  }

  // Vérifié puis lu par la même ouverture : un remplacement entre les deux ne
  // peut pas faire lire un autre fichier que celui vérifié.
  function readBounded() {
    const fd = disk.openSync(file, 'r');
    try {
      const stat = disk.fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error(`fichier de ${MAX_FILE_BYTES / 1024} Ko au plus attendu`);
      return disk.readFileSync(fd, 'utf8').replace(/^\uFEFF/, '');
    } finally { disk.closeSync(fd); }
  }

  function current() {
    if (!enabled) return NOTHING;
    const at = now();
    if (readAt !== null && at >= readAt && at - readAt < REREAD_MS) return settings;
    readAt = at;
    try {
      const text = readBounded();
      if (text === raw) return settings;
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('JSON illisible'); }
      const read = readSettings(data);
      settings = read.settings;
      raw = text;
      tell(read.problems.length ? `écarté : ${read.problems.join(', ')}` : '');
    } catch (error) {
      raw = null;
      if (error.code === 'ENOENT') { settings = NOTHING; tell(''); }
      else tell(`${error.code || error.message}, derniers réglages lus gardés`);
    }
    return settings;
  }

  return {
    enabled,
    // Nom du bar tant qu'il n'a rien enregistré lui-même.
    barName: () => current().barName || '',
    // Nom de l'application chez l'hébergeur, pour un bar sans nom.
    appName: () => current().appName || '',
    // Espace d'un seul soir, que l'hébergeur efface ensuite.
    oneNight: () => current().oneNight === true,
    // Lien montré aux chanteurs, sauf si le bar le retire ; null sans réglage.
    clientLink: () => current().clientLink,
    // Soirée du bar chez l'hébergeur : `open`, les téléphones entrent (null : il
    // n'en dit rien) ; `evening`, ils entrent et une fin de service est à venir.
    // Un essai du téléphone, sans fin de service, n'est pas une soirée.
    access() {
      const { clientAccess, serviceEndsAt } = current();
      return { open: clientAccess ? clientAccess.open : null, evening: clientAccess?.open === true && serviceEndsAt > now() };
    },
    // Chansons permises, ou null : rien à limiter, ou une soirée est ouverte.
    songAllowance() {
      const { songAllowance, serviceEndsAt } = current();
      return serviceEndsAt > now() ? null : songAllowance;
    },
    // Lectures de la page de KaraFun : { hour, max, until } en millisecondes, ou
    // null quand l'hébergeur ne les compte pas.
    karafunPages: () => current().karafunPages,
    // Pour la page du bar seulement, jamais pour celle des clients.
    view() {
      const { appName, backLink, staffPhoneLink, message, serviceEndsAt, clientAccess, closeEveningLink, assistance } = current();
      const left = serviceEndsAt === null ? null : serviceEndsAt - now();
      return { appName, backLink, staffPhoneLink, message, clientAccess, closeEveningLink,
        assistance: assistance && assistance.until > now() ? assistance : null,
        // Fin de la soirée en cours ; null quand aucune n'est ouverte.
        openUntil: left > 0 ? serviceEndsAt : null,
        serviceEndsAt: left !== null && left <= NOTICE_BEFORE_MS && left >= -NOTICE_AFTER_MS ? serviceEndsAt : null };
    },
  };
}

module.exports = { createHosted, HOSTED_FILE: FILE };
