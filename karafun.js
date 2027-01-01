'use strict';
/* Pont vers la télécommande KaraFun : KCS JSON actuel, socket.io v2 historique
 * et démo. Découverte des paramètres officiels sans exécuter de code distant. */
const EventEmitter = require('events');
const { randomInt } = require('crypto');
const fs = require('fs');
const path = require('path');
const io = require('socket.io-client');
const { KcsTransport } = require('./kcs-transport');
const { writeSmallFile } = require('./lib/durable-write');
const { catalogBattleMod } = require('./catalog');
const { rangesFrom, addOptions, queueItemOptions, clampSettings, songTracksOf, guideVoicesOf, liveFromStatus, TRACK,
  kcsNumber, DEFAULTS: SETTINGS_DEFAULTS } = require('./song-settings');
// Lectures typées des trames KaraFun : une valeur d'un type imprévu compte
// pour absente, sans exception, et le reste du message sert. String() et
// Number() échouent sur un objet dont `toString` n'est pas une fonction
// (`{ "toString": 1 }`) ; sans ces lectures, le filet de kcs-transport.js
// ferait ignorer tout le message (_ignoredMessage).
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// Valeur simple (texte, nombre, booléen, null) telle quelle ; un objet ou une liste ne compte pas.
const kcsScalar = value => (value !== null && typeof value === 'object' ? undefined : value);
// Texte : un texte, ou un nombre fini écrit en texte ; sinon vide.
const kcsText = value => (typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
// Numéro d'un titre de KaraFun (file ou titre en cours) : un texte ou un
// nombre, en texte comme avant (kcsText). null s'il manque ou s'il est vide,
// ou pour un objet, une liste ou un booléen : on ne saurait pas retrouver le
// titre, et tous les titres sans numéro auraient le même (« undefined »).
// KaraFun numérote chaque titre d'un texte (journaux réels).
const kcsKey = value => kcsText(value) || null;
// Raison d'un refus de KaraFun montrée au bar : un texte (kcsText) de 200
// caractères au plus, comme les raisons du journal. Sans fin, elle figerait le
// serveur (consigne de la Battle, server.js failPlainBattleCopy) et la page du
// bar.
const kcsReason = value => kcsText(value).slice(0, 200);
// Nom d'un message de KaraFun pour les journaux : choisi par KaraFun, il est
// nettoyé, ni retour à la ligne ni nom sans fin.
const messageName = type => String(type).replace(/[^\w.:-]/g, '?').slice(0, 64);
// Valeur en direct d'un réglage essayé : 'pitch', 'tempo', 'backing' ou
// 'voice:<type>' (volume d'une voix guide).
const probedValue = (live, field) => (/^voice:/.test(field) ? live?.voices?.[field.slice(6)] : live?.[field]) ?? null;

function readSettings(html) {
  const match = /\b(?:const|var|let)\s+Settings\s*=\s*\{/.exec(html);
  if (!match) return null;
  const start = match.index + match[0].lastIndexOf('{');
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(html.slice(start, i + 1));
  }
  throw new Error('Paramètres de télécommande incomplets.');
}

// Mode Battle d'un titre, tel que KaraFun l'écrit dans ses QueueEvent et
// StatusEvent. Titre à une seule voix guide : numéro 1, « Battle ». Duo (voix
// guides nommées par leurs interprètes) : un numéro par voix ; soirée du
// 10 octobre, « Sarà perché ti amo » passé en Battle dans KaraFun :
// { id: 2, caption: 'Angela Brambati' }, sa première voix. Un numéro que le
// titre n'a pas est accepté sans erreur, mais KaraFun ajoute alors la chanson
// normale, sans aucune option. Le mode est confirmé par la file de KaraFun,
// jamais par le seul envoi.
const BATTLE_MOD = Object.freeze({ id: 1, caption: 'Battle', data: Object.freeze({ battle: Object.freeze({ subtype: 1 }) }) });
function isBattleMod(mod) {
  const id = kcsNumber(mod?.id);
  return Number.isSafeInteger(id) && id > 0 && kcsNumber(mod?.data?.battle?.subtype) === 1;
}
function isBattleItem(item) {
  return isBattleMod(item?.options?.mod || item?.song?.options?.mod);
}
// Mode Battle à demander pour ce titre, d'après ses pistes vocales KaraFun
// (`songTracks` bruts : type et nom de chaque voix guide). Duo (au moins deux
// voix guides, la première nommée) : sa première voix, comme KaraFun le
// 10 octobre ; sinon « Battle ».
function battleModFor(songTracks) {
  const tracks = Array.isArray(songTracks) ? songTracks : [];
  const voices = guideVoicesOf(tracks.map(track => kcsNumber(track?.type))) || [];
  const first = voices.length >= 2 ? tracks.find(track => kcsNumber(track?.type) === voices[0]) : null;
  const caption = typeof first?.caption === 'string' ? first.caption.trim().slice(0, 100) : '';
  return caption ? { id: 2, caption, data: { battle: { subtype: 1 } } } : BATTLE_MOD;
}

// `songTracks` : pistes vocales du titre (4 chœurs, 5, 6… voix guides),
// seulement si KaraFun les donne ; `battleMod` : mode Battle de ce titre
// (battleModFor). `options` : réglages du titre dans KaraFun. Chaque valeur
// est lue avec son type ; null pour un titre qui n'est pas un objet ou dont
// le numéro est illisible (kcsKey) : on ne saurait pas le retrouver.
function normalizeKcsItem(item) {
  if (!isRecord(item)) return null;
  const queueId = kcsKey(item.id);
  if (queueId == null) return null;
  const song = isRecord(item.song) ? item.song : {}, quiz = isRecord(item.quiz) ? item.quiz : {};
  const options = isRecord(song.options) ? song.options : {};
  const tracks = songTracksOf(song);
  return {
    queueId, id: queueId, songId: song.id && kcsScalar(song.id.id),
    title: kcsText(song.title) || kcsText(quiz.title), artist: kcsText(song.artist),
    singer: kcsText(options.singer), options,
    ...(tracks ? { songTracks: tracks, battleMod: battleModFor(song.songTracks) } : {}),
    ...(quiz.id ? { quizId: kcsScalar(quiz.id.id) } : {}),
  };
}

// Les droits d'administrateur sont donnés dans KaraFun à un participant
// nommé. Le nom de ce programme doit donc rester le même d'une reconnexion à
// l'autre, et même après un redémarrage : il est conservé dans data/.
// Avec lui (`device`), le cookie durable que la page de la télécommande donne
// à chaque appareil. Sans ce cookie, chaque page ferait de la file un nouvel
// appareil : KaraFun, qui garde l'ancienne connexion plus de 15 min, lui
// refuserait son nom, puis toutes ses commandes. Rendu à la page suivante,
// comme par un téléphone qui revient, le nom est accepté aussitôt. Le même
// vaut pour karafun.com et karafun.fr, que la file essaie tour à tour (mesuré
// sur le vrai KaraFun le 25 décembre 2026). Il désigne la file auprès de
// KaraFun : jamais dans un journal ni sur une page.
const DEVICE_COOKIE = 'remote_uid';
const isDevice = value => typeof value === 'string' && /^[\w.%~-]{1,200}$/.test(value);
function loadIdentity(file) {
  const identity = { suffix: null, device: null };
  if (!file) return identity;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')), suffix = Number(saved.suffix);
    if (Number.isInteger(suffix) && suffix >= 1000 && suffix <= 9999) identity.suffix = suffix;
    if (isDevice(saved.device)) identity.device = saved.device;
  } catch { /* premier démarrage, ou fichier abîmé */ }
  return identity;
}

// Écriture atomique d'un petit fichier JSON de data/. Rend false si le
// disque refuse : l'information reste alors en mémoire pour cette exécution.
function writeJson(file, value) {
  try {
    writeSmallFile(file, JSON.stringify(value));
    return true;
  } catch { return false; }
}

// Cookie d'appareil d'une réponse de KaraFun, ou null.
function deviceFrom(response) {
  let lines = [];
  try { lines = response.headers?.getSetCookie?.() ?? []; } catch { /* en-têtes illisibles */ }
  for (const line of lines) {
    const [pair] = String(line).split(';');
    const value = pair.startsWith(`${DEVICE_COOKIE}=`) ? pair.slice(DEVICE_COOKIE.length + 1).trim() : null;
    if (isDevice(value)) return value;
  }
  return null;
}

// Un seul programme par dossier data/ : deux files lancées depuis le même
// dossier demanderaient le même nom FileKaraoke à KaraFun et se le
// disputeraient. Le verrou garde le numéro du processus et une heure
// rafraîchie toutes les 30 s. Fenêtre fermée ou plantage : le verrou n'est
// plus rafraîchi et il est repris au bout de 90 s, même si Windows a déjà
// redonné ce numéro de processus à un autre programme.
const LOCK_REFRESH_MS = 30000;
const LOCK_STALE_MS = 90000;
function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

function lockIdentity(file, { pid = process.pid, port = null, alive = processAlive } = {}) {
  const lock = `${file}.lock`;
  const free = { ok: true, release() {} };
  const content = () => JSON.stringify({ pid, port, at: new Date().toISOString() });
  const mine = () => { try { return JSON.parse(fs.readFileSync(lock, 'utf8')).pid === pid; } catch { return false; } };
  for (let tries = 0; tries < 2; tries++) {
    try {
      fs.mkdirSync(path.dirname(lock), { recursive: true });
      fs.writeFileSync(lock, content(), { flag: 'wx' });
      const timer = setInterval(() => { try { if (mine()) fs.writeFileSync(lock, content()); } catch { /* disque plein */ } }, LOCK_REFRESH_MS);
      timer.unref();
      return { ok: true, release() {
        clearInterval(timer);
        try { if (mine()) fs.unlinkSync(lock); } catch { /* déjà libre */ }
      } };
    } catch (error) {
      if (error.code !== 'EEXIST') return free; // dossier en lecture seule : pas de garde
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(lock, 'utf8')); } catch { /* verrou illisible : abandonné */ }
      const fresh = holder && Date.now() - Date.parse(holder.at) < LOCK_STALE_MS;
      if (fresh && Number.isInteger(holder.pid) && holder.pid !== pid && alive(holder.pid)) {
        return { ok: false, holder: { pid: holder.pid, port: holder.port ?? null }, release() {} };
      }
      try { fs.unlinkSync(lock); } catch { /* repris par un autre */ }
    }
  }
  return free;
}

// Le code de télécommande ne doit pas circuler en clair dans les journaux
// partagés : seuls les deux derniers chiffres restent, pour les comparer.
function maskCode(code) {
  const digits = String(code || '').replace(/\D/g, '');
  return digits.length > 2 ? `••••${digits.slice(-2)}` : '••••';
}

const IMPORTANT_PERMISSIONS = [
  ['addToQueue', p => p?.addToQueue !== false, 'ajout de titres'],
  ['battle', p => p?.shownTypes?.battle !== false, 'mode Battle'],
  ['playback', p => !!(p?.managePlayback ?? p?.managePlayer), 'lecture'],
];
// Un administrateur reçoit tous ces droits (relevé du vrai KaraFun, 6 novembre
// 2026). L'un d'eux refusé : la file n'est pas administrateur et reçoit
// exactement les droits que KaraFun laisse aux invités de la télécommande.
// Exception, `manageQueue` seul : la « Rotation des chanteurs » de KaraFun le
// retire même à un administrateur (relevé du 25 décembre 2026).
const ADMIN_RIGHTS = [
  ['viewQueue', 'voir la file'],
  ['addToQueue', 'ajouter des titres'],
  ['manageQueue', 'modifier la file'],
  ['managePlayback', 'commander la lecture'],
  ['manageVolumes', 'régler les volumes'],
];
// Droits que le bar retire aux invités : il ne leur laisse que « Voir la file
// d'attente ».
const GUEST_RIGHTS = [...ADMIN_RIGHTS.slice(1), ['sendPhotos', 'envoyer des photos']];
// Droits et préférences arrivent dans deux messages, les préférences d'abord et
// les droits moins de 10 ms après (KaraFun Stage, 25 décembre 2026). L'autre ordre
// reste permis : `manageQueue` refusé seul ne dit rien avant ce délai.
const SETTINGS_SETTLE_MS = 2000;
// Titre annoncé en lecture sans avoir été vu se charger : délai avant de le croire
// sur scène (_startInDoubt). L'annonce après « Passer » dure une fraction de seconde.
const START_DOUBT_MS = 3000;
// Retrait demandé à KaraFun : sa réponse et sa file arrivent en moins de 0,1 s
// (relevé du 25 décembre 2026) ; sans elles, le bar n'attend pas davantage.
const REMOVAL_ANSWER_MS = 4000;

// Nom encore tenu par un autre appareil (cookie d'appareil perdu ou d'avant
// cette version, page lue par un navigateur, autre File karaoké du même nom) :
// KaraFun donne les droits d'administrateur à un nom. Il est donc redemandé
// toutes les 4 s, puis la file en prend un autre après environ 2 min ; tout de
// suite si rien ne dépend de lui (_nameIsFree). Le
// délai court sur toute la durée du conflit, pas par WebSocket. D'ici là,
// KaraFun refuse toute commande : la file n'en envoie pas (awaitingName).
const NAME_RETRY_MS = 4000;
const NAME_SWITCH_MS = 120000;
const NAME_REQUEST = 'remote.UpdateUsernameRequest';
const nameTaken = payload => payload?.type === 4 && /username is already used/i.test(kcsText(payload.message));
const nameRefusal = username => `KaraFun n’a pas encore accepté le nom ${username} et refuse les commandes de la file : ` +
  'réessaie dans un instant, ou fais-le dans KaraFun.';
// Fermeture de la plus ancienne de deux connexions du même appareil (vrai
// KaraFun, 25 décembre 2026) : une autre File karaoké a le même cookie (dossier
// data/ copié). Chacune couperait l'autre sans fin. Celle qui tournait depuis
// une minute revient sous son nom, avec ses droits ; l'autre, coupée à son
// tour peu après son arrivée, devient un autre appareil.
const SAME_DEVICE = 4090;
const SAME_DEVICE_SETTLED_MS = 60000;
// Modes Battle gardés en mémoire (un par titre vu dans KaraFun).
const BATTLE_MODS_MAX = 2000;
// Reconnexions par l'URL KCS gardée (sans relire la page) : 3 s, 6 s, 12 s,
// 24 s puis 30 s, un peu dispersées. Elles repartent de 3 s quand la
// connexion précédente a tenu au moins 10 s : KaraFun absent renvoie son
// dernier état puis AppLeftEvent aussitôt, et les relances doivent alors
// continuer de s'espacer.
const RETRY_BASE_MS = 3000;
const RETRY_MAX_MS = 30000;
const LINK_STABLE_MS = 10000;
// KaraFun parti, sa session rend encore à chaque reconnexion la dernière file et le
// dernier état, puis AppLeftEvent : 1 à 20 ms plus tard, 31 fois sur 31 pendant une vraie
// soirée. Après un départ, le pont attend donc cette durée avant de se dire prêt ;
// sinon un titre part dans le vide et l'envoi automatique se suspend.
const LEFT_TRIAL_MS = 1000;
// Fermeture par KaraFun d'une session finie : son URL mène ensuite à une session vide.
const SESSION_OVER_CODE = 4220;
// Messages de KaraFun ignorés : une ligne au plus par minute dans le journal
// du serveur (chacun reste dans le journal de KaraFun).
const IGNORED_LOG_EVERY_MS = 60000;
// 20 connexions de suite closes aussitôt par AppLeftEvent (environ 10 min) :
// l'URL gardée est peut-être périmée, la page est relue une fois (budgétée,
// après l'essai prévu à la fin d'une limite de KaraFun). Sans ce filet, même
// « Reconnecter » réessaierait la même URL. Si l'URL que donne cette page se
// referme aussi aussitôt, KaraFun reste absent : essais arrêtés, comme pour
// « KaraFun fermé » (sinon le cycle durerait la nuit).
// Après la coupure d'une connexion qui avait tenu, la page est lue dès la
// première connexion close aussitôt : KaraFun a peut-être fini cette session
// et ouvert une autre (fermeture 4220 ou AppLeftEvent, soirées des 2, 3 et 4
// décembre : 2 à 5 min de coupure à réessayer l'URL d'une session vide,
// « Reconnecter » compris). Simple vérification (EMPTY_SESSION_CHECK) : seule
// l'URL que donne la page remplace l'URL gardée ; page « fermé » (KaraFun qui
// redémarre, sa session encore ouverte), refusée ou en panne, l'URL gardée
// est réessayée comme avant, sans relances rapides ni arrêt. Tant que la
// session reste vide, la page est revérifiée 1 min puis 2 min après la
// vérification précédente (KaraFun qui rouvre sa session un peu plus tard,
// ou redémarre) : trois lectures au plus par coupure, aucune une fois les 20
// connexions atteintes (leur relecture suffit), jamais avant l'essai prévu
// après une limite de KaraFun ni avec la dernière page automatique de
// l'heure (gardée pour les autres relances). Si la page redonne une session
// vide, son URL est réessayée (KaraFun peut revenir seul, ou refuser
// l'ancienne URL quand sa Télécommande est relancée).
const APP_LEFT_REDISCOVER = 20;
const EMPTY_SESSION_CHECK = 'session vide après une coupure';
// Attente avant chaque vérification, comptée depuis la précédente (depuis la
// coupure pour la première) ; 15 s seulement après une vérification restée
// sans réponse du site de KaraFun.
const EMPTY_SESSION_CHECKS_MS = [0, 60000, 120000];
const EMPTY_SESSION_RETRY_MS = 15000;
// Page de découverte (https://www.karafun.com/<code>/) : KaraFun ne répond
// qu'aux 20 à 40 premières requêtes de chaque heure pleine depuis une même
// adresse, les deux domaines confondus, puis refuse tout jusqu'à l'heure
// pleine suivante (soirée du 2 octobre). La file en fait au plus 12 par
// heure : 9 pour ses essais automatiques, 3 gardés pour les clics du bar.
const HOUR_MS = 3600000;
const PAGE_LIMIT = 12;
const PAGE_AUTO_LIMIT = 9;
// Après un échec de découverte (réseau coupé, site en panne, page inattendue) :
// 5 s, 15 s, 30 s, 1 min, 2 min, puis le reste du budget automatique réparti
// jusqu'à la fin de l'heure, 5 min au moins : une page toutes les 6 à 7 min
// si la panne dure. Une relance rapide n'est prise que si les essais
// automatiques restants couvrent encore la fin de l'heure avec 7 min d'écart
// au plus : le retour est repéré en 7 min 30 au plus, même juste après un
// démarrage, un nouveau code ou une coupure (sinon les relances rapides
// vident le budget).
// KaraFun fermé ou code changé (page sans télécommande, URL toute neuve
// refusée) : les seules relances rapides, environ 4 min en tout, tant qu'un
// essai automatique est permis tout de suite dans l'heure. Elles couvrent
// KaraFun lancé avec la file (DEMARRER.bat) et prêt un peu après, même après
// une autre panne (la série repart alors de 5 s). Ensuite, plus aucun essai :
// bar fermé, PC de KaraFun éteint, la page n'est plus lue de la nuit ; à
// l'ouverture, « Reconnecter » la relit tout de suite. Une seule série par
// heure pleine tant que KaraFun n'a pas été joint : les clics suivants ne
// lisent que leur page et gardent ainsi le budget de l'heure. Un clic
// pendant la série prend la place de la relance prévue sans l'avancer.
const DISCOVERY_STEPS_MS = [5000, 15000, 30000, 60000, 120000];
const DISCOVERY_SPREAD_MIN_MS = 300000;
const DISCOVERY_COVER_MS = 420000;
// Chez un hébergeur qui compte les lectures (`karafunPages`, lib/hosted.js), les
// bars d'une même adresse se partagent celles que KaraFun accepte : le nombre
// permis dans l'heure vient de lui, et une heure qu'il n'a pas encore écrite en
// permet deux. Une lecture reste pour un clic du bar dès que deux sont permises.
// KaraFun fermé : deux relances, puis l'arrêt et le clic du bar ; une autre
// panne : les mêmes délais, puis 5 min. Une relance sans lecture permise attend
// l'heure pleine, ou que l'hébergeur en donne une de plus (followPages), à qui
// le rapport du bar la demande (pagesReport).
const HOST_UNKNOWN_HOUR_PAGES = 2;
const HOST_STEPS_MS = [30000, 120000];
const HOST_WAIT_REASON = 'KaraFun n’est pas encore relié';
// Un autre code essayé pendant une connexion qui marche, sans lecture permise :
// la demande faite à l'hébergeur tient une minute.
const HOST_CLICK_MS = 60000;
// Même mode seulement : l'URL KCS est aussi gardée sur le disque du bar, à côté
// de l'identité, pour qu'une file relancée rejoigne la session de KaraFun sans
// relire la page. Elle contient un jeton : jamais dans un journal, un rapport ni
// une page. Sans limite d'âge : l'essayer d'abord coûte une connexion, pas une
// lecture, et un code fixe peut la garder valable d'un soir à l'autre.
// Reprise du disque, ou de la soirée d'avant, elle n'a encore rien prouvé
// (`unproven`) : une session vide l'efface tout de suite, et 3 échecs du réseau
// (au lieu de 20) suffisent à relire la page.
const LINK_FAIL_REDISCOVER = 3;
// Serveur sans lecture permise, ou refusé par KaraFun : une page du bar ouverte
// lit à sa place, avec sa propre connexion (pageRequest, takePage, pageAnswer).
// Une seule page à la fois ; muette dix secondes, une autre peut essayer, une
// fois. Ratée, plus aucune demande avant l'heure pleine ou un clic du bar.
const BROWSER_HOSTS = ['www.karafun.com', 'www.karafun.fr'];
const BROWSER_PATIENCE_MS = 10000;
const BROWSER_TURNS = 2;
const BROWSER_REST_MS = 120000;
const BROWSER_LINK_HOSTS = ['.recis.io', '.karafun.com', '.karafun.fr'];
const BROWSER_LINK_MAX = 2048;
// URL KCS gardée en échec 20 fois de suite sans refus de KaraFun (erreur,
// coupure 1006, délai dépassé : le réseau plutôt que l'URL), soit environ
// 9 min : la page est relue une fois pour la vérifier, si le budget le
// permet et hors limite de KaraFun. L'URL n'est remplacée que par celle que
// donne la page, ou oubliée si la page dit le code inconnu (KaraFun fermé) ;
// réseau toujours coupé, page refusée, en panne ou inattendue, elle reste
// gardée et les relances du WebSocket continuent.
const URL_FAIL_REDISCOVER = 20;
// Fermeture du WebSocket par laquelle KaraFun refuse l'URL avant
// l'authentification : session finie (4403, observé la nuit du 2 octobre),
// KaraFun fermé, code changé, 4210 vu une fois. L'URL est alors oubliée. La
// sonde de la télécommande (test/probe-kcs.js) juge ses fermetures de même.
const urlRejected = code => code === 4210 || (code >= 4400 && code <= 4499);
const CLOSED_REASON = 'KaraFun fermé ou code changé';
const LEFT_REASON = 'KaraFun fermé ou télécommande désactivée';
// Gigue : ±15 %, 20 s au plus ; heure pleine suivante : 5 à 60 s après.
const DISCOVERY_JITTER_MAX_MS = 20000;
const HOUR_JITTER_MIN_MS = 5000;
const HOUR_JITTER_SPAN_MS = 55000;
// Retry-After au-delà de 2 h : ignoré (heure pleine suivante à la place),
// pour qu'un en-tête aberrant ne bloque pas toute la soirée.
const RETRY_AFTER_MAX_MS = 2 * HOUR_MS;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
// « Reconnecter » ne coupe pas une connexion qui vient de démarrer.
const RECONNECT_PATIENCE_MS = 15000;
// Réglages de titre (tonalité, tempo, voix) : décrits par le SDK de KaraFun
// Web, pas encore vérifiés sur le KaraFun du bar. Une Error avec le même
// identifiant marque la fonction comme non prise en charge ('refused') ; une
// réponse, ou un état de KaraFun qui montre la valeur envoyée, la confirme
// ('ok'). Un silence de 8 s ne prouve rien (client lent, confirmation par
// l'état seulement) : 'silent', avec un avis, et la fonction reste essayable.
const SETTING_REQUESTS = Object.freeze({ 'remote.PitchRequest': 'pitch', 'remote.TempoRequest': 'tempo',
  'remote.TrackVolumeRequest': 'trackVolume', 'remote.SetQueueItemOptionsRequest': 'queueItemOptions' });
