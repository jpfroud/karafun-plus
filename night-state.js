'use strict';

// Sauvegarde de la soirée sur deux emplacements indépendants. Un crash pendant
// une écriture laisse au moins la génération précédente lisible.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Scheduler, DEFER_MAX } = require('./scheduler');
const { STAGE_ENDS_LIMIT } = require('./lib/scheduler/passages');
const { BEHIND_MAX, DECLINE_REASONS, RETIRED_OPTIONS, duetLevel, shortText } = require('./lib/scheduler/common');
const { TableAccess } = require('./table-access');
const leftSongs = require('./lib/left-songs');
const { SoloInvitations } = require('./solo-invitations');
const { PrivateEvent } = require('./private-event');
const { PLAYED_LIMIT } = require('./song-repeats');
const { sanitizeSettings } = require('./song-settings');
const { sanitizeClock, clientDuration, validMaxSong } = require('./stage-progress');
const { writeDurable } = require('./lib/durable-write');

const FORMAT = 1;
const EVENING_ID = /^\d{4}-\d{2}-\d{2}_\d{4}_[0-9a-f]{4}$/;
const DAY_MS = 24 * 3600 * 1000;
// Plus ancienne version publiée qui reprend tout ce que cette sauvegarde
// contient. v3.2.0 y a ajouté, sans changer FORMAT, l'historique des passages
// (premiers passages, départs de tables, fins de passage), les priorités à
// zéro report et la chaîne du prochain annoncé : une version plus ancienne
// reprend la soirée sans eux et les efface à sa première sauvegarde. v3.4.0 y
// ajoute des repères des titres suivis dans KaraFun : la copie prête d'une
// relance ⏮ (`tracked[].awaitingPlay`, qu'une version plus ancienne prendrait
// pour un titre déjà joué) et la sortie de la file vue pendant l'alerte d'un
// message illisible (`goneAt`) ; et le dernier départ de table noté au choix
// d'un passage (`departures` d'une sélection). v3.5.0 y ajoute la fin de
// soirée automatique : le bandeau de fin de soirée (`settings.autoClose`), la
// marque durable d'un découpage (`settings.splitHandledAt`) et l'interrupteur
// « Nouvelle soirée automatique le matin » (`settings.autoNewEvening`), qu'une
// v3.4 ignorerait ; et, publiés avec elle, le motif d'un refus de duo
// (`params.why` d'un message, jamais le petit mot), l'instance d'une
// ouverture de table (`tables[].instance`) et la table quittée par une
// personne déplacée (`movedFrom`). Une version plus ancienne garde `why` et
// `movedFrom` sans s'en servir, mais perd `instance` : revenue à celle-ci,
// chaque `movedFrom` est retiré (restoreNight), et un téléphone déplacé
// retrouve sa personne par le QR de reprise du bar. v3.6.0 y ajoute les
// solos et duos de chacun montés sur scène (`stageCount`, infobulle de la file
// du bar) : une v3.5 le garde sans s'en servir ni le tenir à jour. v3.7.0 y
// ajoute deux règles de l'ordonnanceur : « Nouveaux de suite au plus »
// (`opts.firstRunMax`) et la case du duo invité (`opts.guestIsTurn`), avec
// l'heure de la demande du premier titre de chacun (`firstAskedAt`, aussi
// dans le reçu d'un envoi) ; une v3.6 les garde sans s'en servir (les
// nouveaux passent tous d'abord, et un duo où l'on n'est qu'invité compte
// comme son premier titre). v3.8.0 y ajoute les niveaux des candidatures
// (`duoRequests[].level`), les personnes écartées d'un appel (rouvert, ou
// candidat refusé par son auteur : `duet.excludedIds`, aussi dans
// `duet.call`) et le duo né d'un appel
// (`duet.call`), qui se rouvre si l'invité s'en va ; une v3.7 les ignore (un
// duo né d'un appel y est un duo ordinaire, solo si l'invité s'en va) et n'y
// accepte pas une candidature à un duo ouvert. Le niveau de l'auteur d'un
// appel (`duet.level`, `call.level`), retiré avant la publication de la
// v3.8.0 (retours d'essai du 7 décembre 2026), est oublié à la reprise.
// v3.9.0 y ajoute la règle d'un prénom par téléphone (demande du 18 décembre
// 2026) : l'empreinte du téléphone qui gère chaque personne (`deviceHash`),
// les accords du bar et les demandes en attente (`phones`), et son
// interrupteur (`settings.onePersonPerPhone`, coupé par défaut) ; une v3.8
// les ignore (un téléphone y inscrit autant de personnes qu'il veut, et le
// bar n'y voit pas les téléphones partagés). v4.0.0 y ajoute le mode « File
// d'attente » (`opts.waitLine`, en service par défaut, `opts.lineHeadStartMin`,
// et ses deux cases `opts.lineTableTurn` et `opts.lineFirstFirst`)
// et le repère de la place de chacun (`placeTurn`, aussi dans le reçu d'un
// envoi et dans une place cédée, `givenWait`) ; une v3.9 les ignore : la
// soirée y reprend dans le mode par tours réglé avant, sans ces places.
// Depuis, sans changer cette version, car une v4.0.0 les garde sans s'en
// servir et n'y perd rien : le rappel du début de soirée fermé
// (`settings.startReminderDone`), celui du premier titre à lancer
// (`settings.launchReminderDone`) et le titre « Hors rotation » déjà signalé
// au bar (`tracked[].hiddenNoted`). Les champs des modes par tours, retirés
// après la v4.4.0, ne la changent pas non plus : la file d'attente de ces
// versions ne s'en sert pas. De même le compteur de « recule de 3 places »
// (`people[].held`), retiré après la v4.9.0. De même ce qui remplit « Déjà
// chantées », après la v4.10.4 : le téléphone de l'inscription
// (`people[].homePhone`), le titre lu sur scène et les listes de ses
// chanteurs (`tracked[].stageSong`, `sungPhones`, `sungNames`), et ce qu'un passage y a noté
// (`stageHistory[].sung`). Les listes elles-mêmes n'y sont pas (lib/sung-songs.js). De
// même, après la v4.11.1, les titres gardés d'une personne partie (`people[].leftSongs`,
// lib/left-songs.js), le téléphone repris sans preuve (`handed`) et l'icône à relier
// (`alsoPhone`), les autres fiches de la même personne à réunir (`sameAs`) et « ce n'est pas moi »
// (`apart`) : une version d'avant les ignore, les titres sont alors à redemander.
// Tant qu'une soirée est en mémoire (jusqu'à « Nouvelle soirée »), le retour à une
// version précédente s'arrête donc à celle-ci (server.js, page du bar). Un champ, une valeur ou une règle de reprise de
// plus : mettre ici la version qui le publiera. test/night-state-versions.test.js
// le rappelle pour les champs de premier niveau, de l'ordonnanceur et des
// sélections gardées avec l'envoi en cours et les titres suivis ; les autres
// champs de ces deux-là, que pose server.js, se vérifient à la main.
const FULL_RESTORE_SINCE = 'v4.0.0';
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const clone = value => JSON.parse(JSON.stringify(value));
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = reason => { throw new Error(`Sauvegarde de soirée invalide : ${reason}`); };
const list = (value, field) => Array.isArray(value) ? value : fail(field);
const object = (value, field) => value && typeof value === 'object' && !Array.isArray(value) ? value : fail(field);
const unique = (values, field) => {
  if (new Set(values).size !== values.length) fail(`${field} contient des doublons`);
};
const songValid = song => song === null || (
  song && typeof song === 'object' && !Array.isArray(song) &&
  typeof song.entryId === 'string' && song.entryId.length > 0 &&
  Number.isSafeInteger(song.songId) && song.songId > 0 &&
  typeof song.title === 'string' && song.title.length > 0
);
// Réglages de titre abîmés (tonalité, tempo, voix) : seule la valeur fautive
// disparaît, jamais le titre ni la soirée.
function cleanSongSettings(song) {
  if (!song || typeof song !== 'object' || !('settings' in song)) return;
  const settings = sanitizeSettings(song.settings);
  if (settings) song.settings = settings;
  else delete song.settings;
}
// Duo ouvert (« Qui veut chanter en duo avec moi ? ») : repris tel quel, sans
// partenaire ; une heure d'ouverture abîmée devient celle de la reprise. Une
// version d'avant le duo ouvert le lit comme un duo dont le partenaire est
// inconnu et l'efface sans erreur (Scheduler#_refreshDuetViews) : le titre
// reste en solo.
// Niveaux (v3.8.0) : 1 à 3, sinon retirés, sans échec ; `call` d'un duo né
// d'un appel réduit à ses deux niveaux ; une candidature au niveau abîmé est
// gardée sans niveau.
// Personnes écartées d'un appel (rouvert, ou candidat refusé) : des
// identifiants, chacun une fois.
// Note de l'appel (20 décembre 2026), sur l'appel ouvert ou dans `call` :
// nettoyée comme à l'ouverture (shortText), retirée si rien n'en reste.
function cleanIds(ids) {
  return Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string' && id))] : [];
}
function cleanOpenDuet(song) {
  const d = song?.duet;
  if (d && typeof d === 'object' && d.state === 'open') {
    const excludedIds = cleanIds(d.excludedIds);
    const note = shortText(d.note);
    song.duet = { state: 'open', openedAt: Number.isFinite(d.openedAt) && d.openedAt > 0 ? d.openedAt : Date.now(),
      ...(excludedIds.length ? { excludedIds } : {}), ...(note ? { note } : {}) };
  } else if (d && typeof d === 'object' && 'call' in d) {
    const call = d.state === 'accepted' && d.call && typeof d.call === 'object' ? d.call : null;
    const excludedIds = cleanIds(call?.excludedIds);
    const note = shortText(call?.note);
    if (!call) delete d.call;
    else d.call = { ...(duetLevel(call.partnerLevel) ? { partnerLevel: duetLevel(call.partnerLevel) } : {}),
      ...(excludedIds.length ? { excludedIds } : {}), ...(note ? { note } : {}) };
  }
  for (const row of Array.isArray(song?.duoRequests) ? song.duoRequests : []) {
    if (row && typeof row === 'object' && 'level' in row && !duetLevel(row.level)) delete row.level;
  }
}
// Sauvegarde d'avant les voix guides réglées une à une (`guideVoicesSaved`
// absent) : dans un duo, la voix 2 suivait la voix 1. Elle reçoit donc le
// même réglage (`guideVoices["6"]`), pour rien perdre.
function legacyDuoVoice(song, duo) {
  const settings = song?.settings;
  if (!duo || !settings || settings.guide == null || settings.guideVoices?.['6'] != null) return;
  song.settings = { ...settings, guideVoices: { ...settings.guideVoices, 6: settings.guide } };
}
// Titre envoyé à KaraFun : réglages transmis et rattrapage déjà fait. Duo
// d'une ancienne sauvegarde : un duo, ou un duo devenu solo dont la file
// avait posé la voix guide B (`sentSettings.guideB`).
function cleanSentSettings(holder, legacy) {
  cleanSongSettings(holder.sel?.song);
  if (legacy) legacyDuoVoice(holder.sel?.song, holder.sel?.ids?.length > 1 || holder.sentSettings?.guideB != null);
  if ('sentSettings' in holder) holder.sentSettings = sanitizeSettings(holder.sentSettings, { keepDefaults: true });
  if (holder.liveChecked != null && typeof holder.liveChecked !== 'string') delete holder.liveChecked;
  delete holder.statusAtOptions; // numéro d'état de KaraFun propre à l'exécution précédente
  for (const flag of ['settingsDirty', 'settingsChanged']) if (flag in holder && typeof holder[flag] !== 'boolean') delete holder[flag];
}
// Titres gardés dans la sauvegarde (listes, invitations, envois à KaraFun).
function savedSongs(snapshot) {
  const songs = [];
  for (const p of Array.isArray(snapshot.scheduler?.people) ? snapshot.scheduler.people : []) {
    songs.push(p?.song, p?.invite?.song);
    if (Array.isArray(p?.backlog)) for (const song of p.backlog) songs.push(song);
  }
  for (const tr of Array.isArray(snapshot.tracked) ? snapshot.tracked : []) songs.push(tr?.sel?.song);
  songs.push(snapshot.pending?.sel?.song);
  return songs.filter(song => song && typeof song === 'object');
}
function dropCovers(snapshot) {
  for (const song of savedSongs(snapshot)) if ('img' in song) song.img = null;
}
// Durée envoyée par un téléphone : bornée comme à l'arrivée (une sauvegarde
// d'avant la borne a pu la garder telle quelle).
function boundDurations(snapshot) {
  for (const song of savedSongs(snapshot)) if ('duration' in song) song.duration = clientDuration(Number(song.duration));
}

