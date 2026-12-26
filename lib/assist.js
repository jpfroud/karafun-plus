'use strict';
// Mode assistance de la page du bar (mode hébergé) : l'hébergeur présente la
// requête avec X-Karaoke-Assist, `view` (regarder) ou `act` (agir). Tout est en
// listes fermées, ici et nulle part ailleurs : ce qui n'y est pas inscrit est
// refusé, une route, un champ de l'état ou un réglage ajouté demain compris.
// L'état envoyé est construit champ par champ (STATE), jamais obtenu en
// effaçant : ni code, ni clé, ni compte, ni adresse, ni note, ni photo.
// Règles et raisons : docs/MODE-HEBERGE.md, « Assistance ».

const MODES = Object.freeze(['view', 'act']);
const VIEW_REFUSED = Object.freeze({ error: 'Vous regardez seulement.', code: 'ASSIST_VIEW' });
const ACT_REFUSED = Object.freeze({ error: 'Le bar fait ce geste lui-même.', code: 'ASSIST_REFUSED' });
const HEADER_REFUSED = Object.freeze({ error: 'Mode d’assistance inconnu.', code: 'ASSIST_MODE' });
const GENERIC = 'KaraFun ou l’application a refusé ce geste. Voyez avec le bar.';
// Fichiers que la page du bar charge d'elle-même (un essai compare avec
// public/staff.html), et la vraie page.
const FILES = Object.freeze(['/app.css', '/bar-logo.js', '/icon-180.png', '/icon-192.png']);

// ---------------------------------------------------------------- gestes
// Chaque geste permis rend le corps à exécuter, refait à partir de ses seuls
// champs connus, ou null : refusé.
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const isLeaf = value => value === null || ['string', 'number', 'boolean'].includes(typeof value);
function only(...keys) {
  return body => Object.keys(body).every(key => keys.includes(key) && isLeaf(body[key])) ? { ...body } : null;
}
const KF_ACTIONS = Object.freeze({ play: [], next: [], restart: [], absent: ['queueId'], remove: ['queueId'],
  pitch: ['value', 'queueId'], tempo: ['value', 'queueId'], track: ['value', 'queueId', 'track'] });
// Réglages montrés et réglés, écrits un par un : une option ajoutée demain reste
// au bar. Absents exprès : Spotify, `baseUrl` (l'adresse des QR) et
// `autoNewEvening`, qui peut ouvrir aussitôt une nouvelle soirée.
const SETTINGS = Object.freeze(['auto', 'autoPlay', 'duoOnly', 'pushDelaySec', 'playDelaySec', 'repeatWarnMin', 'presenceGraceSec', 'presenceMaxSkips',
  'maxSongSec', 'singerSongSettings', 'onePersonPerPhone', 'gap', 'cap', 'requirePresence', 'tableRotation', 'weightedTables', 'interleaveArrivals',
  'firstRunMax', 'guestIsTurn', 'waitLine', 'lineHeadStartMin', 'lineTableTurn', 'lineFirstFirst',
  'battleCooldownMin', 'battleRejectedCooldownMin', 'battleVoteMin', 'battleMinVoters']);
const list = (value, clean) => Array.isArray(value) ? value.map(clean) : [];
const GESTURES = Object.freeze({
  settings: body => Object.keys(body).length ? only(...SETTINGS)(body) : null,
  closing: only('time', 'extendMin', 'clear'),
  kf: body => Object.hasOwn(KF_ACTIONS, body.action) ? only('action', ...KF_ACTIONS[body.action])(body) : null,
  move: only('personId', 'toIndex', 'priority', 'pullLoaded', 'queueId'),
  'manual-change-undo': only('id'),
  'priority-undo': only(),
  'queue-recalculate': only(),
  'queue-optimize': only(),
  remove: only('personId'),
  'remove-many': body => ({ items: list(body.items, item => ({ personId: String(item?.personId || ''), entryId: item?.entryId ? String(item.entryId) : null })),
    queueIds: list(body.queueIds, String) }),
  'songs-too-long/remove': only(),
  'song/settings': body => isObject(body.settings) ? { personId: String(body.personId || ''), entryId: String(body.entryId || ''), settings: numbers(body.settings) } : null,
  'reconcile-pending': only(),
  // Une table qui existe : une création ouvrirait un accès (nouveau QR).
  table: (body, { tableExists }) => tableExists(body.id) ? only('id', 'headcount')(body) : null,
  'table/rename': (body, { tableExists }) => tableExists(body.tableId) ? only('tableId', 'name')(body) : null,
});
const STAFF = '/api/staff/';
const gestureOf = path => path.startsWith(STAFF) && Object.hasOwn(GESTURES, path.slice(STAFF.length)) ? path.slice(STAFF.length) : null;
// Corps à exécuter, ou null.
function gestureBody(path, body, context) {
  const gesture = gestureOf(path);
  return gesture && isObject(body) ? GESTURES[gesture](body, context) : null;
}