// `addOptions` : réglages dans les options de remote.AddToQueueRequest. Une
// Error à un ajout qui en portait : le titre n'est pas dans KaraFun, le
// serveur le renvoie sans réglages ('add-options-refused').
const SETTING_LABELS = { pitch: ['la tonalité', 'de tonalité'], tempo: ['le tempo', 'de tempo'],
  trackVolume: ['le volume des voix', 'des voix'], queueItemOptions: ['un titre de la file', 'des titres de la file'],
  addOptions: ['un titre à son ajout', 'des titres à leur ajout'] };
const freshSupport = () => ({ pitch: 'unknown', tempo: 'unknown', trackVolume: 'unknown', queueItemOptions: 'unknown',
  addOptions: 'unknown' });
// Demandes dont l'absence de réponse n'est qu'un avertissement : la file
// garde la connexion tant que KaraFun parle (chien de garde du transport).
const SOFT_REQUESTS = new Set([NAME_REQUEST, ...Object.keys(SETTING_REQUESTS)]);
// Ajout à la fin : place au-delà de toute file ; sur Mac, délai pour voir le
// titre dans la file après la réponse de KaraFun. Plus court que l'attente du
// serveur avant « à vérifier » (15 s) ; KaraFun envoie sa file en 12 ms au plus.
const FAR_PLACE = 99999;
const END_ADD_WAIT_MS = 8000;
// Battements de KaraFun : gardés dans le fichier, comptés à l'écran.
const NOISE = new Set(['core.PingRequest', 'core.PingResponse', 'core.TimestampRequest', 'core.TimestampResponse']);
// En-têtes de navigateur ordinaires, comme pour le catalogue.
const DISCOVERY_HEADERS = Object.freeze({
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
});
const CHALLENGE = /cf-chl|challenge-platform|captcha|client challenge|just a moment/i;
// Échecs de découverte : [motif court pour l'état, message pour le diagnostic].
const DISCOVERY_ERRORS = {
  'unknown-code': [CLOSED_REASON,
    () => 'Code KaraFun inconnu ou télécommande fermée : vérifie le code affiché dans KaraFun et que sa télécommande est activée.'],
  refused: ['KaraFun limite les essais',
    status => `Le site KaraFun refuse ce PC (HTTP ${status || '?'}) : KaraFun limite les essais depuis cette connexion, la file réessaiera seule.`],
  http: ['Site KaraFun en panne', status => `Le site KaraFun répond mal (HTTP ${status}) : nouvel essai automatique.`],
  'bad-page': ['Page KaraFun inattendue', () => 'Page de télécommande KaraFun inattendue : nouvel essai automatique.'],
  network: ['Réseau coupé', () => 'Réseau coupé ou site KaraFun injoignable depuis ce PC : vérifie la connexion Internet.'],
  timeout: ['KaraFun trop lent', () => 'Le site KaraFun ne répond pas à temps (10 s) : réseau lent ou coupé.'],
  'no-websocket': ['WebSocket indisponible', () => 'WebSocket indisponible sur ce PC : le kit doit utiliser Node 26.'],
};
// Mode serveur : messages des échecs qui parlent de « ce PC » ou du kit. Motif
// court, délais et nature de l'échec restent ceux de DISCOVERY_ERRORS.
const SERVER_DISCOVERY_MESSAGES = {
  refused: status => `Le site KaraFun refuse le serveur de la file (HTTP ${status || '?'}) : KaraFun limite les essais depuis sa connexion, la file réessaiera seule.`,
  network: () => 'Réseau coupé ou site KaraFun injoignable depuis le serveur de la file : vérifie sa connexion Internet.',
  'no-websocket': () => 'WebSocket indisponible sur le serveur de la file : il faut Node 26.',
};

function duration(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000)), minutes = Math.floor(seconds / 60), rest = seconds % 60;
  if (!minutes) return `${rest} s`;
  return rest ? `${minutes} min ${String(rest).padStart(2, '0')}` : `${minutes} min`;
}