// `remaining` peut compter un envoi déjà en route en plus du report. Un
// titre retiré de KaraFun pour une priorité du bar (`afterPriority`,
// Scheduler#yieldToPriority) n'a pas forcément été repoussé par ses
// chanteurs : son total peut être nul ; `forId` et `forAt` nomment cette
// priorité (Scheduler#_priorityHolds) ; `endedFor` et `endedAt`, celle dont
// la fin l'a mis en simple report (Scheduler#_plainReport).
// Trace abîmée de cette priorité finie (`endedFor`, `endedAt`) : seule elle
// est oubliée, le simple report reste (il passe juste après les annonces
// gardées, sans qu'une annulation puisse lui rendre sa priorité). Sinon une
// sauvegarde abîmée lui faisait perdre sa place (contre-relecture de la
// passe 26).
function cleanEnded(d) {
  if (!d || typeof d !== 'object' || (d.endedFor === undefined && d.endedAt === undefined)) return d;
  // Les deux à la fois (jamais écrits ainsi) : le simple report reste, sans
  // la priorité qu'il attendait (relecture, passe 27). Il passe juste après
  // le prochain passage : après cette priorité si elle est en tête, comme
  // avant ; sinon il perdait sa place.
  if (d.afterPriority === true && d.forId !== undefined) { delete d.forId; delete d.forAt; }
  if (d.afterPriority !== true || typeof d.endedFor !== 'string' || !Number.isFinite(d.endedAt)) {
    delete d.endedFor;
    delete d.endedAt;
  }
  return d;
}
const validDeferral = d => !!(d && typeof d === 'object' && typeof d.entryId === 'string' &&
  Number.isInteger(d.remaining) && d.remaining >= 0 && d.remaining <= DEFER_MAX + 1 &&
  (d.afterPriority === undefined || d.afterPriority === true) &&
  (d.forId === undefined || (d.afterPriority === true && typeof d.forId === 'string' && Number.isFinite(d.forAt))) &&
  (d.endedFor === undefined || (d.afterPriority === true && d.forId === undefined && typeof d.endedFor === 'string' &&
    Number.isFinite(d.endedAt))) &&
  Number.isInteger(d.total) && d.total >= (d.afterPriority ? 0 : 1) && d.total <= DEFER_MAX && Number.isFinite(d.until) &&
  Array.isArray(d.ids) && d.ids.length >= 1 && d.ids.every(id => typeof id === 'string'));
const selectionValid = sel => sel && typeof sel === 'object' &&
  Array.isArray(sel.ids) && sel.ids.length > 0 &&
  sel.ids.every(x => typeof x === 'string') && songValid(sel.song) &&
  sel.song !== null && typeof sel.label === 'string';

// Empreinte de chaque photo gardée, calculée une seule fois (première
// sauvegarde, ou vérification à la reprise) : la soirée est sauvegardée toutes
// les deux secondes et après chaque action, et relire 800 photos de 400 Ko à
// chaque fois prenait près d'une seconde. Une photo n'est jamais modifiée sur
// place : une nouvelle photo est un nouveau Buffer, avec sa propre empreinte.
const photoChecksums = new WeakMap();
const sha256Hex = buf => crypto.createHash('sha256').update(buf).digest('hex');
function photoChecksum(buf) {
  let checksum = photoChecksums.get(buf);
  if (!checksum) {
    checksum = sha256Hex(buf);
    photoChecksums.set(buf, checksum);
  }
  return checksum;
}

// Contenu d'un fichier, ou null au-delà de `limit` octets. Taille et contenu
// viennent du même descripteur : le fichier jugé est le fichier lu.
function readBounded(file, limit) {
  const fd = fs.openSync(file, 'r');
  try { return fs.fstatSync(fd).size > limit ? null : fs.readFileSync(fd); } finally { fs.closeSync(fd); }
}

function savePhoto(photo, directory) {
  const filename = `${photoChecksum(photo.buf)}.bin`;
  const target = path.join(directory, filename);
  if (!fs.existsSync(target)) {
    fs.mkdirSync(directory, { recursive: true });
    writeDurable(target, photo.buf);
  }
  return { type: photo.type, file: filename };
}

// Titres que le plan range. En « Duos uniquement », un duo ouvert sans
// partenaire ne part pas (_openHeld) : _pick le saute avec les titres
// suivants de son auteur, la prévision aussi.
function queuedEntries(scheduler) {
  return new Set(scheduler.Q.flatMap(pid => {
    const person = scheduler.people.get(pid);
    if (!person || person.withdrawnAt) return [];
    const songs = scheduler.songsOf(person);
    const held = songs.findIndex(song => scheduler._openHeld(song));
    return (held < 0 ? songs : songs.slice(0, held)).map(song => song.entryId);
  }));
}

// L'ordre gardé après un geste du bar (plan.js) est dérivé de la file :
// absent, périmé ou abîmé, il est oublié sans perdre la soirée. `trusted` :
// sauvegarde d'avant le retrait des modes par tours, dont l'empreinte se
// calculait autrement ; elle n'écrivait qu'un plan valable, il prend la nôtre.
function usablePlan(plan, scheduler, entries = queuedEntries(scheduler), trusted = false) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || plan.source !== 'manual' ||
      typeof plan.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(plan.fingerprint) ||
      !Array.isArray(plan.order) || plan.order.length !== entries.size ||
      new Set(plan.order).size !== plan.order.length ||
      plan.order.some(entry => typeof entry !== 'string' || !entries.has(entry))) return null;
  const fingerprint = scheduler.queueFingerprint();
  if (!trusted && plan.fingerprint !== fingerprint) return null;
  return { source: 'manual', fingerprint, order: [...plan.order] };
}

// Empreintes de la file sous l'état d'avant chaque geste du bar, comme ses
// annulations exactes la remettent, du plus récent au plus ancien
// (Scheduler#_undoLatest) : celle que doit porter le plan gardé avec ce
// geste (`planBefore`) pour être encore valable à son annulation. Rendues
// dans l'ordre des gestes ; la file revient ensuite telle quelle, reports
// et titres sautés faute de « Je suis là » compris (un report rendu efface
// le titre sauté, _restoreDeferral ; relecture, passe 10).
function gesturePrints(scheduler) {
  const prints = [];
  eachGesture(scheduler, () => {}, () => prints.unshift(scheduler.queueFingerprint()));
  return prints;
}