// ----------------------------------------------------------------- état
// Copie qui ne laisse passer que des nombres et des oui/non.
function numbers(value, depth = 0) {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (depth > 3 || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) return value.map(item => numbers(item, depth + 1)).filter(item => item !== undefined);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, numbers(item, depth + 1)]).filter(([, item]) => item !== undefined));
}
// Un modèle : LEAF, un texte, un nombre ou un oui/non ; [modèle], une liste ;
// { champ: modèle }, un objet ; une fonction, sa propre copie.
const LEAF = Symbol('valeur simple');
function pick(shape, value) {
  if (shape === LEAF) return isLeaf(value) ? value : undefined;
  if (typeof shape === 'function') return shape(value);
  if (value === null) return null;
  if (Array.isArray(shape)) return Array.isArray(value) ? value.map(item => pick(shape[0], item)).filter(item => item !== undefined) : undefined;
  if (!isObject(value)) return undefined;
  const out = {};
  for (const [key, inner] of Object.entries(shape)) {
    const copy = Object.hasOwn(value, key) ? pick(inner, value[key]) : undefined;
    if (copy !== undefined) out[key] = copy;
  }
  return out;
}
const leaves = names => Object.fromEntries(names.trim().split(/\s+/).map(name => [name, LEAF]));

// Vignette du catalogue : une adresse https, jamais celle d'une photo d'ici.
const cover = value => typeof value === 'string' && value.startsWith('https://') ? value : null;
const song = { ...leaves('entryId songId title artist duration'), img: cover, settings: numbers,
  duet: leaves('state kind note partnerName seen call') };
const singer = leaves('id name table individual');
const staffDuo = leaves('partnerId partnerName at canUndo reason');
const line = { ...leaves(`source pos eta queueId id qi ours kind singer name title artist table tableId over cap confirmed future waitingPresence isNew guaranteed
  deferred afterClosing presenceSkips tooLongSec placed afterPriority leaving`), img: cover, ids: [LEAF], singers: [singer], song, tracks: numbers,
  repeat: { playedAt: LEAF, earlier: [LEAF], later: [LEAF] } };
const battleSong = { ...leaves('songId title artist votes duration'), img: cover };

// Réglages de KaraFun à corriger : la page en refait la phrase, sans le compte.
const settingsIssue = { ...leaves('key seenAt hidden'), refused: [LEAF], rights: [LEAF] };
// L'état de la connexion se redit ici : ses phrases citent le compte.
const PHASES = { idle: ['wait', 'KaraFun déconnecté'], ready: ['ok', 'KaraFun connecté'], retry: ['error', 'KaraFun ne répond pas : nouvel essai en cours'],
  stopped: ['error', 'KaraFun fermé : essais arrêtés'] };
function connection(value) {
  if (!isObject(value)) return undefined;
  const [level, label] = value.canReconnect === true ? ['error', 'Message de KaraFun illisible']
    : Object.hasOwn(PHASES, value.phase) ? PHASES[value.phase] : ['wait', 'Connexion à KaraFun…'];
  return { phase: isLeaf(value.phase) ? value.phase : null, level, label, since: Number(value.since) || null, remoteOff: value.remoteOff === true };
}
const ROTATION_ON = 'la « Rotation des chanteurs » est activée';
const queueRefusal = value => value ? { why: value.why === ROTATION_ON ? ROTATION_ON : 'le compte de la file n’est pas administrateur' } : null;