// Heure locale du PC du bar, HH:MM. `up` arrondit à la minute suivante :
// « jusqu’à 19:38 » n'annonce jamais une heure déjà passée.
function clock(at, up = false) {
  const date = new Date(up ? Math.ceil(at / 60000) * 60000 : at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

// En-tête Retry-After : nombre entier de secondes ou date HTTP
// (« Fri, 02 Oct 2026 18:00:00 GMT »). Rend l'heure de fin, ou null s'il est
// absent, illisible, déjà passé (-5, 0, 1.5, date passée) ou démesuré : la
// limite dure alors jusqu'à l'heure pleine suivante.
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;
function retryAfterAt(value, now) {
  const text = String(value ?? '').trim();
  const at = /^\d+$/.test(text) ? now + Number(text) * 1000 : HTTP_DATE.test(text) ? Date.parse(text) : NaN;
  return Number.isFinite(at) && at > now && at - now <= RETRY_AFTER_MAX_MS ? at : null;
}

// Classe une réponse de la page de découverte, sans réseau ni état :
// _discover et tools/diag-karafun.js jugent ainsi la même page de la même
// façon. Ne garde que l'état HTTP, les hôtes et la présence des clés
// attendues : jamais le HTML ni l'URL KCS, qui contiennent un jeton.
function classifyDiscovery(host, response, html) {
  const info = { host };
  info.status = response.status;
  try {
    const finalHost = response.url ? new URL(response.url).hostname : null;
    if (finalHost && finalHost !== info.host) info.finalHost = finalHost;
  } catch { /* adresse finale illisible */ }
  const hasSettings = /\bSettings\s*=/.test(html);
  info.keys = { Settings: hasSettings, kcs_url: /["']?kcs_url["']?\s*:/.test(html) };
  if ([401, 403, 429].includes(response.status) || (!hasSettings && CHALLENGE.test(html))) {
    let retryAfter = null;
    try { retryAfter = response.headers?.get?.('retry-after') ?? null; } catch { /* en-têtes illisibles */ }
    return { ...info, kind: 'refused', retryAfter };
  }
  if ([404, 410].includes(response.status)) return { ...info, kind: 'unknown-code' };
  if (!response.ok) return { ...info, kind: 'http' };
  let settings;
  try { settings = readSettings(html); } catch { return { ...info, kind: 'bad-page' }; }
  if (!settings) return { ...info, kind: 'unknown-code' };
  if (settings.kcs_url) {
    let protocol = null;
    try { protocol = new URL(settings.kcs_url).protocol; } catch { /* adresse illisible */ }
    // Un fragment (#…) est refusé par le WebSocket de Node.
    if (protocol !== 'wss:' || String(settings.kcs_url).includes('#')) return { ...info, kind: 'bad-page' };
  }
  return { ...info, settings };
}

// Pages lues dans l'heure pleine, limite de KaraFun et heure du dernier arrêt
// des essais, gardées dans data/ (sans code ni URL) : relancer la file ne
// remet ni le compteur à zéro ni une nouvelle série de relances rapides.
function readPages(file) {
  if (!file) return null;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
    return { hour: count(saved.hour), used: count(saved.used) ?? 0, auto: count(saved.auto) ?? 0,
      limitUntil: count(saved.limitUntil), limitRetryAt: count(saved.limitRetryAt), stoppedHour: count(saved.stoppedHour) };
  } catch { return null; }
}

// URL KCS gardée sur le disque pour ce code, ou null.
function readLink(file, code) {
  if (!file) return null;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.code !== code || typeof saved.url !== 'string') return null;
    return new URL(saved.url).protocol === 'wss:' && !saved.url.includes('#') ?
      { code, url: saved.url, unproven: true, saved: true } : null;
  } catch { return null; }
}

// URL KCS rendue par un navigateur : le serveur ne doit pouvoir être envoyé que
// chez KaraFun. Rend l'adresse relue, ou null.
function browserLink(value) {
  if (typeof value !== 'string' || value.length > BROWSER_LINK_MAX || value.includes('#')) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  return url.protocol === 'wss:' && !url.port && !url.username && !url.password &&
    BROWSER_LINK_HOSTS.some(end => url.hostname.endsWith(end)) ? url.href : null;
}

const limitMessage = (until, appMode = 'pc') => appMode === 'server' ?
  `KaraFun limite les essais depuis le serveur de la file jusqu’à ${clock(until, true)} : inutile de cliquer, la file réessaiera seule. Un téléphone, en Wi-Fi ou en 4G/5G, n’est pas concerné.` :
  `KaraFun limite les essais depuis cette connexion jusqu’à ${clock(until, true)} : inutile de cliquer, la file réessaiera seule. Un téléphone sur un autre réseau (4G/5G) n’est pas concerné.`;
const BUSY_REASON = 'Trop d’essais auprès de KaraFun cette heure-ci';

class KaraFunBridge extends EventEmitter {
  constructor({ logDir, bases, identityFile = null, log = null, lockOwner = null, budgetFile = null, appMode = 'pc',
    hostPages = null, linkFile = null, browserPages = false } = {}) {
    super();
    this.bases = bases || ['https://www.karafun.com', 'https://www.karafun.fr'];
    this.baseIdx = 0;
    this.logDir = logDir;
    this.log = log;
    this.appMode = appMode === 'server' ? 'server' : 'pc';
    this.code = null;
    this.socket = null;
    this.connected = false;
    this.ready = false;
    this.unreachable = false;
    this.queue = [];
    this.hiddenQueueIds = new Set(); // titres « Hors rotation » (voir _noteHidden)
    this._sent = { items: [], rotation: false };
    this.status = this.permissions = this.preferences = null;
    this.raw = {};
    this.protocol = null;
    // Mode Battle de chaque titre vu dans la file ou sur scène de KaraFun
    // (songId → mode) : celui d'une vraie Battle de KaraFun l'emporte sur
    // celui déduit des voix du titre.
    this.battleMods = new Map();
    this.lastEventAt = 0;
    this.lastError = null;
    this.events = [];
    this.noiseCount = 0;
    this.retryTimer = null;
    this.retryAt = null;
    this.random = Math.random;
    this.identityNotice = null;
    this.identityLock = identityFile && lockOwner ? lockIdentity(identityFile, lockOwner) : null;
    if (this.identityLock && !this.identityLock.ok) {
      const { port } = this.identityLock.holder;
      this.identityNotice = `Une autre File karaoké tourne déjà depuis ce dossier${port ? ` (port ${port})` : ''} : celle-ci prend un nom KaraFun provisoire pour ne pas lui voler le sien. Ferme l’une des deux.`;
      identityFile = null;
      linkFile = null;
    }
    this.identityFile = identityFile;
    const identity = loadIdentity(identityFile);
    this.loginSuffix = identity.suffix || randomInt(1000, 10000);
    this._device = identity.device;
    this._ownDevice = false; // appareil repris à neuf après une fermeture SAME_DEVICE
    this._saveIdentity();
    this.permissionWarning = null;
    this.bestPermissions = null;
    // Droits des invités de la télécommande vus quand la file n'était pas
    // administrateur : { rights: [libellés], seenAt }, ou null.
    this.guestRights = null;
    this.settingsSupport = freshSupport();
    this.settingsNotices = {}; // un avis par fonction, le plus récent en dernier
    this._settingsProbe = {};  // dernière valeur envoyée en direct, à confirmer par l'état de KaraFun
    this._optionAdds = new Map(); // identifiant KCS → ajout avec réglages sans réponse
    this._battleModes = new Map(); // identifiant KCS → passage d'un titre en mode Battle sans réponse
    this._endAdds = new Set(); // ajouts à la fin, pas encore vus dans la file (_checkEndAdds)
    this._removals = new Set(); // retraits demandés, sans verdict (remove)
    this.observedDefaults = {}; // chœurs d'un titre chargé sans réglage (voir _observeDefaults)
    this._backingChanged = false;
    this.provisionalDefaults = false; // chœurs relevés après un titre vu déjà en lecture, pas encore confirmés
    // Chœurs transmis d'un titre vu pour la première fois déjà en lecture, ou
    // d'avant une session perdue ou ce pont : inconnus au départ (application
    // relancée entre deux titres, KaraFun qui garde un réglage en direct).
    this._carriedUnseen = true;
    this._observedFor = null;
    this._observedBacking = null; // chœurs du premier état vu du titre `_observedFor`
    this._lastBacking = null; // chœurs du dernier état du titre `_observedFor`
    this._loadingSeen = new Set(); // titres vus annoncés ou se charger (états 1 à 3)
    this._loadedId = null; // dernier titre vu chargé (états 2 et 3)
    this._stageId = null; // dernier titre sur scène dans cette connexion
    this._doubt = null; // titre annoncé en lecture sans avoir été chargé (_startInDoubt)
    this._ignored = { count: 0, loggedAt: null }; // messages de KaraFun ignorés (_ignoredMessage)
    // Nom du dernier message de KaraFun illisible, par sorte : la page du bar
    // l'affiche jusqu'à la prochaine file ou au prochain état lisibles.
    this._unreadable = { queue: null, status: null };
    // Numéro de la session KCS (voir _forgetSession) et celui de la session
    // qui a donné `status` : le serveur ne confond pas deux sessions.
    this.kcsSession = 0;
    this.statusSession = 0;
    this.nameConflictSince = null;
    this.nameConflictTries = 0;
    this._generation = 0;
    this._attempt = 0;
    this._tries = 0;
    this._failures = 0;
    this._phase = 'idle';
    this._phaseSince = Date.now();
    this._retryReason = null;
    this._lastLoggedRetry = null;
    this._startedAt = null;
    this._link = {};
    this._fresh = { queue: false, status: false };
    // Découverte : pages lues pendant l'heure pleine en cours (toutes, et
    // celles des essais automatiques), limite posée par un refus de KaraFun,
    // URL KCS de la dernière découverte réussie. Cette URL contient un jeton :
    // elle reste en mémoire ; seul le mode hébergé l'écrit, dans `linkFile`
    // (readLink). Le compteur et la limite, sans secret, sont gardés
    // dans `budgetFile` pour survivre à un redémarrage.
    this.budgetFile = budgetFile;
    this.linkFile = linkFile;
    // Lectures permises par l'hébergeur : fonction qui rend { hour, max, until }
    // ou null (il ne compte pas : 12 et 9).
    this._hostPages = typeof hostPages === 'function' ? hostPages : () => null;
    this._hostSeen = null;     // dernier nombre permis vu, { hour, max }
    this._pageGranted = false; // une lecture de plus donnée à une file qui attendait
    this._pageWait = false;    // le prochain essai lit la page…
    this._pageDue = 0;         // …et se ferait à ce moment si une lecture était permise
    this._pageFrom = 0;        // …ou à celui-ci par une page du bar, que la limite du serveur ne vise pas
    this._browserPages = browserPages;
    this._request = null;      // lecture demandée à une page du bar : { id, code, at, takenAt, turn }
    this._requestId = randomInt(1, 1e9);
    this._browserNext = 0;     // aucune demande avant ce moment
    this._browserReads = { hour: null, read: 0, failed: 0 };
    this._viaBrowser = false;  // dernière page lue par une page du bar
    this._checkWanted = false; // l'URL gardée serait vérifiée si une lecture était permise
    this._asked = null;        // connexion demandée ('click' du bar, 'start'), pas encore obtenue
    this._codeClickAt = null;  // autre code refusé faute de lecture permise
    this._pages = { hour: null, used: 0, auto: 0 };
    this._limit = null;
    this._window = null;
    this._kcs = null;
    this._socketFailures = 0;
    this._discoveryFailures = 0;
    this._urlFailures = 0;
    this._left = false; // KaraFun parti (AppLeftEvent ou fermeture 4220), pas encore revenu pour de bon
    this._trialTimer = null; // attente LEFT_TRIAL_MS en cours
    this._appLeftStreak = 0;
    // Page déjà relue après une série d'AppLeftEvent, sans connexion qui tienne depuis.
    this._appLeftChecked = false;
    // Vérifications de l'URL gardée depuis la coupure d'une connexion qui
    // avait tenu (EMPTY_SESSION_CHECKS_MS) : null, ou { step : vérifications
    // faites, at : moment permis pour la suivante }.
    this._emptyCheck = null;
    this._retryKind = null;
    // Heure pleine du dernier arrêt des essais (KaraFun fermé), oubliée dès
    // que KaraFun est joint : pas de nouvelle série de relances rapides avant.
    this._stoppedHour = null;
    if (this.identityNotice) this._log(`KaraFun : ${this.identityNotice}`);
    this._restorePages();
  }

  // Programme relancé dans la même heure pleine : pages déjà lues, limite
  // de KaraFun (une limite au-delà de 2 h est ignorée) et arrêt des essais
  // repris du fichier. Des redémarrages répétés ne relancent pas une série de
  // relances rapides chacun : les pages gardées pour le bar restent libres.
  _restorePages(now = Date.now()) {
    const saved = readPages(this.budgetFile);
    if (!saved) return;
    if (saved.hour === Math.floor(now / HOUR_MS)) this._pages = { hour: saved.hour, used: saved.used, auto: saved.auto };
    if (saved.stoppedHour === Math.floor(now / HOUR_MS)) this._stoppedHour = saved.stoppedHour;
    if (saved.limitUntil > now && saved.limitUntil - now <= RETRY_AFTER_MAX_MS) {
      this._limit = { until: saved.limitUntil, retryAt: Math.max(saved.limitRetryAt ?? 0, saved.limitUntil) };
    }
    if (!this._pages.used && !this._limit) return;
    this._record('info', 'budget-repris', { pages: { used: this._pages.used, limit: this._pageRules(now).max },
      ...(this._limit ? { limitedUntil: new Date(this._limit.until).toISOString() } : {}) });
    this._log(`KaraFun : page déjà lue ${this._pages.used}/${this._pageRules(now).max} fois cette heure avant le redémarrage${this._limit ? ` ; KaraFun limite les essais jusqu’à ${clock(this._limit.until, true)}` : ''}${this._stoppedHour != null ? ' ; essais déjà arrêtés cette heure (KaraFun fermé)' : ''}.`);
  }

  _savePages(now = Date.now()) {
    if (!this.budgetFile) return;
    const pages = this._pageBudget(now), limit = this._limit;
    writeJson(this.budgetFile, { hour: pages.hour, used: pages.used, auto: pages.auto,
      limitUntil: limit ? limit.until : null, limitRetryAt: limit ? limit.retryAt : null, stoppedHour: this._stoppedHour });
  }

  get base() { return this.bases[this.baseIdx % this.bases.length]; }
  _isLocal() { return LOCAL_HOSTS.includes(new URL(this.base).hostname); }

  // Pages de découverte de l'heure pleine en cours (les deux domaines) :
  // `used` toutes, `auto` celles des essais automatiques.
  _pageBudget(now = Date.now()) {
    const hour = Math.floor(now / HOUR_MS);
    if (this._pages.hour !== hour) this._pages = { hour, used: 0, auto: 0 };
    return this._pages;
  }

  // Pages permises dans l'heure : toutes, et celles des essais automatiques.
  _pageRules(now = Date.now()) {
    const host = this._hostPages();
    if (!host) return { max: PAGE_LIMIT, auto: PAGE_AUTO_LIMIT };
    const max = host.hour === Math.floor(now / HOUR_MS) * HOUR_MS ? host.max : HOST_UNKNOWN_HOUR_PAGES;
    return { max, auto: max >= 2 && !this._pageGranted ? max - 1 : max };
  }

  // Essais automatiques encore permis cette heure : 9 au plus, sans jamais
  // dépasser les 12 pages au total. Les clics du bar, le démarrage et un
  // nouveau code prennent d'abord les 3 pages gardées pour eux. Chez un
  // hébergeur, voir HOST_UNKNOWN_HOUR_PAGES ; une lecture donnée à une file
  // qui attendait sert à son essai automatique.
  _autoLeft(now = Date.now()) {
    const pages = this._pageBudget(now), { max, auto } = this._pageRules(now);
    return Math.max(0, Math.min(this._pageGranted ? max : auto - pages.auto, max - pages.used));
  }

  _canReadPage(byBar, now = Date.now()) {
    return byBar ? this._pageBudget(now).used < this._pageRules(now).max : this._autoLeft(now) > 0;
  }

  // Vérification automatique de l'URL gardée par la page : jamais avant
  // l'essai prévu après une limite de KaraFun (l'URL reste réessayée), et
  // `reserve` pages automatiques de l'heure laissées aux autres relances (chez
  // un hébergeur, aucune : il en donne une de plus à qui en demande).
  _canCheckPage(reserve = 0, now = Date.now()) {
    const host = !!this._hostPages();
    const allowed = !this._limitPending(now) && this._autoLeft(now) > (host ? 0 : reserve);
    this._checkWanted = !allowed && (this._browserPages || (host && !this._limitPending(now)));
    return allowed;
  }

  // ---------------------------------------------------------------- hébergeur
  // Refus de KaraFun reçu par un autre bar de la même adresse : comme un refus
  // reçu ici. Essai 5 à 60 s après, pas tous les bars à la fois.
  _followHostLimit(now = Date.now()) {
    const until = this._hostPages()?.until;
    if (!until || until <= now || until - now > RETRY_AFTER_MAX_MS || this._limit?.until >= until) return;
    this._limit = { until, retryAt: until + HOUR_JITTER_MIN_MS + Math.round(HOUR_JITTER_SPAN_MS * this.random()) };
    this._savePages(now);
    this._log(`KaraFun : essais limités jusqu’à ${clock(until, true)}.`);
  }

  // Appelé toutes les 2 s (server.js) : le nombre permis a pu changer. Une
  // lecture de plus alors que la file en attendait une : elle lit tout de
  // suite, ou à la fin du délai normal de sa relance.
  followPages(now = Date.now()) {
    if (!this._hostPages()) { this._hostSeen = null; this._pageGranted = false; return; }
    if (this.ready) this._keepLink();
    this._followHostLimit(now);
    const hour = Math.floor(now / HOUR_MS), seen = this._hostSeen;
    // Tout début d'heure : le compte de KaraFun n'est peut-être pas remis à zéro.
    if (now - hour * HOUR_MS < HOUR_JITTER_MIN_MS) return;
    if (seen?.hour !== hour) this._pageGranted = false;
    this._hostSeen = { hour, max: this._pageRules(now).max };
    if (seen?.hour === hour && this._hostSeen.max > seen.max && (this._pageHeld() || this._checkHeld(now))) this._pageGranted = true;
    if (this._phase !== 'retry') return;
    const limit = this._limitActive(now);
    if (limit) {
      if (!this._pageWait || this.retryAt >= limit.until) return;
      // Vérification d'une URL gardée : elle est réessayée en attendant.
      if (this._kcs) { this._kcs.check = false; this._retry(LEFT_REASON); }
      else this._retry(DISCOVERY_ERRORS.refused[0], { mode: 'page', kind: 'limited' });
    } else if (this._pageGranted && this._autoLeft(now) > 0) {
      // Vérification de l'URL gardée : la connexion est refaite d'abord, et lit
      // la page si la session est toujours vide.
      if (this._checkWanted) { this._checkWanted = false; this._open(); }
      else if (this._pageHeld()) {
        this._schedule(Math.max(now, this._pageDue), now);
        this.emit('change');
      }
    }
  }

  // La file voudrait lire la page et n'en a plus le droit (hors refus de KaraFun).
  _pageBlocked(now = Date.now()) {
    if (this._limitActive(now) || this._canReadPage(false, now)) return false;
    return (this._phase === 'retry' && this._pageWait) || this._checkHeld(now) || this._codeAsked(now);
  }
  // Prochain essai repoussé faute de lecture permise.
  _pageHeld() { return this._phase === 'retry' && this._pageWait && this.retryAt > this._pageDue; }
  // Vérification de l'URL gardée due, sans connexion revenue d'elle-même.
  _checkHeld(now) {
    return this._checkWanted && !(this.connected && this._link.provenAt != null && now - this._link.provenAt >= LINK_STABLE_MS);
  }
  _codeAsked(now) { return this._codeClickAt != null && now - this._codeClickAt < HOST_CLICK_MS; }

  // ------------------------------------------------- lecture par une page du bar
  _browserCount(now) {
    const hour = Math.floor(now / HOUR_MS);
    if (this._browserReads.hour !== hour) this._browserReads = { hour, read: 0, failed: 0 };
    return this._browserReads;
  }
  // La file voudrait lire maintenant, et son serveur n'en a pas le droit.
  _browserWanted(now) {
    if (!this._browserPages || !this.code || this._isLocal() || now < this._browserNext) return false;
    const { read, failed } = this._browserCount(now);
    if (read + failed >= PAGE_LIMIT || (!this._limitActive(now) && this._canReadPage(false, now))) return false;
    return (this._phase === 'retry' && this._pageWait && now >= this._pageFrom) || this._checkHeld(now);
  }
  _browserBusy(now) { return !!this._request && now - (this._request.takenAt ?? this._request.at) < BROWSER_PATIENCE_MS; }
  _browserFailed(now, why) {
    this._browserCount(now).failed++;
    this._viaBrowser = false;
    this._log(`KaraFun : la page du bar n’a pas pu lire KaraFun (${why}).`);
  }
  // Demande à montrer aux pages du bar : { id, code }, ou null.
  pageRequest(now = Date.now()) {
    let request = this._request;
    if (!this._browserWanted(now) || (request && request.code !== this.code)) request = null;
    if (request?.takenAt != null && now - request.takenAt >= BROWSER_PATIENCE_MS) {
      this._browserFailed(now, 'sans réponse');
      if (request.turn >= BROWSER_TURNS) this._browserNext = this._nextWindow(now);
      request = request.turn < BROWSER_TURNS ? { id: ++this._requestId, code: this.code, at: now, takenAt: null, turn: request.turn + 1 } : null;
    } else if (!request && this._browserWanted(now)) request = { id: ++this._requestId, code: this.code, at: now, takenAt: null, turn: 1 };
    this._request = request;
    return request && request.takenAt == null ? { id: request.id, code: request.code } : null;
  }
  // Une page prend la demande : les autres ne lisent pas.
  takePage(id, now = Date.now()) {
    if (this.pageRequest(now)?.id !== id) return false;
    this._request.takenAt = now;
    return true;
  }
  // Ce que cette page a lu (`html`), ou rien. Jugé comme une page lue ici ;
  // false : la demande n'est plus en cours, rien n'est fait.
  pageAnswer({ id, host, status, html } = {}, now = Date.now()) {
    const request = this._request;
    if (request?.id !== id || request.takenAt == null || now - request.takenAt >= BROWSER_PATIENCE_MS ||
      request.code !== this.code || !this._browserWanted(now)) return false;
    this._request = null;
    const read = BROWSER_HOSTS.includes(host) && Number.isInteger(status) && typeof html === 'string';
    const found = read ? classifyDiscovery(host, { status, ok: status >= 200 && status < 300 }, html) : { kind: 'network' };
    const url = found.settings && browserLink(found.settings.kcs_url), checking = this._checkHeld(now);
    if (url || found.kind === 'unknown-code') {
      this._browserCount(now).read++;
      this._viaBrowser = true;
      this._checkWanted = false;
      this._browserNext = url || checking ? now + BROWSER_REST_MS : 0;
      if (url) this._open({ link: { host, url } });
      // Session vide vérifiée : comme une lecture d'ici, l'URL gardée est réessayée.
      else if (!checking) this._discoveryFailed(found);
      return true;
    }
    this._browserFailed(now, found.settings ? 'lien inattendu' : found.kind);
    this._browserNext = this._nextWindow(now);
    this.emit('change');
    return true;
  }

  // Pour le rapport à l'hébergeur (docs/MODE-HEBERGE.md). `evening` : une soirée
  // est ouverte chez lui. Ni code ni URL.
  pagesReport({ evening = false, now = Date.now() } = {}) {
    const pages = this._pageBudget(now), limit = this._limitActive(now);
    const first = this._asked === 'click' || this._codeAsked(now) || (evening && this._asked === 'start');
    const { read, failed } = this._browserCount(now);
    return { hour: pages.hour * HOUR_MS, used: pages.used, refusedUntil: limit ? limit.until : null, browser: { read, failed },
      wants: !this._pageBlocked(now) ? null : first ? 'first' : 'retry' };
  }

  // URL KCS de la connexion en cours, gardée sur le disque.
  _keepLink() {
    const kcs = this._kcs;
    if (!this.linkFile || !kcs || kcs.saved || kcs.code !== this.code || !this._hostPages()) return;
    kcs.saved = true; // disque plein : la page sera relue au prochain démarrage
    writeJson(this.linkFile, { code: kcs.code, url: kcs.url });
  }

  // Elle ne sert plus : refusée, autre code, ou KaraFun déconnecté par le bar.
  forgetLink() {
    if (this._kcs) this._kcs.saved = false;
    if (!this.linkFile) return;
    try { fs.unlinkSync(this.linkFile); } catch { /* aucune gardée */ }
  }

  _storedLink(code) { return this.code == null && this._hostPages() ? readLink(this.linkFile, code) : null; }

  // Une page de plus. Le fichier est relu d'abord : une autre File karaoké
  // du même dossier (même connexion Internet) a pu en lire aussi.
  _countPage(byBar, now = Date.now()) {
    const pages = this._pageBudget(now), saved = readPages(this.budgetFile);
    if (saved?.hour === pages.hour) { pages.used = Math.max(pages.used, saved.used); pages.auto = Math.max(pages.auto, saved.auto); }
    pages.used++;
    if (!byBar) pages.auto++;
    this._pageGranted = this._checkWanted = this._viaBrowser = false;
    this._codeClickAt = null;
    this._savePages(now);
  }

  // Heure pleine suivante plus une gigue tirée une fois pour cette heure.
  _nextWindow(now) {
    const hour = Math.floor(now / HOUR_MS) + 1;
    if (this._window?.hour !== hour) {
      this._window = { hour, at: hour * HOUR_MS + HOUR_JITTER_MIN_MS + Math.round(HOUR_JITTER_SPAN_MS * this.random()) };
    }
    return this._window.at;
  }

  _limitActive(now = Date.now()) {
    return this._limit && now < this._limit.until ? this._limit : null;
  }

  // Limite encore due par une vérification de l'URL gardée : jusqu'à l'essai
  // automatique prévu après elle (heure pleine plus la gigue, comme dans
  // _pageGate), pas seulement jusqu'à l'heure pleine.
  _limitPending(now = Date.now()) {
    const limit = this._limit;
    return !!limit && now < Math.max(limit.until, limit.retryAt ?? 0);
  }

  // Refus de KaraFun : rien avant l'heure donnée par Retry-After, sinon avant
  // l'heure pleine qui suit le DÉPART de la requête (`sentAt`), essai
  // automatique 5 à 60 s après. Un refus parti à 19:59:59 et reçu à 20:00:00
  // vise le quota de 19 h, déjà remis à zéro : la limite est alors levée.
  _setLimit(retryAfter, now = Date.now(), sentAt = now) {
    const until = retryAfterAt(retryAfter, now);
    this._limit = until == null ? { until: (Math.floor(sentAt / HOUR_MS) + 1) * HOUR_MS, retryAt: this._nextWindow(sentAt) } :
      { until, retryAt: until };
    this._savePages(now);
  }

  // Premier moment permis pour un essai automatique de la page, à partir de `at`.
  _pageGate(at, now = Date.now()) {
    this._pageFrom = at;
    const limit = this._limitActive(now);
    if (limit) at = Math.max(at, limit.retryAt);
    this._pageDue = at;
    if (Math.floor(at / HOUR_MS) === this._pageBudget(now).hour && this._autoLeft(now) <= 0) at = this._nextWindow(now);
    return at;
  }

  // Prochain essai automatique après un échec de découverte. Relance rapide
  // seulement si, après elle, les essais restants couvrent encore la fin de
  // l'heure avec 7 min d'écart au plus ; sinon le budget restant est réparti
  // jusqu'à l'heure pleine suivante, 5 min d'écart au moins. `closed`
  // (KaraFun fermé ou code changé) : relance rapide seulement, si un essai
  // automatique est permis tout de suite et si aucune série ne s'est déjà
  // arrêtée cette heure ; sinon null, plus aucun essai.
  _discoveryAt(now, closed = false) {
    const step = this._discoveryFailures;
    const left = this._autoLeft(now);
    if (this._hostPages()) {
      if (closed && (step >= HOST_STEPS_MS.length || (this._limitActive(now) && !this._viaBrowser) ||
        (!step && this._stoppedHour === Math.floor(now / HOUR_MS)))) return null;
      const delay = HOST_STEPS_MS[step] ?? DISCOVERY_SPREAD_MIN_MS;
      return this._pageGate(now + Math.round(delay * (0.95 + 0.1 * this.random())), now);
    }
    if (closed && (step >= DISCOVERY_STEPS_MS.length || ((left <= 0 || this._limitActive(now)) && !this._viaBrowser) ||
      (!step && this._stoppedHour === Math.floor(now / HOUR_MS)))) return null;
    if (left <= 0 && !closed) return this._pageGate(now, now);
    const rest = this._nextWindow(now) - now;
    const fast = closed || (step < DISCOVERY_STEPS_MS.length && left * DISCOVERY_COVER_MS >= rest - DISCOVERY_STEPS_MS[step]);
    const delay = fast ? DISCOVERY_STEPS_MS[step] : Math.max(DISCOVERY_SPREAD_MIN_MS, rest / (left + 1));
    const spread = step ? Math.min(DISCOVERY_JITTER_MAX_MS, 0.15 * delay) : 0;
    let at = now + Math.round(delay - spread + 2 * spread * this.random());
    if (!fast) at = Math.max(at, now + DISCOVERY_SPREAD_MIN_MS);
    return this._pageGate(at, now);
  }

  // `code` : code de fermeture du WebSocket ; `cause` : raison de l'oubli.
  _forgetKcs(code = null, cause = code == null ? 'erreur ou délai dépassé' : 'fermeture') {
    if (!this._kcs) return;
    this.forgetLink();
    this._kcs = null;
    this._record('info', 'url-kcs-oubliee', { code, cause });
  }
  get username() { return `FileKaraoke-${this.loginSuffix}`; }

  _log(message) {
    try { this.log?.(message); } catch { /* journal best-effort */ }
  }

  _setPhase(phase) {
    if (phase === this._phase) return;
    const previous = this._phase;
    this._phase = phase;
    this._phaseSince = Date.now();
    if (phase === 'ready') {
      this._resetTries = true;
      const took = this._startedAt == null ? '' : ` en ${duration(Date.now() - this._startedAt)}`;
      this._log(`KaraFun : prêt, file et lecture reçues${took} (essai ${this._tries}, ${this.username}).`);
      this._record('info', 'pret', { essai: this._tries, from: previous });
      this._failures = 0;
      this._lastLoggedRetry = null;
      this._startedAt = null;
      if (this._stoppedHour != null) { this._stoppedHour = null; this._savePages(); }
    }
  }

  _saveIdentity() {
    if (this.identityFile) writeJson(this.identityFile, { suffix: this.loginSuffix, device: this._device });
  }

  // KaraFun donne déjà tous ses droits à un participant sans nom : l'ancien nom
  // n'apporte rien. Une fois par connexion : KaraFun peut refuser aussi le suivant.
  _nameIsFree() {
    const { rights, namedAt, renamed } = this._link;
    return !renamed && namedAt == null && !!rights && ADMIN_RIGHTS.every(([key]) => rights.values[key] === true);
  }

  // Autre nom pris, et KaraFun accepte de nouveau les commandes : l'avis n'a plus d'objet.
  _dropIdentityNotice() {
    const rights = this._link.rights?.values;
    if (!this._noticeEnds || !rights || this.rightsPending || rights.addToQueue !== true || rights.managePlayback !== true) return;
    this.identityNotice = null;
    this._noticeEnds = false;
  }

  // Dernier recours : KaraFun refuse durablement le nom habituel, tenu par un
  // autre appareil. On attend environ deux minutes avant de changer de nom,
  // sauf si le bar le demande (`why` : 'bar') ou si une autre File karaoké est
  // le même appareil ('copy', SAME_DEVICE) : celle-ci en devient un autre.
  // 'free' : le nom n'apportait rien, rien à dire au bar.
  // Le bar peut fermer l'avis ; il revient à un nouveau changement de nom.
  _changeIdentity(why = 'taken') {
    const previous = this.username;
    this.loginSuffix = randomInt(1000, 10000);
    if (why === 'copy') { this._device = null; this._ownDevice = true; }
    this._saveIdentity();
    this._link.renamed = true;
    this._noticeEnds = why !== 'copy';
    this.identityNotice = why === 'free' ? null : why === 'bar' ?
      `À ta demande, la file s’appelle maintenant ${this.username} (au lieu de ${previous}). Donne-lui les droits d’administrateur dans les participants de la télécommande KaraFun.` :
      why === 'copy' ?
      `Une autre File karaoké est connectée à KaraFun avec le même nom ${previous} (dossier copié ?) : celle-ci s’appelle maintenant ${this.username}. Ferme celle qui ne sert pas, ou donne aussi à ce nom les droits d’administrateur dans KaraFun.` :
      `KaraFun gardait encore l’ancienne connexion ${previous} : la file s’appelle maintenant ${this.username}. Si l’envoi de titres échoue, redonne-lui les droits d’administrateur dans KaraFun.`;
    this._record('info', 'identity-changed', { previous, next: this.username, byBar: why === 'bar', ...(why === 'copy' ? { copy: true } : {}) });
    this._log(`KaraFun : nom changé ${previous} → ${this.username} (${why === 'bar' ? 'demande du bar' : why === 'copy' ? 'autre File karaoké sur le même appareil' :
      why === 'free' ? 'nom encore pris, dont aucun droit ne dépend' : `nom encore pris après ${duration(Date.now() - (this.nameConflictSince ?? Date.now()))}`}).`);
    this.nameConflictSince = null;
    this.nameConflictTries = 0;
  }

  dismissIdentityNotice() { this.identityNotice = null; this.emit('change'); }

  // Bouton du bar « Prendre un autre nom maintenant » : sans attendre la fin
  // des deux minutes. Refusé si le nom actuel fonctionne.
  forceNewName() {
    if (this.ready && this.nameConflictSince == null) throw new Error(`Le nom ${this.username} fonctionne : rien à changer.`);
    this._changeIdentity('bar');
    if (this.connected && this._link.authenticated) this._link.askName();
    this.emit('change');
  }

  releaseIdentity() { this.identityLock?.release(); }

  // KaraFun envoie sa file et la lecture avant de répondre au nom demandé, et
  // tant qu'il ne l'a pas accepté il répond à toute commande « You need to set
  // your username to perform this action » : la file suit la scène (`ready`),
  // mais n'envoie rien (_checkCommands ; server.js, sendStop et commandsHeld).
  get awaitingName() { return this._link.awaitingName === true; }

  // Nom refusé car encore pris : même nom redemandé, puis autre nom.
  _nameUsed(ask) {
    if (this.nameConflictSince == null) {
      this.nameConflictSince = Date.now();
      this.nameConflictTries = 0;
      this._record('info', 'name-conflict', { username: this.username });
      this._log(`KaraFun : le nom ${this.username} est encore pris par une ancienne connexion ; même nom redemandé toutes les 4 s, autre nom dans ${duration(NAME_SWITCH_MS)} si besoin.`);
    }
    this.nameConflictTries++;
    this._setPhase('waiting-name');
    if (this._nameIsFree()) { this._freeName(ask); return; }
    this._askNameAgain(ask, NAME_RETRY_MS);
  }

  _freeName(ask) {
    this._changeIdentity('free');
    ask(0);
    this.emit('change');
  }

  // Suite d'un refus, ou de 8 s de silence pendant un conflit.
  _askNameAgain(ask, delay) {
    if (Date.now() - this.nameConflictSince >= NAME_SWITCH_MS) {
      this._changeIdentity();
      ask(0);
    } else {
      this.lastError = `KaraFun garde encore l’ancienne connexion de ${this.username} ; nouvel essai dans quelques secondes.`;
      ask(delay);
    }
    this.emit('change');
  }

  _nameAccepted() {
    this._link.awaitingName = false;
    this._link.namedAt ??= Date.now();
    this.lastError = null;
    if (!this._link.nameAccepted) {
      this._link.nameAccepted = true;
      this._log(`KaraFun : nom ${this.username} accepté.`);
    }
    if (this.nameConflictSince != null) {
      this._log(`KaraFun : conflit de nom terminé après ${duration(Date.now() - this.nameConflictSince)} (${this.nameConflictTries} refus).`);
      this._record('info', 'name-conflict-end', { username: this.username, tries: this.nameConflictTries });
      this.nameConflictSince = null;
      this.nameConflictTries = 0;
    }
    this._setPhase(this.ready ? 'ready' : 'waiting-data');
    this.emit('change');
    // Droits envoyés avant ce nom, et pas renvoyés depuis : ce sont les siens.
    if (this._noticeEnds) setTimeout(() => { this._dropIdentityNotice(); this.emit('change'); }, SETTINGS_SETTLE_MS).unref?.();
  }

  _checkPermissions(permissions) {
    const now = Object.fromEntries(IMPORTANT_PERMISSIONS.map(([key, read]) => [key, read(permissions)]));
    const lost = IMPORTANT_PERMISSIONS.filter(([key]) => this.bestPermissions?.[key] && !now[key]);
    this.permissionWarning = lost.length ?
      `KaraFun ne donne plus à ${this.username} : ${lost.map(([, , label]) => label).join(', ')}. Redonne-lui les droits d’administrateur dans les participants de la télécommande KaraFun.` : null;
    this.bestPermissions = Object.fromEntries(IMPORTANT_PERMISSIONS.map(([key]) =>
      [key, !!(now[key] || this.bestPermissions?.[key])]));
  }

  // ---------------------------------------------------------------- réglages de KaraFun
  // Droits et préférences reçus sur cette connexion (`_link`), pour les alertes
  // de réglage. `rotated` : droits reçus pendant la « Rotation des chanteurs »
  // (ou juste avant l'annonce qu'elle est activée) ; ils ne disent rien des
  // invités, même une fois la rotation coupée, tant que KaraFun ne les a pas
  // renvoyés.
  _noteRights(permissions, now = Date.now()) {
    this.guestRights = this._guestRightsAt(now);
    const values = permissions || {}, before = this._link.rights, rotated = this._link.rotation === true;
    // Mêmes droits renvoyés : leur lecture reste posée, l'alerte ne clignote pas.
    const same = before?.rotated === rotated && [...ADMIN_RIGHTS, ...GUEST_RIGHTS].every(([key]) => before.values[key] === values[key]);
    this._link.rights = { values, at: same ? before.at : now, rotated };
  }

  _notePreferences(preferences, now = Date.now()) {
    this.guestRights = this._guestRightsAt(now);
    const link = this._link, flag = value => (typeof value === 'boolean' ? value : null);
    link.rotation = flag(preferences?.singerRotation);
    link.askOptions = flag(preferences?.askOptions);
    // Premières préférences de la connexion : sa file, reçue juste avant, en tenait déjà compte.
    if (!link.preferences) this._sent.rotation = link.rotation === true;
    link.preferences = true;
    // Droits tout juste reçus quand la rotation s'arrête : envoyés avec elle.
    if (link.rights) link.rights.rotated = link.rotation === true || (link.rights.rotated && now - link.rights.at >= SETTINGS_SETTLE_MS);
  }

  // Droits reçus avant que KaraFun ait accepté le nom de la file : ceux d'un
  // participant sans nom, ni les siens, ni un relevé des invités. Les siens
  // suivent le nom de peu ; sans nouvel envoi, ce sont les mêmes.
  _namelessRights(now) {
    const { rights, namedAt } = this._link;
    return this.awaitingName || (namedAt != null && rights?.at <= namedAt && now - namedAt < SETTINGS_SETTLE_MS);
  }
  get rightsPending() { return this._namelessRights(Date.now()); }

  // La file est-elle administrateur dans KaraFun ? null : ses droits ne le disent pas.
  _isAdmin(now) {
    const { rights, rotation } = this._link;
    if (!rights) return null;
    const refused = ADMIN_RIGHTS.filter(([key]) => rights.values[key] === false);
    if (refused.some(([key]) => key !== 'manageQueue')) return false;
    if (refused.length) return rotation === false && !rights.rotated && now - rights.at >= SETTINGS_SETTLE_MS ? false : null;
    return ADMIN_RIGHTS.every(([key]) => rights.values[key] === true) ? true : null;
  }

  // Les droits reçus sont ceux des invités : la file n'est pas administrateur,
  // et la rotation n'y change rien.
  _seesGuestRights(now) {
    const { rights, rotation } = this._link;
    return this._isAdmin(now) === false && !this._namelessRights(now) && !rights.rotated && rotation !== true && now - rights.at >= SETTINGS_SETTLE_MS;
  }

  // Droits que les invités ont encore. Devenue administrateur, la file ne les
  // voit plus : le dernier relevé reste (avec son heure) jusqu'à un relevé sans
  // droit ouvert ou un autre code.
  _guestRightsAt(now) {
    if (!this._seesGuestRights(now)) return this.guestRights;
    const { rights } = this._link;
    const open = GUEST_RIGHTS.filter(([key]) => rights.values[key] === true).map(([, label]) => label);
    if (!open.length) return null;
    return open.join() === this.guestRights?.rights.join() ? this.guestRights : { rights: open, seenAt: rights.at };
  }

  // Réglages de KaraFun à corriger (fiche de GUIDE-BAR.md), le plus grave
  // d'abord, d'après les seules valeurs reçues. null : pas encore connus.
  settingsIssues(now = Date.now()) {
    const { rights, rotation, askOptions, preferences } = this._link;
    if (!this.ready || !rights || this._namelessRights(now)) return null;
    const admin = this._isAdmin(now);
    if (((admin == null && rotation !== true) || !preferences) && now - rights.at < SETTINGS_SETTLE_MS) return null;
    const guests = this._guestRightsAt(now);
    return [
      rotation === true && { key: 'rotation' },
      admin === false && { key: 'admin', refused: ADMIN_RIGHTS.filter(([key]) => rights.values[key] === false &&
        !(key === 'manageQueue' && (rights.rotated || rotation === true))).map(([, label]) => label) },
      guests && { key: 'guests', ...guests, hidden: !this._seesGuestRights(now) },
      askOptions === false && { key: 'askOptions' },
    ].filter(Boolean);
  }

  // « Rotation des chanteurs » activée en pleine soirée : les titres qui
  // attendaient passent « Hors rotation » et sortent de la file que KaraFun
  // envoie, sans être ni joués ni retirés. Ils y reviennent quand elle est
  // désactivée (KaraFun Stage, 25 décembre 2026 : préférences, puis file). Un
  // titre ajouté pendant la rotation reste dans la file envoyée.
  _noteHidden(name, data) {
    if (name === 'status') {
      // Le lecteur quitte un de ces titres : joué ou passé, il n'attend plus.
      const left = String(this.status?.current?.queueId);
      if (left !== String(data?.current?.queueId)) this.hiddenQueueIds.delete(left);
      return;
    }
    const rotation = this.preferences?.singerRotation === true;
    const shown = new Set(data.map(item => String(item?.queueId)));
    const waiting = !rotation ? [] : this._sent.rotation ? [...this.hiddenQueueIds] : this._sent.items.map(item => String(item?.queueId));
    this.hiddenQueueIds = new Set(waiting.filter(id => !shown.has(id)));
    this._sent = { items: data, rotation };
  }

  // File suivie : celle que KaraFun envoie, précédée du titre « Hors rotation »
  // de son lecteur, qui reste en cours ou le prochain.
  _queueWithHidden() {
    const loaded = this.status?.current;
    return loaded && this.hiddenQueueIds.has(String(loaded.queueId)) ? [loaded, ...this._sent.items] : this._sent.items;
  }

  // KaraFun refuse de toucher à sa file (retirer un titre, le régler, le passer
  // en mode Battle) : pourquoi, et où cliquer. null : il l'accepte, ou n'en dit
  // rien ; nom pas encore accepté, chaque commande donne sa raison (nameRefusal).
  queueRefusal() {
    if (this.permissions?.manageQueue !== false) return null;
    if (this.preferences?.singerRotation === true) return { why: 'la « Rotation des chanteurs » est activée',
      fix: 'Au-dessus de la file de KaraFun, ouvre la liste et choisis « Désactiver la rotation des chanteurs ».' };
    return this.rightsPending ? null : this._notAdmin();
  }

  _notAdmin() {
    return { why: `${this.username} n’est pas administrateur`,
      fix: `Dans KaraFun, clique sur « Télécommande », ouvre « Participants » et coche ${this.username}.` };
  }

  // Réponse (ou silence, `message` null) de KaraFun à un réglage de titre.
  _settingsAnswer(kind, message) {
    const [what, of] = SETTING_LABELS[kind];
    delete this.settingsNotices[kind];
    if (message && message.type !== 'Error') this.settingsSupport[kind] = 'ok';
    else if (message) {
      this.settingsSupport[kind] = 'refused';
      this.settingsNotices[kind] = `KaraFun refuse de régler ${what} : ${kcsReason(message.payload?.message) || 'erreur inconnue'}`;
      this._record('info', 'reglage-refuse', { request: kind, message: this.settingsNotices[kind] });
    } else {
      if (this.settingsSupport[kind] !== 'ok') this.settingsSupport[kind] = 'silent';
      this.settingsNotices[kind] = `KaraFun n’a pas répondu aux réglages ${of} en 8 s : vérifie dans KaraFun ; un nouvel essai reste possible.`;
    }
    this.emit('change');
  }

  // KaraFun peut appliquer un réglage du titre en cours sans répondre à la
  // demande : un nouvel état qui montre la valeur envoyée le confirme (sauf
  // si le titre l'avait déjà).
  _confirmFromStatus(status) {
    const live = liveFromStatus(status);
    for (const [kind, probe] of Object.entries(this._settingsProbe)) {
      if (probedValue(live, probe.field) !== probe.value) continue;
      delete this._settingsProbe[kind];
      if (probe.before === probe.value || this.settingsSupport[kind] === 'refused') continue;
      this.settingsSupport[kind] = 'ok';
      delete this.settingsNotices[kind];
    }
  }

  _probeSetting(kind, field, value) {
    this._settingsProbe[kind] = { field, value, before: probedValue(liveFromStatus(this.status), field) };
  }

  // Filet : message de KaraFun que le pont n'a pas pu lire jusqu'au bout
  // (valeur imprévue, titre illisible, file ou état mal formés ; voir aussi
  // kcs-transport.js, qui coupe le contenu au-delà de 32 niveaux et le fait
  // lire quand même). Il est ignoré et la connexion continue : chaque fois
  // dans le journal de KaraFun, une ligne par minute au plus dans celui du
  // serveur, et un avis (lastError). Le nom du message est nettoyé
  // (messageName). Une file ou un état ignorés : la file garde ce qu'elle
  // savait (le pont reste prêt, les états lisibles suivent toujours la scène),
  // mais ne voit plus les changements de ce côté de KaraFun. La page du bar
  // l'affiche en alerte (connectionState) jusqu'à la prochaine file ou au
  // prochain état lisibles de cette sorte, ou jusqu'à « Reconnecter », qui
  // rouvre alors la connexion (connect) ; pendant ce temps, la file ne
  // pilote plus KaraFun d'elle-même (unreadable), et une file illisible bloque
  // la vérification d'un envoi interrompu (queueUnreadable), sinon elle
  // conclurait à tort qu'il n'est pas parti.
  _ignoredMessage(type, reason) {
    const name = messageName(type);
    const why = String(reason).replace(/\s+/g, ' ').slice(0, 200);
    this._ignored.count++;
    this._record('info', 'message-ignore', { type: name, reason: why });
    this.lastError = `Un message de KaraFun illisible (${name}) a été ignoré ; la connexion continue.`;
    const kind = /^remote\.Queue(?:Event|Response)$/.test(type) ? 'queue' : /^remote\.Status(?:Event|Response)$/.test(type) ? 'status' : null;
    if (kind) this._unreadable[kind] = name;
    this.emit('change');
    const now = Date.now();
    if (this._ignored.loggedAt != null && now - this._ignored.loggedAt < IGNORED_LOG_EVERY_MS) return;
    this._ignored.loggedAt = now;
    const count = this._ignored.count > 1 ? ` ${this._ignored.count} messages ignorés depuis le démarrage.` : '';
    this._log(`KaraFun : message ${name} ignoré (${why}) ; la connexion continue.${count}`);
  }

  _record(dir, name, data, id) {
    const entry = { t: new Date().toISOString(), dir, name, ...(id === undefined ? {} : { id }), data };
    if (NOISE.has(name)) this.noiseCount++;
    else {
      this.events.push(entry);
      if (this.events.length > 200) this.events.shift();
    }
    if (this.logDir) {
      try { fs.appendFileSync(path.join(this.logDir, `karafun-${entry.t.slice(0, 10)}.jsonl`), JSON.stringify(entry) + '\n'); }
      catch { /* journal best-effort */ }
    }
  }

  // « Connecter » ou « Reconnecter ». Avec le même code, une connexion prête
  // ou en cours n'est pas coupée : la couper recréerait un conflit de nom avec
  // la connexion qu'on vient de fermer. Sauf pendant l'alerte d'un message de
  // KaraFun illisible (_unreadableAlert) : seul KaraFun la lève, et un KaraFun
  // à l'arrêt ne renvoie rien de lui-même. La connexion est alors rouverte :
  // KaraFun renvoie sa file et son état, l'alerte repart de zéro (_open).
  // L'URL KCS gardée pour ce code est essayée d'abord, sans relire la page.
  // Sinon, la page n'est relue que si KaraFun ne limite pas les essais et
  // s'il reste du budget dans l'heure.
  // Essais arrêtés (KaraFun fermé ou code changé) : page relue tout de suite ;
  // relances rapides de nouveau à partir de l'heure pleine qui suit l'arrêt,
  // ou pour un nouveau code.
  // Rend 'kept', 'started' ou { ok: false, reason, message } pour le bar ;
  // `this.code` dit ensuite quel code le pont garde.
  // `byBar` : clic du bar. Chez un hébergeur, une connexion que personne n'a
  // demandée (démarrage, soirée qui rouvre) ne prend pas la lecture gardée pour
  // un clic ; ailleurs, elle compte comme un clic.
  connect(code, { byBar = true } = {}) {
    code = String(code || '').replace(/\D/g, '');
    if (!code) throw new Error('Code KaraFun manquant');
    if (this.code === code && !this._unreadableAlert() && this._keepCurrent()) return 'kept';
    const sameCode = this.code === code, host = !!this._hostPages(), asked = byBar ? 'click' : 'start';
    if (!host) byBar = true;
    if (!this._isLocal() && !(sameCode && this._kcs?.code === code) && !this._storedLink(code)) {
      this._followHostLimit();
      // Clic du bar : sa page peut lire à la place du serveur, dès maintenant.
      const reader = this._browserPages && asked === 'click';
      const now = Date.now(), limit = this._limitActive(now);
      // Même code, ou code retenu au démarrage pendant une limite reprise du
      // fichier : KaraFun refuserait, rien n'est relu. Sans essai prévu
      // (démarrage, essais arrêtés), l'essai automatique d'après la limite
      // est pris. Essais arrêtés et limite ensemble ne devraient pas arriver
      // (une réponse « fermé » lève la limite) : simple prudence.
      if (limit && (sameCode || this.code == null)) {
        if (this._phase === 'idle' || this._phase === 'stopped') {
          if (!sameCode) this._restart(code, false);
          this._retry(DISCOVERY_ERRORS.refused[0], { mode: 'page', kind: 'limited' });
        }
        this._asked = asked;
        if (reader) return this._askBrowser(now);
        return { ok: false, reason: 'limited', message: limitMessage(limit.until, this.appMode) };
      }
      if (!this._canReadPage(byBar, now)) {
        // Budget épuisé : un autre code (faute de frappe probable) ne coupe
        // pas une connexion ouverte, prête ou en cours ; le code actuel reste
        // en place. Une simple recherche de page en cours ne compte pas.
        if (!sameCode && this.code && this.connected && this._keepCurrent()) {
          if (host) {
            this._codeClickAt = now;
            return { ok: false, reason: 'budget', message: 'KaraFun n’accepte que quelques essais par heure : la connexion actuelle est gardée. ' +
              `Réessaie l’autre code dans une minute, sinon à partir de ${clock((Math.floor(now / HOUR_MS) + 1) * HOUR_MS)}.` };
          }
          return { ok: false, reason: 'budget',
            message: `${BUSY_REASON} : la connexion actuelle est gardée ; un autre code pourra être essayé à partir de ${clock((Math.floor(now / HOUR_MS) + 1) * HOUR_MS)}.` };
        }
        // Nouveau code sans connexion qui marche : il est pris, son premier
        // essai attend l'heure pleine.
        if (!sameCode || this._phase !== 'retry') {
          this._restart(code, sameCode);
          this._retry(host ? HOST_WAIT_REASON : BUSY_REASON, { mode: 'page', detail: `${host ? HOST_WAIT_REASON : BUSY_REASON}.` });
        }
        this._asked = asked;
        if (reader) return this._askBrowser(now);
        if (host) {
          if (this._pageWait) this._pageDue = now; // une lecture donnée sert tout de suite
          return { ok: false, reason: 'budget',
            message: `KaraFun n’accepte que quelques essais par heure. Le prochain se fait tout seul, à ${clock(this.retryAt, true)} au plus tard.` };
        }
        return { ok: false, reason: 'budget', message: `${BUSY_REASON} : prochain essai automatique à ${clock(this.retryAt)}.` };
      }
    }
    // Clic pendant les relances rapides de « KaraFun fermé » : il prend la
    // place de la relance prévue sans avancer la série (sinon un clic pendant
    // la dernière attente arrêterait les essais).
    if (sameCode && this._phase === 'retry' && this._retryKind === 'closed' && this._discoveryFailures > 0) this._discoveryFailures--;
    this._restart(code, sameCode);
    this._asked = asked;
    if (host && asked === 'start' && this._kcs) this._kcs.unproven = true;
    this._open({ byBar });
    return 'started';
  }

  _askBrowser(now) {
    this._pageFrom = now;
    if (this._pageWait) this._pageDue = Math.min(this._pageDue, now);
    this._browserNext = 0;
    return 'started';
  }

  // Code retenu sans rien ouvrir (KaraFun déconnecté par le bar, application
  // redémarrée) : la recherche de chansons marche, connect() reprend ensuite.
  hold(code) { if (this.code == null) this._restart(String(code).replace(/\D/g, ''), false); }

  _restart(code, sameCode) {
    const stored = this._storedLink(code);
    // Autre installation : chœurs par défaut à relever de nouveau. Le même
    // KaraFun peut continuer sous un nouveau code avec des chœurs réglés en
    // direct : chaîne inconnue, et des chœurs déjà changés (même avant une
    // coupure) ne sont jamais relevés (forgetDefaults).
    if (!sameCode) this.forgetDefaults();
    this.disconnect();
    this._appLeftChecked = false;
    if (!sameCode) {
      this.bestPermissions = null; this.permissionWarning = null; this.guestRights = null;
      this.nameConflictSince = null; this.nameConflictTries = 0;
      this._tries = 0; this._failures = 0;
      // Nouveau code : l'URL de l'ancien est oubliée, pas le budget de l'heure ;
      // un arrêt des essais de l'ancien ne prive pas celui-ci de relances
      // rapides (au démarrage, l'arrêt repris du fichier est gardé).
      if (!stored) this.forgetLink();
      this._kcs = stored;
      if (this.code != null) this._stoppedHour = null;
      this._socketFailures = 0; this._discoveryFailures = 0; this._urlFailures = 0; this._appLeftStreak = 0;
    }
    this.code = code;
    this.queue = [];
    this.hiddenQueueIds.clear();
    this._sent = { items: [], rotation: false };
    this.status = this.permissions = this.preferences = null;
    this.raw = {};
  }

  _keepCurrent() {
    if (this._phase === 'ready' && this.ready) return true;
    if (this._phase === 'waiting-name' && this.nameConflictSince != null) return true;
    return ['discovering', 'opening', 'waiting-auth', 'waiting-name', 'waiting-data'].includes(this._phase) &&
      Date.now() - this._phaseSince < RECONNECT_PATIENCE_MS;
  }

  // `link` : { host, url }, URL KCS lue par une page du bar (pageAnswer).
  async _open({ byBar = false, link = null } = {}) {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAt = null;
    const generation = this._generation, attempt = ++this._attempt;
    const active = () => generation === this._generation && attempt === this._attempt;
    const base = this.base;
    this._fresh = { queue: false, status: false };
    this._unreadable = { queue: null, status: null };
    this._link = {};
    this.ready = false;
    this.connected = false;
    // Chaque connexion repart de capacités inconnues : KaraFun a pu être mis
    // à jour, et un refus ou un silence d'avant ne bloque rien pour la soirée.
    this.settingsSupport = freshSupport();
    this._macIds = null; // identifiants de titres d'un KaraFun pour Mac ; null : aucun lu (_isMac)
    this.settingsNotices = {};
    this._settingsProbe = {};
    if (this._resetTries) { this._tries = 0; this._resetTries = false; }
    this._tries++;
    this._startedAt ??= Date.now();
    const opening = { base, code: maskCode(this.code), essai: this._tries };
    // Faux KaraFun local (démo, tests) : il parle KCS comme le vrai, mais sans
    // page de découverte ni budget de pages ; son adresse porte le code.
    if (this._isLocal()) {
      this._record('info', 'connexion', opening);
      this._setPhase('opening');
      try { this._openKcs(`ws://${new URL(base).host}/kcs/${encodeURIComponent(this.code)}`, active); }
      catch { this._discoveryFailed({ host: new URL(base).hostname, kind: this._socketFailure() }, 'socket'); }
      return;
    }
    if (link) {
      this._forgetKcs(null, 'autre URL lue par la page du bar');
      this._kcs = { code: this.code, url: link.url };
      this._urlFailures = 0;
      this._emptyCheck = null;
      this._log('KaraFun : page lue par la page du bar.');
      this._record('info', 'discovery', { host: link.host, byBar: true });
      try { this._openKcs(link.url, active); }
      catch { this._kcs = null; this._discoveryFailed({ host: link.host, kind: this._socketFailure() }); }
      return;
    }
    // URL KCS de la dernière découverte réussie : pas de page à relire, sauf
    // vérification après 20 échecs (et seulement s'il reste du budget).
    const kcs = this._kcs?.code === this.code ? this._kcs : null;
    // Refus dit par l'hébergeur entre-temps : l'URL reste réessayée.
    this._followHostLimit();
    const host = !!this._hostPages(), limited = host && !!this._limitActive();
    if (kcs?.check && (limited || !this._canReadPage(byBar))) kcs.check = false;
    if (kcs && !kcs.check) {
      this._record('info', 'connexion', { ...opening, urlGardee: true });
      try { this._openKcs(this._kcs.url, active, { kept: true }); }
      catch { this._forgetKcs(null, 'WebSocket impossible à créer'); this._discoveryFailed({ host: new URL(base).hostname, kind: this._socketFailure() }); }
      return;
    }
    // Filet de sécurité : les relances sont déjà prévues dans le budget.
    if (limited) { this._retry(DISCOVERY_ERRORS.refused[0], { mode: 'page', kind: 'limited' }); return; }
    if (!this._canReadPage(byBar)) {
      const reason = host ? HOST_WAIT_REASON : BUSY_REASON;
      // Hébergeur : la série de « KaraFun fermé » continue après l'attente, sans repartir.
      this._retry(reason, { mode: 'page', detail: `${reason}.`, kind: host && this._retryKind === 'closed' ? 'closed' : null });
      return;
    }
    this._countPage(byBar);
    this._record('info', 'connexion', opening);
    this._setPhase('discovering');
    this.emit('change');
    const sentAt = Date.now();
    const found = await this._discover(base, active);
    if (!active()) return;
    // Une vraie réponse de KaraFun lève la limite.
    if (found.status && found.kind !== 'refused' && this._limit) { this._limit = null; this._savePages(); }
    // Vérification de l'URL gardée : seule l'URL que donne la page la
    // remplace. Sans réponse (réseau toujours coupé), page refusée, en panne
    // ou inattendue, elle reste gardée et le WebSocket est réessayé (3 à
    // 30 s). Code inconnu : oubliée après 20 échecs du réseau (KaraFun
    // fermé), gardée après une session vide (KaraFun qui redémarre peut
    // rejoindre sa session).
    const empty = kcs?.check === EMPTY_SESSION_CHECK;
    if (kcs) {
      if (!found.settings && (empty || found.kind !== 'unknown-code')) {
        kcs.check = false;
        // Vérification restée sans réponse du site de KaraFun (réseau, délai
        // dépassé, site en panne, page inattendue) : la suivante 15 s après.
        if (empty && this._emptyCheck && !['refused', 'unknown-code'].includes(found.kind)) {
          this._emptyCheck.at = Math.min(this._emptyCheck.at, Date.now() + EMPTY_SESSION_RETRY_MS);
        }
        this._discoveryFailed({ ...found, sentAt }, 'socket');
        return;
      }
      this._forgetKcs(null, empty ? EMPTY_SESSION_CHECK : 'échecs répétés');
    }
    if (!found.settings) { this._discoveryFailed({ ...found, sentAt }); return; }
    this._record('info', 'discovery', { host: found.host, status: found.status, keys: found.keys });
    if (!found.settings.kcs_url) { this._openLegacy(base, active); return; }
    this._kcs = { code: this.code, url: found.settings.kcs_url };
    this._urlFailures = 0;
    // Page lue pour une autre raison (clic, nouveau code, URL refusée,
    // relecture des 20 connexions) : plus de vérification avant la prochaine
    // coupure d'une connexion qui tient.
    if (!empty) this._emptyCheck = null;
    // La cadence des échecs de découverte ne repart de 5 s qu'une fois l'URL
    // acceptée par KaraFun (proven), au premier « KaraFun fermé » après une
    // autre panne, ou après un arrêt des essais : une URL toute neuve refusée,
    // ou un WebSocket impossible à créer, ne relance pas la page toutes les 5 s.
    try { this._openKcs(this._kcs.url, active, { kept: false }); }
    catch { this._kcs = null; this._discoveryFailed({ ...found, settings: null, kind: this._socketFailure() }); }
  }

  // WebSocket impossible à créer : absent (Node trop ancien) ou URL refusée.
  _socketFailure() { return typeof globalThis.WebSocket === 'function' ? 'bad-page' : 'no-websocket'; }

  // Page de la télécommande sur l'un des deux sites. Le code n'a que des chiffres
  // (connect) ; encodé en plus, il en reste un seul morceau, quoi qu'il contienne.
  _remotePage(base) { return `${base}/${encodeURIComponent(this.code)}/`; }

  // Lit la page publique de la télécommande, avec le cookie de cet appareil.
  // Rend l'état HTTP, les hôtes et la présence des clés attendues : jamais le
  // HTML ni l'URL KCS, qui contiennent un jeton.
  async _discover(base, active = () => true) {
    const info = { host: new URL(base).hostname };
    const headers = { ...DISCOVERY_HEADERS, ...(this._device ? { Cookie: `${DEVICE_COOKIE}=${this._device}` } : {}) };
    let response, html;
    try {
      response = await fetch(this._remotePage(base), { headers, signal: AbortSignal.timeout(10000) });
      html = String(await response.text());
    } catch (error) {
      return { ...info, kind: ['TimeoutError', 'AbortError'].includes(error?.name) ? 'timeout' : 'network' };
    }
    if (active()) this._keepDevice(deviceFrom(response));
    return classifyDiscovery(info.host, response, html);
  }

  // Une lecture abandonnée entre-temps ne compte pas : son appareil n'est pas
  // celui de la connexion ouverte.
  _keepDevice(device) {
    if (!device || device === this._device) return;
    this._device = device;
    this._saveIdentity();
  }

  // `mode` : 'socket' quand une URL gardée reste à réessayer (réseau coupé,
  // vérification sans URL neuve) : ni relances rapides de « KaraFun fermé »,
  // ni attente ou alerte de la limite, qui ne vise que la page.
  _discoveryFailed(found, mode = 'discovery') {
    const [reason, message] = DISCOVERY_ERRORS[found.kind];
    this.lastError = (this.appMode === 'server' && Object.hasOwn(SERVER_DISCOVERY_MESSAGES, found.kind) ? SERVER_DISCOVERY_MESSAGES[found.kind] : message)(found.status);
    this.unreachable = true;
    const { kind, status, host, finalHost, keys } = found;
    if (kind === 'refused') this._setLimit(found.retryAfter, Date.now(), found.sentAt ?? Date.now());
    if (this.bases.length > 1) this.baseIdx++;
    const where = [kind, status && `HTTP ${status}`, host, finalHost && `→ ${finalHost}`,
      keys && `Settings ${keys.Settings ? 'présent' : 'absent'}, kcs_url ${keys.kcs_url ? 'présent' : 'absent'}`].filter(Boolean).join(', ');
    const socket = mode === 'socket';
    this._retry(reason, { detail: `${this.lastError} [${where}]`, same: `${kind}|${status}|${this.lastError}`,
      mode: kind === 'unknown-code' && !socket ? 'closed' : mode,
      kind: socket ? null : kind === 'refused' ? 'limited' : kind === 'unknown-code' ? 'closed' : null });
    // Cette adresse est refusée, pas celle du bar : sa page peut lire tout de suite.
    if (kind === 'refused') this._pageFrom = Date.now();
    // Jamais le code ni l'URL KCS : l'hôte, l'état HTTP, le budget de l'heure.
    // `nextAt` null : essais arrêtés.
    const limit = this._limitActive();
    this._record('info', 'discovery-error', { kind, status, host, finalHost, keys, message: this.lastError,
      pages: { used: this._pageBudget().used, limit: this._pageRules().max }, nextAt: this.retryAt == null ? null : new Date(this.retryAt).toISOString(),
      ...(limit ? { limitedUntil: new Date(limit.until).toISOString() } : {}) });
  }

  // Connexion qui a tenu : dix secondes, ou moins si KaraFun y a déjà changé sa
  // file. Resté ouvert depuis des heures, il change de session à la première
  // chanson reçue (28 décembre 2026 : 3 s après la connexion, puis plus de
  // 8 minutes à réessayer sa session vide).
  _linkHeld(now = Date.now()) {
    const { provenAt, alive } = this._link;
    return provenAt != null && (!!alive || now - provenAt >= LINK_STABLE_MS);
  }

  // Relance après un échec. `mode` : 'socket' (URL KCS gardée ou faux KaraFun
  // local, 3 à 30 s), 'discovery' (page après un échec de découverte,
  // budgétée), 'closed' (KaraFun fermé ou code changé : relances rapides de
  // la page, puis essais arrêtés), 'page' (page dès que le budget et la
  // limite le permettent) ou 'stop' (essais arrêtés tout de suite).
  _retry(reason = 'Connexion KaraFun perdue', { detail = this.lastError, same = detail, mode = 'socket', kind = null } = {}) {
    this._forgetSession();
    this._attempt++;
    const now = Date.now(), { provenAt } = this._link;
    this._closeSocket();
    this.connected = this.ready = false;
    clearTimeout(this.retryTimer);
    // Connexion perdue après « prêt » : les essais se recomptent depuis 1.
    if (this._resetTries) { this._tries = 0; this._resetTries = false; }
    // Sans URL gardée, le prochain essai relit la page : il suit son budget.
    if (mode === 'socket' && !this._isLocal() && this._kcs?.code !== this.code) mode = 'discovery';
    // Connexion qui a tenu : une série d'AppLeftEvent repart de zéro (la
    // coupure compte pour une, comme un AppLeftEvent sur cette connexion), et
    // l'URL gardée, qui date désormais d'avant la coupure, sera vérifiée.
    if (this._linkHeld(now)) {
      this._appLeftChecked = false;
      this._appLeftStreak = 1;
      this._emptyCheck = { step: 0, at: now };
      this._checkWanted = false;
      this._asked = null;
      if (this._kcs) this._kcs.unproven = false;
    }
    // Premier « KaraFun fermé » après une autre panne (réseau coupé au
    // démarrage…), y compris l'URL gardée refusée : la série de relances
    // rapides repart de 5 s.
    if (kind === 'closed' && this._retryKind !== 'closed') this._discoveryFailures = 0;
    this._pageWait = mode !== 'socket';
    if (mode === 'stop') { this._stop(reason, kind); return; }
    let at;
    if (mode === 'socket') {
      // Dix secondes pleines ici : KaraFun qui raccroche en boucle garde ses essais espacés.
      if (provenAt != null && now - provenAt >= LINK_STABLE_MS) this._socketFailures = 0;
      const failures = this._socketFailures++;
      const step = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(failures, 4));
      at = now + (failures ? Math.min(RETRY_MAX_MS, Math.round(step * (0.85 + 0.3 * this.random()))) : step);
    } else if (mode === 'discovery' || mode === 'closed') {
      at = this._discoveryAt(now, mode === 'closed');
      if (at == null) { this._stop(reason, kind); return; }
      this._discoveryFailures++;
    } else at = this._pageGate(now, now);
    const delay = at - now;
    this._failures++;
    this._schedule(at, now);
    this._retryReason = reason;
    this._retryKind = kind;
    this._setPhase('retry');
    // Une même panne n'écrit qu'une ligne, puis une toutes les 10 relances.
    if (same !== this._lastLoggedRetry || this._failures % 10 === 0) {
      this._lastLoggedRetry = same;
      const pages = mode === 'socket' ? '' : ` Page KaraFun : ${this._pageBudget(now).used}/${this._pageRules(now).max} cette heure.`;
      const when = delay > 120000 ? `Nouvel essai à ${clock(at)} (dans ${duration(delay)})` : `Nouvel essai dans ${duration(delay)}`;
      this._log(`KaraFun : ${detail || reason}${pages} ${when} (essai ${this._tries + 1}).`);
    }
    this.emit('change');
  }

  _schedule(at, now) {
    clearTimeout(this.retryTimer);
    this.retryAt = at;
    const generation = this._generation;
    this.retryTimer = setTimeout(() => { if (generation === this._generation) this._open(); }, at - now);
  }

  // KaraFun fermé ou code changé, relances rapides finies (depuis _retry,
  // connexion déjà coupée) : plus aucun essai automatique. « Reconnecter »
  // repart comme un démarrage : page lue tout de suite, relances rapides de
  // nouveau permises à partir de l'heure pleine suivante, essais et « prêt
  // en … » comptés depuis le clic.
  _stop(reason, kind) {
    this.retryTimer = this.retryAt = null;
    this._pageWait = this._checkWanted = false;
    this._retryReason = reason;
    this._retryKind = kind;
    this._discoveryFailures = 0;
    this._stoppedHour = Math.floor(Date.now() / HOUR_MS);
    this._savePages();
    this._failures = 0;
    this._tries = 0;
    this._lastLoggedRetry = null;
    this._startedAt = null;
    this._setPhase('stopped');
    const pages = { used: this._pageBudget().used, limit: this._pageRules().max };
    this._log(`KaraFun : ${reason}. Plus d’essai automatique : clique sur « Reconnecter » une fois KaraFun ouvert. Page KaraFun : ${pages.used}/${pages.limit} cette heure.`);
    this._record('info', 'essais-arretes', { reason, pages });
    this.emit('change');
  }

  _accept(name, data) {
    const hiding = this.hiddenQueueIds.size > 0;
    if (name === 'queue' || name === 'status') this._noteHidden(name, data);
    this[name] = data;
    if (hiding || this.hiddenQueueIds.size) this.queue = this._queueWithHidden();
    if (name === 'status') this.statusSession = this.kcsSession;
    if (name === 'permissions') { this._checkPermissions(data); this._noteRights(data); this._dropIdentityNotice(); }
    if (name === 'preferences') this._notePreferences(data);
    if (name === 'queue' || name === 'status') this._checkRemovals();
    if (name === 'queue' || name === 'status') this._noteIds(name === 'queue' ? data : [data?.current]);
    if (name === 'queue') this._checkEndAdds();
    if (name === 'queue' || name === 'status') {
      this._unreadable[name] = null;
      this._fresh[name] = true;
      const complete = this._fresh.queue && this._fresh.status;
      this.ready = complete && !this._left;
      if (this.ready) this._becomeReady();
      else if (complete) this._trialTimer ??= setTimeout(() => this._endTrial(), LEFT_TRIAL_MS);
      this.emit(name, data);
    }
    this.emit('change');
  }

  _becomeReady() {
    this.unreachable = false; this.lastError = null;
    if (this.nameConflictSince == null) this._setPhase('ready');
    this._keepLink();
  }

  // KaraFun est bien revenu : la file et l'état gardés pendant l'attente servent,
  // sans attendre qu'il en envoie d'autres.
  _endTrial() {
    this._trialTimer = null;
    this._left = false;
    this.ready = true;
    this._becomeReady();
    this.emit('status', this.status);
    this.emit('change');
  }

  // `kept` : URL gardée d'une découverte précédente (sinon toute neuve).
  _openKcs(url, active, { kept = false } = {}) {
    const socket = new KcsTransport(url);
    this._optionAdds.clear(); // identifiants propres à chaque connexion
    this._battleModes.clear();
    this._endAdds.clear();
    this._forgetSession();
    this.protocol = 'kcs';
    this.socket = socket;
    this._setPhase('opening');
    // KaraFun a accepté cette URL : code validé ou premières données reçues.
    const proven = () => {
      if (this._link.provenAt != null) return;
      this._link.provenAt = Date.now();
      this._discoveryFailures = 0;
      this._urlFailures = 0;
    };
    // Nom encore tenu par un autre appareil : on redemande le MÊME nom un
    // moment, pour conserver les droits d'administrateur donnés à ce
    // participant, avant d'en changer.
    let usernameTimer = null;
    let softWarned = false;
    socket.once('close', () => clearTimeout(usernameTimer));
    const updateUsername = () => socket.send(NAME_REQUEST, { username: this.username });
    const askName = (delay = 0) => {
      clearTimeout(usernameTimer);
      const send = () => { if (active()) { try { updateUsername(); } catch (_) { /* reconnexion */ } } };
      if (delay) usernameTimer = setTimeout(send, delay); else send();
    };
    this._link.askName = askName;
    socket.on('open', () => {
      if (!active()) return;
      this.connected = true;
      this.unreachable = false;
      this.lastError = null;
      this._setPhase('waiting-auth');
      // Pendant une panne qui dure (KaraFun fermé la nuit), une ligne toutes
      // les 10 relances, comme la panne elle-même.
      if (this._failures % 10 === 0) this._log(`KaraFun : connexion ouverte (essai ${this._tries}), attente de KaraFun.`);
      this.emit('change');
      // Les snapshots arrivent par événements. KaraFun 3.12 refuse les requêtes
      // QueueRequest/StatusRequest pourtant décrites dans le SDK de la page.
    });
    socket.on('out', m => { if (active()) this._record('out', m.type, m.payload, m.id); });
    socket.on('message', m => {
      if (!active()) return;
      this.lastEventAt = Date.now();
      this._record('in', m.type, m.payload, m.id);
      const p = m.payload || {};
      if (m.type === 'core.AuthenticatedEvent') {
        this._link.authenticated = true;
        this._link.awaitingName = true;
        proven();
        if (!this.ready) this._setPhase('waiting-name');
        if (this._failures % 10 === 0) this._log(`KaraFun : code accepté, demande du nom ${this.username}.`);
        updateUsername();
      } else if (m.type === 'remote.UsernameUpdateEvent' || m.type === 'remote.UpdateUsernameResponse') {
        if (p.username && p.username !== this.username) return;
        this._nameAccepted();
      } else if (m.type === 'remote.QueueEvent' || m.type === 'remote.QueueResponse') {
        if (!isRecord(p.queue) || !Array.isArray(p.queue.items)) {
          // File mal formée ou absente (jamais dans les journaux réels : une
          // clé renommée par KaraFun) : illisible, comme un titre illisible.
          this._ignoredMessage(m.type, 'file illisible');
          return;
        }
        proven();
        // Un titre illisible, laissé de côté, passerait pour retiré de
        // KaraFun : toute la file reçue est ignorée, la file garde l'ancienne.
        const items = p.queue.items.map(item => normalizeKcsItem(item));
        if (items.includes(null)) { this._ignoredMessage(m.type, 'titre illisible dans la file'); return; }
        this.raw.queue = p.queue;
        this._learnBattleMods(items);
        // File changée sur cette connexion : KaraFun est bien là. Une session
        // vide ne renvoie que la dernière connue.
        const order = items.map(item => item.queueId).join(' ');
        if (this._link.order !== undefined && this._link.order !== order) this._link.alive = true;
        this._link.order = order;
        this._accept('queue', items);
      } else if (m.type === 'remote.StatusEvent' || m.type === 'remote.StatusResponse') {
        if (!isRecord(p.status) || typeof p.status.state !== 'number') {
          // État mal formé (numéro d'état en texte…) ou absent : illisible.
          this._ignoredMessage(m.type, 'état illisible');
          return;
        }
        proven();
        // `songPlaying` : titre en cours de l'ancien protocole, jamais envoyé
        // en KCS ; il ne doit pas passer devant `current`, lu avec ses types.
        const { songPlaying: _, ...status } = p.status;
        // Titre en cours illisible (pas un objet, numéro absent ou illisible,
        // voir kcsKey) : sans lui, le premier titre de la file passerait pour
        // celui sur scène. Tout l'état reçu est ignoré, la file garde
        // l'ancien. Seul null (ou son absence) veut dire « aucun titre en
        // cours ».
        const current = status.current != null ? normalizeKcsItem(status.current) : null;
        if (status.current != null && !current) { this._ignoredMessage(m.type, 'titre en cours illisible'); return; }
        this.raw.status = p.status;
        if (current) this._learnBattleMods([current]);
        if (!this._startInDoubt(status, current)) this._takeStatus(status, current);
      } else if (m.type === 'remote.PermissionsUpdateEvent') {
        this.raw.permissions = p.permissions;
        const v = isRecord(p.permissions) ? p.permissions : {};
        this._accept('permissions', { ...v, managePlayer: !!v.managePlayback, manageKaraoke: !!v.manageVolumes, uploadPicture: !!v.sendPhotos });
        if (this.nameConflictSince != null && this._link.awaitingName && this._nameIsFree()) this._freeName(askName);
      } else if (m.type === 'remote.PreferencesUpdateEvent') {
        this.raw.preferences = p.preferences;
        const v = isRecord(p.preferences) ? p.preferences : {};
        this._accept('preferences', { ...v, askSingerName: !!v.askOptions });
      } else if (m.type === 'remote.ConfigurationUpdateEvent') {
        this.raw.configuration = p.configuration;
        this.emit('change');
      } else if (m.type === 'remote.AppLeftEvent') {
        // KaraFun absent : le serveur KCS renvoie son dernier état puis
        // AppLeftEvent dès la connexion (session vide). Reconnexion par l'URL
        // gardée ; si elle date d'avant la coupure d'une connexion qui
        // marchait, page lue aussitôt pour la vérifier, puis 1 min et 2 min
        // après si la session reste vide (APP_LEFT_REDISCOVER) ; après la
        // relecture des 20 reconnexions sans connexion qui tienne, essais
        // arrêtés.
        const brief = this._link.provenAt != null && !this._linkHeld();
        this._left = true;
        this._appLeftStreak = brief ? this._appLeftStreak + 1 : 1;
        if (!brief) this._appLeftChecked = false;
        this.unreachable = true;
        this.lastError = 'KaraFun est fermé ou sa télécommande a été désactivée.';
        this._record('info', 'connexion-perdue', this.lastError);
        if (brief && this._appLeftChecked) {
          this._appLeftStreak = 0;
          this._forgetKcs(null, 'AppLeftEvent après relecture de la page');
          this._retry(LEFT_REASON, { mode: 'stop', kind: 'closed' });
          return;
        }
        // URL d'avant l'arrêt de la file, ou de la soirée d'hier, et session
        // vide : KaraFun a fini cette session entre-temps.
        if (brief && this._kcs?.unproven) {
          this._forgetKcs(null, 'session vide au démarrage');
          this._retry(LEFT_REASON, { mode: 'page' });
          return;
        }
        // Vérifications de l'URL gardée, trois au plus par coupure : elle
        // n'est remplacée que par celle que donne la page (_open) ; sinon,
        // réessayée comme avant. Aucune à partir des 20 reconnexions : leur
        // relecture, juste après, suffit.
        const check = this._emptyCheck, now = Date.now();
        if (brief && check && check.step < EMPTY_SESSION_CHECKS_MS.length && now >= check.at && this._kcs &&
          this._appLeftStreak < APP_LEFT_REDISCOVER && this._canCheckPage(1, now)) {
          check.step++;
          check.at = now + (EMPTY_SESSION_CHECKS_MS[check.step] ?? 0);
          this._kcs.check = EMPTY_SESSION_CHECK;
          this._retry(LEFT_REASON, { mode: 'page' });
          return;
        }
        // Relecture des 20 reconnexions : après l'essai prévu à la fin d'une
        // limite de KaraFun, l'URL gardée restant réessayée en attendant. Sans
        // budget, elle est oubliée : « Reconnecter » lit alors la page sur la
        // réserve du bar.
        if (this._appLeftStreak < APP_LEFT_REDISCOVER || this._limitPending(now)) { this._retry(LEFT_REASON); return; }
        this._appLeftStreak = 0;
        this._appLeftChecked = true;
        this._forgetKcs(null, 'AppLeftEvent répétés');
        this._retry(LEFT_REASON, { mode: 'page' });
      } else if (m.type === 'Error') {
        const reason = kcsText(p.message);
        if (nameTaken(p)) {
          // L'Error répond à la demande de nom, même sans son identifiant.
          if (m.id === undefined) socket.settle(NAME_REQUEST);
          this._link.awaitingName = true;
          this._nameUsed(askName);
          return;
        }
        this.emit('refused', socket.requestType(m.id));
        // Réglage de titre refusé : traité avec sa demande (événement 'reply').
        if (m.id !== undefined && (SETTING_REQUESTS[socket.requestType(m.id)] || this._optionAdds.has(m.id) ||
          this._battleModes.has(m.id))) return;
        this.lastError = `Commande KaraFun refusée : ${kcsReason(reason) || kcsReason(p.type) || 'erreur inconnue'}`;
        this.emit('change');
      }
    });
    socket.on('reply', (type, message) => {
      if (!active()) return;
      if (type === 'remote.AddToQueueRequest') this._endAddAnswer(message);
      // Passage en mode Battle : sa réponse n'a rien à voir avec les réglages
      // de titre (même type de demande) ; elle va au suivi de la Battle.
      if (this._battleModes.has(message.id)) this._battleModeAnswer(message.id, message);
      else if (type === 'remote.RemoveFromQueueRequest') this._removalAnswer(message);
      else if (SETTING_REQUESTS[type]) this._settingsAnswer(SETTING_REQUESTS[type], message);
      // Nom refusé pour une autre raison (jamais vu) : il n'est pas redemandé,
      // et une file retenue sans fin serait pire que des commandes refusées.
      else if (type === NAME_REQUEST && message.type === 'Error' && !nameTaken(message.payload)) this._link.awaitingName = false;
      else if (this._optionAdds.has(message.id)) {
        const add = this._optionAdds.get(message.id);
        this._optionAdds.delete(message.id);
        this._settingsAnswer('addOptions', message);
        if (message.type === 'Error') this.emit('add-options-refused', add);
      }
    });
    // Échec avant que KaraFun accepte l'URL. Fermeture 4403/4401/4404/4210
    // ou autre 44xx : KaraFun refuse l'URL (KaraFun fermé, session finie,
    // code changé), elle est oubliée et la page sera relue : URL gardée, une
    // fois dès que le budget le permet (KaraFun relancé donne une URL
    // neuve) ; URL toute neuve, par les seules relances rapides, puis essais
    // arrêtés.
    // Erreur, coupure 1006 ou délai dépassé : le réseau plutôt que l'URL
    // (Wi-Fi qui saute). Elle est gardée et réessayée toutes les 3 à 30 s,
    // sans page ; après 20 échecs de suite, la page est relue une fois pour
    // la vérifier (URL_FAIL_REDISCOVER), jamais avant l'essai prévu après une
    // limite de KaraFun.
    const lost = (message, reason, code = null) => {
      if (!active()) return;
      this.unreachable = true;
      this.lastError = message;
      this._record('info', 'connexion-perdue', message);
      // Une seule fois : l'appareil neuf n'est celui de personne d'autre.
      if (code === SAME_DEVICE && !this._ownDevice && Date.now() - (this._link.provenAt ?? Date.now()) < SAME_DEVICE_SETTLED_MS) {
        this._changeIdentity('copy');
        this._forgetKcs(code);
        this._retry('Autre File karaoké avec le même nom', { mode: 'page' });
        return;
      }
      if (this._link.provenAt != null) { this._retry(reason); return; }
      if (urlRejected(code)) {
        this._forgetKcs(code);
        // Page à relire retenue par une limite de KaraFun (vérification
        // refusée, URL gardée réessayée entre-temps) : le bar voit la limite.
        const limited = kept && this._limitActive();
        this._retry(limited ? DISCOVERY_ERRORS.refused[0] : CLOSED_REASON,
          { mode: kept ? 'page' : 'closed', kind: limited ? 'limited' : 'closed' });
        return;
      }
      if (++this._urlFailures < (this._kcs?.unproven ? LINK_FAIL_REDISCOVER : URL_FAIL_REDISCOVER) || !this._kcs || !this._canCheckPage()) { this._retry(reason); return; }
      this._urlFailures = 0;
      this._kcs.check = true;
      this._retry(reason, { mode: 'page' });
    };
    socket.on('stale', message => lost(message, 'KaraFun ne répond plus'));
    socket.on('request-timeout', (type, id) => {
      if (!active()) return;
      if (!SOFT_REQUESTS.has(type)) {
        lost(`KaraFun ne confirme plus les commandes (${type}) ; reconnexion en cours.`, 'Commande KaraFun non confirmée');
        return;
      }
      this._record('info', 'sans-reponse', type);
      if (this._battleModes.has(id)) this._battleModeAnswer(id, null);
      else if (SETTING_REQUESTS[type]) this._settingsAnswer(SETTING_REQUESTS[type], null);
      // Silence sur le nom. Pendant un conflit, rien ne dit qu'il est rendu : il
      // est redemandé, sinon la file attendrait sans fin. Sinon, il est pris
      // pour accepté.
      else if (this.nameConflictSince != null) this._askNameAgain(askName, 0);
      else { this._link.awaitingName = false; this.emit('change'); }
      if (this.ready && this.nameConflictSince == null) this._setPhase('ready');
      if (!softWarned) {
        softWarned = true;
        this._log(`KaraFun : pas de réponse à ${type} en 8 s ; connexion gardée.`);
      }
    });
    socket.on('transport-error', message => {
      if (!active()) return;
      this.lastError = message;
      this._record('info', 'connect_error', message);
      this.emit('change');
    });
    socket.on('message-error', (type, reason) => { if (active()) this._ignoredMessage(type, reason); });
    // Message coupé au-delà de 32 niveaux (kcs-transport.js), puis lu : noté
    // dans le journal de KaraFun seulement, sans alerte.
    socket.on('message-pruned', type => { if (active()) this._record('info', 'message-coupe', { type: messageName(type) }); });
    socket.on('close', ({ code }) => {
      if (active() && code === SESSION_OVER_CODE) this._left = true;
      lost(`Télécommande KaraFun déconnectée (code ${code}). Vérifie le code affiché dans KaraFun.`,
        `KaraFun a fermé la connexion (code ${code})`, code ?? null);
    });
  }

  _openLegacy(base, active) {
    this.protocol = 'socket.io';
    this._setPhase('opening');
    const socket = io(base, {
      query: { remote: `kf${this.code}` }, transports: ['polling', 'websocket'],
      forceNew: true, reconnection: false, timeout: 15000,
    });
    this.socket = socket;
    const onevent = socket.onevent;
    socket.onevent = packet => {
      if (!active()) return;
      const args = packet.data || [];
      this.lastEventAt = Date.now();
      this._record('in', args[0], args[1]);
      onevent.call(socket, packet);
    };
    socket.on('connect', () => {
      if (!active()) return;
      this.connected = true;
      this.unreachable = false;
      this.lastError = null;
      this._setPhase('waiting-data');
      this._link.authenticated = true;
      this._link.provenAt = Date.now();
      this._discoveryFailures = 0;
      this._link.askName = () => this._auth();
      this._log(`KaraFun : connexion ouverte (ancien protocole, essai ${this._tries}).`);
      this._auth();
      this.emit('change');
    });
    socket.on('connect_error', err => {
      if (!active()) return;
      this.lastError = `Connexion impossible à ${base} : ${err && err.message}`;
      this._record('info', 'connect_error', this.lastError);
      if (this.bases.length > 1) this.baseIdx++;
      this._retry('Connexion KaraFun impossible');
    });
    socket.on('disconnect', reason => {
      if (!active()) return;
      this._record('info', 'disconnect', reason);
      this._retry('Connexion KaraFun perdue', { detail: `Connexion KaraFun perdue (${reason}).` });
    });
    let loginTimer = null;
    socket.on('loginAlreadyTaken', () => {
      if (!active()) return;
      this._nameUsed(delay => {
        clearTimeout(loginTimer);
        loginTimer = setTimeout(() => { if (active()) this._auth(); }, delay);
      });
    });
    const unreachable = () => {
      if (!active()) return;
      this.unreachable = true;
      this.lastError = 'KaraFun ne répond pas pour ce code : vérifie que KaraFun est ouvert et que le code est le bon.';
      if (this.bases.length > 1) this.baseIdx++;
      this._retry('Code inconnu ou KaraFun fermé');
    };
    socket.on('serverUnreacheable', unreachable);
    socket.on('serverUnreachable', unreachable);
    for (const name of ['permissions', 'preferences', 'status', 'queue']) {
      socket.on(name, data => {
        if (!active()) return;
        this.raw[name] = data;
        if (name === 'status') this._confirmFromStatus(data);
        this._accept(name, name === 'queue' ? (Array.isArray(data) ? data : []) : data);
      });
    }
  }

  _auth() {
    const payload = { login: this.username, channel: maskCode(this.code), role: 'participant', app: 'karafun', socket_id: null };
    this._record('out', 'authenticate', payload);
    this.socket.emit('authenticate', { ...payload, channel: this.code }, null);
  }

  _closeSocket() {
    for (const removal of this._removals) this._endRemoval(removal, 'lost', 'KaraFun s’est déconnecté avant de confirmer le retrait');
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.close();
      this.socket = null;
    }
  }

  disconnect() {
    this._pageWait = this._checkWanted = this._pageGranted = false;
    this._asked = this._codeClickAt = null;
    this._forgetSession();
    this._generation++;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAt = null;
    this._closeSocket();
    this.connected = this.ready = false;
    this._setPhase('idle');
  }

  // État de la connexion pour le bar (contrat C2) : une phrase courte, un
  // niveau pour la couleur, depuis quand et à quel essai.
  connectionState(now = Date.now()) {
    // Une page du bar lit KaraFun : la connexion est en cours, pas en panne.
    const phase = this._phase === 'retry' && this._browserBusy(now) ? 'opening' : this._phase;
    const conflict = this.nameConflictSince == null ? null : {
      holder: this.username, since: this.nameConflictSince, tries: this.nameConflictTries,
      switchAt: this.nameConflictSince + NAME_SWITCH_MS,
    };
    const later = conflict && conflict.switchAt - now > 0 ? `${duration(conflict.switchAt - now)} au plus tard` : 'quelques secondes';
    // Attente entre deux essais : limite de KaraFun, KaraFun fermé, ou panne.
    const limit = this._limitActive(now), pages = this._pageBudget(now);
    const wait = (this.retryAt ?? now) - now;
    const limited = phase === 'retry' && this._retryKind === 'limited' && limit;
    // Hébergeur : plus de lecture permise. L'heure est la plus tardive possible.
    // Une page du bar vient de lire « KaraFun fermé » : elle relira avant.
    const reread = this._viaBrowser && this._retryKind === 'closed';
    const held = this._pageHeld() && !!this._hostPages() && !reread;
    const retry = limited ? `KaraFun limite les essais jusqu’à ${clock(limit.until, true)}` :
      held ? `${HOST_WAIT_REASON} : prochain essai à ${clock(this.retryAt, true)} au plus tard` :
      this._retryKind === 'closed' ? `${CLOSED_REASON} : prochain essai à ${clock(reread ? Math.max(now, this._pageFrom) : this.retryAt ?? now)}` :
      wait > 120000 ? `${this._retryReason} : prochain essai à ${clock(this.retryAt)}` :
      `${this._retryReason} : nouvel essai dans ${duration(wait)}${this._tries > 1 ? ` (essai ${this._tries + 1})` : ''}`;
    const labels = {
      idle: ['wait', 'KaraFun déconnecté'],
      discovering: ['wait', `Recherche de la télécommande KaraFun${this._tries > 1 ? ` (essai ${this._tries})` : ''}…`],
      opening: ['wait', 'Ouverture de la connexion à KaraFun…'],
      'waiting-auth': ['wait', 'Connexion ouverte : KaraFun vérifie le code…'],
      'waiting-name': ['wait', conflict ?
        'KaraFun connecté, commandes en attente' :
        `KaraFun reçoit le nom ${this.username}…`],
      'waiting-data': ['wait', 'Connecté : réception de la file KaraFun…'],
      ready: ['ok', `KaraFun connecté (${this.username})`],
      retry: ['error', retry],
      // Plus d'essai automatique : le bar clique « Reconnecter » à l'ouverture.
      stopped: ['error', `${CLOSED_REASON} : essais arrêtés`],
    };
    // File ou état de KaraFun illisibles (_ignoredMessage) : connecté, mais la
    // file ne voit plus ces changements de KaraFun et ne le pilote plus
    // d'elle-même. Une alerte à part, avec son propre « Reconnecter » : la
    // connexion marche, mais seul KaraFun lève l'alerte, et « Reconnecter »
    // la rouvre pour qu'il renvoie sa file et son état (connect). KaraFun
    // perdu, c'est l'alerte de relance qui compte.
    // Avant la première vue lisible (waiting-data), KaraFun renvoie ce même
    // message à chaque reconnexion : le remède est dans KaraFun.
    const unread = this._unreadableAlert();
    const unreadable = !unread ? null : phase === 'waiting-data' ?
      `Message de KaraFun illisible (${unread}) : la file attend une file et un état lisibles de KaraFun, et ne lui envoie ` +
      'rien. Un titre de KaraFun est sans doute en cause : retire-le dans KaraFun, ou attends qu’il soit passé.' :
      `Message de KaraFun illisible (${unread}) : la file ne voit plus ces changements de KaraFun ` +
      'et ne lui envoie plus rien d’elle-même ; Spotify, s’il est relié, n’est plus coupé ni relancé d’office. Pilote dans ' +
      'KaraFun en attendant, ou clique sur « Reconnecter » pour qu’il les renvoie.';
    // Pastille de l'état KaraFun : le titre de l'alerte seulement ; la phrase entière,
    // dans le bandeau, y faisait grandir la barre du haut sur un téléphone.
    const [level, label] = unreadable ? ['error', `Message de KaraFun illisible (${unread})`] : labels[phase];
    return {
      phase, level, label, since: this._phaseSince, attempt: this._tries, protocol: this.protocol,
      retryAt: phase === 'retry' ? this.retryAt : null,
      // KaraFun absent, ou sa télécommande coupée : le bar vérifie son interrupteur.
      remoteOff: phase === 'stopped' || (phase === 'retry' && (this._retryKind === 'closed' || this._retryReason === LEFT_REASON)),
      nameConflict: conflict,
      // Bouton « Prendre un autre nom maintenant » : POST /api/staff/kf { action: 'new-name' }.
      canRename: !!conflict,
      // Bouton « Reconnecter » dans l'alerte d'un message illisible :
      // POST /api/staff/kf { action: 'reconnect' }, qui rouvre la connexion.
      canReconnect: !!unreadable,
      // Alerte que le bar ne peut pas fermer : conflit de nom, limite de
      // KaraFun ou message de KaraFun illisible. Essais arrêtés : KaraFun
      // absent, rien d'autre à signaler.
      alert: phase !== 'stopped' && conflict ? `KaraFun garde encore l’ancien nom de la file. Elle reprend seule dans ${later}.` :
        limited ? limitMessage(limit.until, this.appMode) : unreadable,
      // Pages de découverte de l'heure pleine en cours (sans secret).
      discovery: { used: pages.used, limit: this._pageRules(now).max, hourEndsAt: (pages.hour + 1) * HOUR_MS, limitedUntil: limit ? limit.until : null },
    };
  }

  // KaraFun prend-il une commande maintenant ? Sinon, la raison pour le bar.
  _checkCommands() {
    if (!this.socket || !this.connected || !this.ready) throw new Error('Pas connecté à KaraFun');
    if (this.awaitingName) throw new Error(nameRefusal(this.username));
  }

  _emit(name, payload) {
    this._checkCommands();
    if (this.protocol === 'kcs') {
      const messages = {
        queueAdd: ['remote.AddToQueueRequest', payload && { song: { type: 1, id: payload.songId },
          options: payload.mod ? { mod: payload.mod } : payload.options || { singer: payload.singer }, position: payload.pos }],
        queueRemove: ['remote.RemoveFromQueueRequest', { queueItemId: String(payload) }],
        queueMove: ['remote.MoveInQueueRequest', payload && { queueItemId: String(payload.queueId), to: payload.to }],
        play: ['remote.PlayRequest', {}], next: ['remote.NextRequest', {}],
        // Réglages de titre (SDK de KaraFun Web) : valeurs absolues.
        queueItemOptions: ['remote.SetQueueItemOptionsRequest', payload && { queueItemId: String(payload.queueId), options: payload.options }],
        pitch: ['remote.PitchRequest', { pitch: payload }],
        tempo: ['remote.TempoRequest', { tempo: payload }],
        trackVolume: ['remote.TrackVolumeRequest', payload && { type: payload.type, volume: payload.volume }],
      };
      const mapped = messages[name];
      if (!mapped) throw new Error('Commande KaraFun inconnue');
      return this.socket.send(...mapped);
    } else {
      this._record('out', name, payload);
      this.socket.emit(name, payload);
    }
  }

  // `settings` : réglages du titre (song-settings.js), ajoutés aux options
  // d'ajout (chaque voix guide la sienne) ; `tracksAvailable` : pistes
  // vocales du titre quand on les connaît. Rend les réglages
  // effectivement envoyés (bornés), ou null.
  // Sans `pos` : à la fin de la file (_endPlace).
  add(songId, singer, pos = null, settings = null, { tracksAvailable = null } = {}) {
    const follow = pos == null && this._isMac() && this.preferences?.singerRotation !== true;
    const payload = { songId: Number(songId), pos: pos ?? (follow ? this._endPlace() : FAR_PLACE), singer: String(singer || '') };
    const allowed = settings && this.settingsSupport.addOptions !== 'refused' && this._settingsChannel();
    const built = allowed ? addOptions({ singer: payload.singer, settings, ranges: this.songSettingsRanges(), tracksAvailable })
      : { sent: null };
    if (built.sent) {
      // Ancien protocole (faux KaraFun) : le chanteur reste à part.
      const { singer: _, ...rest } = built.options;
      payload.options = this.protocol === 'kcs' ? built.options : rest;
    }
    this._sendAdd(payload, built.sent, follow);
    return built.sent;
  }

  _sendAdd(payload, withSettings, follow) {
    const known = new Set(this.queue.map(item => String(item.queueId))), shortest = this.queue.length;
    const id = this._emit('queueAdd', payload);
    if (id === undefined) return;
    if (withSettings) this._optionAdds.set(id, { songId: payload.songId, singer: payload.singer });
    if (follow) this._endAdds.add({ id, payload, withSettings, known, shortest });
  }

  // KaraFun pour Mac ? Il écrit en majuscules les identifiants des titres, et
  // KaraFun pour Windows en minuscules ; avant tout titre, son pas de tempo est
  // de 1, contre 5 sur Windows (tous les relevés, 1er janvier 2027).
  _isMac() {
    return this.protocol === 'kcs' && (this._macIds ?? this.raw.configuration?.tempoStep === 1);
  }

  _noteIds(items) {
    for (const item of items) {
      const id = String(item?.queueId ?? '');
      if (id.length === 36 && id.toLowerCase() !== id.toUpperCase()) this._macIds = id === id.toUpperCase();
    }
  }

  // Place de la fin de la file de KaraFun pour Mac, titre en cours compris : il
  // répond à une place au-delà, puis n'ajoute rien (2.19). KaraFun pour Windows
  // reçoit FAR_PLACE et met à la fin lui-même, même si sa file change pendant
  // l'envoi. Un titre en cours que la file reçue n'a pas encore compte : la
  // place 0 prendrait la scène.
  _endPlace() {
    const current = this.status?.current?.queueId;
    const missing = current != null && !this.queue.some(item => String(item.queueId) === String(current));
    return this.queue.length + (missing ? 1 : 0);
  }

  // Titre ajouté à la fin sur Mac, vu dans la file. Elle a pu grandir pendant
  // l'envoi : il arrive devant un autre, qu'il ne doit pas doubler, et repart à
  // la fin.
  _checkEndAdds() {
    for (const add of this._endAdds) {
      add.shortest = Math.min(add.shortest, this.queue.length);
      const fresh = this.queue.filter(item => !add.known.has(String(item.queueId)) && Number(item.songId) === add.payload.songId);
      if (!fresh.length) continue;
      this._endAdds.delete(add);
      const mine = fresh.find(item => item.singer === add.payload.singer);
      if (!mine) continue;
      const at = this.queue.indexOf(mine), last = this.queue.length - 1;
      const passed = this.queue.slice(at + 1).some(item => !add.known.has(String(item.queueId)));
      const onStage = this.status?.state === 'playing' && String(this.status.current?.queueId) === String(mine.queueId);
      if (!passed || onStage || this.permissions?.manageQueue === false) continue;
      try { this.move(mine.queueId, at, last); } catch (error) { this._log(`Titre laissé à sa place dans KaraFun : ${error.message}`); }
    }
  }

  // KaraFun pour Mac a répondu à un ajout à la fin, sans que le titre arrive : si
  // la file a raccourci sous la place demandée, il l'a ignoré, et le titre
  // repart, une seule fois. Sinon rien ne le prouve : ce pourrait être un doublon.
  _endAddAnswer(message) {
    const add = [...this._endAdds].find(one => one.id === message.id);
    if (!add) return;
    if (message.type === 'Error') { this._endAdds.delete(add); return; }
    setTimeout(() => {
      if (!this._endAdds.delete(add) || add.payload.pos <= add.shortest || this.queueUnreadable || !this._isMac()) return;
      try { this._sendAdd({ ...add.payload, pos: this._endPlace() }, add.withSettings, false); }
      catch (error) { this._log(`Ajout à la fin non renvoyé à KaraFun : ${error.message}`); }
    }, END_ADD_WAIT_MS).unref?.();
  }
  _learnBattleMods(items) {
    for (const item of items) {
      const songId = Number(item.songId);
      if (!Number.isSafeInteger(songId) || songId < 1) continue;
      let entry;
      if (isBattleItem(item)) entry = { mod: structuredClone(item.options.mod), observed: true };
      else if (item.battleMod && !this.battleMods.get(songId)?.observed) entry = { mod: item.battleMod, observed: false };
      else continue;
      this.battleMods.delete(songId); // le plus récent en dernier
      this.battleMods.set(songId, entry);
    }
    while (this.battleMods.size > BATTLE_MODS_MAX) this.battleMods.delete(this.battleMods.keys().next().value);
  }

  // Mode Battle à envoyer pour ce titre : celui d'une vraie Battle vue ce soir
  // dans KaraFun ; sinon celui du catalogue (`catalogMod`, catalogBattleMod) ;
  // sinon celui déduit de ses voix, s'il est passé par la file ; sinon
  // « Battle » (titre à une voix).
  battleModForSong(songId, catalogMod = null) {
    const known = this.battleMods.get(Number(songId));
    return (known?.observed ? known.mod : catalogMod || known?.mod) || BATTLE_MOD;
  }

  addBattle(songId, pos = 0, mod = this.battleModForSong(songId)) {
    const id = Number(songId);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Titre Battle invalide.');
    if (!isBattleMod(mod)) throw new Error('Mode Battle invalide.');
    if (this.protocol === 'kcs') {
      const compatible = this.raw.configuration?.compatibleMods?.battle;
      if (!Array.isArray(compatible) || !compatible.includes(1)) {
        throw new Error('Cette version de KaraFun ne confirme pas le mode Battle à distance.');
      }
      // compatibleMods décrit les modes disponibles sur le PC, tandis que
      // shownTypes décrit ceux autorisés pour cette télécommande. KaraFun peut
      // annoncer battle: [1] tout en refusant AddToQueueRequest pour Battle.
      if (this.raw.permissions?.shownTypes?.battle === false) {
        throw new Error('Permission Battle refusée par KaraFun pour cette télécommande. Prépare la Battle dans KaraFun.');
      }
    } else if (!this._isLocal()) {
      throw new Error('Le mode Battle automatique nécessite la télécommande KaraFun récente.');
    }
    this._emit('queueAdd', { songId: id, pos,
      singer: 'Battle collective', mod });
  }

  // Titre de la file passé en mode Battle, comme son option dans KaraFun :
  // options remplacées en entier (une Battle n'a ni chanteur ni réglage).
  // Droit « Gérer la file d'attente ». La réponse de KaraFun arrive par
  // 'battle-mode-answer' : { queueId, mod, ok } (ok null sans réponse en 8 s)
  // et `message`, la raison d'un refus.
  setBattleMode(queueId, mod) {
    if (queueId === null || queueId === undefined || queueId === '') throw new Error('Titre de la file KaraFun inconnu.');
    if (!isBattleMod(mod)) throw new Error('Mode Battle invalide.');
    this._settingsAllowed('manageQueue');
    const id = this._emit('queueItemOptions', { queueId, options: { mod } });
    if (id !== undefined) this._battleModes.set(id, { queueId: String(queueId), mod });
  }

  _battleModeAnswer(id, message) {
    const request = this._battleModes.get(id);
    this._battleModes.delete(id);
    const refused = message?.type === 'Error';
    this.emit('battle-mode-answer', { ...request, ok: message ? !refused : null,
      message: refused ? kcsReason(message.payload?.message) || kcsReason(message.payload?.type) || 'erreur inconnue' : null });
  }
  _localFake() { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(this.base).hostname); }

  // ---------------------------------------------------------------- réglages de titre
  songSettingsRanges() { return rangesFrom(this.raw.configuration); }

  // KCS, ou faux KaraFun local de la démo. Une ancienne télécommande d'un vrai
  // KaraFun ne connaît pas ces réglages.
  _settingsChannel() { return this.protocol === 'kcs' || this._localFake(); }

  _settingsAllowed(permission) {
    if (!this._settingsChannel()) throw new Error('Réglages de titre indisponibles avec cette ancienne télécommande KaraFun.');
    if (this.permissions?.[permission] !== false) return;
    if (this.awaitingName) throw new Error(nameRefusal(this.username));
    if (permission === 'manageQueue') throw new Error(`KaraFun ne laisse pas ${this.username} modifier les titres de sa file : ${(this.queueRefusal() || this._notAdmin()).why}.`);
    const { why, fix } = this._notAdmin();
    throw new Error(`KaraFun ne laisse pas ${this.username} personnaliser la chanson en cours : ${why}. ${fix}`);
  }

  // Titre déjà dans la file de KaraFun : options complètes (voir
  // queueItemOptions). Rend les réglages envoyés.
  setQueueItemOptions(queueId, { singer, mod = null, settings = null, sent = null, current = null, tracksAvailable = null } = {}) {
    if (queueId === null || queueId === undefined || queueId === '') throw new Error('Titre de la file KaraFun inconnu.');
    this._settingsAllowed('manageQueue');
    const built = queueItemOptions({ singer, mod, settings, sent, current, tracksAvailable, ranges: this.songSettingsRanges(),
      defaults: this.songSettingsDefaults() });
    this._emit('queueItemOptions', { queueId, options: built.options });
    return built.sent;
  }

  // Titre en cours : valeurs absolues, bornées par la configuration de KaraFun.
  setPitch(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Tonalité invalide.');
    this._settingsAllowed('manageVolumes');
    const { pitch } = clampSettings({ pitch: value }, this.songSettingsRanges());
    this._emit('pitch', pitch);
    this._probeSetting('pitch', 'pitch', pitch);
    return pitch;
  }

  setTempo(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Tempo invalide.');
    this._settingsAllowed('manageVolumes');
    const { tempo } = clampSettings({ tempo: value }, this.songSettingsRanges());
    this._emit('tempo', tempo);
    this._probeSetting('tempo', 'tempo', tempo);
    return tempo;
  }

  // Chœurs (4) ou une voix guide (5, 6… : toutes celles que KaraFun annonce).
  setTrackVolume(type, volume) {
    if (type !== TRACK.BACKING && !guideVoicesOf([type])?.length) throw new Error('Piste vocale inconnue.');
    if (typeof volume !== 'number' || !Number.isFinite(volume)) throw new Error('Volume invalide.');
    this._settingsAllowed('manageVolumes');
    this._checkCommands();
    const value = Math.min(100, Math.max(0, Math.round(volume)));
    // Chœurs laissés au titre suivant : ceux envoyés, même avant la trame qui les montre.
    if (type === TRACK.BACKING) { this._backingChanged = true; this._lastBacking = value; }
    this._emit('trackVolume', { type, volume: value });
    this._probeSetting('trackVolume', type === TRACK.BACKING ? 'backing' : `voice:${type}`, value);
    return value;
  }

  _takeStatus(status, current) {
    this._noteLoading(status);
    this._observeDefaults(status);
    this._confirmFromStatus(status);
    // `kcsState` garde le numéro de KaraFun : 'idle' confond l'état 1
    // (titre annoncé, pas chargé) et l'état 3 (titre chargé, prêt).
    this._accept('status', {
      ...status,
      state: ({ 1: 'idle', 2: 'loading', 3: 'idle', 4: 'playing', 5: 'paused' })[status.state] || 'idle',
      kcsState: status.state,
      current,
    });
  }

  // Après « Passer », KaraFun annonce un instant le titre suivant en lecture (4),
  // le charge (2), puis attend « Lecture » (3). Une chanson finie toute seule donne
  // 1 et 4 ensemble, dans un ordre qui varie, puis 3 : l'état 1 ne prouve donc rien.
  // Un titre qui en suit un autre sans avoir été vu chargé (2 ou 3) reste
  // « en chargement » START_DOUBT_MS, puis est sur scène s'il y est toujours.
  // Tout autre départ compte tout de suite, comme le premier état d'une connexion
  // (file relancée en pleine chanson) ou après un état illisible.
  _startInDoubt(status, current) {
    const id = current && String(current.queueId), doubt = this._doubt;
    if (id != null && (status.state === 2 || status.state === 3)) this._loadedId = id;
    if (this._unreadable.status && !doubt) this._stageId = null; // états manqués : on ne sait plus
    const follows = this._stageId != null && this._stageId !== id && this._loadedId !== id;
    if (status.state !== 4 || id == null || !follows) {
      this._endDoubt();
      if (id != null && status.state >= 4) this._stageId = id;
      return false;
    }
    if (doubt?.id !== id) {
      this._endDoubt();
      this._doubt = { id, timer: setTimeout(() => {
        const { status: last, current: item } = this._doubt;
        this._doubt = null;
        if (this._unreadable.status) return;
        this._stageId = id;
        this._takeStatus(last, item);
      }, START_DOUBT_MS) };
      this._doubt.timer.unref?.();
    }
    Object.assign(this._doubt, { status, current });
    this._accept('status', { ...status, state: 'loading', kcsState: 2, current });
    return true;
  }
  _endDoubt() {
    clearTimeout(this._doubt?.timer);
    this._doubt = null;
  }

  // Titres vus annoncés ou se charger (états 1 à 3) par cette application,
  // trame par trame : un titre vu pour la première fois déjà en lecture (après
  // un redémarrage ou une coupure) n'en est pas un. Les derniers seulement.
  _noteLoading(status) {
    const id = kcsKey(status.current?.id);
    if (id == null || !(status.state >= 1 && status.state <= 3) || this._loadingSeen.has(id)) return;
    this._loadingSeen.add(id);
    if (this._loadingSeen.size > 50) this._loadingSeen.delete(this._loadingSeen.values().next().value);
  }
  seenLoading(id) { return id != null && this._loadingSeen.has(String(id)); }
  // File de KaraFun illisible depuis la dernière file lue : un envoi
  // interrompu n'y est pas vérifiable (voir _ignoredMessage).
  get queueUnreadable() { return this._unreadable.queue != null; }
  // Nom du message illisible, file ou état, depuis la dernière file ou le
  // dernier état lus, sinon null : la file ne pilote plus KaraFun d'elle-même
  // d'après ce qu'elle ne voit plus (sync() dans server.js).
  get unreadable() { return this._unreadable.queue || this._unreadable.status || null; }
  // Le même nom, seulement quand la page du bar en affiche l'alerte
  // (connectionState) : connecté, prêt ou en réception de la file. KaraFun
  // perdu, la connexion se rouvre déjà par la relance.
  _unreadableAlert() { return this._phase === 'ready' || this._phase === 'waiting-data' ? this.unreadable : null; }

  // Nouvelle soirée ou nouveau code : chœurs par défaut à relever de nouveau,
  // provisoires jusqu'à une remise par KaraFun au chargement (_observeDefaults).
  // `keepConfirmed` (nouvelle soirée) : une valeur confirmée par une telle
  // remise reste pour ce code. Les chœurs changés depuis le démarrage du pont
  // (_backingChanged : par la file, par des options de titre, en direct, ou
  // vus à une autre valeur que la valeur connue), même avant une coupure, le
  // restent : ceux qu'un KaraFun « collant » en garde au titre suivant ne sont
  // jamais relevés, seulement une remise au chargement. Sans chœurs changés,
  // la valeur est relevée de nouveau au titre suivant, comme pour un pont neuf.
  forgetDefaults({ keepConfirmed = false } = {}) {
    if (keepConfirmed && this.observedDefaults.backing != null && !this.provisionalDefaults) return;
    this.observedDefaults = {}; this.provisionalDefaults = false;
    this._carriedUnseen = true;
  }

  // Session KCS perdue (coupure, AppLeftEvent, déconnexion) ou nouvelle :
  // KaraFun relancé renumérote sa file depuis 1, un titre vu se charger ou
  // observé avant ne dit rien du titre de même numéro d'après. Les chœurs
  // par défaut relevés (observedDefaults, provisionalDefaults) et les
  // chœurs changés (_backingChanged, jamais oubliés) restent. Les chœurs
  // laissés au titre suivant, eux, ne sont plus connus (réglés en direct
  // pendant la coupure, ou par un titre vu en pleine chanson) : dès qu'un
  // titre a été vu ou des chœurs envoyés, la chaîne passe pour inconnue
  // (_carriedUnseen), comme après un titre vu pour la première fois en
  // lecture. Sans rien de vu, la chaîne reste ce qu'elle était (inconnue au
  // démarrage du pont). Le dernier relevé des droits des invités, lui, reste.
  _forgetSession() {
    this.guestRights = this._guestRightsAt(Date.now());
    this.kcsSession++;
    clearTimeout(this._trialTimer);
    this._trialTimer = null;
    this._endDoubt();
    this._loadedId = this._stageId = null;
    this._loadingSeen.clear();
    if (this._observedFor != null || this._lastBacking != null) this._carriedUnseen = true;
    this._observedFor = null; this._observedBacking = null; this._lastBacking = null;
  }

  // Valeur par défaut des chœurs sur ce KaraFun (celui du bar les met à 53) :
  // relevée à la première trame d'un titre chargé (état 2 ou plus, pistes
  // reçues) sans volumes dans ses options. Depuis les essais du 6 novembre
  // 2026, KaraFun renvoie les options d'un titre ajouté sans volumes avec une
  // liste vide (`tracks: []`) : elle ne règle rien. L'état 1 annonce le titre sans
  // l'avoir chargé : pistes vides, ou celles d'avant. Un titre vu pour la
  // première fois déjà en lecture peut porter un réglage en direct : rien
  // n'en est relevé. Un KaraFun peut garder les volumes d'un titre au
  // suivant : dès que les chœurs ont été changés (par la file, par des
  // options de titre ou pendant un titre), la valeur n'est plus relevée, pour
  // ne jamais prendre un réglage pour la valeur par défaut ; sauf, tant
  // qu'aucune n'est relevée, un titre dont KaraFun a changé les chœurs de
  // lui-même au chargement (autre valeur que celle laissée par le titre
  // d'avant). La voix guide n'est jamais relevée : coupée par défaut (0).
  // Une telle remise par KaraFun au chargement donne toujours la valeur, même
  // déjà relevée ou reprise de la sauvegarde (valeur changée dans KaraFun).
  // Après un titre vu pour la première fois déjà en lecture (ou une session
  // KCS perdue après un titre vu, voir _forgetSession, un pont neuf ou un
  // nouveau code : l'histoire de KaraFun est inconnue), ses chœurs (un
  // réglage en direct, ou la valeur par défaut) passent au titre suivant chez
  // un KaraFun « collant » comme chez un KaraFun qui remet à zéro : sans
  // valeur connue ni chœurs changés, celle du titre suivant est relevée pour
  // la soirée, mais provisoire (provisionalDefaults, sauvegardée comme telle)
  // jusqu'à une remise ; avec une valeur connue, rien n'est relevé avant une
  // remise.
  _observeDefaults(status) {
    const current = status.current;
    const id = kcsKey(current?.id);
    if (id == null) return;
    if (!(status.state >= 2) || !Array.isArray(status.tracks) || !status.tracks.length) return;
    const backing = liveFromStatus({ tracks: status.tracks }).backing;
    if (id === this._observedFor) {
      if (backing !== this._observedBacking) this._backingChanged = true;
      this._lastBacking = backing;
      return;
    }
    const carried = this._lastBacking;
    this._observedFor = id;
    this._observedBacking = backing;
    this._lastBacking = backing;
    const optionTracks = current.song?.options?.tracks;
    if (Array.isArray(optionTracks) && optionTracks.length) {
      if (liveFromStatus({ tracks: optionTracks }).backing != null) this._backingChanged = true;
      return;
    }
    if (status.state >= 4 && !this.seenLoading(id)) this._carriedUnseen = true;
    else if (backing == null) return;
    else if (carried != null && backing !== carried) {
      this.observedDefaults.backing = backing;
      this.provisionalDefaults = false;
      this._carriedUnseen = false;
    } else if (this._carriedUnseen) {
      if (this.observedDefaults.backing == null && !this._backingChanged) { this.observedDefaults.backing = backing; this.provisionalDefaults = true; }
    } else if (!this._backingChanged) this.observedDefaults.backing = backing;
    // Titre vu à d'autres chœurs que la valeur connue, sans remise par KaraFun
    // au chargement (réglés avant un redémarrage, pendant une coupure ou en
    // pleine chanson) : chœurs changés, qu'un KaraFun collant garde au suivant.
    if (backing != null && this.observedDefaults.backing != null && backing !== this.observedDefaults.backing) this._backingChanged = true;
  }

  songSettingsDefaults() { return { ...SETTINGS_DEFAULTS, ...this.observedDefaults }; }

  // Chœurs par défaut relevés avant un redémarrage (sauvegarde de la soirée,
  // même code KaraFun) : repris tels quels, jamais réappris de chœurs qu'un
  // KaraFun « collant » aurait gardés. Une valeur reprise ne tient pas les
  // chœurs pour changés (forgetDefaults). Une valeur sauvegardée provisoire (un
  // KaraFun collant ne remet jamais ses chœurs au chargement) reste
  // provisoire : reprise seulement sans valeur confirmée, jamais remplacée
  // par une valeur provisoire relevée ensuite, remplacée par une remise de
  // KaraFun au chargement (_observeDefaults). false : valeur abîmée, ou
  // provisoire face à une valeur confirmée, rien repris.
  restoreDefaults(saved) {
    const backing = saved?.backing;
    if (!Number.isInteger(backing) || backing < 0 || backing > 100) return false;
    const confirmed = this.observedDefaults.backing != null && !this.provisionalDefaults;
    if (saved.provisional === true && confirmed) return false;
    if (!confirmed) this.observedDefaults.backing = backing;
    this.provisionalDefaults = saved.provisional === true;
    return true;
  }

  // Réglages de titre possibles avec cette connexion : true, false (ancienne
  // télécommande d'un vrai KaraFun) ou null (pas encore connecté).
  songSettingsAvailable() { return this.protocol ? this._settingsChannel() : null; }

  // Pour les pages : plages, droits de KaraFun (null : non précisés, ou pas
  // encore ceux de la file, rightsPending), fonctions confirmées, refusées ou
  // sans réponse, un avis par fonction (et le dernier), capacité du canal et
  // état en direct.
  songSettingsState() {
    const flag = key => !this.rightsPending && typeof this.permissions?.[key] === 'boolean' ? this.permissions[key] : null;
    return { ranges: this.songSettingsRanges(), defaults: this.songSettingsDefaults(),
      permissions: { manageVolumes: flag('manageVolumes'), manageQueue: flag('manageQueue') },
      support: { ...this.settingsSupport }, notices: { ...this.settingsNotices },
      notice: Object.values(this.settingsNotices).at(-1) || null, available: this.songSettingsAvailable(),
      live: liveFromStatus(this.status) };
  }

  // Retrait d'un titre. La promesse, jamais rejetée, donne le verdict de KaraFun :
  // { ok: true } une fois le titre sorti de sa file, sinon { ok: false, reason
  // ('refused', 'silent' ou 'lost'), why (en quelques mots), message (avec quoi
  // faire) }. Sans connexion, l'erreur est levée aussitôt, comme pour les autres
  // commandes.
  remove(queueId) {
    const removal = { queueId: String(queueId), id: this._emit('queueRemove', queueId) };
    return new Promise(resolve => {
      removal.resolve = resolve;
      removal.timer = setTimeout(() => this._endRemoval(removal, 'silent', 'KaraFun n’a pas confirmé le retrait'), REMOVAL_ANSWER_MS);
      removal.timer.unref?.();
      this._removals.add(removal);
    });
  }

  _endRemoval(removal, reason = null, why = '', message = `${why}. Vérifie sa file avant de recommencer.`) {
    clearTimeout(removal.timer);
    this._removals.delete(removal);
    removal.resolve(reason ? { ok: false, reason, why, message } : { ok: true });
  }

  // Réponse de KaraFun à un retrait. Acceptée, elle précède sa file de quelques
  // millisecondes ; elle seule répond pour un titre déjà sorti.
  _removalAnswer(message) {
    const removal = [...this._removals].find(item => item.id === message.id);
    if (!removal) return;
    if (message.type !== 'Error') { this._checkRemovals(); return; }
    const { type, message: text } = message.payload || {};
    const { why, fix } = this.queueRefusal() || (type === 3 ?
      { why: `${this.username} n’a pas le droit « Gérer la file d’attente »`,
        fix: `Dans KaraFun, désactive la « Rotation des chanteurs », ou coche ${this.username} dans « Télécommande », « Participants ».` } :
      { why: kcsReason(text) || kcsReason(type) || 'erreur inconnue', fix: 'Retire-le dans KaraFun.' });
    this._endRemoval(removal, 'refused', why, `KaraFun refuse de retirer ce titre : ${why}. ${fix}`);
  }

  // Le retrait est fait quand le titre n'est plus dans la file de KaraFun, ni
  // sur son lecteur : KaraFun sort aussi de sa file le titre qu'il lance. Un
  // titre « Hors rotation » n'est pas sorti : KaraFun ne le montre plus.
  _checkRemovals() {
    for (const removal of this._removals) {
      if (this.hiddenQueueIds.has(removal.queueId)) continue;
      if ([...this.queue, this.status?.current].every(item => String(item?.queueId) !== removal.queueId)) this._endRemoval(removal);
    }
  }

  move(queueId, from, to) { this._emit('queueMove', { queueId, from, to }); }
  play() { this._emit('play', null); }
  next() { this._emit('next', null); }

  async search(q) {
    if (!this.code) throw new Error('Pas de code KaraFun');
    let lastErr;
    for (let k = 0; k < this.bases.length; k++) {
      const base = this.bases[(this.baseIdx + k) % this.bases.length];
      const u = `${this._remotePage(base)}?type=search&q=${encodeURIComponent(q)}&types=karaoke`;
      try {
        const res = await fetch(u, { headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, signal: AbortSignal.timeout(8000) });
        let data;
        try { data = JSON.parse(await res.text()); } catch { throw new Error(`Réponse inattendue (${res.status})`); }
        if (!this._searchLogged) { this._searchLogged = true; this._record('info', 'search-sample', Array.isArray(data) ? data.slice(0, 2) : data); }
        return normalizeResults(data);
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('Recherche impossible');
  }

  snapshot() {
    return {
      code: this.code, username: this.username,
      identityNotice: this.identityNotice, permissionWarning: this.permissionWarning,
      settingsIssues: this.settingsIssues(), queueRefusal: this.queueRefusal(),
      base: this.base, protocol: this.protocol, connected: this.connected, ready: this.ready,
      unreachable: this.unreachable, lastError: this.lastError, lastEventAt: this.lastEventAt,
      queue: this.queue, status: this.status, permissions: this.permissions, preferences: this.preferences,
      raw: this.raw, events: this.events.slice(-40), pings: this.noiseCount,
      connection: this.connectionState(), songSettings: this.songSettingsState(),
    };
  }
}

function normalizeResults(data) {
  const arr = Array.isArray(data) ? data : (data && (data.songs || data.results || data.items || data.data)) || [];
  const str = v => (typeof v === 'string' ? v : (v && (v.name || v.title)) || '');
  const battleMod = s => catalogBattleMod(s.songMods || (s.song && s.song.songMods));
  return arr.map(s => ({
    songId: Number(s.songId || s.id || s.song_id || (s.song && s.song.id)),
    title: str(s.title) || str(s.name) || str(s.song && s.song.title),
    artist: str(s.artist) || str(s.artist_name) || str(s.song && s.song.artist) || str(s.artists && s.artists[0]),
    img: typeof (s.img || s.image || s.cover) === 'string' ? (s.img || s.image || s.cover) : null,
    duration: s.duration || null, duo: !!(s.duo || s.duet),
    ...(battleMod(s) ? { battleMod: battleMod(s) } : {}),
  })).filter(s => s.songId && s.title).slice(0, 40);
}

module.exports = { KaraFunBridge, normalizeResults, readSettings, normalizeKcsItem, BATTLE_MOD, BATTLE_MODS_MAX, isBattleItem, battleModFor,
  maskCode, lockIdentity, nameRefusal, unknownSettingsSupport: freshSupport,
  CHALLENGE, DISCOVERY_HEADERS, classifyDiscovery, browserLink, retryAfterAt, urlRejected, kcsReason };