// Remonte les gestes du bar, du plus récent au plus ancien : `after(geste)`
// sous l'état que ce geste a laissé, `before(geste)` sous celui d'avant lui.
function eachGesture(scheduler, after, before) {
  if (!scheduler.manualChanges.length) return;
  const override = scheduler.manualOverrideState();
  const kept = [...scheduler.people.values()].map(p => [p, 'deferral' in p, p.deferral, 'presenceRetry' in p, p.presenceRetry]);
  for (const change of [...scheduler.manualChanges].reverse()) {
    after(change);
    scheduler.restoreManualOverride(change.before, { deferrals: true });
    before(change);
  }
  scheduler.restoreManualOverride(override);
  for (const [p, had, deferral, hadRetry, retry] of kept) {
    if (had) p.deferral = deferral; else delete p.deferral;
    if (hadRetry) p.presenceRetry = retry; else delete p.presenceRetry;
  }
}

// Sauvegarde d'avant le retrait des modes par tours (v4.0.0 à v4.4.0) : ses
// empreintes comptaient aussi leurs champs. Refaites ici telles qu'elles
// étaient, d'après la sauvegarde (`data`) : un geste du bar encore exact
// prend la nôtre, et « Annuler » rend toujours l'ordre affiché avant lui. Une
// empreinte différente reste : la file avait déjà changé depuis ce geste.
function convertGesturePrints(scheduler, data) {
  const s = scheduler, o = data.opts, hash = context => crypto.createHash('sha256').update(JSON.stringify(context)).digest('hex');
  const rows = value => Array.isArray(value) ? value : [];
  const recent = rows(data.recentGroups);
  const past = () => ({ lastGroup: s.lastGroup, roundGroups: data.roundGroups, roundPeople: [...s.roundPeople], firstCycle: rows(data.firstCycle),
    roundUse: [...s.roundUse], roundApps: [...s.roundApps], roundOwed: rows(data.roundOwed) });
  const oldAfter = () => hash({ people: s._queuePeople(), Q: s.Q, ...past(), recentGroups: recent.slice(-40),
    tableServeCounts: data.tableServeCounts, duetCooldowns: data.duetCooldowns,
    opts: o, appearanceSerial: s.appearanceSerial, bonus: s._bonusContext(), ...s.manualOverrideState() });
  const oldQueue = () => {
    const { entries, physical, relevant } = s._queueTurns();
    // « Compromis » choisi avant la file d'attente : ses deux réglages restaient.
    let registered = null;
    if (o.tableRotation && o.weightedTables) {
      const sized = new Set([...relevant].map(pid => s.people.get(pid)?.group)), weights = new Map();
      for (const p of s.people.values()) {
        if (p.withdrawnAt || p.nameRequired || (!p.sung && !s.songsOf(p).length)) continue;
        weights.set(p.group, (weights.get(p.group) || 0) + s.personWeight(p.id));
      }
      registered = [...weights].filter(([group]) => sized.has(group));
    }
    return hash({ entries, physical, ...past(), recentGroups: recent.slice(-120), duetCooldowns: data.duetCooldowns,
      rotation: [!!o.tableRotation, !!o.weightedTables, o.interleaveArrivals !== false, o.firstRunMax, o.guestIsTurn === true, true,
        o.lineHeadStartMin, o.lineTableTurn !== false, o.lineFirstFirst === true],
      appearanceSerial: s.appearanceSerial, bonus: s._bonusContext(), registered, ...s.manualOverrideState() });
  };
  eachGesture(s, change => { if (change.after === oldAfter()) change.after = s.manualContextFingerprint(); },
    change => { if (change.planBefore?.fingerprint === oldQueue()) change.planBefore.fingerprint = s.queueFingerprint(); });
}

function snapshotPlan(scheduler) {
  const plan = scheduler._planSnapshot();
  if (!plan) return null;
  const entries = queuedEntries(scheduler);
  // Un plan adopté survit aux passages qu'il prévoyait : ses rangs peuvent
  // encore contenir les titres déjà envoyés ou chantés, inutiles à la reprise.
  plan.order = plan.order.filter(entry => entries.has(entry));
  return usablePlan(plan, scheduler, entries);
}

function snapshotNight({ scheduler, access, settings, pending = null, tracked = [], photoDir = null,
  soloInvitations = null, privateEvent = null, transfers = [], phones = null, evening = null, stageClock = null }) {
  if (!scheduler || !access || !settings) throw new Error('État de soirée incomplet.');
  const tables = [...scheduler.tables.values()].map(t => ({ ...clone(t), secret: access.get(t.id) }));
  if (tables.some(t => !t.secret)) throw new Error('Secret QR manquant dans une table.');
  const people = [...scheduler.people.values()].map(p => {
    const { duet, duetOf, invite, photo, ...persistent } = p; // vues dérivées des chansons
    const person = clone(persistent);
    // Petit mot d'un refus de duo (plan du 8 novembre, B2, décision F7) :
    // jamais dans la sauvegarde. Retiré de la copie seulement : l'avis en
    // mémoire le garde jusqu'à son accusé ou son expiration.
    for (const notice of Array.isArray(person.inbox) ? person.inbox : []) {
      if (notice?.params && typeof notice.params === 'object') delete notice.params.message;
    }
    // Buffer#toJSON écrit chaque octet comme un nombre, ce qui gonfle beaucoup
    // les sauvegardes. Le navigateur attend un vrai Buffer après restauration.
    person.photo = photo ? photoDir ? savePhoto(photo, photoDir) :
      { type: photo.type, base64: photo.buf.toString('base64') } : null;
    return person;
  });
  return {
    version: FORMAT,
    // Vignettes certifiées par le catalogue (voir withCover dans server.js).
    coversCertified: true,
    // Voix guides réglées une à une (song-settings.js, `guideVoices`).
    guideVoicesSaved: true,
    scheduler: {
      opts: clone(scheduler.opts), tables, people,
      Q: [...scheduler.Q], lastGroup: clone(scheduler.lastGroup),
      reservedNext: scheduler.reservedNext ? clone(scheduler.reservedNext) : null,
      // `roundGroups`, `tableServeCounts` et `duetCooldowns` : listes vides que
      // les versions d'avant exigent (retour à la version précédente).
      roundGroups: [], roundPeople: [...scheduler.roundPeople],
      roundPeoplePhysical: true,
      appearanceSerial: scheduler.appearanceSerial,
      manualOrder: [...scheduler.manualOrder],
      manualOrderActive: !!scheduler.manualOrderActive,
      manualChanges: clone(scheduler.manualChanges),
      // Abandons de tous les gestes : un geste gardé dans un reçu d'avant ne revient plus.
      manualEpoch: scheduler.manualEpoch || 0,
      solverPlan: snapshotPlan(scheduler),
      tableServeCounts: [], duetCooldowns: [],
      roundUse: [...(scheduler.roundUse || new Map())],
      roundApps: [...(scheduler.roundApps || new Map())],
      unstartedTurn: scheduler.unstartedTurn || 0,
      stageEnds: [...(scheduler.stageEnds || new Map())],
      stageHistory: clone(scheduler.stageHistory || []),
      playedSongs: clone(scheduler.playedSongs || []),
      log: clone(scheduler.log), slotSamples: [...scheduler.slotSamples],
      songGapSamples: [...(scheduler.songGapSamples || [])],
      version: scheduler.version,
    },
    settings: clone(settings),
    soloInvitations: soloInvitations ? soloInvitations.serialize() : [],
    // Événement privé (QR unique) : secret en clair comme ceux des tables.
    privateEvent: privateEvent ? privateEvent.serialize() : null,
    // Transferts en cours : empreintes seulement, jamais le lien ni le code.
    transfers: clone(transfers),
    // Un prénom par téléphone (server.js, requirePhoneRoom) : personnes
    // permises par le bar et demandes des téléphones, par empreinte de cookie.
    phones: phones ? clone(phones) : null,
    pending: pending ? { ...clone(pending), before: [...pending.before] } : null,
    tracked: clone(tracked),
    // Soirée du journal (data/soirees/<id>) : reprise après un redémarrage.
    evening: evening ? { id: String(evening.id), startedAt: Number(evening.startedAt) || null } : null,
    // Barre de lecture du titre sur scène (stage-progress.js), facultative.
    stageClock: stageClock ? clone(stageClock) : null,
  };
}

// La validation est faite dans un Scheduler temporaire : une sauvegarde abîmée
// ne doit jamais remplacer une soirée active par un état partiellement chargé.
// Fin de soirée automatique (v3.5.0) : un champ abîmé est retiré, ou remis à
// sa valeur par défaut, jamais refusé par fail() : la file démarre toujours.
// Le bandeau (autoClose) part aussi sans avertissement après 24 h, ou quand la
// soirée en cours a commencé plus de 60 s après son `at` : une v3.4.0 l'a
// gardé sans le connaître, puis a ouvert une soirée (retour de version).
function restoreEveningEnd(settings, evening, warnings) {
  const banner = settings.autoClose;
  if ('autoClose' in settings && banner !== null && banner !== undefined) {
    const count = value => value === null || (Number.isInteger(value) && value >= 0);
    const broken = typeof banner !== 'object' || Array.isArray(banner) || !['reset', 'split'].includes(banner.kind) ||
      !Number.isFinite(banner.at) || !Number.isFinite(banner.closedAt) || !(banner.openedAt === null || Number.isFinite(banner.openedAt)) ||
      !(banner.eveningId === null || (typeof banner.eveningId === 'string' && EVENING_ID.test(banner.eveningId))) ||
      !count(banner.titles) || !count(banner.singers) ||
      typeof banner.autoStopped !== 'boolean' || typeof banner.privateEvent !== 'boolean';
    const startedAt = Number.isFinite(evening?.startedAt) ? evening.startedAt : null;
    if (broken) {
      delete settings.autoClose;
      warnings.push('settings.autoClose abîmé, retiré : le bandeau de fin de soirée ne s’affiche plus, l’envoi automatique reste tel quel');
    } else if (Date.now() - banner.at > DAY_MS || (startedAt !== null && startedAt - banner.at > 60000)) delete settings.autoClose;
  } else delete settings.autoClose;
  if ('splitHandledAt' in settings && !Number.isFinite(settings.splitHandledAt)) {
    delete settings.splitHandledAt;
    warnings.push('settings.splitHandledAt abîmé, retiré : le bandeau du dernier découpage peut revenir, avec sa règle d’envoi');
  }
  if ('autoNewEvening' in settings && typeof settings.autoNewEvening !== 'boolean') {
    settings.autoNewEvening = true;
    warnings.push('settings.autoNewEvening abîmé, remis à actif : nouvelle soirée automatique le matin');
  }
}