const STATE = {
  ...leaves(`now nextEta internalCount catalogAvailable guaranteed avgSlotMin songGapSec songGapMeasured v autoBlocked autoNewEvening oneNight
    recoveredPending syncFailing queueClearPending removalPending restarting restartRetryAt nextTableId tableLimit kfReleased bootId`),
  bar: value => isObject(value) ? pick({ ...leaves('name tone'), logo: url => typeof url === 'string' && url.startsWith('/logo/') ? url : null }, value) : null,
  karafun: leaves('connected ready demo released'), app: leaves('version commit builtAt mode'),
  stage: { ...line, progress: leaves('elapsedSec durationSec paused rate'), staffDuo }, next: line, queue: [line], waiting: [leaves('id name table')],
  closing: leaves('at passed full fitCount afterCount'),
  rules: leaves(`gap cap protectTop requirePresence tableRotation weightedTables waitLine lineHeadStartMin lineTableTurn lineFirstFirst maxSongSec duoOnly`),
  eveningIssue: leaves('kind reason since'),
  defaultOptions: { ...leaves('savedAt error'), changed: [LEAF], differs: [LEAF] },
  songSettings: { ...leaves('enabled available'), ranges: numbers, defaults: numbers, permissions: leaves('manageVolumes manageQueue'),
    support: leaves('pitch tempo trackVolume queueItemOptions addOptions'),
    live: { ...leaves('queueId entryId title pitch tempo guide backing'), voices: numbers, tracks: numbers, settings: numbers } },
  priorityPull: { ...leaves('queueId title name'), ids: [LEAF], lineIds: [LEAF] },
  tooLong: leaves('limitSec count'),
  battle: { ...leaves(`id phase proposalName mode yesVotes noVotes eligible threshold voters minVoters voteMinutes battlePending closedBy closesAt cooldownUntil
    requestedAt outcome cooldownMinutes rejectedCooldownMinutes registered`), suggestedSong: battleSong, selectedSong: battleSong, songOptions: [battleSong],
    automation: leaves('status queueId modeCaption') },
  joinRequests: [leaves('ownerId ownerName requesterId requesterName entryId title at seenAt open level')],
  duoInvites: [leaves('ownerId ownerName partnerId partnerName entryId title seenAt')],
  openDuets: [{ ...leaves('ownerId ownerName table entryId title artist openedAt held note'), waiting: [leaves('entryId title artist duo partnerName')] }],
  manualChanges: [leaves('id kind name from to at canUndo unavailableReason')], priorityUndo: leaves('available name'),
  presencePending: [LEAF], maybeGone: [leaves('id name table title skips at')],
  // Texte d'une erreur de disque : il cite un chemin du serveur.
  persistenceError: value => value === null ? null : 'écriture refusée',
  solver: { ...leaves(`configured available pending pendingSince budgetMs forced plan line continuous refining refineSince refineBudgetMs nextRefineAt refineRuns
    refineImprovements lastImprovedAt`), lastRun: leaves('at improved') },
  stageHistory: [{ ...leaves('id at endedAt title artist kind onStage'), staffDuo, people: [leaves('id name table individual active appearances')] }],
  tables: [leaves('id name headcount individual count activeCount inQueue songCount sentCount')],
  people: [{ ...leaves(`id name tableId sung inQueue lastSeen lastActiveAt joinedAt nameRequired active songCount sentCount noPhone appearances presenceSkips
    presenceRetry`), stages: leaves('solo duo soloAt duoAt') }],
  pending: leaves('label title'), tracked: [{ ...leaves('queueId label title startedAt awaitingPlay'), ids: [LEAF] }],
  foreignSongs: [leaves('queueId title artist singer at')], kfCode: leaves('answered ever'),
  kf: { ...leaves('connected ready'), settingsIssues: [settingsIssue], queueRefusal, connection },
  hosted: leaves('appName'), songAllowance: leaves('max left room'),
};
// « Tout est prêt : lance … » propose des gestes : seulement pour qui peut agir.
const LAUNCH = { launchReminder: leaves('name title held') };
function stateFor(state, mode) {
  return { ...pick(mode === 'act' ? { ...STATE, ...LAUNCH } : STATE, state), settings: pick(leaves([...SETTINGS, 'autoPlayHeld'].join(' ')), state.settings), assist: mode };
}

// -------------------------------------------------------------- réponses
const digits = value => String(value || '').replace(/\D/g, '');
// Une phrase de refus aide à comprendre, mais elle peut citer un secret : au
// moindre doute, la phrase générale. `secrets` : ce qu'aucune réponse ne dit.
function safeMessage(text, { code = null, secrets = [] } = {}) {
  if (typeof text !== 'string' || !text.trim()) return GENERIC;
  const kfCode = digits(code);
  if (kfCode && (text.replace(/(\d)[\s.-]+(?=\d)/g, '$1').match(/\d+/g) || []).some(run => run.includes(kfCode))) return GENERIC;
  const plain = text.toLocaleLowerCase('fr');
  if (secrets.some(secret => typeof secret === 'string' && secret.length > 2 && plain.includes(secret.toLocaleLowerCase('fr')))) return GENERIC;
  return text.slice(0, 300);
}
// Une erreur du système (fichier, réseau) porte un chemin ou une adresse.
const isSystemError = error => typeof error?.syscall === 'string' || typeof error?.path === 'string' || typeof error?.errno === 'number';
function answerOf(out, guard) {
  if (out?.ok !== false) return { ok: true };
  return { ok: false, message: safeMessage(out.message, guard), code: null };
}
function answerError(error, guard) {
  const known = !isSystemError(error) && (error instanceof Error || typeof error?.message === 'string');
  return { ok: false, message: known ? safeMessage(error.message, guard) : GENERIC,
    code: typeof error?.code === 'string' && /^[A-Z_]{2,40}$/.test(error.code) && known ? error.code : null };
}

module.exports = { MODES, FILES, SETTINGS, GESTURES: Object.freeze(Object.keys(GESTURES)), KF_ACTIONS: Object.freeze(Object.keys(KF_ACTIONS)),
  VIEW_REFUSED, ACT_REFUSED, HEADER_REFUSED, gestureOf, gestureBody, stateFor, answerOf, answerError };
