'use strict';
// Pépins pour l'hébergeur (champ `bugs` du rapport d'état, mode hébergé
// seulement) : une erreur du programme, reconnue à sa signature. Où, quelle
// sorte, à quelle ligne, combien de fois. Jamais le texte de l'erreur, qui peut
// citer un prénom, ni une adresse.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { errorTrace } = require('../evening-journal');

const ROOT = path.join(__dirname, '..');
const PLACES = Object.freeze(['server', 'bar', 'singer', 'solver', 'karafun']);
const SYSTEMS = Object.freeze(['ios', 'android', 'windows', 'mac', 'other']);
const KEPT = 8, SHOWN = 20, KEPT_MS = 7 * 24 * 60 * 60 * 1000, COUNT_MAX = 9999;
const KIND = /^[A-Za-z0-9]{1,40}$/, AT = /^((?:[a-z][\w-]*\/){0,2}[a-z][\w-]*\.(?:js|html)):(\d{1,6})$/;
// Pages : les seuls noms d'erreur du navigateur, et les seuls fichiers, qui passent.
const PAGE_KINDS = new Set(['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'InternalError']);
const PAGE_FILES = { bar: ['staff.html', 'bar-logo.js', 'first-steps.js'], singer: ['client.html', 'client-i18n.js', 'alerts.js'] };

const isTime = value => Number.isFinite(value) && value > 0 && value <= 8.64e15;
const idOf = ({ where, kind, at }) => crypto.createHash('sha256').update(`${where}|${kind}|${at || ''}`).digest('hex').slice(0, 8);
const isPlace = at => at === null || (typeof at === 'string' && AT.test(at));

// Nombre de lignes d'un fichier de l'application, lu une fois ; 0 : il n'y est pas.
const lengths = new Map();
function linesOf(file) {
  if (!lengths.has(file)) {
    let lines = 0;
    try { lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').length; } catch (_) { /* pas un fichier de l'application */ }
    lengths.set(file, lines);
  }
  return lengths.get(file);
}

// Première ligne de la pile qui est à l'application, en chemin court ; sinon null.
function placeOf(error) {
  for (const [, file, line] of errorTrace(error).stack.matchAll(/([\w./\\-]+\.js):(\d+)/g)) {
    const at = `${file.replace(/\\/g, '/').replace(/^\.\//, '')}:${line}`;
    if (AT.test(at) && !at.startsWith('node_modules/') && linesOf(AT.exec(at)[1]) >= Number(line)) return at;
  }
  return null;
}
// Une erreur du programme, pas un refus dit au bar ou au client (`new Error('…')`).
const isInternal = error => ['TypeError', 'ReferenceError', 'RangeError', 'AssertionError'].includes(error?.name) || ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EIO', 'ENOENT'].includes(error?.code);
function fromError(error, where = 'server') {
  const { name, code } = errorTrace(error);
  const kind = (name === 'Error' && code ? code : name).replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
  return { where, kind: kind || 'Error', at: placeOf(error), system: null };
}

// Ce qu'une page envoie : { page, kind, file, line }. Tout le reste est refusé.
function fromPage(body, userAgent = '') {
  const { page, kind, file, line } = body && typeof body === 'object' ? body : {};
  if (!Object.hasOwn(PAGE_FILES, String(page)) || !PAGE_FILES[page].includes(file) || !PAGE_KINDS.has(kind)) return null;
  if (!Number.isInteger(line) || line < 1 || line > linesOf(`public/${file}`)) return null;
  return { where: page, kind, at: `${file}:${line}`, system: systemOf(userAgent) };
}
function systemOf(userAgent) {
  const text = String(userAgent);
  return /iPhone|iPad|iPod/.test(text) ? 'ios' : /Android/.test(text) ? 'android' : /Windows/.test(text) ? 'windows' : /Macintosh/.test(text) ? 'mac' : 'other';
}

// Timefold : la sorte d'échec, d'après la phrase de solver/bridge.js. Un calcul
// remplacé par un plus récent, ou une file trop longue pour lui, n'en est pas un.
const SOLVER = [[/^Délai/, 'Timeout'], [/s’est arrêté/, 'Stopped'], [/illisible/, 'Unreadable'], [/trop grande/, 'TooLarge'], [/absent du kit/, 'Missing']];
function fromSolver(message) {
  if (typeof message !== 'string' || !message || message.startsWith('Plan remplacé') || message.includes('ordonnanceur local seul')) return null;
  return { where: 'solver', kind: SOLVER.find(([pattern]) => pattern.test(message))?.[1] || 'Failed', at: null, system: null };
}
// KaraFun : la sorte de demande refusée (« remote.AddToQueueRequest »).
function fromKaraFun(type) {
  const kind = String(type || '').replace(/^.*\./, '').replace(/Request$/, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
  return { where: 'karafun', kind: kind || 'Unknown', at: null, system: null };
}

function readBugs(saved) {
  return (Array.isArray(saved) ? saved : []).filter(bug => PLACES.includes(bug?.where) && KIND.test(bug.kind) && isPlace(bug.at) &&
    isTime(bug.firstAt) && isTime(bug.lastAt) && Number.isInteger(bug.count) && bug.count > 0)
    .map(({ where, kind, at, count, firstAt, lastAt, system }) => ({ id: idOf({ where, kind, at }), where, kind, at, count: Math.min(COUNT_MAX, count), firstAt, lastAt,
      system: SYSTEMS.includes(system) ? system : null }));
}
// Ajoute un pépin à la liste gardée : quelques-uns par endroit, les plus récents,
// pour que les téléphones ne chassent jamais ceux du serveur.
function noteBug(bugs, bug, now) {
  if (!bug || !PLACES.includes(bug.where) || !KIND.test(bug.kind) || !isPlace(bug.at)) return false;
  const id = idOf(bug), known = bugs.find(row => row.id === id);
  if (known) Object.assign(known, { count: Math.min(COUNT_MAX, known.count + 1), lastAt: now, system: bug.system });
  else bugs.push({ id, where: bug.where, kind: bug.kind, at: bug.at, count: 1, firstAt: now, lastAt: now, system: bug.system });
  const same = bugs.filter(row => row.where === bug.where).sort((a, b) => b.lastAt - a.lastAt);
  const gone = new Set([...same.slice(KEPT), ...bugs.filter(row => now - row.lastAt >= KEPT_MS)]);
  bugs.splice(0, bugs.length, ...bugs.filter(row => !gone.has(row)));
  return true;
}
const shownBugs = (bugs, now) => bugs.filter(bug => now - bug.lastAt < KEPT_MS).sort((a, b) => b.lastAt - a.lastAt).slice(0, SHOWN)
  .map(bug => ({ ...bug, firstAt: new Date(bug.firstAt).toISOString(), lastAt: new Date(bug.lastAt).toISOString() }));

// Erreurs des pages : tant par heure et par page, clients et bar comptés à part.
const PAGE_PER_HOUR = 60, HOUR = 60 * 60 * 1000;
function createPageQuota(now = Date.now) {
  const windows = new Map();
  return page => {
    let row = windows.get(page);
    if (!row || now() - row.since >= HOUR) windows.set(page, row = { since: now(), count: 0 });
    return row.count++ < PAGE_PER_HOUR;
  };
}

module.exports = { fromError, fromPage, fromSolver, fromKaraFun, isInternal, readBugs, noteBug, shownBugs, createPageQuota, PAGE_PER_HOUR, PAGE_FILES };