// Un prénom par téléphone : le bar permet au plus PHONE_LIMIT_MAX personnes
// sur un téléphone. Champ ajouté le 18 décembre 2026 : absent, rien n'est
// permis au-delà d'une personne ; une ligne abîmée, ou la demande d'une table
// disparue ou d'une personne partie, est oubliée sans bloquer la reprise.
const PHONE_LIMIT_MAX = 20;
function restorePhones(phones, scheduler) {
  const data = phones && typeof phones === 'object' ? phones : {};
  const rows = value => Array.isArray(value) ? value.filter(row => Array.isArray(row) && row.length === 2 &&
    typeof row[0] === 'string' && /^[0-9a-f]{64}$/.test(row[0])) : [];
  const allowed = value => Number.isInteger(value) && value >= 2 && value <= PHONE_LIMIT_MAX;
  const limits = rows(data.limits).filter(([, limit]) => allowed(limit));
  const requests = rows(data.requests).filter(([, r]) => r && typeof r === 'object' &&
    typeof r.id === 'string' && /^[0-9a-f]{16}$/.test(r.id) && scheduler.tables.has(r.tableId) &&
    typeof r.name === 'string' && r.name.length > 0 && r.name.length <= 24 &&
    (r.kind === 'add' ? r.personId === null : r.kind === 'claim' && scheduler.people.has(r.personId) &&
      !scheduler.people.get(r.personId).withdrawnAt) &&
    Number.isFinite(r.at) && ['pending', 'granted', 'refused'].includes(r.status) &&
    (r.status === 'granted' ? allowed(r.limit) : r.limit === undefined))
    .map(([hash, r]) => [hash, { id: r.id, tableId: r.tableId, name: r.name, kind: r.kind, personId: r.personId,
      // Place « En solo » du téléphone qui demande (comptée par le bar) : oubliée si elle n'existe plus.
      soloId: typeof r.soloId === 'string' && scheduler.people.has(r.soloId) ? r.soloId : null,
      at: r.at, status: r.status, ...(r.status === 'granted' ? { limit: r.limit } : {}) }]);
  return { limits: clone(limits), requests };
}

function restoreNight(snapshot, { scheduler, access, settings, photoDir = null }) {
  object(snapshot, 'racine');
  if (snapshot.version !== FORMAT) fail('version inconnue');
  // Sauvegarde antérieure à la certification des vignettes : une image a pu
  // être choisie par un téléphone. Elle n'est pas reprise.
  if (snapshot.coversCertified !== true) dropCovers(snapshot);
  boundDurations(snapshot);
  const legacyVoices = snapshot.guideVoicesSaved !== true;
  const data = object(snapshot.scheduler, 'ordonnanceur');
  const restoredSoloInvitations = new SoloInvitations(snapshot.soloInvitations ?? []);
  object(data.opts, 'règles');
  // Réglages des modes par tours et de l'optimiseur, retirés : oubliés.
  const tmp = new Scheduler(Object.fromEntries(Object.entries(data.opts).filter(([key]) => !RETIRED_OPTIONS.includes(key))));
  const tmpAccess = new TableAccess();
  const warnings = [];
  const newInstances = new Set();
  for (const row of list(data.tables, 'tables')) {
    object(row, 'table');
    const key = TableAccess.key(row.id);
    if (tmp.tables.has(key)) fail('table répétée');
    if (typeof row.name !== 'string' || !row.name.trim() || row.name.length > 40 ||
      (row.headcount !== null && (!Number.isInteger(row.headcount) || row.headcount < 1 || row.headcount > 40))) fail('table mal formée');
    tmpAccess.restore(key, row.secret);
    // `instance` (plan du 8 novembre, C1) : identifiant de cette ouverture de
    // la table. Absente ou abîmée (sauvegarde d'avant le jalon 2, retour à une
    // version plus ancienne) : une neuve, et chaque `movedFrom` qui nomme la
    // table est retiré plus bas, sans quoi la source ouverte passerait pour
    // reprise sous le même numéro.
    const instance = typeof row.instance === 'string' && /^[a-f0-9]{12}$/.test(row.instance) ? row.instance : null;
    if (!instance) newInstances.add(key);
    tmp.tables.set(key, { id: key, name: row.name, headcount: row.headcount,
      individual: !!row.individual, createdAt: Number(row.createdAt) || Date.now(),
      instance: instance || crypto.randomBytes(6).toString('hex') });
  }
  for (const p of list(data.people, 'personnes')) {
    object(p, 'personne');
    if (typeof p.id !== 'string' || !/^[a-f0-9]{12}$/.test(p.id) ||
      typeof p.token !== 'string' || !/^[a-f0-9]{32}$/.test(p.token) ||
      typeof p.name !== 'string' || !p.name.trim() || !tmp.tables.has(p.tableId) ||
      tmp.people.has(p.id) || tmp.byToken.has(p.token) ||
      !songValid(p.song) || !Array.isArray(p.backlog) || !p.backlog.every(songValid)) fail('personne mal formée');
    if (p.lastAppearanceTurn != null &&
        (!Number.isSafeInteger(p.lastAppearanceTurn) || p.lastAppearanceTurn < 0)) {
      fail('passage physique mal formé');
    }
    // Solos et duos montés sur scène (v3.6.0, infobulle du bar) : un relevé
    // abîmé est oublié, il ne sert qu'à l'affichage.
    if (p.stageCount != null) {
      const c = p.stageCount;
      const count = n => Number.isSafeInteger(n) && n >= 0;
      const time = t => t === null || (Number.isFinite(t) && t >= 0);
      if (typeof c !== 'object' || !count(c.solo) || !count(c.duo) || !time(c.soloAt) || !time(c.duoAt)) delete p.stageCount;
    }
    const person = clone(p);
    // Heure de la demande du premier titre (v3.7.0, suites de premiers
    // passages) : abîmée, elle est oubliée ; le passage ne compte alors pas
    // comme une arrivée.
    if (person.firstAskedAt !== undefined && !(Number.isFinite(person.firstAskedAt) && person.firstAskedAt >= 0)) delete person.firstAskedAt;
    // Repère de sa place dans la file d'attente (v4.0.0, line.js) : abîmé,
    // il est oublié, et son dernier passage sur scène en tient lieu.
    const turnOk = turn => Number.isSafeInteger(turn) && turn >= 0;
    if (person.placeTurn !== undefined && !turnOk(person.placeTurn)) delete person.placeTurn;
    if (person.givenWait?.placeTurn !== undefined && !turnOk(person.givenWait.placeTurn)) delete person.givenWait.placeTurn;
    // Téléphone de son inscription (« Déjà chantées », après la v4.10.4) : abîmé, il est oublié.
    if (person.homePhone !== undefined && !(typeof person.homePhone === 'string' && /^[0-9a-f]{64}$/.test(person.homePhone))) delete person.homePhone;
    if (person.alsoPhone !== undefined && !(typeof person.alsoPhone === 'string' && /^[0-9a-f]{64}$/.test(person.alsoPhone))) delete person.alsoPhone;
    if (person.sameAs !== undefined && !(Array.isArray(person.sameAs) && person.sameAs.length && person.sameAs.every(id => typeof id === 'string'))) delete person.sameAs;
    if (person.leftSongs !== undefined) {
      const left = leftSongs.clean(person.leftSongs);
      if (left) { person.leftSongs = left; left.songs.forEach(cleanSongSettings); } else delete person.leftSongs;
    }
    delete person.verifiedAt; // ancienne vérification des repères, retirée : le repère seul reste
    // Avis d'un refus de duo (B2) : un petit mot ne revient jamais du disque,
    // et un `why` qui n'est pas un code connu est retiré, sans échec.
    for (const notice of Array.isArray(person.inbox) ? person.inbox : []) {
      const params = notice?.params;
      if (!params || typeof params !== 'object') continue;
      delete params.message;
      if ('why' in params && !(typeof params.why === 'string' && Object.hasOwn(DECLINE_REASONS, params.why))) delete params.why;
    }
    cleanSongSettings(person.song);
    person.backlog.forEach(cleanSongSettings);
    for (const song of [person.song, ...person.backlog]) cleanOpenDuet(song);
    if (legacyVoices) for (const song of [person.song, ...person.backlog]) legacyDuoVoice(song, !!song?.duet);
    // Report « Pas prêt » abîmé : la personne garde simplement sa place. Les
    // annonces qu'un report gardait (`then`, sauvegarde d'avant la passe 19)
    // ne valent plus : elles restent dans la chaîne des annonces.
    if (person.deferral != null && !validDeferral(cleanEnded(person.deferral))) person.deferral = null;
    if (person.deferral) delete person.deferral.then;
    // Champs facultatifs de l'accès solo et de l'activité : abîmés, ils sont
    // ignorés (prénom libre, pas de clé personnelle, activité inconnue).
    if (person.nameRequired !== undefined && person.nameRequired !== true) delete person.nameRequired;
    if (person.viaEvent !== undefined && person.viaEvent !== true) delete person.viaEvent;
    if (person.soloKeyHash !== undefined &&
        (typeof person.soloKeyHash !== 'string' || !/^[a-f0-9]{64}$/.test(person.soloKeyHash))) delete person.soloKeyHash;
    // Clé personnelle morte au départ (scheduler.leave) : une personne partie
    // qui a une clé l'a perdue, même dans une sauvegarde d'avant ce champ.
    if (person.soloKeyRevoked !== undefined && person.soloKeyRevoked !== true) delete person.soloKeyRevoked;
    if (person.soloKeyHash && person.withdrawnAt) person.soloKeyRevoked = true;
    // Auteur du départ (scheduler.leave) : partie d'elle-même, une personne de
    // l'événement privé garde sa fiche dans le plafond après un redémarrage.
    // Abîmé ou absent (sauvegarde d'avant ce champ) : la fiche est libérée.
    if (person.withdrawnBy !== undefined && person.withdrawnBy !== 'self' && person.withdrawnBy !== 'staff') delete person.withdrawnBy;
    if (person.lastActionAt !== undefined && !Number.isFinite(person.lastActionAt)) delete person.lastActionAt;
    // Déplacement de table (C1) : `movedFrom` abîmé retiré, jamais un échec ;
    // de même s'il nomme une table reprise sans `instance` valide.
    if (person.movedFrom !== undefined) {
      const moved = person.movedFrom;
      // Table au nom invalide ('', « a/b », plus de 20 caractères) : abîmé
      // comme le reste, jamais l'échec de toute la reprise.
      let movedKey = null;
      try { movedKey = typeof moved?.tableId === 'string' ? TableAccess.key(moved.tableId) : null; } catch (_) { movedKey = null; }
      const valid = moved && typeof moved === 'object' && movedKey !== null &&
        typeof moved.instance === 'string' && Number.isFinite(moved.at);
      if (!valid) {
        warnings.push(`déplacement de table abîmé de la personne ${p.id}, retiré`);
        delete person.movedFrom;
      } else if (newInstances.has(movedKey)) {
        warnings.push(`déplacement de table de la personne ${p.id} retiré : la table ${moved.tableId} reprise sans identifiant d'instance`);
        delete person.movedFrom;
      } else person.movedFrom = { tableId: movedKey, instance: moved.instance, at: moved.at, ...(moved.self === true ? { self: true } : {}) };
    }
    if (p.photo != null) {
      const photo = object(p.photo, 'photo');
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) fail('photo mal formée');
      if (typeof photo.file === 'string') {
        if (!photoDir || !/^[a-f0-9]{64}\.bin$/.test(photo.file)) fail('référence photo mal formée');
        try {
          const buf = readBounded(path.join(photoDir, photo.file), 400 * 1024);
          if (!buf) throw new Error('photo trop grande');
          const checksum = photo.file.slice(0, 64);
          if (sha256Hex(buf) !== checksum) throw new Error('empreinte photo incorrecte');
          photoChecksums.set(buf, checksum);
          person.photo = { type: photo.type, buf };
        } catch (_) { person.photo = null; /* conserver la file même si une photo est abîmée */ }
      } else {
        if (typeof photo.base64 !== 'string' ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(photo.base64)) {
          fail('photo mal formée');
        }
        const buf = Buffer.from(photo.base64, 'base64');
        if (buf.length > 400 * 1024) fail('photo trop volumineuse');
        person.photo = { type: photo.type, buf };
      }
    }
    tmp.people.set(person.id, person);
    tmp.byToken.set(person.token, person.id);
  }
  const queue = list(data.Q, 'file');
  unique(queue, 'La file');
  if (queue.some(pid => !tmp.people.has(pid))) fail('ticket orphelin');
  tmp.Q = [...queue];
  tmp.lastGroup = data.lastGroup == null ? null : clone(data.lastGroup);
  if (data.reservedNext != null) {
    const reserved = object(data.reservedNext, 'prochain passage garanti');
    if (typeof reserved.personId !== 'string' || !tmp.people.has(reserved.personId) ||
      !Number.isFinite(reserved.reservedAt)) fail('prochain passage garanti mal formé');
    // Titre revenu de KaraFun pour une priorité annulée (Scheduler#_backFirst) :
    // l'annonce gardée derrière lui (`then`) et l'heure de la priorité du geste
    // (`pulledBack`). Abîmée, ou sa personne oubliée, l'annonce gardée tombe.
    // `pulled` : titre retiré pour une priorité, annoncé après elle ou qui
    // l'attend dans la chaîne (`forId`, `forAt` : cette priorité) ; `retry` :
    // personne sautée faute de « Je suis là » (Scheduler#staffMove les garde) ;
    // `back` : titre revenu de KaraFun gardé dans la chaîne (_plainReservation).
    const flags = row => ({ ...(row.byStaff === true ? { byStaff: true } : {}),
      ...(row.pulled === true ? { pulled: true } : {}), ...(row.retry === true ? { retry: true } : {}),
      ...(row.back === true ? { back: true } : {}),
      ...(row.pulled === true && typeof row.forId === 'string' && Number.isFinite(row.forAt) ? { forId: row.forId, forAt: row.forAt } : {}) });
    // Chaîne des annonces gardées : un maillon abîmé, oublié ou répété tombe
    // (la première place d'une personne reste), les suivants restent. Au plus
    // BEHIND_MAX annonces, sans compter les titres retirés de KaraFun
    // (`pulled`), comme pendant la soirée (Scheduler#_behindCopy) : au-delà,
    // les plus anciennes tombent. Sinon un redémarrage coupait une chaîne que
    // la soirée gardait entière (relecture, passe 20).
    const seen = new Set([reserved.personId]);
    const links = [];
    for (let link = reserved.then, k = 0; link && typeof link === 'object' && k < 4 * BEHIND_MAX; link = link.then, k++) {
      if (typeof link.personId !== 'string' || !tmp.people.has(link.personId) || seen.has(link.personId) ||
        !Number.isFinite(link.reservedAt)) continue;
      seen.add(link.personId);
      links.push({ personId: link.personId, reservedAt: link.reservedAt, ...flags(link) });
    }
    let counted = 0;
    const keptThen = links.filter(link => link.pulled || ++counted <= BEHIND_MAX)
      .reduceRight((then, link) => ({ ...link, ...(then ? { then } : {}) }), null);
    tmp.reservedNext = { personId: reserved.personId, reservedAt: reserved.reservedAt, ...flags(reserved),
      ...(Number.isFinite(reserved.pulledBack) ? { pulledBack: reserved.pulledBack } : {}),
      ...(keptThen ? { then: keptThen } : {}) };
  }
  tmp.roundPeople = new Set(list(data.roundPeople, 'personnes du tour'));
  tmp.appearanceSerial = data.appearanceSerial == null ?
    Math.max(0, ...[...tmp.people.values()].map(p => p.lastAppearanceTurn || 0)) :
    data.appearanceSerial;
  if (!Number.isSafeInteger(tmp.appearanceSerial) || tmp.appearanceSerial < 0) {
    fail('compteur des passages physiques mal formé');
  }
  // Compteurs dérivés en désaccord (relecture finale fraîche, équipe rouge) :
  // l'application en marche les tolère et les sauvegarde toutes les deux
  // secondes, et refuser toute la soirée l'empêchait de redémarrer. Un
  // dernier passage au-delà du compteur est ramené au compteur (la personne
  // passe pour la dernière montée sur scène : l'espacement la fait attendre
  // le plus) ; une personne du tour inconnue est oubliée, comme celles des
  // crédits de tour. Chaque réparation est rendue (warnings), pour le journal
  // du serveur.
  const restoredAt = Date.now();
  for (const p of tmp.people.values()) {
    // Début d'attente au-delà du compteur (sauvegarde entre un passage annulé
    // et le suivant) : la personne attend depuis maintenant ; une marque
    // d'échange de titre abîmée ou en avance est oubliée.
    if (p.readySerial != null && (!Number.isSafeInteger(p.readySerial) || p.readySerial < 0)) p.readySerial = 0;
    if ((p.readySerial || 0) > tmp.appearanceSerial) p.readySerial = tmp.appearanceSerial;
    if (p.emptiedAt != null && (!Number.isSafeInteger(p.emptiedAt) || p.emptiedAt > tmp.appearanceSerial)) delete p.emptiedAt;
    // Heure du même début d'attente (premiers passages dans l'ordre d'ajout) :
    // abîmée, ou absente d'une sauvegarde d'avant ce champ, l'heure d'entrée
    // dans la file en tient lieu (premier titre d'une personne qui n'a pas
    // encore chanté) ; sans elle, la personne passe pour arrivée la première.
    // Un titre envoyé à KaraFun a une heure d'entrée provisoire, à venir
    // (fin prévue de sa chanson) : au plus l'heure de la reprise.
    if (p.readySince != null && (!Number.isFinite(p.readySince) || p.readySince < 0)) delete p.readySince;
    if (p.readySince == null && Number.isFinite(p.waitingSince) && p.waitingSince >= 0) {
      p.readySince = Math.min(p.waitingSince, restoredAt);
    }
    // Repère au-delà du compteur (même sauvegarde) : ramené au dernier passage.
    if ((p.placeTurn || 0) > tmp.appearanceSerial) p.placeTurn = tmp.appearanceSerial;
    if ((p.givenWait?.placeTurn || 0) > tmp.appearanceSerial) p.givenWait.placeTurn = tmp.appearanceSerial;
    if ((p.lastAppearanceTurn || 0) <= tmp.appearanceSerial) continue;
    warnings.push(`dernier passage ${p.lastAppearanceTurn} de la personne ${p.id} au-delà du compteur des passages ` +
      `${tmp.appearanceSerial} : ramené à ${tmp.appearanceSerial}`);
    p.lastAppearanceTurn = tmp.appearanceSerial;
  }
  const strangers = [...tmp.roundPeople].filter(pid => !tmp.people.has(pid));
  strangers.forEach(pid => tmp.roundPeople.delete(pid));
  if (strangers.length) {
    warnings.push(strangers.length === 1 ? '1 personne du tour inconnue oubliée' :
      `${strangers.length} personnes du tour inconnues oubliées`);
  }
  // Deux solistes du même prénom dans deux groupes individuels : permis avant
  // la v0.5 (prénom unique par groupe), indiscernables depuis que le nom d'un
  // soliste n'affiche plus son groupe. Une personne présente garde son prénom
  // avant une personne partie ; l'autre prend un numéro libre (« Léa 2 »), le
  // prénom raccourci caractère par caractère (jamais un emoji coupé en deux).
  const { nameKey } = Scheduler;
  const solos = [...tmp.people.values()].filter(p => tmp.tables.get(p.tableId).individual)
    .sort((a, b) => !!a.withdrawnAt - !!b.withdrawnAt);
  const taken = new Set(solos.map(p => nameKey(p.name)));
  const kept = new Set(), renamed = [];
  for (const p of solos) {
    if (!kept.has(nameKey(p.name))) { kept.add(nameKey(p.name)); continue; }
    const next = Scheduler.numberedName(p.name, taken);
    warnings.push(`soliste « ${p.name} » renommé « ${next} » : même prénom qu’un autre soliste`);
    renamed.push([p.name, next]);
    taken.add(nameKey(next));
    p.name = next;
  }
  if (data.roundPeoplePhysical != null && typeof data.roundPeoplePhysical !== 'boolean') {
    fail('version du tour physique mal formée');
  }
  tmp.manualOrder = [...list(data.manualOrder, 'ordre manuel')];
  if (tmp.manualOrder.some(pid => !tmp.people.has(pid))) fail('ordre manuel orphelin');
  if (data.manualOrderActive != null && typeof data.manualOrderActive !== 'boolean') fail('ordre manuel actif mal formé');
  tmp.manualOrderActive = !!data.manualOrderActive && tmp.manualOrder.length > 0;
  tmp.manualChanges = clone(list(data.manualChanges ?? [], 'changements manuels'));
  unique(tmp.manualChanges.map(change => change?.id), 'Les changements manuels');
  // Champ ajouté avec les reçus des gestes terminés (Scheduler#_restorePlaced) :
  // absent, aucun abandon compté.
  if (data.manualEpoch != null && (!Number.isSafeInteger(data.manualEpoch) || data.manualEpoch < 0)) {
    fail('abandons des changements manuels mal formés');
  }
  tmp.manualEpoch = data.manualEpoch ?? 0;
  let forgotten = 0;
  for (const change of tmp.manualChanges) {
    object(change, 'changement manuel');
    const before = object(change.before, 'état précédent du changement manuel');
    // Personne supprimée depuis le geste (table partie) encore nommée dans
    // l'état d'avant : sauvegarde d'une version qui ne l'y effaçait pas
    // (scheduler._forgetManual). Oubliée comme à la suppression, avec un
    // avertissement, au lieu de refuser toute la soirée au démarrage.
    const gone = pid => typeof pid === 'string' && !tmp.people.has(pid);
    if (Array.isArray(before.manualOrder) && before.manualOrder.some(gone)) {
      before.manualOrder = before.manualOrder.filter(pid => !gone(pid));
      forgotten++;
    }
    // Annonces gardées derrière (`then`) : un maillon d'une personne
    // supprimée tombe, le suivant prend sa place ; un maillon abîmé derrière
    // tombe aussi. L'annonce elle-même abîmée reste, et le geste est refusé
    // ci-dessous. Au plus BEHIND_MAX annonces derrière elle, les titres
    // retirés de KaraFun (`pulled`) non comptés, comme la chaîne en cours.
    const prune = (link, counted = 0, depth = 0) => {
      if (!link || typeof link !== 'object' || depth > 4 * BEHIND_MAX) return depth ? null : link;
      const counts = depth > 0 && link.pulled !== true;
      const rest = prune(link.then, counted + (counts ? 1 : 0), depth + 1);
      if (counts && counted >= BEHIND_MAX) return rest;
      if (typeof link.personId !== 'string' || !Number.isFinite(link.reservedAt)) return depth ? rest : link;
      if (gone(link.personId)) { forgotten++; return rest; }
      const { then, ...self } = link;
      return rest ? { ...self, then: rest } : self;
    };
    if (before.reservedNext) before.reservedNext = prune(before.reservedNext);
    if (Array.isArray(before.deferrals)) before.deferrals = before.deferrals.filter(row => !Array.isArray(row) || !gone(row[0]));
    // Reports « Pas prêt » levés par un déplacement : abîmés, l'annulation
    // garde l'ordre sans les rendre.
    if ('deferrals' in before && !(Array.isArray(before.deferrals) && before.deferrals.every(row =>
      Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' && validDeferral(cleanEnded(row[1]))))) delete before.deferrals;
    // Passages comptés au moment du geste (report rendu par une annulation
    // après d'autres passages) : abîmé, le report est rendu sans décompte.
    if ('serial' in change && (!Number.isSafeInteger(change.serial) || change.serial < 0)) delete change.serial;
    if (typeof change.id !== 'string' || !/^[a-f0-9]{12}$/.test(change.id) ||
      !['priority', 'move'].includes(change.kind) ||
      typeof change.personId !== 'string' || !tmp.people.has(change.personId) ||
      typeof change.name !== 'string' || !change.name ||
      !Number.isInteger(change.from) || change.from < 1 ||
      !Number.isInteger(change.to) || change.to < 1 ||
      !Number.isFinite(change.at) ||
      typeof change.after !== 'string' || !/^[a-f0-9]{64}$/.test(change.after) ||
      typeof change.native !== 'string' || !/^[a-f0-9]{64}$/.test(change.native) ||
      !Array.isArray(before.manualOrder) || before.manualOrder.some(pid => !tmp.people.has(pid)) ||
      typeof before.manualOrderActive !== 'boolean' ||
      (before.reservedNext !== null &&
        (!before.reservedNext || typeof before.reservedNext.personId !== 'string' ||
          !tmp.people.has(before.reservedNext.personId) ||
          !Number.isFinite(before.reservedNext.reservedAt)))) {
      fail('changement manuel mal formé');
    }
  }
  if (forgotten) {
    warnings.push(`${forgotten} mention${forgotten > 1 ? 's' : ''} d’une personne supprimée oubliée${forgotten > 1 ? 's' : ''} ` +
      'dans les changements manuels du bar');
  }
  // Champs ajoutés après la v0.1.1 : absents des anciennes sauvegardes.
  tmp.roundUse = new Map(list(data.roundUse ?? [], 'crédits de tour').filter(row =>
    Array.isArray(row) && tmp.people.has(row[0]) && Number.isFinite(row[1]) && row[1] >= 0 && row[1] <= 10));
  tmp.roundApps = new Map(list(data.roundApps ?? [], 'passages du tour').filter(row =>
    Array.isArray(row) && tmp.people.has(row[0]) && Number.isInteger(row[1]) && row[1] >= 1 && row[1] <= 20));
  // Tour du passage envoyé à KaraFun, pas encore commencé (Scheduler#_waitSerial) :
  // absent d'une ancienne sauvegarde, ou abîmé, aucun.
  tmp.unstartedTurn = Number.isSafeInteger(data.unstartedTurn) && data.unstartedTurn > 0 &&
    data.unstartedTurn <= tmp.appearanceSerial ? data.unstartedTurn : 0;
  tmp.stageHistory = clone(list(data.stageHistory ?? [], 'historique de scène')).filter(item =>
    item && typeof item === 'object' && Array.isArray(item.ids) && Number.isFinite(item.at)).slice(-60);
  // Solos et duos montés sur scène (v3.6.0) : absents d'une sauvegarde plus
  // ancienne (mise à jour en pleine soirée) ou abîmés (oubliés plus haut), ils
  // se relisent dans l'historique de scène repris (60 passages au plus, moins
  // si le bar l'a vidé), avec la règle de Scheduler#_countStage (relecture du
  // 1er décembre 2026).
  const uncounted = new Set([...tmp.people.values()].filter(p => p.stageCount == null).map(p => p.id));
  for (const item of tmp.stageHistory) {
    const kind = item.ids.length > 1 ? 'duo' : 'solo';
    for (const pid of item.ids.filter(pid => uncounted.has(pid))) {
      const p = tmp.people.get(pid);
      const count = p.stageCount || (p.stageCount = { solo: 0, duo: 0, soloAt: null, duoAt: null });
      count[kind]++;
      count[`${kind}At`] = Math.max(count[`${kind}At`] || 0, item.at);
    }
  }
  // Fin de chaque passage récent (line.js#_lineEnd) : absente d'une
  // sauvegarde d'avant ce champ, reprise des passages finis de l'historique
  // de scène ; une ligne abîmée est ignorée (fin inconnue : après toute demande).
  // Comme en direct (endStage), au plus STAGE_ENDS_LIMIT fins, celles des plus
  // grands tours : les plus petits partent d'abord, quel que soit l'ordre des
  // lignes sauvegardées.
  const stageEnd = row => Array.isArray(row) && Number.isSafeInteger(row[0]) && row[0] > 0 &&
    row[0] <= tmp.appearanceSerial && Number.isFinite(row[1]) && row[1] >= 0;
  const ends = new Map(Array.isArray(data.stageEnds) ? data.stageEnds.filter(stageEnd) :
    tmp.stageHistory.map(item => [item.turn, item.endedAt]).filter(stageEnd));
  const lowestKept = [...ends.keys()].sort((a, b) => b - a)[STAGE_ENDS_LIMIT - 1] || 0;
  tmp.stageEnds = new Map([...ends].filter(([turn]) => turn >= lowestKept));
  tmp.playedSongs = clone(list(data.playedSongs ?? [], 'titres chantés')).filter(item =>
    item && typeof item === 'object' && Number.isFinite(item.at) &&
    typeof item.title === 'string' && item.title.length > 0).slice(-PLAYED_LIMIT);
  for (const t of list(data.tables, 'tables')) {
    if (t.bonus != null) {
      if (!Number.isInteger(t.bonus) || t.bonus < -3 || t.bonus > 3) fail('bonus de table mal formé');
      tmp.tables.get(TableAccess.key(t.id)).bonus = t.bonus;
    }
  }
  for (const p of tmp.people.values()) {
    if (p.bonus != null && (!Number.isInteger(p.bonus) || p.bonus < -3 || p.bonus > 3)) fail('bonus de personne mal formé');
  }
  tmp.log = clone(list(data.log, 'journal')).slice(-300);
  for (const [from, to] of renamed) tmp.note(`${from} s’appelle maintenant ${to} (même prénom qu’un autre soliste)`);
  tmp.slotSamples = [...list(data.slotSamples, 'durées mesurées')].slice(-20);
  // Écarts mesurés entre deux titres (absents des sauvegardes plus anciennes) :
  // repris par recordSongGap, mêmes bornes et même nombre qu'en direct.
  for (const seconds of list(data.songGapSamples ?? [], 'écarts entre deux titres')) tmp.recordSongGap(seconds);
  tmp.version = Number.isSafeInteger(data.version) ? data.version : 0;
  tmp._refreshDuetViews();

  const restoredSettings = clone(object(snapshot.settings, 'réglages'));
  if (typeof restoredSettings.auto !== 'boolean' || typeof restoredSettings.autoPlay !== 'boolean' ||
    !Number.isInteger(restoredSettings.pushDelaySec) || restoredSettings.pushDelaySec < 0 || restoredSettings.pushDelaySec > 180 ||
    !Number.isInteger(restoredSettings.playDelaySec) || restoredSettings.playDelaySec < 0 || restoredSettings.playDelaySec > 30 ||
    ('repeatWarnMin' in restoredSettings && (!Number.isInteger(restoredSettings.repeatWarnMin) ||
      restoredSettings.repeatWarnMin < 0 || restoredSettings.repeatWarnMin > 240)) ||
    ('presenceGraceSec' in restoredSettings && (!Number.isInteger(restoredSettings.presenceGraceSec) ||
      restoredSettings.presenceGraceSec < 10 || restoredSettings.presenceGraceSec > 300)) ||
    ('presenceMaxSkips' in restoredSettings && (!Number.isInteger(restoredSettings.presenceMaxSkips) ||
      restoredSettings.presenceMaxSkips < 1 || restoredSettings.presenceMaxSkips > 10)) ||
    (restoredSettings.closingAt != null && !Number.isFinite(restoredSettings.closingAt)) ||
    ('autoPlayHeld' in restoredSettings && typeof restoredSettings.autoPlayHeld !== 'boolean')) fail('réglages mal formés');

  // Interrupteur des réglages de titre (v1.4) abîmé : la valeur actuelle reste.
  if ('singerSongSettings' in restoredSettings && typeof restoredSettings.singerSongSettings !== 'boolean') {
    delete restoredSettings.singerSongSettings;
  }
  // Interrupteur « un prénom par téléphone » (v3.9.0) abîmé : la valeur
  // actuelle reste (coupé par défaut).
  if ('onePersonPerPhone' in restoredSettings && typeof restoredSettings.onePersonPerPhone !== 'boolean') {
    delete restoredSettings.onePersonPerPhone;
  }
  // Chœurs par défaut relevés sur le KaraFun du bar (empreinte de son code,
  // provisional : pas encore confirmés par KaraFun) : une valeur abîmée est
  // oubliée, ils seront relevés de nouveau.
  const kf = restoredSettings.karafunDefaults;
  if ('karafunDefaults' in restoredSettings && !(kf && typeof kf === 'object' && /^[0-9a-f]{16}$/.test(String(kf.code)) &&
    Number.isInteger(kf.backing) && kf.backing >= 0 && kf.backing <= 100 &&
    (!('provisional' in kf) || typeof kf.provisional === 'boolean'))) delete restoredSettings.karafunDefaults;
  // « Duos uniquement » abîmé : la valeur actuelle reste.
  if ('duoOnly' in restoredSettings && typeof restoredSettings.duoOnly !== 'boolean') delete restoredSettings.duoOnly;
  // Durée maximale des titres (lot J) : une valeur invalide coupe la limite.
  if ('maxSongSec' in restoredSettings && !validMaxSong(restoredSettings.maxSongSec)) restoredSettings.maxSongSec = null;
  restoreEveningEnd(restoredSettings, snapshot.evening, warnings);

  const pending = snapshot.pending === null ? null : object(snapshot.pending, 'envoi en cours');
  if (pending && (!selectionValid(pending.sel) || !Array.isArray(pending.before) ||
    !Number.isFinite(pending.at) || !Number.isInteger(pending.attempts) || pending.attempts < 1)) fail('envoi en cours mal formé');
  const tracked = list(snapshot.tracked, 'titres KaraFun');
  if (tracked.some(tr => !tr || tr.queueId == null || !selectionValid(tr.sel))) fail('titre KaraFun mal formé');
  if (!data.roundPeoplePhysical) {
    // Dans les anciens instantanés, le tour mémorisait les propriétaires mais
    // pas les invités. Conserver les premiers et ajouter les invités connus
    // des titres KaraFun en cours ou à venir évite de réinitialiser toute la
    // rotation au redémarrage. Les duos anciens déjà sortis de KaraFun ne
    // sont plus reconstructibles avec certitude.
    for (const selection of [...tracked.map(item => item.sel), pending?.sel].filter(Boolean)) {
      for (const pid of selection.ids) if (tmp.people.has(pid)) tmp.roundPeople.add(pid);
    }
  }
  // Un lien de transfert déjà envoyé (WhatsApp, SMS…) reste valable après un
  // redémarrage. Les lignes expirées ou mal formées sont simplement ignorées.
  // Un départ l'annule (server.js, leavePerson) : celui d'une personne partie,
  // gardé par une sauvegarde d'avant cette règle, est oublié.
  const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  const restoredTransfers = clone(list(snapshot.transfers ?? [], 'transferts')).filter(row =>
    row && typeof row === 'object' && tmp.people.has(row.personId) && !tmp.people.get(row.personId).withdrawnAt && hex(row.hash) &&
    (row.linkHash === null || hex(row.linkHash)) && Number.isFinite(row.expiresAt) &&
    Number.isFinite(row.linkExpiresAt) && Number.isInteger(row.attempts) && row.attempts >= 0 &&
    row.attempts <= 5 && Math.max(row.expiresAt, row.linkExpiresAt) > Date.now());
  const restoredPhones = restorePhones(snapshot.phones, tmp);
  const restoredPending = pending ? { ...clone(pending), before: new Set(pending.before) } : null;
  // Champ ajouté en v1.4 : une soirée sans identifiant valable repart d'un nouveau journal.
  const evening = snapshot.evening && typeof snapshot.evening === 'object' &&
    /^\d{4}-\d{2}-\d{2}_\d{4}_[0-9a-f]{4}$/.test(String(snapshot.evening.id)) ?
    { id: snapshot.evening.id, startedAt: Number.isFinite(snapshot.evening.startedAt) ? snapshot.evening.startedAt : null } : null;
  const restoredTracked = clone(tracked);
  for (const holder of [...restoredTracked, restoredPending].filter(Boolean)) cleanSentSettings(holder, legacyVoices);
  // Le plan se vérifie sous la règle « Duos uniquement » qui sera en vigueur
  // (empreinte d'un duo ouvert, titres retenus), comme à la sauvegarde.
  const duoOnly = !!('duoOnly' in restoredSettings ? restoredSettings.duoOnly : settings.duoOnly);
  tmp.duoOnlyRule = () => duoOnly;
  const older = data.opts.waitLine === true;
  if (older) convertGesturePrints(tmp, data);
  const restoredPlan = usablePlan(data.solverPlan, tmp, queuedEntries(tmp), older);
  // Débuts d'attente (`readySince`) et fins de passage (`stageEnds`), datés
  // sur la même horloge (Scheduler#_readyStamp) et comparés entre eux
  // (line.js#_linePlace) : une sauvegarde faite sur une horloge en avance sur celle de la
  // reprise (autre PC, horloge reculée entre-temps) les daterait dans le
  // futur. Chaque demande faite après la reprise prendrait alors la suite de
  // la plus tardive (Scheduler#_readyStamp), des minutes après sa vraie heure
  // et après les fins de passage notées ensuite : une demande faite pendant
  // une chanson passerait après le titre suivant de son chanteur. Elles
  // reculent ensemble, du même écart, la plus tardive à l'heure de la
  // reprise : leur ordre et leurs écarts ne changent pas. Leurs copies aussi :
  // l'heure de la demande du premier titre (`firstAskedAt`, relevée à son
  // envoi), l'attente d'une place
  // cédée à quelqu'un encore sans titre (`givenWait`, giveSpot), les heures
  // de demande gardées par son reçu (`turnCredit`, avec la première demande),
  // qu'un retrait sans chanter rend à ses chanteurs (rollbackUnplayed), et
  // celles des reçus d'avant un duo noté par le bar (`staffDuo`), que son
  // annulation rend aux titres encore suivis (staffUncountPartner). Moins
  // d'une seconde : des ajouts de la même milliseconde, qui prennent chacun
  // la suivante (_readyStamp), rien à corriger. Le plan repris reste
  // valable (mêmes places) : il prend l'empreinte de la
  // file aux heures corrigées, comme les plans gardés avec les gestes du bar
  // (gesturePrints).
  const givenSince = p => Number.isFinite(p.givenWait?.readySince) ? p.givenWait.readySince : 0;
  const holders = [...restoredTracked, restoredPending].filter(Boolean);
  // Heures de la sauvegarde sur cette horloge, places cédées comprises : la
  // plus tardive se ramène à l'heure de la reprise, l'horloge repart d'elle.
  const clockTimes = () => [...[...tmp.people.values()].flatMap(p => [p.readySince || 0, givenSince(p)]),
    ...tmp.stageEnds.values()];
  const latest = Math.max(0, ...clockTimes());
  if (latest - restoredAt >= 1000) {
    const ahead = latest - restoredAt;
    const printsBefore = gesturePrints(tmp);
    for (const p of tmp.people.values()) {
      if (p.readySince) p.readySince -= ahead;
      if (p.firstAskedAt) p.firstAskedAt -= ahead;
      if (givenSince(p)) p.givenWait.readySince -= ahead;
    }
    for (const [turn, at] of tmp.stageEnds) tmp.stageEnds.set(turn, at - ahead);
    const shifted = new Set();
    const shiftCredit = credit => {
      if (!credit || typeof credit !== 'object' || shifted.has(credit)) return;
      shifted.add(credit);
      for (const side of ['before', 'after']) {
        const rows = credit[side]?.people;
        for (const row of Array.isArray(rows) ? rows : []) {
          if (Number.isFinite(row?.readySince) && row.readySince) row.readySince -= ahead;
          if (Number.isFinite(row?.firstAskedAt) && row.firstAskedAt) row.firstAskedAt -= ahead;
        }
      }
    };
    for (const holder of holders) shiftCredit(holder.sel?.turnCredit);
    for (const record of [...holders.map(holder => holder.sel?.staffDuo), ...tmp.stageHistory.map(item => item.staffDuo)]) {
      if (!record || typeof record !== 'object') continue;
      shiftCredit(record.creditBefore);
      for (const row of Array.isArray(record.inFlight) ? record.inFlight : []) shiftCredit(row?.creditBefore);
    }
    if (restoredPlan) restoredPlan.fingerprint = tmp.queueFingerprint();
    const printsAfter = gesturePrints(tmp);
    tmp.manualChanges.forEach((change, index) => {
      if (change.planBefore?.fingerprint === printsBefore[index]) change.planBefore.fingerprint = printsAfter[index];
    });
    warnings.push(`heures de la sauvegarde en avance de ${Math.round(ahead / 1000)} s sur l’horloge : ramenées à la reprise`);
  }

  // Aucun effet sur les objets fournis avant ce point.
  for (const id of scheduler.tables.keys()) access.revoke(id);
  scheduler.opts = tmp.opts;
  for (const field of ['tables', 'people', 'byToken', 'Q', 'lastGroup', 'reservedNext',
    'roundPeople', 'appearanceSerial', 'manualOrder', 'manualOrderActive', 'manualChanges', 'manualEpoch', 'log',
    'slotSamples', 'songGapSamples', 'version', 'roundUse', 'roundApps', 'unstartedTurn', 'stageEnds', 'stageHistory', 'playedSongs']) scheduler[field] = tmp[field];
  // Un ajout après la reprise part après toutes les heures sauvegardées sur
  // cette horloge (clockTimes), même si l'horloge du serveur recule ensuite
  // (Scheduler#_readyStamp) ; elles ne dépassent pas l'heure de la reprise
  // (plus haut) : il est daté à son heure. Les fins de passage en font
  // partie (relecture de la passe 5) : sinon une
  // demande faite après la fin d'un titre, l'horloge du PC reculée depuis la
  // reprise, était datée avant elle et passait devant le titre suivant de son
  // chanteur.
  scheduler._readyClock = Math.max(0, ...clockTimes());
  scheduler._restorePlan(restoredPlan);
  for (const t of tmp.tables.values()) access.restore(t.id, tmpAccess.get(t.id));
  Object.assign(settings, restoredSettings);
  // Un AddToQueueRequest sans confirmation est ambigu après un crash. Le bar
  // garde les titres et doit regarder la file KaraFun avant de réarmer l'envoi.
  if (restoredPending) settings.auto = false;
  return { pending: restoredPending, tracked: restoredTracked,
    recoveredPending: !!restoredPending, soloInvitations: restoredSoloInvitations.serialize(),
    transfers: restoredTransfers, phones: restoredPhones, evening, stageClock: sanitizeClock(snapshot.stageClock),
    // Champ ajouté avec l'événement privé : absent ou abîmé = mode coupé.
    privateEvent: PrivateEvent.normalize(snapshot.privateEvent), warnings };
}

// À utiliser uniquement après le premier instantané QueueEvent frais de
// KaraFun. Ne réémet jamais une commande : le résultat est une aide au
// rapprochement, et un cas absent/ambigu reste sous contrôle du bar.
function inspectRecoveredPending(pending, queue) {
  if (!pending) return { state: 'none', matches: [] };
  if (!Array.isArray(queue)) throw new Error('File KaraFun indisponible.');
  const before = pending.before instanceof Set ? pending.before : new Set(pending.before || []);
  const matches = queue.filter(item => !before.has(item.queueId) &&
    Number(item.songId) === Number(pending.sel.song.songId) &&
    item.singer === pending.sel.label);
  return { state: matches.length === 1 ? 'found' : matches.length ? 'ambiguous' : 'unconfirmed', matches };
}

class NightStateStore {
  // `disk` : système et attente des renommages refaits (essais).
  constructor(prefix, disk = {}) {
    if (typeof prefix !== 'string' || !prefix) throw new Error('Chemin de sauvegarde manquant.');
    this.prefix = prefix;
    this.disk = disk;
    this.sequence = 0;
    this.lastDigest = null;
    this.lastClock = null; // base de l'horloge de la sauvegarde lue (load)
    this.lastJump = false; // clockJump de la dernière enveloppe lue ou écrite
  }

  slot(seq) { return `${this.prefix}-${seq % 2 ? 'b' : 'a'}.json`; }

  load() {
    const paths = [this.slot(0), this.slot(1)];
    const found = paths.filter(p => fs.existsSync(p));
    if (!found.length) return null;
    const valid = [];
    for (const file of found) {
      try {
        const saved = readBounded(file, MAX_FILE_BYTES);
        if (!saved) continue;
        const envelope = JSON.parse(saved.toString('utf8'));
        if (envelope.version !== FORMAT || !Number.isSafeInteger(envelope.sequence) ||
          envelope.sequence < 1 || typeof envelope.checksum !== 'string' ||
          digest(envelope.payload) !== envelope.checksum) continue;
        valid.push(envelope);
      } catch (_) { /* l'autre génération peut être intacte */ }
    }
    if (!valid.length) fail('les deux générations sont illisibles');
    valid.sort((a, b) => b.sequence - a.sequence);
    this.sequence = valid[0].sequence;
    this.lastDigest = valid[0].checksum;
    this.lastJump = valid[0].clockJump === true;
    // Base de l'horloge de la dernière écriture (A2, « Saut d'horloge ») :
    // savedAt, uptime et clockJump, hors de la soirée et de son empreinte.
    // Une enveloppe d'une version antérieure n'a ni uptime ni clockJump.
    const env = valid[0];
    this.lastClock = Number.isFinite(env.savedAt) && Number.isFinite(env.uptime) && env.uptime >= 0
      ? { savedAt: env.savedAt, uptime: env.uptime, clockJump: env.clockJump === true } : null;
    return clone(valid[0].payload);
  }

  // clock : { uptime, clockJump } que le serveur passe (os.uptime() × 1 000 et
  // le saut en cours), gardés dans l'enveloppe à côté de savedAt. Même
  // soirée : l'uptime seul ne réécrit rien, un saut qui change si (A2).
  save(snapshot, { force = false, clock = null } = {}) {
    const payload = clone(snapshot);
    const checksum = digest(payload);
    const jump = !!clock && Number.isFinite(clock.uptime) && clock.clockJump === true;
    if (!force && checksum === this.lastDigest && jump === this.lastJump) return false;
    const sequence = this.sequence + 1;
    const target = this.slot(sequence);
    const timing = clock && Number.isFinite(clock.uptime) ? { uptime: clock.uptime, clockJump: clock.clockJump === true } : {};
    const bytes = Buffer.from(JSON.stringify({ version: FORMAT, sequence,
      savedAt: Date.now(), ...timing, checksum, payload }), 'utf8');
    if (bytes.length > MAX_FILE_BYTES) throw new Error('Sauvegarde de soirée trop volumineuse.');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeDurable(target, bytes, this.disk);
    this.sequence = sequence;
    this.lastDigest = checksum;
    this.lastJump = jump;
    return true;
  }
}

module.exports = { NightStateStore, snapshotNight, restoreNight, inspectRecoveredPending, FULL_RESTORE_SINCE, PHONE_LIMIT_MAX };
